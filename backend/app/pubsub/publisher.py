"""
backend/app/pubsub/publisher.py
---------------------------------
Google Cloud Pub/Sub publisher.

Publishes sync events to the Pub/Sub topic so the Worker
service can process them asynchronously.

In development (no GCP), events are processed inline (fallback in webhooks/handlers.py).
In production, this sends the event to Pub/Sub and returns immediately.
"""

from __future__ import annotations

import json
import base64
from typing import Any

from app.config import get_settings
from app.utils.logger import get_logger

logger = get_logger(__name__)

# Lazy-init the Pub/Sub client to avoid import errors when google-cloud-pubsub
# is not installed in development
_publisher = None


def _get_publisher():
    global _publisher
    if _publisher is None:
        from google.cloud import pubsub_v1  # type: ignore
        _publisher = pubsub_v1.PublisherClient()
    return _publisher


async def publish_event(event: dict[str, Any]) -> str | None:
    """
    Publish a sync event to Cloud Pub/Sub.

    Returns the message ID if successful, None if Pub/Sub is not configured.

    The event dict should contain:
      - source: "ones" | "jira"
      - event_type: "created" | "updated" | "deleted"
      - ones_id or jira_key
      - raw_payload: the original webhook body
    """
    settings = get_settings()

    project_id = getattr(settings, "PUBSUB_PROJECT_ID", None) or getattr(settings, "pubsub_project_id", None)
    topic_id = getattr(settings, "PUBSUB_TOPIC_ID", None) or getattr(settings, "pubsub_topic_id", None)

    if not project_id or not topic_id:
        logger.debug("pubsub_not_configured_skipping")
        return None

    try:
        publisher = _get_publisher()
        topic_path = publisher.topic_path(project_id, topic_id)

        # Serialize event to JSON bytes
        message_data = json.dumps(event, default=str).encode("utf-8")

        # Pub/Sub attributes for filtering (optional)
        attributes = {
            "source": event.get("source", ""),
            "event_type": event.get("event_type", ""),
        }

        future = publisher.publish(topic_path, message_data, **attributes)
        message_id = future.result(timeout=10)

        logger.info(
            "pubsub_published",
            topic=settings.pubsub_topic_id,
            message_id=message_id,
            source=event.get("source"),
            event_type=event.get("event_type"),
        )
        return message_id

    except Exception as exc:
        logger.error("pubsub_publish_failed", error=str(exc), event=str(event)[:200])
        raise
