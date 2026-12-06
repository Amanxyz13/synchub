"""
backend/app/webhooks/handlers.py
----------------------------------
Webhook endpoint handlers for ONES and Jira events.

These handlers MUST respond within a few seconds.
All heavy processing is offloaded to Cloud Pub/Sub → Worker (or background tasks in local mode).

Flow:
  1. Receive HTTP POST
  2. Perform handshake / ping verification if applicable (e.g. ONES {"id": "..."})
  3. Perform Layer 1 Loop Guard (drop events caused by our own service account)
  4. Parse event details (created / updated / deleted / comment)
  5. Offload to Pub/Sub or async background worker
  6. Return 200 immediately
"""

from __future__ import annotations

import json
import time
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db.database import get_db
from app.pubsub.publisher import publish_event
from app.sync.engine import process_jira_event, process_ones_event
from app.sync.loop_guard import is_our_write
from app.utils.logger import get_logger

router = APIRouter(tags=["webhooks"])
logger = get_logger(__name__)


# ── ONES Webhook Handlers ─────────────────────────────────────────────────────

@router.post("/webhooks/ones", status_code=status.HTTP_200_OK)
@router.post("/api/webhooks/ones", status_code=status.HTTP_200_OK)
@router.post("/webhook/ones", status_code=status.HTTP_200_OK)
@router.post("/webhooks/ones/{connection_id}", status_code=status.HTTP_200_OK)
@router.post("/api/webhooks/ones/{connection_id}", status_code=status.HTTP_200_OK)
async def ones_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    connection_id: int | None = None,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Receives ONES App and OpenAPI webhook callbacks (optionally scoped to a Connection ID).
    Handles:
      1. Ping / Handshake verification: ONES sends {"id": "..."} upon registration,
         and expects {"id": payload["id"]} returned immediately with HTTP 200.
      2. Event batches: ONES sends {"messages": [{event_name, task_uuid, raw_message, ...}]}.
      3. Legacy / App event format: {"eventType": "...", "data": {"issue": ...}}.
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    # 1. Ping Handshake Verification
    # When registering or testing a webhook in ONES, ONES sends: {"id": "..."}
    # The server MUST respond with {"id": payload["id"]} or ONES marks the webhook failed.
    if isinstance(body, dict) and "id" in body and not body.get("messages") and not body.get("eventType"):
        ping_id = body.get("id")
        logger.info("ones_webhook_ping_handshake", ping_id=ping_id, connection_id=connection_id)
        return {"id": ping_id}

    settings = get_settings()
    service_user_id = settings.ONES_USER_ID
    if connection_id is not None:
        from app.db.models import Connection
        conn = await db.get(Connection, connection_id)
        if conn and conn.username:
            service_user_id = conn.username

    events_to_process: list[dict[str, Any]] = []

    # 2. Parse ONES OpenAPI / Enterprise Webhook format (Format A: messages list)
    messages = body.get("messages")
    if isinstance(messages, list) and messages:
        for msg in messages:
            event_name = str(msg.get("event_name", ""))
            event_type = str(msg.get("event_type", ""))
            raw_msg = msg.get("raw_message", {})

            task_uuid = msg.get("task_uuid") or raw_msg.get("ref_id") or ""
            project_uuid = msg.get("project_uuid") or raw_msg.get("project_uuid") or ""
            user_uuid = msg.get("user_uuid") or raw_msg.get("user_uuid") or ""

            if not task_uuid:
                continue

            # Layer 1 Loop Guard: Check if the actor was SyncHub service account
            if service_user_id and user_uuid == service_user_id:
                logger.info(
                    "ones_webhook_skip_self_user",
                    user_uuid=user_uuid,
                    task_uuid=task_uuid,
                    connection_id=connection_id,
                    reason="Triggered by ONES service account",
                )
                continue

            # Layer 2 Loop Guard: Check debounce store (recently written by SyncHub)
            if is_our_write("ones", task_uuid):
                logger.info("ones_webhook_skip_debounce", task_uuid=task_uuid)
                continue

            # Map event type
            if "comment" in event_name.lower() or "comment" in event_type.lower() or "message" in event_type.lower():
                internal_event = "comment_created"
            elif "create" in event_name.lower():
                internal_event = "created"
            elif "delete" in event_name.lower():
                internal_event = "deleted"
            else:
                internal_event = "updated"

            ev_dict: dict[str, Any] = {
                "source": "ones",
                "event_type": internal_event,
                "ones_id": task_uuid,
                "ones_project_uuid": project_uuid,
                "user_uuid": user_uuid,
                "raw_payload": msg,
                "received_at": int(time.time() * 1000),
            }
            if connection_id is not None:
                ev_dict["ones_connection_id"] = connection_id
            events_to_process.append(ev_dict)

    # 3. Parse Legacy / Direct App event format (Format B)
    elif "data" in body or "eventType" in body:
        event_type = str(body.get("eventType", ""))
        issue_data = body.get("data", {}).get("issue", {})
        ones_id = issue_data.get("uuid", "")
        ones_project_uuid = issue_data.get("project_uuid", body.get("data", {}).get("project_uuid", ""))

        if ones_id and not is_our_write("ones", ones_id):
            if "created" in event_type:
                internal_event = "created"
            elif "deleted" in event_type:
                internal_event = "deleted"
            elif "comment" in event_type:
                internal_event = "comment_created"
            else:
                internal_event = "updated"

            ev_dict = {
                "source": "ones",
                "event_type": internal_event,
                "ones_id": ones_id,
                "ones_project_uuid": ones_project_uuid,
                "raw_payload": body,
                "received_at": int(time.time() * 1000),
            }
            if connection_id is not None:
                ev_dict["ones_connection_id"] = connection_id
            events_to_process.append(ev_dict)

    if not events_to_process:
        logger.info("ones_webhook_no_actionable_events", payload_preview=str(body)[:200])
        return {"status": "ignored", "reason": "no actionable events"}

    logger.info("ones_webhook_enqueuing", count=len(events_to_process))

    has_pubsub = bool(
        getattr(settings, "PUBSUB_TOPIC_ID", None)
        and getattr(settings, "PUBSUB_PROJECT_ID", None)
        and getattr(settings, "ENVIRONMENT", "") == "production"
    )

    for ev in events_to_process:
        if has_pubsub:
            await publish_event(ev)
        else:
            background_tasks.add_task(_process_ones_inline, ev)

    return {"status": "accepted", "processed": len(events_to_process)}


