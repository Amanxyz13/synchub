"""
app/config_loader.py
=====================
Hot-reloadable mapping configuration loader.

The sync engine reads its project and field mapping configuration from a YAML
file that can be stored either on the local filesystem (development) or in
Google Cloud Storage (staging / production).

The ``MappingConfig`` class is a singleton-like cache: it tracks the file's
last-modified timestamp and reloads automatically when the file changes,
without requiring a process restart.

YAML Schema Example
--------------------
.. code-block:: yaml

    version: "1"
    projects:
      - ones_project_uuid: "aaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        ones_project_name: "Mobile App"
        jira_project_key: "MOB"
        direction: both          # both | ones_to_jira | jira_to_ones
        enabled: true
        fields:
          - field_id: title
            label: "Title / Summary"
            ones_field: name
            jira_field: summary
            field_type: text
            direction: both
            enabled: true
          - field_id: priority
            label: Priority
            ones_field: priority
            jira_field: priority
            field_type: select
            direction: both
            enabled: true
            values:
              - ones_value: "Urgent"
                jira_value: "Highest"
              - ones_value: "High"
                jira_value: "High"
              - ones_value: "Normal"
                jira_value: "Medium"
              - ones_value: "Low"
                jira_value: "Low"
"""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field

from app.utils.logger import get_logger

logger = get_logger(__name__)


# ---------------------------------------------------------------------------
# Pydantic models for the YAML schema
# ---------------------------------------------------------------------------


class ValueMappingConfig(BaseModel):
    """A single enum-value translation (ONES ↔ Jira)."""

    ones_value: str
    jira_value: str


class FieldMappingConfig(BaseModel):
    """Configuration for a single field synchronisation."""

    field_id: str
    label: str
    ones_field: str | None = None
    ones_field_uuid: str | None = None
    jira_field: str | None = None
    jira_field_id: str | None = None
    field_type: str = "text"
    direction: str = "both"
    enabled: bool = True
    options: dict[str, Any] | None = None
    values: list[ValueMappingConfig] = Field(default_factory=list)


class ProjectConfig(BaseModel):
    """Configuration for a single project pair."""

    ones_project_uuid: str
    ones_project_name: str
    jira_project_key: str
    direction: str = "both"
    enabled: bool = True
    fields: list[FieldMappingConfig] = Field(default_factory=list)


class MappingSchema(BaseModel):
    """Top-level YAML schema."""

    version: str = "1"
    projects: list[ProjectConfig] = Field(default_factory=list)

    def get_project_by_ones_uuid(self, uuid: str) -> ProjectConfig | None:
        for p in self.projects:
            if p.ones_project_uuid == uuid:
                return p
        return None

    def get_project_by_jira_key(self, key: str) -> ProjectConfig | None:
        for p in self.projects:
            if p.jira_project_key == key:
                return p
        return None

    def get_field_mappings(self, ones_project_uuid: str) -> list[dict]:
        p = self.get_project_by_ones_uuid(ones_project_uuid)
        if not p:
            return []
        return [fm.model_dump() for fm in p.fields]

    @property
    def artifact_types(self) -> list[dict]:
        return []

    @property
    def loop_guard(self) -> Any:
        class _LG:
            ones_marker_field_uuid = None
            jira_marker_label = "synced-from-ones"
            ttl_seconds = 60
        return _LG()


# ---------------------------------------------------------------------------
# Config loader / cache
# ---------------------------------------------------------------------------


