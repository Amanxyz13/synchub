"""
backend/app/sync/loop_guard.py
--------------------------------
Prevents infinite sync loops.

The problem: When our service writes to Jira, Jira fires a webhook back to us.
If we process that webhook, we'd write to ONES, which fires another event, etc.

Two-layer defence:
  Layer 1 — Label/marker check
    • Issues we create in Jira get label "synced-from-ones"
    • Issues we create in ONES get a custom field value "synced-by-jira"
    • On event received, check for these markers → if present, WE created it → skip

  Layer 2 — Write debounce (in-memory TTL set)
    • After writing to any system, store the ID in a TTL set for N seconds
    • If an event arrives for that ID within the TTL → skip
    • Protects against race conditions the label check can't catch
"""

from __future__ import annotations

import time
from collections import defaultdict
from threading import Lock

from app.utils.logger import get_logger

logger = get_logger(__name__)

# ── In-Memory Debounce Store ───────────────────────────────────────────────────

class _DebounceStore:
    """
    Thread-safe in-memory store that marks IDs as "recently written by us".
    Each entry expires after `ttl_seconds`.

    In a multi-instance deployment (multiple Cloud Run pods), this in-memory
    store won't be shared. For that case, Layer 1 (labels) is the primary guard.
    """

    def __init__(self) -> None:
        # {id: expiry_timestamp}
        self._store: dict[str, float] = {}
        self._lock = Lock()

    @staticmethod
    def _build_key(system: str, item_id: str, scope: str | int | None = None) -> str:
        if scope is not None and str(scope) != "":
            return f"{system}:{scope}:{item_id}"
        return f"{system}:{item_id}"

    def mark(self, system: str, item_id: str, ttl_seconds: int = 60, scope: str | int | None = None) -> None:
        """Mark an ID as recently written by us."""
        key = self._build_key(system, item_id, scope)
        expiry = time.monotonic() + ttl_seconds
        with self._lock:
            self._store[key] = expiry
        logger.debug("loop_guard_mark", system=system, id=item_id, scope=scope, ttl=ttl_seconds)

    def is_marked(self, system: str, item_id: str, scope: str | int | None = None) -> bool:
        """Return True if this ID is still within the debounce window."""
        key = self._build_key(system, item_id, scope)
        with self._lock:
            expiry = self._store.get(key)
            if expiry is None and scope is not None:
                # Backward-compatible check for unscoped key
                key = self._build_key(system, item_id, None)
                expiry = self._store.get(key)
            if expiry is None:
                return False
            if time.monotonic() > expiry:
                # Expired — clean up
                del self._store[key]
                return False
            return True

    def cleanup(self) -> int:
        """Remove all expired entries. Call periodically."""
        now = time.monotonic()
        with self._lock:
            expired = [k for k, v in self._store.items() if v < now]
            for k in expired:
                del self._store[k]
        return len(expired)


# Module-level singleton
_debounce = _DebounceStore()


# ── Public API ────────────────────────────────────────────────────────────────

def mark_written(system: str, item_id: str, ttl_seconds: int = 60, scope: str | int | None = None) -> None:
    """
    Call this AFTER writing to a system.
    Marks the item so we skip the bounce-back event.

    system: "ones" or "jira"
    item_id: the ONES UUID or Jira issue key
    scope: optional connection_id or project_pair_id to isolate multi-connector instances
    """
    _debounce.mark(system, item_id, ttl_seconds, scope=scope)


def is_our_write(system: str, item_id: str, scope: str | int | None = None) -> bool:
    """
    Returns True if we recently wrote to this item (it's a bounce-back we should skip).
    """
    return _debounce.is_marked(system, item_id, scope=scope)


def check_jira_issue_is_ours(issue: dict, our_label: str = "synced-from-ones") -> bool:
    """
    Layer 1 guard for Jira: check if a Jira issue was created by us.
    We add our marker label when creating/updating Jira issues.

    Returns True if we should SKIP processing this event.
    """
    labels: list[str] = issue.get("fields", {}).get("labels", [])
    if our_label in labels:
        logger.debug(
            "loop_guard_jira_label_hit",
            key=issue.get("key"),
            label=our_label,
        )
        return True
    return False


def check_ones_issue_is_ours(issue: dict, marker_field_uuid: str) -> bool:
    """
    Layer 1 guard for ONES: check if an issue was created by us.
    We store "_sync_source" = "jira" in a custom field when creating ONES issues.

    Returns True if we should SKIP processing this event.
    """
    custom_fields: list[dict] = issue.get("custom_fields", [])
    for cf in custom_fields:
        if cf.get("field_uuid") == marker_field_uuid:
            if cf.get("value") == "jira":
                logger.debug(
                    "loop_guard_ones_field_hit",
                    issue=issue.get("uuid"),
                    marker_field=marker_field_uuid,
                )
                return True
    return False


def should_skip_event(
    source: str,
    item_id: str,
    raw_issue: dict | None = None,
    ones_marker_field_uuid: str | None = None,
    jira_marker_label: str = "synced-from-ones",
    scope: str | int | None = None,
) -> bool:
    """
    Master loop guard check. Call at the start of every sync event processing.

    Args:
        source: "ones" or "jira" (where the event came from)
        item_id: ONES UUID or Jira issue key
        raw_issue: the raw issue dict from the event payload (for label/field check)
        ones_marker_field_uuid: UUID of the custom field in ONES used as marker
        jira_marker_label: label name used to mark Jira issues we created
        scope: optional connection_id / project_pair_id for multi-connector isolation

    Returns True if the event should be skipped (it's our own write bouncing back).
    """
    # Layer 2: debounce check (fastest)
    if is_our_write(source, item_id, scope=scope):
        logger.info(
            "loop_guard_debounce_skip",
            source=source,
            id=item_id,
            scope=scope,
        )
        return True

    # Layer 1: label/field check (requires the issue payload)
    if raw_issue:
        if source == "jira":
            if check_jira_issue_is_ours(raw_issue, jira_marker_label):
                return True
        elif source == "ones" and ones_marker_field_uuid:
            if check_ones_issue_is_ours(raw_issue, ones_marker_field_uuid):
                return True

    return False
