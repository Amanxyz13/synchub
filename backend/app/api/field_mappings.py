"""
backend/app/api/field_mappings.py
-----------------------------------
API for managing field mappings and discovering available fields
from ONES and Jira systems.

Two kinds of endpoints:
  1. CRUD for field mappings stored in DB
  2. "Discover" endpoints that call ONES/Jira APIs live to return
     available fields — used to populate the Field Mapper UI dropdowns
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.database import get_db
from app.db.models import Connection
from app.db.repositories.field_mappings import FieldMappingRepository
from app.utils.logger import get_logger

router = APIRouter(prefix="/api", tags=["field-mappings"])
logger = get_logger(__name__)


class FieldMappingCreate(BaseModel):
    field_id: str
    label: str
    ones_field: str | None = None
    ones_field_uuid: str | None = None
    jira_field: str | None = None
    jira_field_id: str | None = None
    field_type: str = "text"
    direction: str = "both"
    enabled: bool = True
    options: dict | None = None


class FieldMappingUpdate(BaseModel):
    label: str | None = None
    ones_field: str | None = None
    ones_field_uuid: str | None = None
    jira_field: str | None = None
    jira_field_id: str | None = None
    field_type: str | None = None
    direction: str | None = None
    enabled: bool | None = None
    options: dict | None = None


class ValueMappingCreate(BaseModel):
    ones_value: str
    jira_value: str


def _serialize_fm(fm) -> dict:
    insp = inspect(fm)
    vms = []
    if "value_mappings" not in insp.unloaded:
        vms = [
            {"id": vm.id, "ones_value": vm.ones_value, "jira_value": vm.jira_value}
            for vm in (fm.value_mappings or [])
            if hasattr(vm, "id")
        ]
    opts = {}
    if "options" not in insp.unloaded:
        opts = fm.options or {}

    return {
        "id": fm.id,
        "project_pair_id": fm.project_pair_id,
        "field_id": fm.field_id,
        "label": fm.label,
        "ones_field": fm.ones_field,
        "ones_field_uuid": fm.ones_field_uuid,
        "jira_field": fm.jira_field,
        "jira_field_id": fm.jira_field_id,
        "field_type": getattr(fm.field_type, "value", str(fm.field_type)),
        "direction": getattr(fm.direction, "value", str(fm.direction)),
        "enabled": fm.enabled,
        "options": opts,
        "value_mappings": vms,
        "created_at": fm.created_at.isoformat() if fm.created_at else None,
    }


# ── Field Mapping CRUD ────────────────────────────────────────────────────────

@router.get("/projects/{project_id}/fields")
async def list_field_mappings(
    project_id: int,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """List all field mappings for a project pair."""
    repo = FieldMappingRepository(db)
    mappings = await repo.get_by_project(project_id)
    return {"data": [_serialize_fm(fm) for fm in mappings]}


@router.post("/projects/{project_id}/fields", status_code=status.HTTP_201_CREATED)
async def create_field_mapping(
    project_id: int,
    body: FieldMappingCreate,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Create a new field mapping for a project pair."""
    repo = FieldMappingRepository(db)
    fm = await repo.create(project_pair_id=project_id, **body.model_dump())
    logger.info("field_mapping_created", project=project_id, field_id=body.field_id)
    return {"data": _serialize_fm(fm)}


