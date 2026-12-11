"""
app/config.py
=============
Application configuration loaded from environment variables and/or a .env file.

All settings are read via Pydantic-Settings, which automatically:
  - reads os.environ first
  - falls back to a .env file if present
  - validates types and raises clear errors on misconfiguration

Usage
-----
    from app.config import get_settings

    settings = get_settings()
    print(settings.DATABASE_URL)
"""

from __future__ import annotations

import os
import re
from functools import lru_cache
from typing import Any, Literal

from pydantic import Field, field_validator
from pydantic.fields import FieldInfo
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

from app.utils.secrets import load_secrets_from_gcp


class _GcpSecretManagerSettingsSource(PydanticBaseSettingsSource):
    """Custom Pydantic settings source backed by Google Cloud Secret Manager.

    Enabled when ENVIRONMENT is "development" or "production". For any other
    ENVIRONMENT value (e.g. "local", "staging", "test"), returns {} so settings
    come solely from environment variables and config/.env.
    """

    def __init__(
        self,
        settings_cls: type[BaseSettings],
        dotenv_settings: PydanticBaseSettingsSource,
    ) -> None:
        super().__init__(settings_cls)
        self._dotenv_settings = dotenv_settings
        self._cached_secrets: dict[str, str] | None = None

    def _resolve_option(self, key: str, dotenv_data: dict[str, Any], default: str = "") -> str:
        val = (
            self.current_state.get(key)
            or os.getenv(key)
            or dotenv_data.get(key)
            or dotenv_data.get(key.lower())
        )
        return str(val).strip() if val is not None else default

    def _load(self) -> dict[str, str]:
        if self._cached_secrets is not None:
            return self._cached_secrets

        dotenv_data = self._dotenv_settings() or {}
        environment = self._resolve_option("ENVIRONMENT", dotenv_data, default="local")
        project_id = (
            self._resolve_option("GCP_PROJECT_ID", dotenv_data)
            or self._resolve_option("GOOGLE_CLOUD_PROJECT", dotenv_data)
            or self._resolve_option("PUBSUB_PROJECT_ID", dotenv_data)
        )
        prefix = self._resolve_option("SECRET_MANAGER_PREFIX", dotenv_data, default="synchub-")
        strict_raw = self._resolve_option("SECRET_MANAGER_STRICT", dotenv_data, default="false")
        strict = strict_raw.lower() in ("1", "true", "yes", "on")

        self._cached_secrets = load_secrets_from_gcp(
            environment=environment,
            project_id=project_id,
            prefix=prefix,
            strict=strict,
        )
        return self._cached_secrets

    def get_field_value(self, field: FieldInfo, field_name: str) -> tuple[Any, str, bool]:
        secrets = self._load()
        if field_name in secrets:
            return secrets[field_name], field_name, False
        return None, field_name, False

    def __call__(self) -> dict[str, Any]:
        return dict(self._load())


