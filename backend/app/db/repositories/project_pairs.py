"""
app/db/repositories/project_pairs.py
======================================
Async repository for the ``project_pairs`` table.

Manages :class:`~app.db.models.ProjectPair` records which define the
ONES-project ↔ Jira-project relationships that the sync engine operates on.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import selectinload
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ProjectPair, SyncDirection
from app.utils.logger import get_logger

logger = get_logger(__name__)


class ProjectPairRepository:
    """Data-access operations for :class:`~app.db.models.ProjectPair` records."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    async def get_all(self) -> list[ProjectPair]:
        """Return every project pair, ordered by id."""
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .order_by(ProjectPair.id.asc())
        )
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def get_enabled(self) -> list[ProjectPair]:
        """Return only enabled project pairs — used by the sync engine."""
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .where(ProjectPair.enabled.is_(True))
            .order_by(ProjectPair.id.asc())
        )
        result = await self._session.execute(stmt)
        pairs = list(result.scalars().all())
        logger.debug("project_pairs_enabled_fetched", count=len(pairs))
        return pairs

    async def get_by_id(self, pair_id: int) -> ProjectPair | None:
        """Fetch a single ProjectPair by primary key, or ``None``."""
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .where(ProjectPair.id == pair_id)
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_ones_uuid(self, ones_project_uuid: str) -> ProjectPair | None:
        """Fetch a ProjectPair by its ONES project UUID, or ``None``."""
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .where(ProjectPair.ones_project_uuid == ones_project_uuid)
            .order_by(ProjectPair.id.desc())
        )
        result = await self._session.execute(stmt)
        return result.scalars().first()

    async def get_all_by_ones_uuid(
        self,
        ones_project_uuid: str,
        *,
        ones_connection_id: int | None = None,
        enabled_only: bool = True,
    ) -> list[ProjectPair]:
        """Fetch all ProjectPairs where either side is ONES with this project UUID."""
        from sqlalchemy import and_, or_
        side_a = and_(
            ProjectPair.source_platform == "ones",
            ProjectPair.ones_project_uuid == ones_project_uuid,
            *( [ProjectPair.ones_connection_id == ones_connection_id] if ones_connection_id is not None else [] ),
        )
        side_b = and_(
            ProjectPair.target_platform == "ones",
            ProjectPair.jira_project_key == ones_project_uuid,
            *( [ProjectPair.jira_connection_id == ones_connection_id] if ones_connection_id is not None else [] ),
        )
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .where(or_(side_a, side_b))
        )
        if enabled_only:
            stmt = stmt.where(ProjectPair.enabled.is_(True))
        stmt = stmt.order_by(ProjectPair.id.asc())
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def get_by_jira_key(self, jira_project_key: str) -> ProjectPair | None:
        """Fetch a ProjectPair by its Jira project key, or ``None``."""
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .where(ProjectPair.jira_project_key == jira_project_key)
            .order_by(ProjectPair.id.desc())
        )
        result = await self._session.execute(stmt)
        return result.scalars().first()

    async def get_all_by_jira_key(
        self,
        jira_project_key: str,
        *,
        jira_connection_id: int | None = None,
        enabled_only: bool = True,
    ) -> list[ProjectPair]:
        """Fetch all ProjectPairs where either side is Jira with this project key."""
        from sqlalchemy import and_, or_
        side_a = and_(
            ProjectPair.source_platform == "jira",
            ProjectPair.ones_project_uuid == jira_project_key,
            *( [ProjectPair.ones_connection_id == jira_connection_id] if jira_connection_id is not None else [] ),
        )
        side_b = and_(
            ProjectPair.target_platform == "jira",
            ProjectPair.jira_project_key == jira_project_key,
            *( [ProjectPair.jira_connection_id == jira_connection_id] if jira_connection_id is not None else [] ),
        )
        stmt = (
            select(ProjectPair)
            .options(selectinload(ProjectPair.ones_connection), selectinload(ProjectPair.jira_connection))
            .where(or_(side_a, side_b))
        )
        if enabled_only:
            stmt = stmt.where(ProjectPair.enabled.is_(True))
        stmt = stmt.order_by(ProjectPair.id.asc())
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------

    async def create(
        self,
        *,
        ones_project_uuid: str,
        ones_project_name: str,
        jira_project_key: str,
        source_platform: str = "ones",
        target_platform: str = "jira",
        ones_issue_type: str | None = None,
        jira_issue_type: str | None = None,
        ones_connection_id: int | None = None,
        jira_connection_id: int | None = None,
        direction: str = SyncDirection.BOTH.value,
        enabled: bool = True,
        sync_ticket_creation: bool = True,
    ) -> ProjectPair:
        """Insert a new ProjectPair record."""
        pair = ProjectPair(
            source_platform=source_platform,
            target_platform=target_platform,
            ones_project_uuid=ones_project_uuid,
            ones_project_name=ones_project_name,
            jira_project_key=jira_project_key,
            ones_issue_type=ones_issue_type,
            jira_issue_type=jira_issue_type,
            ones_connection_id=ones_connection_id,
            jira_connection_id=jira_connection_id,
            direction=direction,
            enabled=enabled,
            sync_ticket_creation=sync_ticket_creation,
        )
        self._session.add(pair)
        await self._session.flush()
        logger.info(
            "project_pair_created",
            id=pair.id,
            ones_project_uuid=ones_project_uuid,
            jira_project_key=jira_project_key,
            direction=direction,
        )
        return pair

    async def update(
        self,
        pair: ProjectPair | int,
        *,
        source_platform: str | None = None,
        target_platform: str | None = None,
        ones_project_name: str | None = None,
        jira_project_key: str | None = None,
        ones_issue_type: str | None = None,
        jira_issue_type: str | None = None,
        ones_connection_id: int | None = None,
        jira_connection_id: int | None = None,
        direction: str | None = None,
        enabled: bool | None = None,
        sync_ticket_creation: bool | None = None,
    ) -> ProjectPair | None:
        """Partially update a ProjectPair record.

        Only fields explicitly provided (not ``None``) are changed.
        """
        if isinstance(pair, int):
            target = await self.get_by_id(pair)
            if not target:
                return None
            pair = target

        if source_platform is not None:
            pair.source_platform = source_platform
        if target_platform is not None:
            pair.target_platform = target_platform
        if ones_project_name is not None:
            pair.ones_project_name = ones_project_name
        if jira_project_key is not None:
            pair.jira_project_key = jira_project_key
        if ones_issue_type is not None:
            pair.ones_issue_type = ones_issue_type
        if jira_issue_type is not None:
            pair.jira_issue_type = jira_issue_type
        if ones_connection_id is not None:
            pair.ones_connection_id = ones_connection_id
        if jira_connection_id is not None:
            pair.jira_connection_id = jira_connection_id
        if direction is not None:
            pair.direction = direction
        if enabled is not None:
            pair.enabled = enabled
        if sync_ticket_creation is not None:
            pair.sync_ticket_creation = sync_ticket_creation
        self._session.add(pair)
        await self._session.flush()
        logger.info("project_pair_updated", id=pair.id)
        return pair

    async def delete(self, pair: ProjectPair | int) -> bool:
        """Delete a ProjectPair and cascade-delete its FieldMappings."""
        if isinstance(pair, int):
            target = await self.get_by_id(pair)
            if not target:
                return False
            pair = target

        await self._session.delete(pair)
        await self._session.flush()
        logger.info(
            "project_pair_deleted",
            id=pair.id,
            ones_project_uuid=pair.ones_project_uuid,
        )
        return True

    async def toggle_enabled(self, pair: ProjectPair | int) -> ProjectPair | None:
        """Flip the ``enabled`` flag of a ProjectPair."""
        if isinstance(pair, int):
            target = await self.get_by_id(pair)
            if not target:
                return None
            pair = target

        pair.enabled = not pair.enabled
        self._session.add(pair)
        await self._session.flush()
        logger.info(
            "project_pair_toggled",
            id=pair.id,
            enabled=pair.enabled,
        )
        return pair
