"""
backend/app/api/dlq.py
------------------------
Dead Letter Queue management API.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.database import get_db
from app.db.repositories.dlq import DLQRepository

router = APIRouter(prefix="/api/dlq", tags=["dlq"])


def _serialize(item) -> dict:
    return {
        "id": item.id,
        "event_id": str(item.event_id),
        "payload": item.payload,
        "failure_reason": item.failure_reason,
        "error_message": item.error_message,
        "retry_count": item.retry_count,
        "resolved": item.resolved,
        "resolved_by": item.resolved_by,
        "created_at": item.created_at.isoformat() if item.created_at else None,
        "resolved_at": item.resolved_at.isoformat() if item.resolved_at else None,
    }


@router.get("")
async def get_dlq(
    resolved: bool = Query(False),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Get DLQ items. By default returns unresolved items only."""
    repo = DLQRepository(db)
    items = await repo.get_all(resolved=resolved)
    return {"data": [_serialize(i) for i in items]}


@router.post("/{item_id}/retry")
async def retry_dlq_item(item_id: int, db: AsyncSession = Depends(get_db)) -> dict:
    """Requeue a DLQ item for processing."""
    repo = DLQRepository(db)
    item = await repo.retry(item_id)
    if not item:
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="DLQ item not found")
    return {"data": _serialize(item), "message": "Event requeued"}


@router.post("/{item_id}/resolve")
async def resolve_dlq_item(item_id: int, db: AsyncSession = Depends(get_db)) -> dict:
    """Mark a DLQ item as resolved (will not be retried)."""
    repo = DLQRepository(db)
    item = await repo.resolve(item_id, resolved_by="admin")
    if not item:
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="DLQ item not found")
    return {"data": _serialize(item)}