class Settings(BaseSettings):
    """Central settings object.  Every public attribute maps to an env var of
    the same name (case-insensitive on most platforms).
    """

    model_config = SettingsConfigDict(
        env_file="config/.env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # ------------------------------------------------------------------
    # Database
    # ------------------------------------------------------------------
    DATABASE_URL: str = Field(
        description=(
            "Async SQLAlchemy connection string. "
            "Must use the postgresql+asyncpg:// scheme."
        ),
    )

    # ------------------------------------------------------------------
    # ONES.com integration
    # ------------------------------------------------------------------
    ONES_BASE_URL: str = Field(
        default="",
        description="Base URL for the ONES API, e.g. https://your-team.ones.com",
    )
    ONES_AUTH_TOKEN: str = Field(
        default="",
        description="Bearer token used to authenticate ONES API requests.",
    )
    ONES_USER_ID: str = Field(
        default="",
        description="ONES user UUID that owns the API token.",
    )
    ONES_TEAM_UUID: str = Field(
        default="",
        description="The ONES team UUID scoping all API calls.",
    )

    # ------------------------------------------------------------------
    # Jira integration
    # ------------------------------------------------------------------
    JIRA_BASE_URL: str = Field(
        default="",
        description="Jira Cloud base URL, e.g. https://your-org.atlassian.net",
    )
    JIRA_EMAIL: str = Field(
        default="",
        description="Atlassian account email address used for Basic Auth.",
    )
    JIRA_API_TOKEN: str = Field(
        default="",
        description="Atlassian API token paired with JIRA_EMAIL.",
    )

    # ------------------------------------------------------------------
    # Google Cloud Pub/Sub
    # ------------------------------------------------------------------
    PUBSUB_PROJECT_ID: str = Field(
        default="",
        description="GCP project ID that hosts the Pub/Sub topic (optional when running inline/Cloud Run).",
    )
    PUBSUB_TOPIC_ID: str = Field(
        default="",
        description="Pub/Sub topic ID for inbound sync events (optional).",
    )
    PUBSUB_SUBSCRIPTION_ID: str = Field(
        default="",
        description="Pub/Sub subscription ID consumed by the sync worker (optional).",
    )

    # ------------------------------------------------------------------
    # Google Cloud Storage
    # ------------------------------------------------------------------
    GCS_BUCKET_NAME: str = Field(
        default="",
        description="GCS bucket that stores the mapping YAML and attachments (optional).",
    )
    MAPPING_YAML_PATH: str = Field(
        default="config/mapping.yaml",
        description="Path inside GCS_BUCKET_NAME (or local filesystem) to the mapping YAML.",
    )

    # ------------------------------------------------------------------
    # Google Cloud Secret Manager
    # ------------------------------------------------------------------
    GCP_PROJECT_ID: str = Field(
        default="",
        description="GCP project ID hosting Secret Manager secrets (falls back to GOOGLE_CLOUD_PROJECT).",
    )
    SECRET_MANAGER_PREFIX: str = Field(
        default="synchub-",
        description="Prefix prepended when resolving Secret Manager secret names (e.g. synchub-database-url).",
    )
    SECRET_MANAGER_STRICT: bool = Field(
        default=False,
        description="If True, fail startup when ENVIRONMENT is development/production and Secret Manager cannot be read.",
    )

    # ------------------------------------------------------------------
    # Runtime / observability
    # ------------------------------------------------------------------
    ENVIRONMENT: str = Field(
        default="development",
        description=(
            "Deployment environment. 'development' and 'production' fetch secrets from "
            "Google Secret Manager; any other value (e.g. 'local', 'staging', 'test') "
            "uses config/.env and environment variables only."
        ),
    )
    LOG_LEVEL: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = Field(
        default="INFO",
        description="Minimum log level to emit.",
    )
    SQL_ECHO: bool = Field(
        default=False,
        description="Enable raw SQLAlchemy SQL statement logging (noisy; keep False in normal use).",
    )

    # ------------------------------------------------------------------
    # Webhook secrets
    # ------------------------------------------------------------------
    WEBHOOK_SECRET_ONES: str = Field(
        default="",
        description=(
            "HMAC-SHA256 shared secret used to verify inbound ONES webhook payloads. "
            "Must match the secret configured in the ONES webhook settings."
        ),
    )
    WEBHOOK_SECRET_JIRA: str = Field(
        default="",
        description=(
            "Shared secret used to verify inbound Jira webhook payloads. "
            "Must match the secret configured in the Jira webhook settings."
        ),
    )

    # ------------------------------------------------------------------
    # CORS
    # ------------------------------------------------------------------
    CORS_ORIGINS: str = Field(
        default="http://localhost:5173",
        description=(
            "Comma-separated list of allowed CORS origins. "
            "Example: http://localhost:5173,https://app.example.com"
        ),
    )

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """Prioritise GCP Secret Manager when ENVIRONMENT is development or production."""
        secret_manager_settings = _GcpSecretManagerSettingsSource(settings_cls, dotenv_settings)
        return (
            init_settings,
            secret_manager_settings,
            env_settings,
            dotenv_settings,
            file_secret_settings,
        )

    # ------------------------------------------------------------------
    # Derived helpers
    # ------------------------------------------------------------------
    @field_validator("ENVIRONMENT")
    @classmethod
    def _normalize_environment(cls, v: str) -> str:
        return (v or "local").strip().lower()

    @field_validator("DATABASE_URL")
    @classmethod
    def _validate_db_url(cls, v: str) -> str:
        """Ensure the database URL uses the async asyncpg driver."""
        if not v.startswith("postgresql+asyncpg://"):
            raise ValueError(
                "DATABASE_URL must start with 'postgresql+asyncpg://' "
                "(got: %s…)" % v[:40]
            )
        return v

    @property
    def cors_origins_list(self) -> list[str]:
        """Parse CORS_ORIGINS into a list, stripping whitespace."""
        return [origin.strip() for origin in re.split(r",\s*", self.CORS_ORIGINS) if origin.strip()]

    @property
    def is_production(self) -> bool:
        """Convenience flag: True when ENVIRONMENT == 'production'."""
        return self.ENVIRONMENT == "production"

    @property
    def is_development(self) -> bool:
        """Convenience flag: True when ENVIRONMENT == 'development'."""
        return self.ENVIRONMENT == "development"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return the singleton Settings instance.

    The result is cached via :func:`functools.lru_cache` so that the .env
    file is only parsed once per process lifetime.  In tests, call
    ``get_settings.cache_clear()`` before patching env vars.
    """
    return Settings()
