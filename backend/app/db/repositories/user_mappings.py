"""
app/db/repositories/user_mappings.py
======================================
Async repository for the ``user_mappings`` table.

Handles CRUD for :class:`~app.db.models.UserMapping` records and provides an
``auto_match_by_email`` helper that compares ONES and Jira user lists and
creates mappings wherever both sides share an email address.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import UserMapping
from app.utils.logger import get_logger

logger = get_logger(__name__)


class UserMappingRepository:
    """Data-access operations for :class:`~app.db.models.UserMapping` records."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    async def get_by_ones_uuid(
        self,
        ones_uuid: str,
        *,
        ones_connection_id: int | None = None,
    ) -> UserMapping | None:
        """Return the mapping for a given ONES user UUID, or ``None``."""
        stmt = select(UserMapping).where(UserMapping.ones_uuid == ones_uuid)
        if ones_connection_id is not None:
            stmt = stmt.where(UserMapping.ones_connection_id == ones_connection_id)
        stmt = stmt.order_by(UserMapping.id.desc())
        result = await self._session.execute(stmt)
        return result.scalars().first()

    async def get_by_jira_account_id(
        self,
        jira_account_id: str,
        *,
        jira_connection_id: int | None = None,
    ) -> UserMapping | None:
        """Return the mapping for a given Jira account ID, or ``None``."""
        stmt = select(UserMapping).where(UserMapping.jira_account_id == jira_account_id)
        if jira_connection_id is not None:
            stmt = stmt.where(UserMapping.jira_connection_id == jira_connection_id)
        stmt = stmt.order_by(UserMapping.id.desc())
        result = await self._session.execute(stmt)
        return result.scalars().first()

    async def get_by_email(self, email: str) -> UserMapping | None:
        """Return the mapping for a given email address (case-insensitive), or ``None``."""
        stmt = select(UserMapping).where(
            UserMapping.email == email.lower().strip()
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_all(
        self,
        *,
        verified_only: bool = False,
        auto_matched_only: bool = False,
        limit: int = 500,
        offset: int = 0,
    ) -> list[UserMapping]:
        """Return all user mappings with optional filters.

        Parameters
        ----------
        verified_only:
            When ``True``, only return mappings marked as verified.
        auto_matched_only:
            When ``True``, only return auto-matched records.
        limit, offset:
            Pagination controls.
        """
        stmt = select(UserMapping)
        if verified_only:
            stmt = stmt.where(UserMapping.verified.is_(True))
        if auto_matched_only:
            stmt = stmt.where(UserMapping.auto_matched.is_(True))
        stmt = stmt.order_by(UserMapping.display_name.asc()).limit(limit).offset(offset)
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------

    async def create(
        self,
        *,
        ones_uuid: str,
        jira_account_id: str,
        email: str | None = None,
        display_name: str | None = None,
        auto_matched: bool = False,
        verified: bool = False,
        ones_connection_id: int | None = None,
        jira_connection_id: int | None = None,
    ) -> UserMapping:
        """Insert a new UserMapping record.

        Returns
        -------
        UserMapping
            The newly flushed (not yet committed) record.
        """
        mapping = UserMapping(
            ones_uuid=ones_uuid,
            jira_account_id=jira_account_id,
            ones_connection_id=ones_connection_id,
            jira_connection_id=jira_connection_id,
            email=email.lower().strip() if email else None,
            display_name=display_name,
            auto_matched=auto_matched,
            verified=verified,
        )
        self._session.add(mapping)
        await self._session.flush()
        logger.info(
            "user_mapping_created",
            id=mapping.id,
            ones_uuid=ones_uuid,
            jira_account_id=jira_account_id,
            auto_matched=auto_matched,
        )
        return mapping

    async def update(
        self,
        mapping: UserMapping,
        *,
        jira_account_id: str | None = None,
        email: str | None = None,
        display_name: str | None = None,
        verified: bool | None = None,
    ) -> UserMapping:
        """Partially update a UserMapping record.

        Only fields explicitly provided (not ``None``) are changed.
        """
        if jira_account_id is not None:
            mapping.jira_account_id = jira_account_id
        if email is not None:
            mapping.email = email.lower().strip()
        if display_name is not None:
            mapping.display_name = display_name
        if verified is not None:
            mapping.verified = verified
        self._session.add(mapping)
        logger.info("user_mapping_updated", id=mapping.id)
        return mapping

    async def delete(self, mapping: UserMapping) -> None:
        """Delete a UserMapping record."""
        await self._session.delete(mapping)
        logger.info("user_mapping_deleted", id=mapping.id, ones_uuid=mapping.ones_uuid)

    # ------------------------------------------------------------------
    # Auto-match helper
    # ------------------------------------------------------------------

    async def auto_match_by_email(
        self,
        ones_users: list[dict[str, Any]],
        jira_users: list[dict[str, Any]],
    ) -> list[UserMapping]:
        """Compare ONES and Jira user lists and create email-based mappings.

        Parameters
        ----------
        ones_users:
            List of ONES user dicts.  Expected keys: ``uuid``, ``email``,
            ``name`` (all strings).
        jira_users:
            List of Jira user dicts.  Expected keys: ``accountId``,
            ``emailAddress``, ``displayName`` (all strings).

        Returns
        -------
        list[UserMapping]
            Newly created :class:`UserMapping` records (not yet committed).
            Already-existing mappings are skipped silently.
        """
        # Build lookup: normalised email → Jira user dict
        jira_by_email: dict[str, dict[str, Any]] = {
            u.get("emailAddress", "").lower().strip(): u
            for u in jira_users
            if u.get("emailAddress")
        }

        created: list[UserMapping] = []
        skipped = 0

        for ones_user in ones_users:
            ones_uuid = ones_user.get("uuid", "")
            ones_email = ones_user.get("email", "").lower().strip()
            ones_name = ones_user.get("name", "")

            if not ones_uuid or not ones_email:
                continue

            jira_user = jira_by_email.get(ones_email)
            if not jira_user:
                continue  # no email match on Jira side

            jira_account_id = jira_user.get("accountId", "")
            jira_display = jira_user.get("displayName", "")

            if not jira_account_id:
                continue

            # Skip if a mapping for either side already exists
            existing = await self.get_by_ones_uuid(ones_uuid)
            if existing:
                skipped += 1
                continue
            existing_jira = await self.get_by_jira_account_id(jira_account_id)
            if existing_jira:
                skipped += 1
                continue

            mapping = await self.create(
                ones_uuid=ones_uuid,
                jira_account_id=jira_account_id,
                email=ones_email,
                display_name=jira_display or ones_name or None,
                auto_matched=True,
                verified=False,
            )
            created.append(mapping)

        logger.info(
            "auto_match_complete",
            ones_count=len(ones_users),
            jira_count=len(jira_users),
            matched=len(created),
            skipped=skipped,
        )
        return created
