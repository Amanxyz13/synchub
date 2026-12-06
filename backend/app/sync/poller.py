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


async def _update_poll_state(
    db: AsyncSession,
    source: str,
    project_id: str,
    count: int,
    connection_id: int | None = None,
) -> None:
    try:
        stmt = select(PollState).where(
            PollState.source == source,
            PollState.project_id == project_id,
            PollState.connection_id == connection_id if connection_id is not None else PollState.connection_id.is_(None),
        )
        res = await db.execute(stmt)
        ps = res.scalars().first()
        now = datetime.now(timezone.utc)
        if ps:
            ps.last_polled_at = now
            ps.last_event_count = count
        else:
            ps = PollState(
                source=source,
                connection_id=connection_id,
                project_id=project_id,
                last_polled_at=now,
                last_event_count=count,
            )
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
        left_platform = (getattr(project, "source_platform", "ones") or "ones").lower()
        right_platform = (getattr(project, "target_platform", "jira") or "jira").lower()

        left_label = project.ones_project_name or project.ones_project_uuid
        bridge_label = f"Bridge #{project.id} [{left_platform.upper()}:{left_label} <-> {right_platform.upper()}:{project.jira_project_key}]"

        sides_to_poll: list[tuple[str, str, Any, str, str | None]] = []
        if direction in ("both", "ones_to_jira", "a_to_b"):
            sides_to_poll.append((
                "a",
                left_platform,
                project.ones_connection,
                project.ones_project_uuid,
                project.ones_issue_type,
            ))
        if direction in ("both", "jira_to_ones", "b_to_a"):
            sides_to_poll.append((
                "b",
                right_platform,
                project.jira_connection,
                project.jira_project_key,
                project.jira_issue_type,
            ))

        for side, platform, conn, proj_id, issue_type in sides_to_poll:
            conn_id = conn.id if conn else (project.ones_connection_id if side == "a" else project.jira_connection_id)
            if platform == "ones":
                try:
                    async with ONESClient(connection=conn) as ones:
                        issues = await ones.list_issues_since(
                            project_uuid=proj_id,
                            since_ts_ms=since_ms,
                            issue_type=issue_type,
                        )

                    ones_found_total += len(issues)
                    await _update_poll_state(db, "ones", proj_id, len(issues), connection_id=conn_id)
                    if issues:
                        logger.info(
                            "poll_ones_issues",
                            message=f"{bridge_label} Side {side.upper()} (ONES): found {len(issues)} recent update(s)",
                            project=proj_id,
                            project_pair_id=project.id,
                            side=side,
                            count=len(issues),
                        )

                    for issue in issues:
                        issue_uuid = issue.get("uuid", "")
                        if not issue_uuid:
                            continue

                        event = {
                            "source": "ones",
                            "side": side,
                            "event_type": "updated",
                            "ones_id": issue_uuid,
                            "ones_project_uuid": proj_id,
                            "project_pair_id": project.id,
                            "ones_connection_id": project.ones_connection_id,
                            "jira_connection_id": project.jira_connection_id,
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
                    logger.error("poll_ones_failed", project=proj_id, error=str(exc))

            elif platform == "jira":
                try:
                    jql = f'project = {proj_id} AND updated >= "{since_jql}" ORDER BY updated DESC'
                    async with JiraClient(connection=conn) as jira:
                        jira_issues = await jira.search_issues(
                            jql=jql,
                            max_results=50,
                        )

                    jira_found_total += len(jira_issues)
                    await _update_poll_state(db, "jira", proj_id, len(jira_issues), connection_id=conn_id)
                    if jira_issues:
                        logger.info(
                            "poll_jira_issues",
                            message=f"{bridge_label} Side {side.upper()} (Jira): found {len(jira_issues)} recent update(s)",
                            project=proj_id,
                            project_pair_id=project.id,
                            side=side,
                            count=len(jira_issues),
                        )

                    for ji in jira_issues:
                        key = ji.get("key", "")
                        if not key:
                            continue

                        event = {
                            "source": "jira",
                            "side": side,
                            "event_type": "updated",
                            "jira_key": key,
                            "jira_project_key": proj_id,
                            "project_pair_id": project.id,
                            "ones_connection_id": project.ones_connection_id,
                            "jira_connection_id": project.jira_connection_id,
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
                    logger.error("poll_jira_failed", project=proj_id, error=str(exc))

    if len(projects) == 0:
        summary_msg = "No active bridges enabled; nothing to poll"
    elif ones_found_total == 0 and jira_found_total == 0:
        summary_msg = f"Checked {len(projects)} active bridge(s); no recent changes"
    else:
        summary_msg = (
            f"Checked {len(projects)} bridge(s): "
            f"ONES {ones_found_total} found / {total_ones} handled, "
            f"Jira {jira_found_total} found / {total_jira} handled"
        )

    logger.info(
        "poll_complete",
        summary=summary_msg,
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
