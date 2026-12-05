"""
backend/app/api/logs.py
------------------------
Sync log & Ticket Monitor API for monitoring ticket creation/update requests.
Supports filtering by status (success/pending/failed), retrying requests, and summary counts.
"""

from __future__ import annotations

import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.database import get_db
from app.db.models import SyncLog
from app.db.repositories.sync_logs import SyncLogRepository
from app.sync.engine import process_jira_event, process_ones_event
from app.utils.logger import get_logger

router = APIRouter(tags=["logs"])
logger = get_logger(__name__)


def _serialize_log(log: SyncLog) -> dict[str, Any]:
    return {
        "id": log.id,
        "event_id": str(log.event_id),
        "source": log.source,
        "ones_id": log.ones_id,
        "jira_key": log.jira_key,
        "summary": log.summary,
        "event_type": log.event_type,
        "fields_synced": log.fields_synced or [],
        "fields_skipped": log.fields_skipped or [],
        "fields_ignored": log.fields_ignored or [],
        "status": log.status,
        "error_message": log.error_message,
        "retry_count": log.retry_count,
        "duration_ms": log.duration_ms,
        "payload": log.payload,
        "created_at": log.created_at.isoformat() if log.created_at else None,
        "updated_at": log.updated_at.isoformat() if hasattr(log, "updated_at") and log.updated_at else (log.created_at.isoformat() if log.created_at else None),
    }


# ── GET /api/logs & /api/sync-logs ──────────────────────────────────────────

@router.get("/api/logs")
@router.get("/api/sync-logs")
async def get_logs(
    page: int = Query(1, ge=1),
    per_page: int = Query(20, ge=1, le=100),
    source: str | None = Query(None),
    status: str | None = Query(None),
    search: str | None = Query(None),
    project_pair_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Get paginated sync logs with status, source, search, and project pair filters."""
    from app.db.models import ProjectPair

    repo = SyncLogRepository(db)
    filters: dict[str, Any] = {}
    if source and source != "all":
        filters["source"] = source
    if status and status != "all":
        filters["status"] = status
    if search:
        filters["search"] = search
    if project_pair_id:
        pair = await db.get(ProjectPair, project_pair_id)
        if pair:
            filters["project_pair"] = pair
        else:
            filters["empty"] = True

    logs, total = await repo.get_paginated(page=page, per_page=per_page, filters=filters)

    # Fetch project pairs for enriching log cards with active integration labels
    pairs_list = (await db.scalars(select(ProjectPair))).all()

    serialized = []
    for log in logs:
        item = _serialize_log(log)
        matched_pair = None
        for p in pairs_list:
            if log.jira_key and log.jira_key.startswith(f"{p.jira_project_key}-"):
                matched_pair = p
                break
            if log.payload and (
                log.payload.get("project_uuid") == p.ones_project_uuid
                or (isinstance(log.payload.get("project"), dict) and log.payload["project"].get("uuid") == p.ones_project_uuid)
            ):
                matched_pair = p
                break
        if matched_pair:
            item["project_pair"] = {
                "id": matched_pair.id,
                "ones_project_name": matched_pair.ones_project_name,
                "jira_project_key": matched_pair.jira_project_key,
            }
        serialized.append(item)

    return {
        "data": serialized,
        "meta": {
            "page": page,
            "per_page": per_page,
            "total": total,
            "pages": (total + per_page - 1) // per_page,
        },
    }


# ── Summary / Counts ─────────────────────────────────────────────────────────

@router.get("/api/logs/summary")
@router.get("/api/sync-logs/summary")
async def get_logs_summary(
    project_pair_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Get aggregate counts for ticket monitoring (all, success, pending, failed), optionally filtered by integration."""
    from app.db.models import ProjectPair

    repo = SyncLogRepository(db)
    filters: dict[str, Any] = {}
    if project_pair_id:
        pair = await db.get(ProjectPair, project_pair_id)
        if pair:
            filters["project_pair"] = pair
        else:
            filters["empty"] = True

    counts = await repo.count_by_status(filters=filters)
    return {
        "data": {
            "all": counts.get("all", 0),
            "success": counts.get("success", 0),
            "pending": counts.get("pending", 0),
            "failed": counts.get("failed", 0),
            "skipped": counts.get("skipped", 0),
        }
    }


# ── GET Single Log ───────────────────────────────────────────────────────────

@router.get("/api/logs/{log_id}")
@router.get("/api/sync-logs/{log_id}")
async def get_log(log_id: int, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Get a single sync log entry by ID."""
    repo = SyncLogRepository(db)
    log = await repo.get_by_id(log_id)
    if not log:
        raise HTTPException(status_code=404, detail="Log entry not found")
    return {"data": _serialize_log(log)}


# ── Retry Single Log ─────────────────────────────────────────────────────────

@router.post("/api/logs/{log_id}/retry")
@router.post("/api/sync-logs/{log_id}/retry")
async def retry_log(log_id: int, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """
    Retry a failed or pending ticket sync event.
    Re-executes the sync engine, updates the log status, and increments retry_count.
    """
    repo = SyncLogRepository(db)
    log = await repo.get_by_id(log_id)
    if not log:
        raise HTTPException(status_code=404, detail="Log entry not found")

    # Mark as pending and increment retry count
    await repo.update(log_id, status="pending", retry_count=log.retry_count + 1)
    await db.commit()

    # Reconstruct event payload
    event = log.payload or {
        "source": log.source,
        "event_type": log.event_type or "updated",
        "ones_id": log.ones_id,
        "jira_key": log.jira_key,
        "received_at": int(time.time() * 1000),
    }

    try:
        if log.source == "ones":
            await process_ones_event(event, db, sync_log_id=log.id)
        elif log.source == "jira":
            await process_jira_event(event, db, sync_log_id=log.id)
        else:
            raise ValueError(f"Unknown source system: {log.source}")

        await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.error("retry_sync_failed", log_id=log_id, error=str(exc))
        # Re-fetch and ensure failed status is captured
        await repo.update(log_id, status="failed", error_message=str(exc))
        await db.commit()

    refreshed = await repo.get_by_id(log_id)
    return {
        "data": _serialize_log(refreshed) if refreshed else None,
        "message": "Retry executed",
    }


# ── Retry All Failed ──────────────────────────────────────────────────────────

@router.post("/api/logs/retry-all-failed")
@router.post("/api/sync-logs/retry-all-failed")
async def retry_all_failed(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Retry all currently failed ticket sync requests."""
    stmt = select(SyncLog).where(SyncLog.status == "failed").order_by(SyncLog.id.desc()).limit(50)
    result = await db.execute(stmt)
    failed_logs = list(result.scalars().all())

    retried_count = 0
    repo = SyncLogRepository(db)

    for log in failed_logs:
        event = log.payload or {
            "source": log.source,
            "event_type": log.event_type or "updated",
            "ones_id": log.ones_id,
            "jira_key": log.jira_key,
            "received_at": int(time.time() * 1000),
        }
        await repo.update(log.id, status="pending", retry_count=log.retry_count + 1)
        await db.commit()

        try:
            if log.source == "ones":
                await process_ones_event(event, db, sync_log_id=log.id)
            elif log.source == "jira":
                await process_jira_event(event, db, sync_log_id=log.id)
            await db.commit()
            retried_count += 1
        except Exception as exc:
            await db.rollback()
            await repo.update(log.id, status="failed", error_message=str(exc))
            await db.commit()

    return {
        "retried": retried_count,
        "total_attempted": len(failed_logs),
        "message": f"Retried {retried_count} of {len(failed_logs)} failed request(s).",
    }
