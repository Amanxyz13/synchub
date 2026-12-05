"""
backend/app/sync/poller.py
----------------------------
Polling fallback for ONES events.

Used in Phase 1 before the ONES App (.opkx) is installed.
Called by Cloud Scheduler via GET /internal/poll every N minutes.

Fetches recently updated issues from each enabled project and
routes them through the same sync engine as webhook events.
"""

from __future__ import annotations

from datetime import datetime, timezone
import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config_loader import get_mapping_config
from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.models import PollState
from app.db.repositories.project_pairs import ProjectPairRepository
from app.sync.engine import process_ones_event, process_jira_event
from app.utils.logger import get_logger

logger = get_logger(__name__)


async def _update_poll_state(db: AsyncSession, source: str, project_id: str, count: int) -> None:
    try:
        stmt = select(PollState).where(PollState.source == source, PollState.project_id == project_id)
        res = await db.execute(stmt)
        ps = res.scalar_one_or_none()
        now = datetime.now(timezone.utc)
        if ps:
            ps.last_polled_at = now
            ps.last_event_count = count
        else:
            ps = PollState(source=source, project_id=project_id, last_polled_at=now, last_event_count=count)
            db.add(ps)
        await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.warning("update_poll_state_failed", source=source, project_id=project_id, error=str(exc))


async def poll_all_projects(
    db: AsyncSession,
    lookback_minutes: int | None = None,
) -> dict:
    """
    Poll both ONES and Jira for recently updated issues across all enabled project pairs.
    Returns a summary of how many events were processed.
    """
    config = get_mapping_config()
    if lookback_minutes is None:
        cfg_polling = getattr(config, "polling", None) if config else None
        lookback_minutes = getattr(cfg_polling, "lookback_minutes", 15) or 15

    since_ms = int((time.time() - (lookback_minutes * 60)) * 1000)
    since_jql = f"-{lookback_minutes}m"

    project_repo = ProjectPairRepository(db)
    projects = await project_repo.get_enabled()

    total_ones = 0
    total_jira = 0
    ones_found_total = 0
    jira_found_total = 0

    for project in projects:
        direction = project.direction

        # ── Poll ONES ──────────────────────────────────────────────────────
        if direction in ("both", "ones_to_jira"):
            try:
                async with ONESClient(connection=project.ones_connection) as ones:
                    issues = await ones.list_issues_since(
                        project_uuid=project.ones_project_uuid,
                        since_ts_ms=since_ms,
                        issue_type=project.ones_issue_type,
                    )

                ones_found_total += len(issues)
                await _update_poll_state(db, "ones", project.ones_project_uuid, len(issues))
                logger.info(
                    "poll_ones_issues",
                    project=project.ones_project_uuid,
                    count=len(issues),
                )

                for issue in issues:
                    issue_uuid = issue.get("uuid", "")
                    if not issue_uuid:
                        continue

                    event = {
                        "source": "ones",
                        "event_type": "updated",
                        "ones_id": issue_uuid,
                        "ones_project_uuid": project.ones_project_uuid,
                        "raw_payload": {
                            "title": issue.get("title", ""),
                            "summary": issue.get("title", ""),
                            "data": {"issue": issue},
                        },
                    }
                    try:
                        await process_ones_event(event, db)
                        await db.commit()
                        total_ones += 1
                    except Exception as err:
                        await db.rollback()
                        logger.error("poll_process_ones_event_failed", ones_id=issue_uuid, error=str(err))

            except Exception as exc:
                logger.error(
                    "poll_ones_failed",
                    project=project.ones_project_uuid,
                    error=str(exc),
                )

        # ── Poll Jira ──────────────────────────────────────────────────────
        if direction in ("both", "jira_to_ones"):
            try:
                jql = f'project = {project.jira_project_key} AND updated >= "{since_jql}" ORDER BY updated DESC'
                async with JiraClient(connection=project.jira_connection) as jira:
                    jira_issues = await jira.search_issues(
                        jql=jql,
                        max_results=50,
                    )

                jira_found_total += len(jira_issues)
                await _update_poll_state(db, "jira", project.jira_project_key, len(jira_issues))
                logger.info(
                    "poll_jira_issues",
                    project=project.jira_project_key,
                    count=len(jira_issues),
                )

                for ji in jira_issues:
                    key = ji.get("key", "")
                    if not key:
                        continue

                    event = {
                        "source": "jira",
                        "event_type": "updated",
                        "jira_key": key,
                        "jira_project_key": project.jira_project_key,
                        "raw_issue": ji,
                        "raw_payload": {
                            "summary": ji.get("fields", {}).get("summary", ""),
                        },
                    }
                    try:
                        await process_jira_event(event, db)
                        await db.commit()
                        total_jira += 1
                    except Exception as err:
                        await db.rollback()
                        logger.error("poll_process_jira_event_failed", jira_key=key, error=str(err))

            except Exception as exc:
                logger.error(
                    "poll_jira_failed",
                    project=project.jira_project_key,
                    error=str(exc),
                )

    logger.info(
        "poll_complete",
        projects_polled=len(projects),
        ones_found=ones_found_total,
        ones_processed=total_ones,
        jira_found=jira_found_total,
        jira_processed=total_jira,
    )
    return {
        "projects_polled": len(projects),
        "lookback_minutes": lookback_minutes,
        "ones_found": ones_found_total,
        "ones_processed": total_ones,
        "jira_found": jira_found_total,
        "jira_processed": total_jira,
    }
