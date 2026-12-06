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

import re
from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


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
        description="GCP project ID that hosts the Pub/Sub topic.",
    )
    PUBSUB_TOPIC_ID: str = Field(
        description="Pub/Sub topic ID for inbound sync events.",
    )
    PUBSUB_SUBSCRIPTION_ID: str = Field(
        description="Pub/Sub subscription ID consumed by the sync worker.",
    )

    # ------------------------------------------------------------------
    # Google Cloud Storage
    # ------------------------------------------------------------------
    GCS_BUCKET_NAME: str = Field(
        description="GCS bucket that stores the mapping YAML and attachments.",
    )
    MAPPING_YAML_PATH: str = Field(
        default="config/mapping.yaml",
        description="Path inside GCS_BUCKET_NAME (or local filesystem) to the mapping YAML.",
    )

    # ------------------------------------------------------------------
    # Runtime / observability
    # ------------------------------------------------------------------
    ENVIRONMENT: Literal["development", "staging", "production"] = Field(
        default="development",
        description="Deployment environment. Controls logging format and debug behaviour.",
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
        description=(
            "HMAC-SHA256 shared secret used to verify inbound ONES webhook payloads. "
            "Must match the secret configured in the ONES webhook settings."
        ),
    )
    WEBHOOK_SECRET_JIRA: str = Field(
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

    # ------------------------------------------------------------------
    # Derived helpers
    # ------------------------------------------------------------------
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
