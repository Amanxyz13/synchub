"""
backend/app/api/connections.py
------------------------------
CRUD and dedicated endpoints for ONES and Jira connections.
Ensures ONES and Jira parameters are stored independently without mutual overwriting.
"""

from __future__ import annotations

import os
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.database import get_db
from app.db.models import Connection, PlatformType
from app.utils.logger import get_logger

router = APIRouter(prefix="/api/connections", tags=["connections"])
logger = get_logger(__name__)


def _persist_to_env(updates: dict[str, str]) -> None:
    """Safely update specific keys in config/.env without affecting other keys."""
    # Find active env path (container or host)
    candidates = [
        Path("/app/config/.env"),
        Path("config/.env"),
        Path("../config/.env"),
    ]
    env_path = next((p for p in candidates if p.exists()), Path("config/.env"))
    
    if not env_path.parent.exists():
        env_path.parent.mkdir(parents=True, exist_ok=True)

    lines: list[str] = []
    if env_path.exists():
        lines = env_path.read_text(encoding="utf-8").splitlines(keepends=True)

    new_lines: list[str] = []
    updated_keys: set[str] = set()

    for line in lines:
        if "=" in line and not line.strip().startswith("#"):
            k = line.split("=", 1)[0].strip()
            if k in updates:
                new_lines.append(f"{k}={updates[k]}\n")
                updated_keys.add(k)
            else:
                new_lines.append(line)
        else:
            new_lines.append(line)

    for k, v in updates.items():
        if k not in updated_keys and v:
            new_lines.append(f"{k}={v}\n")

    env_path.write_text("".join(new_lines), encoding="utf-8")
    logger.info("persisted_env_updates", updated=list(updates.keys()), path=str(env_path))


class ConnectionCreate(BaseModel):
    name: str = "Connection"
    platform: PlatformType
    base_url: str
    username: str | None = None
    api_token: str
    team_uuid: str | None = None


class ConnectionUpdate(BaseModel):
    name: str | None = None
    platform: PlatformType | None = None
    base_url: str | None = None
    username: str | None = None
    api_token: str | None = None
    team_uuid: str | None = None


class OnesConnectionPayload(BaseModel):
    name: str = "ONES Cloud"
    base_url: str
    user_id: str
    auth_token: str
    team_uuid: str


class JiraConnectionPayload(BaseModel):
    name: str = "Jira Cloud"
    base_url: str
    email: str
    api_token: str


class ConnectionRead(BaseModel):
    id: int
    name: str
    platform: PlatformType
    base_url: str
    username: str | None
    team_uuid: str | None

    class Config:
        from_attributes = True


@router.get("", response_model=list[ConnectionRead])
async def list_connections(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Connection))
    conns = list(result.scalars().all())

    # If DB has no connections yet, auto-seed from runtime settings/.env
    settings = get_settings()
    has_ones = any(c.platform == PlatformType.ONES.value for c in conns)
    has_jira = any(c.platform == PlatformType.JIRA.value for c in conns)
    changed = False

    if not has_ones and settings.ONES_BASE_URL:
        seed_ones = Connection(
            name="ONES Default",
            platform=PlatformType.ONES.value,
            base_url=settings.ONES_BASE_URL.rstrip("/"),
            username=settings.ONES_USER_ID,
            api_token=settings.ONES_AUTH_TOKEN or "",
            team_uuid=settings.ONES_TEAM_UUID,
        )
        db.add(seed_ones)
        conns.append(seed_ones)
        changed = True

    if not has_jira and settings.JIRA_BASE_URL:
        seed_jira = Connection(
            name="Jira Default",
            platform=PlatformType.JIRA.value,
            base_url=settings.JIRA_BASE_URL.rstrip("/"),
            username=settings.JIRA_EMAIL,
            api_token=settings.JIRA_API_TOKEN or "",
        )
        db.add(seed_jira)
        conns.append(seed_jira)
        changed = True

    if changed:
        try:
            await db.commit()
            for c in conns:
                await db.refresh(c)
        except Exception as e:
            await db.rollback()
            logger.warning("auto_seed_connections_failed", error=str(e))

    return conns


