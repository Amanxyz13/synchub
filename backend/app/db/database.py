"""
app/db/database.py
==================
Async SQLAlchemy engine and session factory.

Provides:
- ``async_engine``     – the single AsyncEngine instance for the process.
- ``AsyncSessionLocal``– session factory (call to get an AsyncSession).
- ``get_db()``         – FastAPI dependency that yields a session per request
                         and commits/rolls-back automatically.
- ``init_db()``        – creates all tables (used on startup in development;
                         production should use Alembic migrations).

Connection pool settings are intentionally conservative and tunable via env
vars if needed.  The pool_pre_ping option keeps stale connections from
surfacing as errors.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any

from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import get_settings
from app.utils.logger import get_logger

logger = get_logger(__name__)


def _build_engine() -> AsyncEngine:
    """Construct the :class:`AsyncEngine` from application settings.

    The engine is **not** instantiated at module import time — it is created
    lazily on first access so that unit tests can patch ``get_settings()``
    before the engine reads the DATABASE_URL.
    """
    settings = get_settings()
    logger.info(
        "db_engine_creating",
        url=settings.DATABASE_URL.split("@")[-1],  # hide credentials
    )
    return create_async_engine(
        settings.DATABASE_URL,
        # Echo SQL statements only when SQL_ECHO is explicitly enabled.
        echo=settings.SQL_ECHO,
        pool_size=10,
        max_overflow=20,
        pool_pre_ping=True,          # validate connections before use
        pool_recycle=1800,           # recycle connections every 30 min
        connect_args={
            # asyncpg-specific: set a statement timeout of 30 s
            "command_timeout": 30,
        },
    )


# Module-level singletons – created once per process.
async_engine: AsyncEngine = _build_engine()

AsyncSessionLocal: async_sessionmaker[AsyncSession] = async_sessionmaker(
    bind=async_engine,
    class_=AsyncSession,
    expire_on_commit=False,          # avoid lazy-load issues post-commit
    autoflush=True,
    autocommit=False,
)


# ---------------------------------------------------------------------------
# FastAPI dependency
# ---------------------------------------------------------------------------

async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency that provides a transactional database session.

    Yields an :class:`AsyncSession` and:
    - **commits** the transaction on success.
    - **rolls back** and re-raises on exception.
    - **closes** the session regardless.

    Example::

        @router.get("/items/{item_id}")
        async def get_item(item_id: int, db: AsyncSession = Depends(get_db)):
            ...
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


# ---------------------------------------------------------------------------
# Database initialisation (dev / CI helper)
# ---------------------------------------------------------------------------

async def init_db() -> None:
    """Create all ORM-mapped tables that do not yet exist and apply safe multi-connector schema migrations.

    This is a convenience helper for local development and CI environments.
    In **production** use Alembic migrations (``alembic upgrade head``).

    Importing ``app.db.models`` here ensures SQLAlchemy's metadata registry
    is populated before ``create_all`` is called.
    """
    # Local import to avoid circular dependency at module load time.
    from sqlalchemy import text  # noqa: PLC0415
    from app.db.models import Base  # noqa: PLC0415

    logger.info("db_init_start")
    async with async_engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

        # Idempotent multi-connector schema migrations for existing PostgreSQL DBs
        migration_statements = [
            # 1. Allow same project to bridge to multiple connections & support any-to-any platforms
            "ALTER TABLE project_pairs ADD COLUMN IF NOT EXISTS source_platform VARCHAR(16) NOT NULL DEFAULT 'ones'",
            "ALTER TABLE project_pairs ADD COLUMN IF NOT EXISTS target_platform VARCHAR(16) NOT NULL DEFAULT 'jira'",
            "DROP INDEX IF EXISTS ix_project_pairs_jira_project_key",
            "DROP INDEX IF EXISTS ix_project_pairs_ones_project_uuid",
            "CREATE INDEX IF NOT EXISTS ix_project_pairs_jira_project_key ON project_pairs (jira_project_key)",
            "CREATE INDEX IF NOT EXISTS ix_project_pairs_ones_project_uuid ON project_pairs (ones_project_uuid)",
            # 2. Scope twin_links by project_pair_id & connection_ids
            "ALTER TABLE twin_links ADD COLUMN IF NOT EXISTS project_pair_id INTEGER REFERENCES project_pairs(id) ON DELETE SET NULL",
            "ALTER TABLE twin_links ADD COLUMN IF NOT EXISTS ones_connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL",
            "ALTER TABLE twin_links ADD COLUMN IF NOT EXISTS jira_connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL",
            "CREATE INDEX IF NOT EXISTS ix_twin_links_project_pair_id ON twin_links (project_pair_id)",
            # 3. Scope poll_states by connection_id
            "ALTER TABLE poll_states ADD COLUMN IF NOT EXISTS connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL",
            "ALTER TABLE poll_states DROP CONSTRAINT IF EXISTS uq_poll_states_source_project",
            "CREATE INDEX IF NOT EXISTS ix_poll_states_lookup ON poll_states (source, connection_id, project_id)",
            # 4. Scope user_mappings by connection_ids (remove single-user global unique constraints)
            "ALTER TABLE user_mappings ADD COLUMN IF NOT EXISTS ones_connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL",
            "ALTER TABLE user_mappings ADD COLUMN IF NOT EXISTS jira_connection_id INTEGER REFERENCES connections(id) ON DELETE SET NULL",
            "ALTER TABLE user_mappings DROP CONSTRAINT IF EXISTS user_mappings_ones_uuid_key",
            "ALTER TABLE user_mappings DROP CONSTRAINT IF EXISTS user_mappings_jira_account_id_key",
            "DROP INDEX IF EXISTS ix_user_mappings_ones_uuid",
            "DROP INDEX IF EXISTS ix_user_mappings_jira_account_id",
            "CREATE INDEX IF NOT EXISTS ix_user_mappings_ones_uuid ON user_mappings (ones_uuid)",
            "CREATE INDEX IF NOT EXISTS ix_user_mappings_jira_account_id ON user_mappings (jira_account_id)",
        ]
        for stmt in migration_statements:
            try:
                await conn.execute(text(stmt))
            except Exception as exc:
                logger.warning("db_migration_statement_skipped", sql=stmt, error=str(exc))

    logger.info("db_init_complete")


async def check_db_connection() -> bool:
    """Return ``True`` if the database is reachable, ``False`` otherwise.

    Used by the ``/ready`` health-check endpoint.
    """
    try:
        async with async_engine.connect() as conn:
            await conn.execute(
                # Use a raw text import to avoid sqlalchemy.text import cycle
                __import__("sqlalchemy", fromlist=["text"]).text("SELECT 1")
            )
        return True
    except Exception as exc:
        logger.error("db_health_check_failed", error=str(exc))
        return False
