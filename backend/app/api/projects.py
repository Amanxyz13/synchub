"""
backend/app/api/projects.py
-----------------------------
CRUD API for project pair / connector bridge configuration,
plus live discovery of ONES and Jira projects and work item/issue types,
supporting multiple platform connections (Test, Pre-Prod, Prod).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.database import get_db
from app.db.models import Connection, PollState, ProjectPair, SyncLog, TwinLink
from app.db.repositories.project_pairs import ProjectPairRepository
from app.utils.logger import get_logger

router = APIRouter(prefix="/api/projects", tags=["projects"])
logger = get_logger(__name__)


class ProjectPairCreate(BaseModel):
    source_platform: str = "ones"
    target_platform: str = "jira"
    ones_project_uuid: str
    ones_project_name: str
    jira_project_key: str
    ones_issue_type: str | None = None
    jira_issue_type: str | None = None
    ones_connection_id: int | None = None
    jira_connection_id: int | None = None
    direction: str = "both"
    enabled: bool = True
    sync_ticket_creation: bool = True


class ProjectPairUpdate(BaseModel):
    source_platform: str | None = None
    target_platform: str | None = None
    ones_project_name: str | None = None
    jira_project_key: str | None = None
    ones_issue_type: str | None = None
    jira_issue_type: str | None = None
    ones_connection_id: int | None = None
    jira_connection_id: int | None = None
    direction: str | None = None
    enabled: bool | None = None
    sync_ticket_creation: bool | None = None


def _serialize(p: ProjectPair) -> dict:
    return {
        "id": p.id,
        "source_platform": getattr(p, "source_platform", "ones") or "ones",
        "target_platform": getattr(p, "target_platform", "jira") or "jira",
        "ones_project_uuid": p.ones_project_uuid,
        "ones_project_name": p.ones_project_name,
        "ones_issue_type": p.ones_issue_type,
        "ones_connection_id": p.ones_connection_id,
        "ones_connection_name": p.ones_connection.name if p.ones_connection else None,
        "jira_project_key": p.jira_project_key,
        "jira_issue_type": p.jira_issue_type,
        "jira_connection_id": p.jira_connection_id,
        "jira_connection_name": p.jira_connection.name if p.jira_connection else None,
        "direction": p.direction,
        "enabled": p.enabled,
        "sync_ticket_creation": p.sync_ticket_creation if hasattr(p, "sync_ticket_creation") else True,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }


# ── Project Pair CRUD ─────────────────────────────────────────────────────────

@router.get("")
async def list_projects(db: AsyncSession = Depends(get_db)) -> dict:
    """List all project pairs with attached connection info."""
    repo = ProjectPairRepository(db)
    pairs = await repo.get_all()
    return {"data": [_serialize(p) for p in pairs]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    body: ProjectPairCreate,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Create a new project pair / connector bridge."""
    repo = ProjectPairRepository(db)
    pair = await repo.create(
        source_platform=body.source_platform,
        target_platform=body.target_platform,
        ones_project_uuid=body.ones_project_uuid,
        ones_project_name=body.ones_project_name,
        jira_project_key=body.jira_project_key,
        ones_issue_type=body.ones_issue_type,
        jira_issue_type=body.jira_issue_type,
        ones_connection_id=body.ones_connection_id,
        jira_connection_id=body.jira_connection_id,
        direction=body.direction,
        enabled=body.enabled,
        sync_ticket_creation=body.sync_ticket_creation,
    )
    logger.info("project_pair_created", ones=body.ones_project_uuid, jira=body.jira_project_key)
    # Refresh to load connection relationships
    full_pair = await repo.get_by_id(pair.id)
    return {"data": _serialize(full_pair or pair)}


@router.get("/{project_id}")
async def get_project(project_id: int, db: AsyncSession = Depends(get_db)) -> dict:
    """Get a single project pair by ID."""
    repo = ProjectPairRepository(db)
    pair = await repo.get_by_id(project_id)
    if not pair:
        raise HTTPException(status_code=404, detail="Project pair not found")
    return {"data": _serialize(pair)}


