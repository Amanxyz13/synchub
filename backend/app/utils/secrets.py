"""
backend/app/utils/secrets.py
----------------------------
Google Cloud Secret Manager loader for SyncHub Settings.

Activated automatically when ENVIRONMENT is "development" or "production".
Any other ENVIRONMENT value (e.g. "local", "staging", "test") bypasses Secret
Manager so configuration comes strictly from environment variables / config/.env.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

# Settings fields eligible to be fetched from Google Cloud Secret Manager.
SECRET_MANAGED_FIELDS: tuple[str, ...] = (
    "DATABASE_URL",
    "WEBHOOK_SECRET_ONES",
    "WEBHOOK_SECRET_JIRA",
    "ONES_BASE_URL",
    "ONES_AUTH_TOKEN",
    "ONES_USER_ID",
    "ONES_TEAM_UUID",
    "JIRA_BASE_URL",
    "JIRA_EMAIL",
    "JIRA_API_TOKEN",
)


@dataclass
class SecretManagerStatus:
    """Non-sensitive diagnostics exposed via /api/config and startup logs."""

    enabled: bool = False
    environment: str = "development"
    project_id: str = ""
    loaded_keys: list[str] = field(default_factory=list)
    source: str = "env_file"
    message: str = ""


_STATUS = SecretManagerStatus()


def get_secret_manager_status() -> SecretManagerStatus:
    """Return the latest non-sensitive Secret Manager load summary."""
    return _STATUS


def should_use_secret_manager(environment: str) -> bool:
    """Return True when secrets should be sourced from GCP Secret Manager."""
    return str(environment or "").strip().lower() in ("development", "production")


def load_secrets_from_gcp(
    *,
    environment: str,
    project_id: str,
    prefix: str = "synchub-",
    strict: bool = False,
) -> dict[str, str]:
    """Fetch SyncHub secrets from Google Cloud Secret Manager.

    Lists secrets once in ``projects/{project_id}`` and fetches ``latest`` for
    every matching field name or explicit ``{FIELD}_SECRET`` override.
    """
    global _STATUS

    norm_env = str(environment or "").strip().lower()
    if not should_use_secret_manager(norm_env):
        _STATUS = SecretManagerStatus(
            enabled=False,
            environment=norm_env or "local",
            project_id="",
            loaded_keys=[],
            source="env_file",
            message=f"ENVIRONMENT={norm_env!r}: using .env / environment variables.",
        )
        return {}

    clean_project = str(project_id or "").strip()
    if not clean_project or clean_project == "local-dev":
        msg = (
            f"ENVIRONMENT={norm_env!r} enables GCP Secret Manager, but GCP_PROJECT_ID "
            "is not set — falling back to .env / environment variables."
        )
        if strict:
            raise RuntimeError(msg)
        logger.warning(msg)
        _STATUS = SecretManagerStatus(
            enabled=True,
            environment=norm_env,
            project_id="",
            loaded_keys=[],
            source="env_fallback",
            message=msg,
        )
        return {}

    try:
        from google.cloud import secretmanager  # noqa: PLC0415

        client = secretmanager.SecretManagerServiceClient()
        parent = f"projects/{clean_project}"

        existing_secrets: dict[str, str] = {}
        for secret in client.list_secrets(request={"parent": parent}):
            # secret.name is "projects/{num}/secrets/{short_name}"
            short_name = secret.name.rsplit("/", 1)[-1]
            existing_secrets[short_name] = secret.name
    except Exception as exc:
        msg = (
            f"GCP Secret Manager unavailable for project {clean_project!r} "
            f"({type(exc).__name__}: {exc})"
        )
        if strict:
            raise RuntimeError(msg) from exc
        logger.warning("%s — falling back to .env / environment variables.", msg)
        _STATUS = SecretManagerStatus(
            enabled=True,
            environment=norm_env,
            project_id=clean_project,
            loaded_keys=[],
            source="env_fallback",
            message=msg,
        )
        return {}

    loaded: dict[str, str] = {}
    clean_prefix = str(prefix or "")

    for field_name in SECRET_MANAGED_FIELDS:
        explicit = os.getenv(f"{field_name}_SECRET", "").strip()
        version_name: str | None = None

        if explicit:
            if "/secrets/" in explicit:
                version_name = explicit if "/versions/" in explicit else f"{explicit}/versions/latest"
            else:
                version_name = f"projects/{clean_project}/secrets/{explicit}/versions/latest"
        else:
            kebab = field_name.lower().replace("_", "-")
            candidates = [
                f"{clean_prefix}{kebab}" if clean_prefix else "",
                field_name,
                kebab,
            ]
            for cand in candidates:
                if cand and cand in existing_secrets:
                    version_name = f"{existing_secrets[cand]}/versions/latest"
                    break

        if not version_name:
            continue

        try:
            resp = client.access_secret_version(request={"name": version_name})
            val = resp.payload.data.decode("utf-8").strip()
            if val:
                loaded[field_name] = val
        except Exception as exc:
            msg = f"Failed to read secret {version_name!r} for {field_name}: {exc}"
            if strict:
                raise RuntimeError(msg) from exc
            logger.warning(msg)

    _STATUS = SecretManagerStatus(
        enabled=True,
        environment=norm_env,
        project_id=clean_project,
        loaded_keys=sorted(loaded.keys()),
        source="gcp_secret_manager" if loaded else "env_fallback",
        message=(
            f"Loaded {len(loaded)} secret(s) from GCP Secret Manager ({clean_project})."
            if loaded
            else f"No matching secrets found in GCP project {clean_project!r}; using .env defaults."
        ),
    )
    if loaded:
        logger.info("GCP Secret Manager loaded keys: %s", ", ".join(sorted(loaded.keys())))
    return loaded