class MappingConfig:
    """Singleton-like cache for the mapping YAML.

    Usage
    -----
    Load from a local file::

        MappingConfig.load_from_file("config/mapping.yaml")

    Load from GCS (async)::

        await MappingConfig.load_from_gcs("my-bucket", "config/mapping.yaml")

    Query after loading::

        project_map = MappingConfig.get_project_map()
        fields = MappingConfig.get_field_mappings("ones-uuid-xxx")

    The cached schema is stored as a class-level attribute so that all callers
    share the same instance within a process.
    """

    _schema: MappingSchema | None = None
    _file_path: str | None = None          # local path (for mtime check)
    _last_loaded_at: float = 0.0           # epoch seconds of last load
    _last_mtime: float = 0.0              # file mtime at last load
    _RELOAD_COOLDOWN_SECONDS: int = 30    # minimum seconds between mtime checks

    # ------------------------------------------------------------------
    # Loaders
    # ------------------------------------------------------------------

    @classmethod
    def load_from_file(cls, path: str) -> "MappingConfig":
        """Parse *path* as a YAML mapping config and cache the result.

        If the file does not exist, logs a warning and leaves the current
        cache intact (so a missing file on startup is non-fatal).

        Parameters
        ----------
        path:
            Filesystem path to the mapping YAML.

        Returns
        -------
        MappingConfig
            Class (not instance) — the cache is class-level.
        """
        resolved = Path(path)
        if not resolved.exists():
            logger.warning("mapping_yaml_not_found", path=str(resolved.absolute()))
            return cls  # type: ignore[return-value]

        mtime = resolved.stat().st_mtime
        if cls._schema is not None and mtime == cls._last_mtime:
            logger.debug("mapping_yaml_cache_hit", path=path)
            return cls  # type: ignore[return-value]

        raw = resolved.read_text(encoding="utf-8")
        cls._load_raw_yaml(raw)
        cls._file_path = str(resolved.absolute())
        cls._last_mtime = mtime
        cls._last_loaded_at = time.monotonic()
        logger.info(
            "mapping_yaml_loaded",
            path=str(resolved.absolute()),
            projects=len(cls._schema.projects) if cls._schema else 0,
        )
        return cls  # type: ignore[return-value]

    @classmethod
    async def load_from_gcs(cls, bucket: str, path: str) -> "MappingConfig":
        """Download *path* from the GCS *bucket* and cache the result.

        Uses google-cloud-storage in a thread pool executor so it does not
        block the asyncio event loop.

        Parameters
        ----------
        bucket:
            GCS bucket name.
        path:
            Object path within the bucket.

        Returns
        -------
        MappingConfig
            Class (not instance) — the cache is class-level.
        """
        import asyncio  # noqa: PLC0415

        from google.cloud import storage  # type: ignore[import-untyped]  # noqa: PLC0415

        def _download() -> tuple[str, float]:
            """Download the blob and return (content, generation) synchronously."""
            client = storage.Client()
            blob = client.bucket(bucket).blob(path)
            if not blob.exists():
                raise FileNotFoundError(
                    f"Mapping YAML not found in GCS: gs://{bucket}/{path}"
                )
            blob.reload()
            content: str = blob.download_as_text(encoding="utf-8")
            generation: float = float(blob.generation or 0)
            return content, generation

        loop = asyncio.get_event_loop()
        raw, generation = await loop.run_in_executor(None, _download)

        # Only reload if the GCS object has changed (generation is GCS's mtime)
        if cls._schema is not None and generation == cls._last_mtime:
            logger.debug("mapping_yaml_gcs_cache_hit", bucket=bucket, path=path)
            return cls  # type: ignore[return-value]

        cls._load_raw_yaml(raw)
        cls._last_mtime = generation
        cls._last_loaded_at = time.monotonic()
        logger.info(
            "mapping_yaml_gcs_loaded",
            bucket=bucket,
            path=path,
            generation=generation,
            projects=len(cls._schema.projects) if cls._schema else 0,
        )
        return cls  # type: ignore[return-value]

    @classmethod
    def maybe_reload(cls) -> None:
        """Check whether the local file has changed and reload if so.

        This is a lightweight hot-reload that can be called at the start of
        each sync cycle.  It respects a ``_RELOAD_COOLDOWN_SECONDS`` window
        to avoid redundant ``stat()`` calls on every event.
        """
        if cls._file_path is None:
            return  # loaded from GCS — reload handled separately
        if time.monotonic() - cls._last_loaded_at < cls._RELOAD_COOLDOWN_SECONDS:
            return  # within cooldown window
        try:
            mtime = os.path.getmtime(cls._file_path)
            if mtime != cls._last_mtime:
                logger.info("mapping_yaml_hot_reload", path=cls._file_path)
                cls.load_from_file(cls._file_path)
        except OSError as exc:
            logger.warning("mapping_yaml_reload_error", error=str(exc))

    # ------------------------------------------------------------------
    # Queries
    # ------------------------------------------------------------------

    @classmethod
    def get_project_map(cls) -> dict[str, str]:
        """Return a mapping of ONES project UUID → Jira project key.

        Returns
        -------
        dict[str, str]
            Empty dict if no config has been loaded.
        """
        if cls._schema is None:
            return {}
        return {
            p.ones_project_uuid: p.jira_project_key
            for p in cls._schema.projects
            if p.enabled
        }

    @classmethod
    def get_enabled_projects(cls) -> list[ProjectConfig]:
        """Return enabled project configs.

        Returns
        -------
        list[ProjectConfig]
            Empty list if no config has been loaded.
        """
        if cls._schema is None:
            return []
        return [p for p in cls._schema.projects if p.enabled]

    @classmethod
    def get_field_mappings(cls, ones_project_uuid: str) -> list[FieldMappingConfig]:
        """Return enabled field mapping configs for a project.

        Parameters
        ----------
        ones_project_uuid:
            UUID of the ONES project to look up.

        Returns
        -------
        list[FieldMappingConfig]
            Empty list if the project is not found or has no fields.
        """
        if cls._schema is None:
            return []
        for project in cls._schema.projects:
            if project.ones_project_uuid == ones_project_uuid and project.enabled:
                return [f for f in project.fields if f.enabled]
        return []

    @classmethod
    def get_schema(cls) -> MappingSchema | None:
        """Return the raw parsed schema, or ``None`` if not yet loaded."""
        return cls._schema

    @classmethod
    def is_loaded(cls) -> bool:
        """Return ``True`` if a config has been successfully loaded."""
        return cls._schema is not None

    # ------------------------------------------------------------------
    # Private helpers
    # ------------------------------------------------------------------

    @classmethod
    def _load_raw_yaml(cls, raw: str) -> None:
        """Parse YAML text and validate it against :class:`MappingSchema`."""
        data = yaml.safe_load(raw) or {}
        cls._schema = MappingSchema.model_validate(data)


def get_mapping_config() -> MappingSchema:
    """Return the cached MappingSchema, loading from mapping.yaml if needed."""
    MappingConfig.maybe_reload()
    schema = MappingConfig.get_schema()
    if schema is None:
        from app.config import get_settings
        settings = get_settings()
        path = getattr(settings, "MAPPING_YAML_PATH", "config/mapping.yaml")
        MappingConfig.load_from_file(path)
        schema = MappingConfig.get_schema()
    return schema or MappingSchema()