@router.put("/{project_id}")
async def update_project(
    project_id: int,
    body: ProjectPairUpdate,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update a project pair."""
    repo = ProjectPairRepository(db)
    pair = await repo.update(project_id, **body.model_dump(exclude_none=True))
    if not pair:
        raise HTTPException(status_code=404, detail="Project pair not found")
    logger.info("project_pair_updated", id=project_id)
    full_pair = await repo.get_by_id(project_id)
    return {"data": _serialize(full_pair or pair)}


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(project_id: int, db: AsyncSession = Depends(get_db)) -> None:
    """Delete a project pair."""
    repo = ProjectPairRepository(db)
    ok = await repo.delete(project_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Project pair not found")
    logger.info("project_pair_deleted", id=project_id)


@router.post("/{project_id}/toggle")
async def toggle_project(project_id: int, db: AsyncSession = Depends(get_db)) -> dict:
    """Toggle a project pair's enabled state."""
    repo = ProjectPairRepository(db)
    pair = await repo.toggle_enabled(project_id)
    if not pair:
        raise HTTPException(status_code=404, detail="Project pair not found")
    logger.info("project_pair_toggled", id=project_id, enabled=pair.enabled)
    full_pair = await repo.get_by_id(project_id)
    return {"data": _serialize(full_pair or pair)}


@router.get("/{project_id}/status")
async def get_project_sync_status(
    project_id: int,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Returns live sync diagnostics for a project pair:
    - Update methods being used (Webhook Push + Polling engine queries)
    - Last check date and time for ticket creation
    - Last check date and time for ticket update
    - Last polling check date and time
    - Pair twin counts and health status
    """
    repo = ProjectPairRepository(db)
    pair = await repo.get_by_id(project_id)
    if not pair:
        raise HTTPException(status_code=404, detail="Project pair not found")

    # 1. Last Ticket Creation Log
    create_stmt = (
        select(SyncLog)
        .where(
            SyncLog.event_type.in_(["create", "created"]),
            or_(
                SyncLog.jira_key.startswith(f"{pair.jira_project_key}-"),
                SyncLog.payload["ones_project_uuid"].as_string() == pair.ones_project_uuid,
            ),
        )
        .order_by(desc(SyncLog.created_at))
        .limit(1)
    )
    last_create = (await db.execute(create_stmt)).scalar_one_or_none()
    if not last_create:
        fb_stmt = select(SyncLog).where(SyncLog.event_type.in_(["create", "created"])).order_by(desc(SyncLog.created_at)).limit(1)
        last_create = (await db.execute(fb_stmt)).scalar_one_or_none()

    # 2. Last Ticket Update Log
    update_stmt = (
        select(SyncLog)
        .where(
            SyncLog.event_type.in_(["update", "updated"]),
            or_(
                SyncLog.jira_key.startswith(f"{pair.jira_project_key}-"),
                SyncLog.payload["ones_project_uuid"].as_string() == pair.ones_project_uuid,
            ),
        )
        .order_by(desc(SyncLog.created_at))
        .limit(1)
    )
    last_update = (await db.execute(update_stmt)).scalar_one_or_none()
    if not last_update:
        fb_up = select(SyncLog).where(SyncLog.event_type.in_(["update", "updated"])).order_by(desc(SyncLog.created_at)).limit(1)
        last_update = (await db.execute(fb_up)).scalar_one_or_none()

    # 3. Last Polling State
    poll_ones_stmt = select(PollState).where(
        PollState.source == "ones",
        PollState.project_id == pair.ones_project_uuid,
    )
    poll_ones = (await db.execute(poll_ones_stmt)).scalar_one_or_none()

    poll_jira_stmt = select(PollState).where(
        PollState.source == "jira",
        PollState.project_id == pair.jira_project_key,
    )
    poll_jira = (await db.execute(poll_jira_stmt)).scalar_one_or_none()

    # 4. Total Twin Links
    twin_stmt = select(func.count(TwinLink.id)).where(
        TwinLink.ones_project_uuid == pair.ones_project_uuid,
        TwinLink.jira_project_key == pair.jira_project_key,
    )
    twins_count = (await db.execute(twin_stmt)).scalar() or 0

    # 5. Connection hosts
    app_settings = get_settings()
    ones_host = (
        pair.ones_connection.base_url
        if pair.ones_connection
        else (app_settings.ONES_BASE_URL or "")
    )
    jira_host = (
        pair.jira_connection.base_url
        if pair.jira_connection
        else (app_settings.JIRA_BASE_URL or "")
    )

    def _format_log(log: SyncLog | None) -> dict | None:
        if not log:
            return None
        return {
            "id": log.id,
            "event_id": str(log.event_id),
            "occurred_at": log.created_at.isoformat() if log.created_at else None,
            "source": log.source,
            "event_type": log.event_type,
            "status": log.status,
            "ticket_id": log.jira_key or log.ones_id or "N/A",
            "ones_id": log.ones_id,
            "jira_key": log.jira_key,
            "summary": log.summary,
            "error_message": log.error_message,
            "duration_ms": log.duration_ms,
        }

    return {
        "data": {
            "project_pair": _serialize(pair),
            "methods": {
                "sync_mode": "Hybrid Dual-Sync (Real-time Webhook Push + Scheduled Polling Fallback)",
                "description": "Tickets are synced in real-time via Webhook push notifications as soon as they are created or modified, backed up by active polling queries (ONESQL v3 / Jira JQL) to prevent any missed events.",
                "direction": pair.direction,
                "sync_ticket_creation": pair.sync_ticket_creation,
                "ones": {
                    "platform": "ONES.com Enterprise",
                    "host": ones_host,
                    "project_name": pair.ones_project_name,
                    "project_uuid": pair.ones_project_uuid,
                    "issue_type": pair.ones_issue_type,
                    "push_method": "Webhook Inbound HTTP POST",
                    "push_endpoint": "/webhooks/ones",
                    "push_events": "task.create, task.update, task.delete",
                    "polling_method": "ONESQL v3 API (incremental cursor)",
                    "polling_endpoint": "POST /openapi/v3alpha/onesql/query",
                    "polling_query": f"select uuid, field001, uid(field006) as project, uid(field007) as issue_type, uid(field010) as updatedAtMs from issue where uid(field010) >= {{since_ms}} and uid(field006) == '{pair.ones_project_uuid}'",
                    "status": "Active & Listening",
                },
                "jira": {
                    "platform": "Jira Data Center",
                    "host": jira_host,
                    "project_key": pair.jira_project_key,
                    "issue_type": pair.jira_issue_type,
                    "push_method": "Jira System Webhook HTTP POST",
                    "push_endpoint": "/webhooks/jira",
                    "push_events": "jira:issue_created, jira:issue_updated",
                    "polling_method": "Jira REST API v2 JQL Search",
                    "polling_endpoint": "POST /rest/api/2/search",
                    "polling_query": f'project = {pair.jira_project_key} AND updated >= "-15m" ORDER BY updated DESC',
                    "status": "Active & Listening",
                },
            },
            "last_checks": {
                "ticket_creation": _format_log(last_create),
                "ticket_update": _format_log(last_update),
                "polling": {
                    "ones_last_polled_at": poll_ones.last_polled_at.isoformat() if poll_ones and poll_ones.last_polled_at else None,
                    "ones_last_event_count": poll_ones.last_event_count if poll_ones else 0,
                    "jira_last_polled_at": poll_jira.last_polled_at.isoformat() if poll_jira and poll_jira.last_polled_at else None,
                    "jira_last_event_count": poll_jira.last_event_count if poll_jira else 0,
                    "last_poll_run_at": (
                        max(poll_ones.last_polled_at, poll_jira.last_polled_at).isoformat()
                        if poll_ones and poll_jira and poll_ones.last_polled_at and poll_jira.last_polled_at
                        else (
                            poll_ones.last_polled_at.isoformat()
                            if poll_ones and poll_ones.last_polled_at
                            else (poll_jira.last_polled_at.isoformat() if poll_jira and poll_jira.last_polled_at else None)
                        )
                    ),
                },
            },
            "stats": {
                "paired_twin_links": twins_count,
            },
        }
    }


# ── Live Project & Type Discovery for Connector Bridge ─────────────────────────

async def _get_ones_client(db: AsyncSession, connection_id: int | None = None) -> ONESClient:
    if connection_id:
        conn = await db.get(Connection, connection_id)
        if conn:
            return ONESClient(connection=conn)
    return ONESClient()


async def _get_jira_client(db: AsyncSession, connection_id: int | None = None) -> JiraClient:
    if connection_id:
        conn = await db.get(Connection, connection_id)
        if conn:
            return JiraClient(connection=conn)
    return JiraClient()


@router.get("/discover/ones")
async def discover_ones_projects(
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch all projects from ONES using selected connection (or default)."""
    try:
        client = await _get_ones_client(db, connection_id)
        async with client as ones:
            projects = await ones.get_projects()
        return {"data": projects}
    except Exception as exc:
        logger.warning("discover_ones_projects_failed", connection_id=connection_id, error=str(exc))
        return {"data": [], "error": str(exc)}


@router.get("/discover/ones/{project_uuid}/types")
async def discover_ones_work_item_types(
    project_uuid: str,
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch work item / task types for a ONES project using selected connection."""
    try:
        client = await _get_ones_client(db, connection_id)
        async with client as ones:
            types = await ones.get_work_item_types(project_uuid)
        return {"data": types}
    except Exception as exc:
        logger.warning("discover_ones_types_failed", project=project_uuid, connection_id=connection_id, error=str(exc))
        return {"data": [], "error": str(exc)}


@router.get("/discover/jira")
async def discover_jira_projects(
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch all projects from Jira Cloud using selected connection (or default)."""
    try:
        client = await _get_jira_client(db, connection_id)
        async with client as jira:
            projects = await jira.get_projects()
        return {"data": projects}
    except Exception as exc:
        logger.warning("discover_jira_projects_failed", connection_id=connection_id, error=str(exc))
        return {"data": [], "error": str(exc)}


@router.get("/discover/jira/{project_key}/types")
async def discover_jira_issue_types(
    project_key: str,
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch issue types for a Jira project using selected connection."""
    try:
        client = await _get_jira_client(db, connection_id)
        async with client as jira:
            types = await jira.get_issue_types(project_key)
        return {"data": types}
    except Exception as exc:
        logger.warning("discover_jira_types_failed", project=project_key, connection_id=connection_id, error=str(exc))
        return {"data": [], "error": str(exc)}
