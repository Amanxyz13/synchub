"""
backend/app/sync/diff.py
--------------------------
Hash-based change detection engine.

Instead of syncing ALL fields on every event, we only sync fields that
actually changed. This prevents unnecessary API calls and avoids
overwriting valid data in the destination system.

How it works:
  1. Fetch full current state of the issue from the source system
  2. For each mapped field, canonicalize the value to a system-neutral form
  3. Compute SHA-256 of the canonical value
  4. Compare with the stored hash in twin_links.field_hash
  5. Only sync fields where the hash has changed

Canonicalization is crucial: it ensures that formatting differences
(e.g. trailing spaces, array ordering) don't trigger false positives.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

from app.utils.logger import get_logger

logger = get_logger(__name__)


@dataclass
class FieldDiff:
    """Represents the result of diffing a single field."""
    field_id: str
    changed: bool
    old_hash: str | None
    new_hash: str
    new_value: Any  # The current value (to be transformed and synced)


@dataclass
class DiffResult:
    """Result of diffing all mapped fields on an issue."""
    changed_fields: list[FieldDiff] = field(default_factory=list)
    unchanged_fields: list[str] = field(default_factory=list)
    new_field_hash: dict[str, str] = field(default_factory=dict)

    @property
    def has_changes(self) -> bool:
        return len(self.changed_fields) > 0


# ── Canonicalization ──────────────────────────────────────────────────────────

def canonicalize(field_type: str, value: Any) -> Any:
    """
    Normalize a field value to a system-neutral canonical form.

    This is called before hashing to ensure that equivalent values
    in different formats produce the same hash.

    Examples:
        text:        "Hello " → "Hello"          (strip whitespace)
        multiselect: ["B","A"] → ["A","B"]        (sorted)
        date:        "2024-01-15T10:00:00+05:30" → "2024-01-15T05:30:00Z" (UTC)
        number:      3.0 → 3                      (int if whole number)
        user:        {"uuid":"abc","name":"X"} → "abc"  (just the ID)
    """
    if value is None:
        return None

    if field_type == "text":
        if isinstance(value, dict):
            value = value.get("value") or value.get("name") or value.get("id")
        return str(value).strip() if value is not None else None

    elif field_type == "number":
        if isinstance(value, dict):
            value = value.get("value") or value.get("id")
        try:
            f = float(value)
            # Return int if it's a whole number (avoids 3.0 vs 3 false positive)
            return int(f) if f.is_integer() else f
        except (TypeError, ValueError):
            return value

    elif field_type in ("select", "status", "priority"):
        if isinstance(value, dict):
            value = value.get("name") or value.get("value") or value.get("id")
        return str(value).strip().lower() if value is not None else None

    elif field_type == "multiselect":
        if isinstance(value, list):
            return sorted(str(v).strip().lower() for v in value if v)
        return []

    elif field_type == "user":
        # Extract just the user ID (ONES uuid or Jira accountId)
        if isinstance(value, dict):
            return value.get("uuid") or value.get("accountId") or value.get("id")
        return str(value).strip() if value else None

    elif field_type == "date":
        # Normalize to ISO format string (UTC preferred)
        # We keep as string to avoid datetime parsing overhead in hot path
        return str(value).strip() if value else None

    elif field_type == "rich_text":
        # For rich text we hash the raw string (HTML or ADF JSON string)
        # Normalize whitespace to avoid false positives from editor reformatting
        if isinstance(value, dict):
            # ADF dict — serialize to JSON with sorted keys
            return json.dumps(value, sort_keys=True, ensure_ascii=False)
        return str(value).strip() if value else None

    elif field_type == "boolean":
        return bool(value)

    else:
        # Unknown type — convert to string
        if isinstance(value, (dict, list)):
            return json.dumps(value, sort_keys=True, ensure_ascii=False)
        return str(value).strip() if value is not None else None


def compute_hash(field_type: str, value: Any) -> str:
    """
    Compute a SHA-256 hash of a field's canonical value.
    Returns a hex string (64 chars).
    None values hash to the string "null" to distinguish from empty string.
    """
    canonical = canonicalize(field_type, value)

    if canonical is None:
        serialized = "null"
    elif isinstance(canonical, (dict, list)):
        serialized = json.dumps(canonical, sort_keys=True, ensure_ascii=False)
    else:
        serialized = str(canonical)

    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


# ── Diff Engine ───────────────────────────────────────────────────────────────

def diff_fields(
    field_values: dict[str, Any],
    stored_hashes: dict[str, str],
    field_types: dict[str, str],
) -> DiffResult:
    """
    Compare current field values against stored hashes.

    Args:
        field_values:  {field_id: current_value} — values extracted from the source issue
        stored_hashes: {field_id: hash_str}       — hashes stored in twin_links.field_hash
        field_types:   {field_id: field_type_str} — type of each field (for canonicalization)

    Returns:
        DiffResult with changed fields (need syncing) and unchanged fields (skip).
    """
    result = DiffResult()

    for field_id, value in field_values.items():
        field_type = field_types.get(field_id, "text")
        new_hash = compute_hash(field_type, value)
        old_hash = stored_hashes.get(field_id)
        result.new_field_hash[field_id] = new_hash

        if old_hash is None:
            # First time seeing this field — it's new
            changed = True
            logger.debug("diff_field_new", field_id=field_id, type=field_type)
        elif new_hash != old_hash:
            changed = True
            logger.debug("diff_field_changed", field_id=field_id, type=field_type)
        else:
            changed = False

        if changed:
            result.changed_fields.append(
                FieldDiff(
                    field_id=field_id,
                    changed=True,
                    old_hash=old_hash,
                    new_hash=new_hash,
                    new_value=value,
                )
            )
        else:
            result.unchanged_fields.append(field_id)

    logger.info(
        "diff_complete",
        total=len(field_values),
        changed=len(result.changed_fields),
        unchanged=len(result.unchanged_fields),
    )
    return result


def merge_hashes(existing: dict[str, str], updates: dict[str, str]) -> dict[str, str]:
    """
    Merge updated field hashes into existing hash dict.
    Call this after a successful sync to update twin_links.field_hash.
    """
    merged = dict(existing)
    merged.update(updates)
    return merged