async def _process_ones_inline(event: dict) -> None:
    """Process ONES event inline (local / dev mode without GCP Pub/Sub)."""
    from app.db.database import AsyncSessionLocal
    async with AsyncSessionLocal() as db:
        try:
            await process_ones_event(event, db)
            await db.commit()
        except Exception as exc:
            await db.rollback()
            logger.error("ones_inline_processing_failed", error=str(exc))


# ── Jira Webhook Handlers ─────────────────────────────────────────────────────

@router.post("/webhooks/jira", status_code=status.HTTP_200_OK)
@router.post("/api/webhooks/jira", status_code=status.HTTP_200_OK)
@router.post("/webhook/jira", status_code=status.HTTP_200_OK)
@router.post("/webhooks/jira/{connection_id}", status_code=status.HTTP_200_OK)
@router.post("/api/webhooks/jira/{connection_id}", status_code=status.HTTP_200_OK)
async def jira_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    connection_id: int | None = None,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Receives Jira webhook events (Data Center & Cloud), optionally scoped to a Connection ID.
    Register URL in Jira Admin → System → Advanced → WebHooks.
    Supports: issue_created, issue_updated, issue_deleted, comment_created.
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    webhook_event = str(body.get("webhookEvent", ""))
    issue = body.get("issue", {})
    jira_key = issue.get("key", "")
    jira_project_key = issue.get("fields", {}).get("project", {}).get("key", "")

    # Layer 1 Loop Guard: Check actor / user
    user = body.get("user", {})
    actor_username = (
        user.get("name")
        or user.get("key")
        or user.get("emailAddress", "")
        or ""
    ).lower()

    settings = get_settings()
    configured_jira_user = (settings.JIRA_EMAIL or "").lower()
    if connection_id is not None:
        from app.db.models import Connection
        conn = await db.get(Connection, connection_id)
        if conn and conn.username:
            configured_jira_user = conn.username.lower()

    # Drop immediately if this action was performed by the SyncHub service account
    if configured_jira_user and (
        configured_jira_user in actor_username
        or actor_username in configured_jira_user
        or (configured_jira_user.split("@")[0] and configured_jira_user.split("@")[0] in actor_username)
    ):
        logger.info(
            "jira_webhook_skipped_self_sync",
            jira_key=jira_key,
            actor=actor_username,
            connection_id=connection_id,
            reason="Triggered by SyncHub service account",
        )
        return {"status": "ignored", "reason": "self-sync"}

    if not jira_key:
        logger.warning("jira_webhook_missing_key", event=webhook_event)
        return {"status": "ignored", "reason": "missing issue key"}

    # Layer 2 Loop Guard: In-memory debounce
    if is_our_write("jira", jira_key):
        logger.info("jira_webhook_skip_debounce", jira_key=jira_key)
        return {"status": "ignored", "reason": "debounce"}

    # Layer 3 Loop Guard: Marker label
    labels = issue.get("fields", {}).get("labels", [])
    if "synced-from-ones" in labels:
        logger.info("jira_webhook_skip_marker_label", jira_key=jira_key)
        return {"status": "ignored", "reason": "marker_label"}

    logger.info(
        "jira_webhook_received",
        webhook_event=webhook_event,
        jira_key=jira_key,
        project=jira_project_key,
        connection_id=connection_id,
    )

    # Map event type
    if "created" in webhook_event:
        internal_event = "created"
    elif "deleted" in webhook_event:
        internal_event = "deleted"
    elif "comment" in webhook_event:
        internal_event = "comment_created"
    else:
        internal_event = "updated"

    event: dict[str, Any] = {
        "source": "jira",
        "event_type": internal_event,
        "jira_key": jira_key,
        "jira_project_key": jira_project_key,
        "raw_issue": issue,
        "raw_payload": body,
        "received_at": int(time.time() * 1000),
    }
    if connection_id is not None:
        event["jira_connection_id"] = connection_id

    has_pubsub = bool(
        getattr(settings, "PUBSUB_TOPIC_ID", None)
        and getattr(settings, "PUBSUB_PROJECT_ID", None)
        and getattr(settings, "ENVIRONMENT", "") == "production"
    )

    if has_pubsub:
        await publish_event(event)
    else:
        background_tasks.add_task(_process_jira_inline, event)

    return {"status": "accepted"}


