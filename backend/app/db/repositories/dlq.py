"""
app/db/repositories/dlq.py
============================
Async repository for the ``dead_letter_queue`` table.

Manages :class:`~app.db.models.DeadLetterQueue` entries — events that failed
all retry attempts and need operator attention.

The ``retry`` method re-publishes the original payload to the Pub/Sub topic so
the sync engine can try again, and increments ``retry_count`` for tracking.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import DeadLetterQueue
from app.utils.logger import get_logger

logger = get_logger(__name__)


class DLQRepository:
    """Data-access operations for :class:`~app.db.models.DeadLetterQueue` records."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # Reads
    # ------------------------------------------------------------------

    async def get_all(self, resolved: bool | None = None) -> list[DeadLetterQueue]:
        """Return all DLQ entries, optionally filtered by resolved status."""
        stmt = select(DeadLetterQueue)
        if resolved is not None:
            stmt = stmt.where(DeadLetterQueue.resolved.is_(resolved))
        stmt = stmt.order_by(DeadLetterQueue.created_at.desc())
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def get_unresolved(
        self,
        *,
        limit: int = 100,
        offset: int = 0,
    ) -> list[DeadLetterQueue]:
        """Return unresolved DLQ entries, oldest first.

        Parameters
        ----------
        limit, offset:
            Pagination controls (max 500 enforced).
        """
        limit = min(limit, 500)
        stmt = (
            select(DeadLetterQueue)
            .where(DeadLetterQueue.resolved.is_(False))
            .order_by(DeadLetterQueue.created_at.asc())
            .limit(limit)
            .offset(offset)
        )
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def get_all_paginated(
        self,
        page: int = 1,
        per_page: int = 50,
        *,
        resolved: bool | None = None,
    ) -> tuple[list[DeadLetterQueue], int]:
        """Return a paginated list of DLQ entries and total count.

        Parameters
        ----------
        page:
            1-based page number.
        per_page:
            Rows per page (max 200 enforced).
        resolved:
            When ``True``/``False``, filter by resolved status.
            When ``None``, return all entries.

        Returns
        -------
        tuple[list[DeadLetterQueue], int]
            ``(rows, total_count)``
        """
        from sqlalchemy import func  # local import to avoid circular

        per_page = min(per_page, 200)
        base_stmt = select(DeadLetterQueue)
        if resolved is not None:
            base_stmt = base_stmt.where(DeadLetterQueue.resolved.is_(resolved))

        # Total count
        count_stmt = select(func.count()).select_from(base_stmt.subquery())
        total: int = (await self._session.execute(count_stmt)).scalar_one()

        # Paginated rows
        offset = (page - 1) * per_page
        rows_stmt = (
            base_stmt
            .order_by(DeadLetterQueue.created_at.desc())
            .limit(per_page)
            .offset(offset)
        )
        result = await self._session.execute(rows_stmt)
        rows = list(result.scalars().all())
        return rows, total

    async def get_by_id(self, dlq_id: int) -> DeadLetterQueue | None:
        """Fetch a single DLQ entry by primary key, or ``None``."""
        stmt = select(DeadLetterQueue).where(DeadLetterQueue.id == dlq_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_event_id(self, event_id: uuid.UUID) -> DeadLetterQueue | None:
        """Fetch a DLQ entry by event UUID, or ``None``."""
        stmt = select(DeadLetterQueue).where(DeadLetterQueue.event_id == event_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    # ------------------------------------------------------------------
    # Writes
    # ------------------------------------------------------------------

    async def create(
        self,
        *,
        event_id: uuid.UUID | None = None,
        payload: dict[str, Any],
        failure_reason: str | None = None,
        error_message: str | None = None,
        retry_count: int = 0,
    ) -> DeadLetterQueue:
        """Insert a new DLQ entry.

        Parameters
        ----------
        event_id:
            UUID of the originating sync event.  Auto-generated if absent.
        payload:
            The full raw event payload that failed processing.
        failure_reason:
            Short category string (e.g. ``"mapping_not_found"``).
        error_message:
            Full exception traceback or error description.
        retry_count:
            How many retries were attempted before DLQ.

        Returns
        -------
        DeadLetterQueue
            The newly flushed record.
        """
        entry = DeadLetterQueue(
            event_id=event_id or uuid.uuid4(),
            payload=payload,
            failure_reason=failure_reason,
            error_message=error_message,
            retry_count=retry_count,
            resolved=False,
        )
        self._session.add(entry)
        await self._session.flush()
        logger.warning(
            "dlq_entry_created",
            dlq_id=entry.id,
            event_id=str(entry.event_id),
            failure_reason=failure_reason,
            retry_count=retry_count,
        )
        return entry

    async def retry(self, dlq_id: int) -> DeadLetterQueue:
        """Re-publish the DLQ entry's payload to Pub/Sub and increment retry_count.

        This method is intentionally kept thin — it delegates the actual
        Pub/Sub publishing to the Pub/Sub client and only handles the DB-side
        bookkeeping.  The caller (API router) is responsible for injecting the
        Pub/Sub publisher.

        Parameters
        ----------
        dlq_id:
            Primary key of the :class:`DeadLetterQueue` entry to retry.

        Returns
        -------
        DeadLetterQueue
            The updated record (not yet committed).

        Raises
        ------
        ValueError
            If the entry does not exist or is already resolved.
        """
        entry = await self.get_by_id(dlq_id)
        if entry is None:
            raise ValueError(f"DLQ entry {dlq_id} not found")
        if entry.resolved:
            raise ValueError(f"DLQ entry {dlq_id} is already resolved")

        # Publish payload back to Pub/Sub
        await self._publish_to_pubsub(entry.payload)

        entry.retry_count += 1
        self._session.add(entry)
        logger.info(
            "dlq_entry_retried",
            dlq_id=entry.id,
            event_id=str(entry.event_id),
            retry_count=entry.retry_count,
        )
        return entry

    async def resolve(self, dlq_id: int, *, resolved_by: str) -> DeadLetterQueue:
        """Mark a DLQ entry as resolved.

        Parameters
        ----------
        dlq_id:
            Primary key of the entry to resolve.
        resolved_by:
            Identity of the operator resolving the entry (email or username).

        Returns
        -------
        DeadLetterQueue
            The updated record (not yet committed).

        Raises
        ------
        ValueError
            If the entry does not exist or is already resolved.
        """
        entry = await self.get_by_id(dlq_id)
        if entry is None:
            raise ValueError(f"DLQ entry {dlq_id} not found")
        if entry.resolved:
            raise ValueError(f"DLQ entry {dlq_id} is already resolved")

        entry.resolved = True
        entry.resolved_by = resolved_by
        entry.resolved_at = datetime.now(timezone.utc)
        self._session.add(entry)
        logger.info(
            "dlq_entry_resolved",
            dlq_id=entry.id,
            event_id=str(entry.event_id),
            resolved_by=resolved_by,
        )
        return entry

    # ------------------------------------------------------------------
    # Private helpers
    # ------------------------------------------------------------------

    async def _publish_to_pubsub(self, payload: dict[str, Any]) -> None:
        """Publish *payload* to the configured Pub/Sub topic.

        Uses the google-cloud-pubsub library's async publisher.  Settings
        are read from the application config at call time.

        Note: The Pub/Sub client is created inline here to keep the
        repository self-contained.  For high-throughput paths a shared
        client should be injected instead.
        """
        try:
            from google.cloud import pubsub_v1  # type: ignore[import-untyped]  # noqa: PLC0415

            from app.config import get_settings  # noqa: PLC0415

            settings = get_settings()
            publisher = pubsub_v1.PublisherClient()
            topic_path = publisher.topic_path(
                settings.PUBSUB_PROJECT_ID, settings.PUBSUB_TOPIC_ID
            )
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            future = publisher.publish(topic_path, data)
            message_id = future.result(timeout=10)
            logger.info(
                "dlq_pubsub_republished",
                message_id=message_id,
                topic=topic_path,
            )
        except Exception as exc:
            logger.error(
                "dlq_pubsub_publish_failed",
                error=str(exc),
                payload_keys=list(payload.keys()),
            )
            raise