@router.put("/projects/{project_id}/fields/{field_mapping_id}")
async def update_field_mapping(
    project_id: int,
    field_mapping_id: int,
    body: FieldMappingUpdate,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Update a field mapping."""
    repo = FieldMappingRepository(db)
    fm = await repo.update(field_mapping_id, **body.model_dump(exclude_none=True))
    if not fm:
        raise HTTPException(status_code=404, detail="Field mapping not found")
    return {"data": _serialize_fm(fm)}


@router.delete("/projects/{project_id}/fields/{field_mapping_id}", status_code=204)
async def delete_field_mapping(
    project_id: int,
    field_mapping_id: int,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a field mapping (and its value mappings)."""
    repo = FieldMappingRepository(db)
    ok = await repo.delete(field_mapping_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Field mapping not found")


# ── Value Mapping CRUD ────────────────────────────────────────────────────────

@router.get("/fields/{field_mapping_id}/values")
async def list_value_mappings(
    field_mapping_id: int,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """List value mappings for a field."""
    repo = FieldMappingRepository(db)
    fm = await repo.get_with_values(field_mapping_id)
    if not fm:
        raise HTTPException(status_code=404, detail="Field mapping not found")
    return {
        "data": [
            {"id": vm.id, "ones_value": vm.ones_value, "jira_value": vm.jira_value}
            for vm in (fm.value_mappings or [])
        ]
    }


@router.post("/fields/{field_mapping_id}/values", status_code=201)
async def create_value_mapping(
    field_mapping_id: int,
    body: ValueMappingCreate,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Add a value mapping row."""
    repo = FieldMappingRepository(db)
    vm = await repo.add_value_mapping(field_mapping_id, body.ones_value, body.jira_value)
    return {"data": {"id": vm.id, "ones_value": vm.ones_value, "jira_value": vm.jira_value}}


@router.delete("/fields/{field_mapping_id}/values/{value_id}", status_code=204)
async def delete_value_mapping(
    field_mapping_id: int,
    value_id: int,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove a value mapping row."""
    repo = FieldMappingRepository(db)
    await repo.delete_value_mapping(value_id)


# ── Field Discovery (live from ONES/Jira) ─────────────────────────────────────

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


@router.get("/discover/ones-fields/{project_uuid}")
async def discover_ones_fields(
    project_uuid: str,
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch available fields from ONES for a project."""
    client = await _get_ones_client(db, connection_id)
    async with client as ones:
        fields = await ones.get_fields(project_uuid)
    logger.info("discovered_ones_fields", project=project_uuid, connection_id=connection_id, count=len(fields))
    return {
        "data": [
            {
                "uuid": f.get("uuid", ""),
                "name": f.get("name", ""),
                "type": f.get("type", "text"),
                "required": f.get("required", False),
            }
            for f in fields
        ]
    }


# ── Dropdown / Option Discovery (Planview Hub style) ──────────────────────────

@router.get("/discover/field-options/ones")
async def discover_ones_field_options(
    project_uuid: str,
    field_uuid: str,
    connection_id: int | None = Query(None),
    issue_type: str | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch allowed dropdown choices / options for a ONES field."""
    try:
        client = await _get_ones_client(db, connection_id)
        async with client as ones:
            options = await ones.get_field_options(
                project_uuid,
                field_uuid,
                issue_type_uuid=issue_type,
            )
        return {"data": options}
    except Exception as exc:
        logger.warning("discover_ones_field_options_failed", error=str(exc))
        return {"data": [], "error": str(exc)}


@router.get("/discover/field-options/jira")
async def discover_jira_field_options(
    project_key: str,
    field_id: str,
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch allowed dropdown choices / options for a Jira field."""
    try:
        client = await _get_jira_client(db, connection_id)
        async with client as jira:
            options = await jira.get_field_options(project_key, field_id)
        return {"data": options}
    except Exception as exc:
        logger.warning("discover_jira_field_options_failed", error=str(exc))
        return {"data": [], "error": str(exc)}


@router.get("/discover/jira-fields/{project_key}")
async def discover_jira_fields(
    project_key: str,
    connection_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetch available fields from Jira."""
    client = await _get_jira_client(db, connection_id)
    async with client as jira:
        fields = await jira.get_fields()
    logger.info("discovered_jira_fields", project=project_key, connection_id=connection_id, count=len(fields))
    return {
        "data": [
            {
                "id": f.get("id", ""),
                "name": f.get("name", ""),
                "type": f.get("schema", {}).get("type", "string"),
                "custom": f.get("custom", False),
                "schema": f.get("schema", {}),
            }
            for f in fields
        ]
    }

