"""
app/db/repositories/twin_links.py
==================================
Async repository for the ``twin_links`` table.

Provides the data-access layer for creating and querying :class:`TwinLink`
records that associate ONES work items with their Jira issue counterparts.

All methods accept an ``AsyncSession`` injected by the FastAPI dependency
(``get_db``) and are **not** responsible for committing — the caller commits.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import TwinLink
from app.utils.logger import get_logger

logger = get_logger(__name__)


class TwinLinkRepository:
    """Data-access operations for :class:`~app.db.models.TwinLink` records."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # Queries
    # ------------------------------------------------------------------

    async def get_by_ones_id(
        self,
        ones_id: str,
        *,
        project_pair_id: int | None = None,
    ) -> TwinLink | None:
        """Return the TwinLink for a given ONES work-item ID (scoped to project_pair_id if given)."""
        if project_pair_id is not None:
            scoped_stmt = (
                select(TwinLink)
                .where(TwinLink.ones_id == ones_id, TwinLink.project_pair_id == project_pair_id)
                .order_by(TwinLink.id.desc())
            )
            twin = (await self._session.execute(scoped_stmt)).scalars().first()
            if twin is not None:
                logger.debug("twin_link_lookup_ones", ones_id=ones_id, project_pair_id=project_pair_id, found=True)
                return twin
            # Fallback to legacy rows without project_pair_id set
            legacy_stmt = (
                select(TwinLink)
                .where(TwinLink.ones_id == ones_id, TwinLink.project_pair_id.is_(None))
                .order_by(TwinLink.id.desc())
            )
            twin = (await self._session.execute(legacy_stmt)).scalars().first()
            logger.debug("twin_link_lookup_ones", ones_id=ones_id, project_pair_id=project_pair_id, found=twin is not None)
            return twin

        stmt = select(TwinLink).where(TwinLink.ones_id == ones_id).order_by(TwinLink.id.desc())
        result = await self._session.execute(stmt)
        twin = result.scalars().first()
        logger.debug("twin_link_lookup_ones", ones_id=ones_id, found=twin is not None)
        return twin

    async def get_by_jira_key(
        self,
        jira_key: str,
        *,
        project_pair_id: int | None = None,
    ) -> TwinLink | None:
        """Return the TwinLink for a given Jira issue key (scoped to project_pair_id if given)."""
        if project_pair_id is not None:
            scoped_stmt = (
                select(TwinLink)
                .where(TwinLink.jira_key == jira_key, TwinLink.project_pair_id == project_pair_id)
                .order_by(TwinLink.id.desc())
            )
            twin = (await self._session.execute(scoped_stmt)).scalars().first()
            if twin is not None:
                logger.debug("twin_link_lookup_jira", jira_key=jira_key, project_pair_id=project_pair_id, found=True)
                return twin
            legacy_stmt = (
                select(TwinLink)
                .where(TwinLink.jira_key == jira_key, TwinLink.project_pair_id.is_(None))
                .order_by(TwinLink.id.desc())
            )
            twin = (await self._session.execute(legacy_stmt)).scalars().first()
            logger.debug("twin_link_lookup_jira", jira_key=jira_key, project_pair_id=project_pair_id, found=twin is not None)
            return twin

        stmt = select(TwinLink).where(TwinLink.jira_key == jira_key).order_by(TwinLink.id.desc())
        result = await self._session.execute(stmt)
        twin = result.scalars().first()
        logger.debug("twin_link_lookup_jira", jira_key=jira_key, found=twin is not None)
        return twin

    async def get_by_project(
        self,
        ones_project_uuid: str,
        *,
        limit: int = 500,
        offset: int = 0,
    ) -> list[TwinLink]:
        """Return all TwinLinks belonging to a ONES project, paginated."""
        stmt = (
            select(TwinLink)
            .where(TwinLink.ones_project_uuid == ones_project_uuid)
            .order_by(TwinLink.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    # ------------------------------------------------------------------
    # Mutations
    # ------------------------------------------------------------------

    async def create(
        self,
        *,
        ones_id: str,
        ones_type: str,
        ones_project_uuid: str,
        jira_key: str,
        jira_project_key: str,
        direction: str,
        field_hash: dict[str, Any] | None = None,
        project_pair_id: int | None = None,
        ones_connection_id: int | None = None,
        jira_connection_id: int | None = None,
    ) -> TwinLink:
        """Insert a new TwinLink record."""
        twin = TwinLink(
            project_pair_id=project_pair_id,
            ones_connection_id=ones_connection_id,
            jira_connection_id=jira_connection_id,
            ones_id=ones_id,
            ones_type=ones_type,
            ones_project_uuid=ones_project_uuid,
            jira_key=jira_key,
            jira_project_key=jira_project_key,
            direction=direction,
            field_hash=field_hash,
        )
        self._session.add(twin)
        await self._session.flush()  # populate id without committing
        logger.info(
            "twin_link_created",
            id=twin.id,
            ones_id=ones_id,
            jira_key=jira_key,
        )
        return twin

    async def update_field_hash(
        self,
        twin: TwinLink | int,
        field_data: dict[str, Any],
    ) -> TwinLink:
        if isinstance(twin, int):
            stmt = select(TwinLink).where(TwinLink.id == twin)
            res = await self._session.execute(stmt)
            t = res.scalar_one_or_none()
            if not t:
                raise ValueError(f"TwinLink with id {twin} not found")
            twin = t
        twin.field_hash = field_data
        twin.last_synced_at = datetime.now(timezone.utc)
        self._session.add(twin)
        logger.debug("twin_link_field_hash_updated", twin_id=twin.id)
        return twin

    async def update_last_synced(
        self,
        twin: TwinLink,
        *,
        at: datetime | None = None,
    ) -> TwinLink:
        """Set ``last_synced_at`` to *at* (defaults to UTC now).

        Parameters
        ----------
        twin:
            The :class:`TwinLink` instance to update.
        at:
            Timestamp to record.  Defaults to ``datetime.now(timezone.utc)``.

        Returns
        -------
        TwinLink
            The same object after mutation (not yet committed).
        """
        twin.last_synced_at = at or datetime.now(timezone.utc)
        self._session.add(twin)
        logger.debug("twin_link_last_synced_updated", twin_id=twin.id)
        return twin

    async def delete(self, twin: TwinLink) -> None:
        """Delete a TwinLink and its cascaded children (comments, attachments)."""
        await self._session.delete(twin)
        logger.info("twin_link_deleted", twin_id=twin.id, ones_id=twin.ones_id)

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @staticmethod
    def compute_field_hash(field_data: dict[str, Any]) -> str:
        """Compute a stable SHA-256 hex digest of a field-data dict.

        Useful for quickly detecting whether any field has changed without
        storing the full snapshot in memory.
        """
        canonical = json.dumps(field_data, sort_keys=True, ensure_ascii=False)
        return hashlib.sha256(canonical.encode()).hexdigest()