@router.get("/active")
async def get_active_connections(db: AsyncSession = Depends(get_db)) -> dict:
    """Return the active ONES and Jira connections (masked tokens)."""
    settings = get_settings()

    # Query DB for ONES
    ones_res = await db.execute(select(Connection).where(Connection.platform == PlatformType.ONES.value))
    ones_conn = ones_res.scalars().first()

    # Query DB for Jira
    jira_res = await db.execute(select(Connection).where(Connection.platform == PlatformType.JIRA.value))
    jira_conn = jira_res.scalars().first()

    ones_data = {
        "id": ones_conn.id if ones_conn else None,
        "name": ones_conn.name if ones_conn else "ONES Cloud",
        "base_url": ones_conn.base_url if ones_conn else (settings.ONES_BASE_URL or ""),
        "user_id": ones_conn.username if ones_conn else (settings.ONES_USER_ID or ""),
        "team_uuid": ones_conn.team_uuid if ones_conn else (settings.ONES_TEAM_UUID or ""),
        "token_set": bool(ones_conn.api_token if ones_conn else settings.ONES_AUTH_TOKEN),
    }

    jira_data = {
        "id": jira_conn.id if jira_conn else None,
        "name": jira_conn.name if jira_conn else "Jira Cloud",
        "base_url": jira_conn.base_url if jira_conn else (settings.JIRA_BASE_URL or ""),
        "email": jira_conn.username if jira_conn else (settings.JIRA_EMAIL or ""),
        "token_set": bool(jira_conn.api_token if jira_conn else settings.JIRA_API_TOKEN),
    }

    return {"ones": ones_data, "jira": jira_data}


@router.post("/ones")
async def save_ones_connection(data: OnesConnectionPayload, db: AsyncSession = Depends(get_db)) -> dict:
    """Save or update the ONES connection without touching Jira settings."""
    settings = get_settings()

    # Find existing or create new
    res = await db.execute(select(Connection).where(Connection.platform == PlatformType.ONES.value))
    conn = res.scalars().first()

    if not conn:
        conn = Connection(
            name=data.name,
            platform=PlatformType.ONES.value,
            base_url=data.base_url.rstrip("/"),
            username=data.user_id,
            api_token=data.auth_token,
            team_uuid=data.team_uuid,
        )
        db.add(conn)
    else:
        conn.name = data.name
        conn.base_url = data.base_url.rstrip("/")
        conn.username = data.user_id
        conn.team_uuid = data.team_uuid
        if data.auth_token:
            conn.api_token = data.auth_token

    await db.commit()
    await db.refresh(conn)

    # Sync runtime settings
    settings.ONES_BASE_URL = conn.base_url
    settings.ONES_USER_ID = conn.username or ""
    settings.ONES_TEAM_UUID = conn.team_uuid or ""
    if data.auth_token:
        settings.ONES_AUTH_TOKEN = data.auth_token

    # Persist to .env (preserving Jira keys)
    env_updates = {
        "ONES_BASE_URL": settings.ONES_BASE_URL,
        "ONES_USER_ID": settings.ONES_USER_ID,
        "ONES_TEAM_UUID": settings.ONES_TEAM_UUID,
    }
    if data.auth_token:
        env_updates["ONES_AUTH_TOKEN"] = data.auth_token
    _persist_to_env(env_updates)

    return {"ok": True, "id": conn.id}


