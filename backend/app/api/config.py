"""
backend/app/api/config.py
---------------------------
Settings/config API: read current config + test connections.
Credentials are NOT returned in plaintext — only masked status.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.database import get_db
from app.utils.logger import get_logger
from app.utils.secrets import get_secret_manager_status

router = APIRouter(prefix="/api/config", tags=["config"])
logger = get_logger(__name__)


@router.get("")
async def get_config() -> dict:
    """Return non-sensitive config values. Credentials are masked."""
    settings = get_settings()
    sm = get_secret_manager_status()
    return {
        "data": {
            "ones_base_url": settings.ONES_BASE_URL,
            "ones_user_id": settings.ONES_USER_ID,
            "ones_team_uuid": settings.ONES_TEAM_UUID,
            "ones_auth_token_set": bool(settings.ONES_AUTH_TOKEN and settings.ONES_AUTH_TOKEN != "changeme"),
            "jira_base_url": settings.JIRA_BASE_URL,
            "jira_email": settings.JIRA_EMAIL,
            "jira_api_token_set": bool(settings.JIRA_API_TOKEN and settings.JIRA_API_TOKEN != "changeme"),
            "environment": settings.ENVIRONMENT,
            "secret_manager_enabled": sm.enabled,
            "secret_manager_source": sm.source,
            "secret_manager_project_id": sm.project_id,
            "secrets_loaded_from_gcp": sm.loaded_keys,
            "secret_manager_message": sm.message,
            "polling_interval_minutes": 5,
            "conflict_resolution": "last_write_wins",
        }
    }


@router.post("/test/ones")
async def test_ones_connection() -> dict:
    """Test connectivity to ONES API. Returns connection status and user info."""
    try:
        async with ONESClient() as ones:
            members = await ones.get_members()
        return {
            "data": {
                "ok": True,
                "member_count": len(members),
                "display_name": members[0].get("name") if members else "unknown",
            }
        }
    except Exception as exc:
        logger.warning("ones_connection_test_failed", error=str(exc))
        return {
            "data": {"ok": False},
            "error": str(exc),
        }


@router.post("/test/jira")
async def test_jira_connection() -> dict:
    """Test connectivity to Jira API. Returns current user info."""
    try:
        async with JiraClient() as jira:
            info = await jira.test_connection()
        return {"data": info}
    except Exception as exc:
        logger.warning("jira_connection_test_failed", error=str(exc))
        return {
            "data": {"ok": False},
            "error": str(exc),
        }


@router.post("/reload")
async def reload_config() -> dict:
    """
    Hot-reload the mapping.yaml configuration.
    Call this after editing mapping.yaml directly.
    """
    from app.config_loader import reload_mapping_config
    reload_mapping_config()
    return {"data": {"status": "reloaded"}}

class OnesConfigUpdate(BaseModel):
    ones_base_url: str
    ones_auth_token: str
    ones_user_id: str
    ones_team_uuid: str

@router.post("/ones")
async def update_ones_config(data: OnesConfigUpdate) -> dict:
    from app.config import get_settings
    settings = get_settings()
    settings.ONES_BASE_URL = data.ones_base_url
    if data.ones_auth_token:
        settings.ONES_AUTH_TOKEN = data.ones_auth_token
    settings.ONES_USER_ID = data.ones_user_id
    settings.ONES_TEAM_UUID = data.ones_team_uuid
    
    _update_env_file({
        "ONES_BASE_URL": data.ones_base_url,
        "ONES_AUTH_TOKEN": data.ones_auth_token,
        "ONES_USER_ID": data.ones_user_id,
        "ONES_TEAM_UUID": data.ones_team_uuid,
    })
    return {"data": {"ok": True}}

class JiraConfigUpdate(BaseModel):
    jira_base_url: str
    jira_email: str
    jira_api_token: str

@router.post("/jira")
async def update_jira_config(data: JiraConfigUpdate) -> dict:
    from app.config import get_settings
    settings = get_settings()
    settings.JIRA_BASE_URL = data.jira_base_url
    settings.JIRA_EMAIL = data.jira_email
    if data.jira_api_token:
        settings.JIRA_API_TOKEN = data.jira_api_token
    
    _update_env_file({
        "JIRA_BASE_URL": data.jira_base_url,
        "JIRA_EMAIL": data.jira_email,
        "JIRA_API_TOKEN": data.jira_api_token,
    })
    return {"data": {"ok": True}}

def _update_env_file(updates: dict[str, str]):
    import os
    env_path = "/app/config/.env"
    lines = []
    if os.path.exists(env_path):
        with open(env_path, "r") as f:
            lines = f.readlines()
            
    new_lines = []
    updated = set()
    for line in lines:
        if "=" in line:
            k = line.split("=", 1)[0].strip()
            if k in updates:
                if updates[k]:  # only update if not empty
                    new_lines.append(f"{k}={updates[k]}\n")
                else:
                    new_lines.append(line)
                updated.add(k)
            else:
                new_lines.append(line)
        else:
            new_lines.append(line)
            
    for k, v in updates.items():
        if k not in updated and v:
            new_lines.append(f"{k}={v}\n")
            
    with open(env_path, "w") as f:
        f.writelines(new_lines)
