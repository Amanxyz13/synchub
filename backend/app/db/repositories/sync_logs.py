"""
app/db/repositories/sync_logs.py
==================================
Async repository for the ``sync_logs`` table.

Provides read and write access to :class:`~app.db.models.SyncLog` records.
The repository purposely does **not** update or delete rows — sync logs are
immutable audit records.

Key capabilities:
- ``create()``        – insert a new log entry
- ``get_by_id()``     – fetch a single record
- ``get_paginated()`` – filterable, paginated list for the dashboard
- ``count_by_status()``– aggregate counts per status
- ``timeseries()``    – per-hour counts for the last N hours (sparklines)
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SyncLog, SyncStatus
from app.utils.logger import get_logger

logger = get_logger(__name__)


class SyncLogRepository:
    """Data-access operations for :class:`~app.db.models.SyncLog` records."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # Writes (insert-only — logs are immutable)
    # ------------------------------------------------------------------

    async def create(
        self,
        *,
        event_id: uuid.UUID | None = None,
        source: str,
        event_type: str,
        status: str,
        ones_id: str | None = None,
        jira_key: str | None = None,
        summary: str | None = None,
        payload: dict[str, Any] | None = None,
        fields_synced: list[str] | None = None,
        fields_skipped: list[str] | None = None,
        fields_ignored: list[str] | None = None,
        error_message: str | None = None,
        retry_count: int = 0,
        duration_ms: int | None = None,
    ) -> SyncLog:
        """Insert a new sync log record."""
        log = SyncLog(
            event_id=event_id or uuid.uuid4(),
            source=source,
            event_type=event_type,
            status=status,
            ones_id=ones_id,
            jira_key=jira_key,
            summary=summary,
            payload=payload,
            fields_synced=fields_synced,
            fields_skipped=fields_skipped,
            fields_ignored=fields_ignored,
            error_message=error_message,
            retry_count=retry_count,
            duration_ms=duration_ms,
        )
        self._session.add(log)
        await self._session.flush()
        logger.info(
            "sync_log_created",
            log_id=log.id,
            event_id=str(log.event_id),
            status=status,
            source=source,
            ones_id=ones_id,
            jira_key=jira_key,
            summary=summary,
        )
        return log

    async def update(
        self,
        log_id: int,
        *,
        status: str | None = None,
        ones_id: str | None = None,
        jira_key: str | None = None,
        summary: str | None = None,
        payload: dict[str, Any] | None = None,
        fields_synced: list[str] | None = None,
        fields_skipped: list[str] | None = None,
        fields_ignored: list[str] | None = None,
        error_message: str | None = None,
        retry_count: int | None = None,
        duration_ms: int | None = None,
    ) -> SyncLog | None:
        """Update an existing sync log record (e.g. after async completion or retry)."""
        log = await self.get_by_id(log_id)
        if not log:
            return None
        if status is not None:
            log.status = status
        if ones_id is not None:
            log.ones_id = ones_id
        if jira_key is not None:
            log.jira_key = jira_key
        if summary is not None:
            log.summary = summary
        if payload is not None:
            log.payload = payload
        if fields_synced is not None:
            log.fields_synced = fields_synced
        if fields_skipped is not None:
            log.fields_skipped = fields_skipped
        if fields_ignored is not None:
            log.fields_ignored = fields_ignored
        if error_message is not None:
            log.error_message = error_message
        elif status == "success":
            log.error_message = None
        if retry_count is not None:
            log.retry_count = retry_count
        if duration_ms is not None:
            log.duration_ms = duration_ms
        await self._session.flush()
        logger.info("sync_log_updated", log_id=log.id, status=log.status)
        return log

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    async def get_by_id(self, log_id: int) -> SyncLog | None:
        """Fetch a single SyncLog by primary key, or ``None``."""
        stmt = select(SyncLog).where(SyncLog.id == log_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_event_id(self, event_id: uuid.UUID) -> SyncLog | None:
        """Fetch a single SyncLog by its unique event_id, or ``None``."""
        stmt = select(SyncLog).where(SyncLog.event_id == event_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_paginated(
        self,
        page: int = 1,
        per_page: int = 50,
        *,
        filters: dict[str, Any] | None = None,
    ) -> tuple[list[SyncLog], int]:
        """Return a page of sync logs and the total matching count.

        Parameters
        ----------
        page:
            1-based page number.
        per_page:
            Rows per page (max 200 enforced internally).
        filters:
            Optional dict of filter criteria.  Supported keys:

            - ``status`` (str)       – filter by :class:`SyncStatus` value
            - ``source`` (str)       – filter by ``"ones"`` / ``"jira"`` / ``"poll"``
            - ``ones_id`` (str)      – exact match
            - ``jira_key`` (str)     – exact match
            - ``event_type`` (str)   – exact match
            - ``from_dt`` (datetime) – ``created_at >= from_dt``
            - ``to_dt`` (datetime)   – ``created_at <= to_dt``

        Returns
        -------
        tuple[list[SyncLog], int]
            ``(rows, total_count)``
        """
        per_page = min(per_page, 200)
        filters = filters or {}

        base_stmt = select(SyncLog)

        # Apply filters
        base_stmt = self._apply_filters(base_stmt, filters)

        # Count total before pagination
        count_stmt = select(func.count()).select_from(base_stmt.subquery())
        total: int = (await self._session.execute(count_stmt)).scalar_one()

        # Paginated rows
        offset = (page - 1) * per_page
        rows_stmt = (
            base_stmt
            .order_by(SyncLog.created_at.desc())
            .limit(per_page)
            .offset(offset)
        )
        result = await self._session.execute(rows_stmt)
        rows = list(result.scalars().all())

        logger.debug(
            "sync_logs_paginated",
            page=page,
            per_page=per_page,
            total=total,
            returned=len(rows),
        )
        return rows, total

    async def count_by_status(self, filters: dict[str, Any] | None = None) -> dict[str, int]:
        """Return a mapping of status → count for all records, optionally filtered.

        Example return value::

            {
                "success": 1402,
                "failed": 18,
                "skipped": 45,
                "dlq": 3,
                "all": 1468
            }
        """
        stmt = select(SyncLog.status, func.count(SyncLog.id))
        if filters:
            stmt = self._apply_filters(stmt, filters)
        stmt = stmt.group_by(SyncLog.status)
        result = await self._session.execute(stmt)
        counts = {row[0]: row[1] for row in result.all()}
        # Ensure all statuses are present even if count is 0
        for status in SyncStatus:
            counts.setdefault(status.value, 0)
        total_stmt = select(func.count(SyncLog.id))
        if filters:
            total_stmt = self._apply_filters(total_stmt, filters)
        total = (await self._session.execute(total_stmt)).scalar() or 0
        counts["all"] = total
        return counts

    async def timeseries(self, hours: int = 24) -> list[dict[str, Any]]:
        """Return per-hour event counts for the last ``hours`` hours.

        Produces data suitable for a sparkline chart in the dashboard UI.

        Parameters
        ----------
        hours:
            How many hours of history to include.  Capped at 168 (7 days).

        Returns
        -------
        list[dict]
            Each element has the shape::

                {
                    "hour": "2024-01-15T14:00:00+00:00",
                    "success": 42,
                    "failed": 1,
                    "skipped": 5,
                    "dlq": 0,
                }
        """
        hours = min(hours, 168)
        since = datetime.now(timezone.utc) - timedelta(hours=hours)

        # Truncate created_at to the hour bucket
        hour_bucket = func.date_trunc("hour", SyncLog.created_at).label("hour")

        stmt = (
            select(
                hour_bucket,
                func.sum(
                    case((SyncLog.status == SyncStatus.SUCCESS.value, 1), else_=0)
                ).label("success"),
                func.sum(
                    case((SyncLog.status == SyncStatus.FAILED.value, 1), else_=0)
                ).label("failed"),
                func.sum(
                    case((SyncLog.status == SyncStatus.SKIPPED.value, 1), else_=0)
                ).label("skipped"),
                func.sum(
                    case((SyncLog.status == SyncStatus.DLQ.value, 1), else_=0)
                ).label("dlq"),
            )
            .where(SyncLog.created_at >= since)
            .group_by(hour_bucket)
            .order_by(hour_bucket.asc())
        )
        result = await self._session.execute(stmt)
        rows = result.all()

        return [
            {
                "hour": row.hour.isoformat(),
                "success": int(row.success or 0),
                "failed": int(row.failed or 0),
                "skipped": int(row.skipped or 0),
                "dlq": int(row.dlq or 0),
            }
            for row in rows
        ]

    # ------------------------------------------------------------------
    # Private helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _apply_filters(stmt: Any, filters: dict[str, Any]) -> Any:
        """Attach WHERE clauses derived from the *filters* dict to *stmt*."""
        if filters.get("empty"):
            from sqlalchemy import false
            return stmt.where(false())
        if status := filters.get("status"):
            if status != "all":
                stmt = stmt.where(SyncLog.status == status)
        if source := filters.get("source"):
            if source != "all":
                stmt = stmt.where(SyncLog.source == source)
        if ones_id := filters.get("ones_id"):
            stmt = stmt.where(SyncLog.ones_id == ones_id)
        if jira_key := filters.get("jira_key"):
            stmt = stmt.where(SyncLog.jira_key == jira_key)
        if event_type := filters.get("event_type"):
            stmt = stmt.where(SyncLog.event_type == event_type)
        if search := filters.get("search"):
            from sqlalchemy import or_
            term = f"%{search.strip()}%"
            stmt = stmt.where(
                or_(
                    SyncLog.jira_key.ilike(term),
                    SyncLog.ones_id.ilike(term),
                    SyncLog.summary.ilike(term),
                    SyncLog.error_message.ilike(term),
                )
            )
        if from_dt := filters.get("from_dt"):
            stmt = stmt.where(SyncLog.created_at >= from_dt)
        if to_dt := filters.get("to_dt"):
            stmt = stmt.where(SyncLog.created_at <= to_dt)
        if pair := filters.get("project_pair"):
            from sqlalchemy import or_, select
            from app.db.models import TwinLink
            jira_prefix = f"{pair.jira_project_key}-%"
            ones_uuid = pair.ones_project_uuid
            twin_subq = select(TwinLink.ones_id).where(
                or_(
                    TwinLink.ones_project_uuid == ones_uuid,
                    TwinLink.jira_project_key == pair.jira_project_key,
                )
            )
            stmt = stmt.where(
                or_(
                    SyncLog.jira_key.like(jira_prefix),
                    SyncLog.ones_id.in_(twin_subq),
                    SyncLog.payload["project_uuid"].astext == ones_uuid,
                    SyncLog.payload["project"]["uuid"].astext == ones_uuid,
                    SyncLog.payload["issue"]["project_uuid"].astext == ones_uuid,
                    SyncLog.payload["jira_key"].astext.like(jira_prefix),
                )
            )
        return stmt
