"""
backend/app/api/stats.py
--------------------------
Dashboard statistics API endpoints.

Provides data for the monitoring dashboard:
  - Overview counts (synced today, errors, pending, DLQ)
  - Timeseries (events per hour for the last 24 hours)
  - Field error breakdown (most common failure types)
  - Server-Sent Events (SSE) for live updates

All endpoints are read-only. No mutations here.
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.database import get_db
from app.db.models import DeadLetterQueue, FieldMapping, ProjectPair, SyncLog, TwinLink
from app.utils.logger import get_logger

router = APIRouter(prefix="/api/stats", tags=["stats"])
logger = get_logger(__name__)


@router.get("/overview")
async def get_overview(db: AsyncSession = Depends(get_db)) -> dict:
    """
    Returns aggregate counts for the dashboard stat cards and header.
    """
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)

    # Count today's successful syncs
    synced_q = select(func.count()).where(
        SyncLog.status == "success",
        SyncLog.created_at >= today_start,
    )
    synced_today = (await db.scalar(synced_q)) or 0

    # Count today's failed syncs
    errors_q = select(func.count()).where(
        SyncLog.status == "failed",
        SyncLog.created_at >= today_start,
    )
    errors_today = (await db.scalar(errors_q)) or 0

    # Count pending/in-flight syncs
    pending_q = select(func.count()).where(
        SyncLog.status == "pending",
    )
    pending_count = (await db.scalar(pending_q)) or 0

    # Count pending DLQ items
    dlq_q = select(func.count()).where(DeadLetterQueue.resolved == False)  # noqa: E712
    pending_dlq = (await db.scalar(dlq_q)) or 0

    # Project pair metrics
    total_projects = (await db.scalar(select(func.count(ProjectPair.id)))) or 0
    active_projects = (await db.scalar(select(func.count(ProjectPair.id)).where(ProjectPair.enabled == True))) or 0  # noqa: E712
    total_mappings = (await db.scalar(select(func.count(FieldMapping.id)))) or 0
    total_twin_links = (await db.scalar(select(func.count(TwinLink.id)))) or 0

    # Last sync time
    last_sync_q = select(SyncLog.created_at).order_by(SyncLog.created_at.desc()).limit(1)
    last_sync_row = await db.scalar(last_sync_q)
    last_sync_at = last_sync_row.isoformat() if last_sync_row else None

    # Total events today & success rate
    total_today = synced_today + errors_today
    success_rate = round((synced_today / total_today * 100) if total_today > 0 else 100.0, 1)

    # All-time statistics
    synced_all_time = (await db.scalar(select(func.count()).where(SyncLog.status == "success"))) or 0
    errors_all_time = (await db.scalar(select(func.count()).where(SyncLog.status == "failed"))) or 0
    total_all_time = synced_all_time + errors_all_time
    success_rate_all_time = round((synced_all_time / total_all_time * 100) if total_all_time > 0 else 100.0, 1)

    payload = {
        "synced_today": synced_today,
        "errors_today": errors_today,
        "pending": pending_count,
        "pending_dlq": pending_dlq,
        "dlq_items": pending_dlq,
        "total_today": total_today,
        "success_rate": success_rate,
        "synced_all_time": synced_all_time,
        "errors_all_time": errors_all_time,
        "total_all_time": total_all_time,
        "success_rate_all_time": success_rate_all_time,
        "total_projects": total_projects,
        "active_projects": active_projects,
        "total_mappings": total_mappings,
        "total_twin_links": total_twin_links,
        "last_sync_at": last_sync_at,
    }
    return {
        "data": payload,
        **payload,
    }


@router.get("/timeseries")
async def get_timeseries(
    hours: int = 24,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Returns sync event counts grouped by hour for the last N hours.
    Response:
    {
      "data": [
        {"hour": "2024-01-15T10:00:00Z", "success": 12, "failed": 1},
        ...
      ]
    }
    """
    since = datetime.now(timezone.utc) - timedelta(hours=hours)

    # Group sync logs by hour and status
    q = (
        select(
            func.date_trunc("hour", SyncLog.created_at).label("hour"),
            SyncLog.status,
            func.count().label("count"),
        )
        .where(SyncLog.created_at >= since)
        .group_by(text("hour"), SyncLog.status)
        .order_by(text("hour"))
    )
    rows = (await db.execute(q)).all()

    # Build hour → {success, failed} map
    hourly: dict[str, dict] = {}
    for row in rows:
        hour_str = row.hour.isoformat() if row.hour else ""
        if hour_str not in hourly:
            hourly[hour_str] = {"hour": hour_str, "success": 0, "failed": 0, "skipped": 0}
        hourly[hour_str][row.status] = row.count

    # Fill in missing hours with zeros
    result = []
    current = since.replace(minute=0, second=0, microsecond=0)
    while current <= datetime.now(timezone.utc):
        hour_str = current.isoformat()
        result.append(hourly.get(hour_str, {"hour": hour_str, "success": 0, "failed": 0, "skipped": 0}))
        current += timedelta(hours=1)

    return {"data": result}