@router.post("/jira")
async def save_jira_connection(data: JiraConnectionPayload, db: AsyncSession = Depends(get_db)) -> dict:
    """Save or update the Jira connection without touching ONES settings."""
    settings = get_settings()

    # Find existing or create new
    res = await db.execute(select(Connection).where(Connection.platform == PlatformType.JIRA.value))
    conn = res.scalars().first()

    if not conn:
        conn = Connection(
            name=data.name,
            platform=PlatformType.JIRA.value,
            base_url=data.base_url.rstrip("/"),
            username=data.email,
            api_token=data.api_token,
            team_uuid=None,
        )
        db.add(conn)
    else:
        conn.name = data.name
        conn.base_url = data.base_url.rstrip("/")
        conn.username = data.email
        if data.api_token:
            conn.api_token = data.api_token

    await db.commit()
    await db.refresh(conn)

    # Sync runtime settings
    settings.JIRA_BASE_URL = conn.base_url
    settings.JIRA_EMAIL = conn.username or ""
    if data.api_token:
        settings.JIRA_API_TOKEN = data.api_token

    # Persist to .env (preserving ONES keys)
    env_updates = {
        "JIRA_BASE_URL": settings.JIRA_BASE_URL,
        "JIRA_EMAIL": settings.JIRA_EMAIL,
    }
    if data.api_token:
        env_updates["JIRA_API_TOKEN"] = data.api_token
    _persist_to_env(env_updates)

    return {"ok": True, "id": conn.id}


@router.post("", response_model=ConnectionRead)
async def create_connection(data: ConnectionCreate, db: AsyncSession = Depends(get_db)):
    conn = Connection(**data.model_dump())
    db.add(conn)
    await db.commit()
    await db.refresh(conn)
    return conn


@router.put("/{connection_id}", response_model=ConnectionRead)
async def update_connection(connection_id: int, data: ConnectionUpdate, db: AsyncSession = Depends(get_db)):
    conn = await db.get(Connection, connection_id)
    if not conn:
        raise HTTPException(status_code=404, detail="Connection not found")

    update_data = data.model_dump(exclude_unset=True)
    for key, value in update_data.items():
        setattr(conn, key, value)

    await db.commit()
    await db.refresh(conn)
    return conn


@router.delete("/{connection_id}")
async def delete_connection(connection_id: int, db: AsyncSession = Depends(get_db)):
    conn = await db.get(Connection, connection_id)
    if not conn:
        raise HTTPException(status_code=404, detail="Connection not found")
    await db.delete(conn)
    await db.commit()
    return {"ok": True}


@router.post("/{connection_id}/test")
async def test_saved_connection(connection_id: int, db: AsyncSession = Depends(get_db)):
    """Test a saved connection directly using its stored credentials."""
    conn = await db.get(Connection, connection_id)
    if not conn:
        raise HTTPException(status_code=404, detail="Connection not found")
    try:
        if conn.platform == PlatformType.ONES.value:
            async with ONESClient(connection=conn) as ones:
                res = await ones.test_connection()
                return {"ok": True, "token_info": res}
        else:
            async with JiraClient(connection=conn) as jira:
                return await jira.test_connection()
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.post("/test/ones")
async def test_ones_connection(data: dict):
    try:
        # Check if auth_token passed or retrieve existing
        payload = dict(data)
        if not payload.get("api_token") and payload.get("auth_token"):
            payload["api_token"] = payload["auth_token"]
        if not payload.get("username") and payload.get("user_id"):
            payload["username"] = payload["user_id"]
        if not payload.get("api_token"):
            settings = get_settings()
            payload["api_token"] = settings.ONES_AUTH_TOKEN
        async with ONESClient(connection=payload) as ones:
            res = await ones.test_connection()
            return {"ok": True, "token_info": res}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.post("/test/jira")
async def test_jira_connection(data: dict):
    try:
        payload = dict(data)
        if not payload.get("username") and payload.get("email"):
            payload["username"] = payload["email"]
        if not payload.get("api_token"):
            settings = get_settings()
            payload["api_token"] = settings.JIRA_API_TOKEN
        async with JiraClient(connection=payload) as jira:
            return await jira.test_connection()
    except Exception as e:
        return {"ok": False, "error": str(e)}