async def _process_jira_inline(event: dict) -> None:
    """Process Jira event inline (local / dev mode without GCP Pub/Sub)."""
    from app.db.database import AsyncSessionLocal
    async with AsyncSessionLocal() as db:
        try:
            await process_jira_event(event, db)
            await db.commit()
        except Exception as exc:
            await db.rollback()
            logger.error("jira_inline_processing_failed", error=str(exc))


# ── Worker (Pub/Sub Push) ─────────────────────────────────────────────────────

@router.post("/webhooks/worker", tags=["internal"])
@router.post("/api/webhooks/worker", tags=["internal"])
async def pubsub_worker(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Cloud Pub/Sub push subscription endpoint.
    Pub/Sub delivers messages here as HTTP POSTs for async background workers.
    """
    try:
        envelope = await request.json()
        message = envelope.get("message", {})
        import base64
        data_bytes = base64.b64decode(message.get("data", ""))
        event = json.loads(data_bytes)
    except Exception as exc:
        logger.error("pubsub_decode_failed", error=str(exc))
        raise HTTPException(status_code=400, detail="Invalid Pub/Sub message")

    source = event.get("source", "")
    logger.info("pubsub_worker_received", source=source, event_type=event.get("event_type"))

    try:
        if source == "ones":
            await process_ones_event(event, db)
        elif source == "jira":
            await process_jira_event(event, db)
        else:
            logger.warning("pubsub_unknown_source", source=source)

        await db.commit()
        return {"status": "processed"}

    except Exception as exc:
        await db.rollback()
        logger.error("pubsub_worker_failed", error=str(exc), event=str(event)[:200])
        raise HTTPException(status_code=500, detail=str(exc))


# ── Internal Poll Trigger ──────────────────────────────────────────────────────

@router.get("/webhooks/poll", tags=["internal"])
@router.post("/webhooks/poll", tags=["internal"])
@router.get("/api/webhooks/poll", tags=["internal"])
@router.post("/api/webhooks/poll", tags=["internal"])
@router.post("/api/sync/poll", tags=["internal"])
@router.get("/api/sync/poll", tags=["internal"])
async def trigger_poll(
    background_tasks: BackgroundTasks,
    sync: bool = Query(False, description="Run synchronously and wait for result"),
    lookback_minutes: int = Query(15, ge=1, le=1440, description="Lookback window in minutes"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """
    Triggered by Cloud Scheduler, cron heartbeat, or admin UI to poll ONES and Jira.
    If sync=True, runs synchronously and returns full result metrics immediately.
    """
    if sync:
        from app.sync.poller import poll_all_projects
        logger.info("poll_sync_started", lookback_minutes=lookback_minutes)
        result = await poll_all_projects(db, lookback_minutes=lookback_minutes)
        return {"status": "completed", "result": result}

    background_tasks.add_task(_run_poll, lookback_minutes)
    logger.info("poll_triggered", lookback_minutes=lookback_minutes)
    return {"status": "polling_started", "lookback_minutes": lookback_minutes}


async def _run_poll(lookback_minutes: int = 15) -> None:
    """Run polling scan across all enabled project pairs in background."""
    from app.db.database import AsyncSessionLocal
    from app.sync.poller import poll_all_projects
    async with AsyncSessionLocal() as db:
        try:
            await poll_all_projects(db, lookback_minutes=lookback_minutes)
            await db.commit()
        except Exception as exc:
            await db.rollback()
            logger.error("poll_failed", error=str(exc))