@router.get("/field-errors")
async def get_field_errors(db: AsyncSession = Depends(get_db)) -> dict:
    """
    Returns the most common failure reasons from the DLQ.
    Response:
    {
      "data": [
        {"reason": "no_transition", "count": 8},
        {"reason": "user_not_mapped", "count": 3},
        ...
      ]
    }
    """
    q = (
        select(DeadLetterQueue.failure_reason, func.count().label("count"))
        .where(DeadLetterQueue.resolved == False)  # noqa: E712
        .group_by(DeadLetterQueue.failure_reason)
        .order_by(func.count().desc())
        .limit(10)
    )
    rows = (await db.execute(q)).all()
    return {
        "data": [
            {"reason": row.failure_reason or "unknown", "count": row.count}
            for row in rows
        ]
    }


@router.get("/recent-events")
async def get_recent_events(
    limit: int = 10,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Returns the most recent sync events for the live feed in the dashboard.
    """
    q = (
        select(SyncLog)
        .order_by(SyncLog.created_at.desc())
        .limit(limit)
    )
    logs = (await db.scalars(q)).all()
    return {
        "data": [
            {
                "id": log.id,
                "source": log.source,
                "ones_id": log.ones_id,
                "jira_key": log.jira_key,
                "event_type": log.event_type,
                "status": log.status,
                "fields_synced": log.fields_synced or [],
                "error_message": log.error_message,
                "duration_ms": log.duration_ms,
                "created_at": log.created_at.isoformat() if log.created_at else None,
            }
            for log in logs
        ]
    }


@router.get("/sse")
async def stats_sse(db: AsyncSession = Depends(get_db)) -> StreamingResponse:
    """
    Server-Sent Events stream for live dashboard updates.
    Sends updated overview stats every 15 seconds.

    Frontend usage:
        const es = new EventSource('/api/stats/sse');
        es.onmessage = (e) => setStats(JSON.parse(e.data));
    """
    async def event_stream():
        while True:
            try:
                today_start = datetime.now(timezone.utc).replace(
                    hour=0, minute=0, second=0, microsecond=0
                )
                synced_q = select(func.count()).where(
                    SyncLog.status == "success",
                    SyncLog.created_at >= today_start,
                )
                synced_today = (await db.scalar(synced_q)) or 0
                errors_q = select(func.count()).where(
                    SyncLog.status == "failed",
                    SyncLog.created_at >= today_start,
                )
                errors_today = (await db.scalar(errors_q)) or 0
                dlq_q = select(func.count()).where(DeadLetterQueue.resolved == False)  # noqa: E712
                pending_dlq = (await db.scalar(dlq_q)) or 0

                data = json.dumps({
                    "synced_today": synced_today,
                    "errors_today": errors_today,
                    "pending_dlq": pending_dlq,
                })
                yield f"data: {data}\n\n"
                await asyncio.sleep(15)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("sse_error", error=str(exc))
                await asyncio.sleep(15)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
