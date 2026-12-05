"""
backend/app/api/users.py
--------------------------
User mapping CRUD + auto-match API.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.database import get_db
from app.db.repositories.user_mappings import UserMappingRepository

router = APIRouter(prefix="/api/user-mappings", tags=["users"])


class UserMappingCreate(BaseModel):
    ones_uuid: str
    jira_account_id: str
    email: str | None = None
    display_name: str | None = None


class UserMappingUpdate(BaseModel):
    email: str | None = None
    display_name: str | None = None
    verified: bool | None = None


def _serialize(u) -> dict:
    return {
        "id": u.id,
        "ones_uuid": u.ones_uuid,
        "jira_account_id": u.jira_account_id,
        "email": u.email,
        "display_name": u.display_name,
        "auto_matched": u.auto_matched,
        "verified": u.verified,
        "created_at": u.created_at.isoformat() if u.created_at else None,
    }


@router.get("")
async def list_users(db: AsyncSession = Depends(get_db)) -> dict:
    repo = UserMappingRepository(db)
    users = await repo.get_all()
    return {"data": [_serialize(u) for u in users]}


@router.post("")
async def create_user(body: UserMappingCreate, db: AsyncSession = Depends(get_db)) -> dict:
    repo = UserMappingRepository(db)
    u = await repo.create(**body.model_dump(), auto_matched=False, verified=False)
    return {"data": _serialize(u)}


@router.put("/{user_id}")
async def update_user(user_id: int, body: UserMappingUpdate, db: AsyncSession = Depends(get_db)) -> dict:
    repo = UserMappingRepository(db)
    u = await repo.update(user_id, **body.model_dump(exclude_none=True))
    if not u:
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="User mapping not found")
    return {"data": _serialize(u)}


@router.delete("/{user_id}", status_code=204)
async def delete_user(user_id: int, db: AsyncSession = Depends(get_db)) -> None:
    repo = UserMappingRepository(db)
    await repo.delete(user_id)


@router.post("/auto-match")
async def auto_match(db: AsyncSession = Depends(get_db)) -> dict:
    """
    Auto-match ONES users to Jira users by email address.
    Fetches all users from both systems and creates mappings where emails match.
    """
    # Fetch ONES members
    async with ONESClient() as ones:
        ones_members = await ones.get_members()

    # Build ONES email → uuid map
    ones_by_email: dict[str, dict] = {}
    for m in ones_members:
        email = m.get("email", "").lower()
        if email:
            ones_by_email[email] = m

    matched = 0
    unmatched_ones = []
    repo = UserMappingRepository(db)

    # For each ONES user, try to find a matching Jira user by email
    async with JiraClient() as jira:
        for email, ones_member in ones_by_email.items():
            # Check if already mapped
            existing = await repo.get_by_ones_uuid(ones_member.get("uuid", ""))
            if existing:
                continue

            # Search Jira for this email
            jira_users = await jira.search_users(email)
            jira_match = next(
                (u for u in jira_users if u.get("emailAddress", "").lower() == email),
                None,
            )

            if jira_match:
                await repo.create(
                    ones_uuid=ones_member.get("uuid", ""),
                    jira_account_id=jira_match.get("accountId", ""),
                    email=email,
                    display_name=ones_member.get("name") or jira_match.get("displayName"),
                    auto_matched=True,
                    verified=False,
                )
                matched += 1
            else:
                unmatched_ones.append({"email": email, "name": ones_member.get("name")})

    await db.commit()

    return {
        "data": {
            "matched": matched,
            "unmatched": len(unmatched_ones),
            "unmatched_users": unmatched_ones[:20],  # return first 20 unmatched
        }
    }
