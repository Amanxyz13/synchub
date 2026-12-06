"""
backend/app/sync/engine.py
----------------------------
The main sync orchestrator — the heart of SyncHub.

This module ties together all components:
  - Loop guard (prevent infinite bounces)
  - Twin link lookup (find the corresponding issue in the other system)
  - Full issue fetch (always fetch complete state after partial event)
  - Hash-based diff (only sync changed fields)
  - Field type transformations
  - Person reconciliation
  - Conflict resolution (ONES wins by default)
  - Write to destination API
  - Twin link / sync log updates

Entry points:
  process_ones_event(event) — called by the Pub/Sub worker for ONES events
  process_jira_event(event) — called by the Pub/Sub worker for Jira events
  process_poll_batch(source, issues) — called by the polling scheduler
"""

from __future__ import annotations

import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.config_loader import get_mapping_config
from app.connectors.jira.adf import html_to_adf, adf_to_html
from app.connectors.jira.client import JiraClient
from app.connectors.ones.client import ONESClient
from app.db.models import SyncLog, TwinLink
from app.db.repositories.project_pairs import ProjectPairRepository
from app.db.repositories.sync_logs import SyncLogRepository
from app.db.repositories.twin_links import TwinLinkRepository
from app.db.repositories.user_mappings import UserMappingRepository
from app.sync.diff import diff_fields, merge_hashes, compute_hash
from app.sync.loop_guard import mark_written, should_skip_event
from app.utils.logger import get_logger

logger = get_logger(__name__)


def _format_db_field_mappings(field_mappings: list[Any]) -> list[dict]:
    """Convert DB FieldMapping ORM objects to the dict schema used by sync engine."""
    res = []
    for fm in field_mappings:
        if not fm.enabled:
            continue
        vmap_o2j = {}
        vmap_j2o = {}
        for vm in (fm.value_mappings or []):
            vmap_o2j[str(vm.ones_value)] = str(vm.jira_value)
            vmap_j2o[str(vm.jira_value)] = str(vm.ones_value)
        res.append({
            "field_id": fm.field_id,
            "label": fm.label,
            "ones_field": fm.ones_field,
            "ones_field_uuid": fm.ones_field_uuid,
            "jira_field": fm.jira_field,
            "jira_field_id": fm.jira_field_id,
            "field_type": fm.field_type,
            "direction": fm.direction,
            "enabled": fm.enabled,
            "options": fm.options or {},
            "conflict_resolution": (fm.options or {}).get("conflict_resolution", "last_write_wins"),
            "value_map": {
                "ones_to_jira": vmap_o2j,
                "jira_to_ones": vmap_j2o,
            }
        })
    return res


def _get_system_hashes(field_hash: Any, system: str) -> dict[str, str]:
    """
    Extract system-specific hashes ('ones' or 'jira') from twin.field_hash.
    Supports backward compatibility with older flat dict structures.
    """
    if not isinstance(field_hash, dict):
        return {}
    if "ones" in field_hash or "jira" in field_hash:
        val = field_hash.get(system)
        return dict(val) if isinstance(val, dict) else {}
    return dict(field_hash)


def _build_user_map(
    all_users: list[Any],
    direction: str,
    ones_conn_id: int | None = None,
    jira_conn_id: int | None = None,
) -> dict[str, str]:
    """Build lookup map prioritizing connection-scoped user mappings over global defaults."""
    user_map: dict[str, str] = {}
    scored: list[tuple[int, Any]] = []
    for u in all_users:
        u_ones_c = getattr(u, "ones_connection_id", None)
        u_jira_c = getattr(u, "jira_connection_id", None)
        score = 0
        if ones_conn_id is not None and u_ones_c == ones_conn_id:
            score += 2
        elif u_ones_c is not None and ones_conn_id is not None and u_ones_c != ones_conn_id:
            continue
        if jira_conn_id is not None and u_jira_c == jira_conn_id:
            score += 2
        elif u_jira_c is not None and jira_conn_id is not None and u_jira_c != jira_conn_id:
            continue
        scored.append((score, u))

    scored.sort(key=lambda item: item[0])
    for _, u in scored:
        if direction == "ones_to_jira":
            user_map[f"ones:{u.ones_uuid}"] = u.jira_account_id
        else:
            user_map[f"jira:{u.jira_account_id}"] = u.ones_uuid
    return user_map


# ── Field Value Extraction ────────────────────────────────────────────────────

def _extract_ones_fields(issue: dict, field_mappings: list[dict]) -> dict[str, Any]:
    """Extract mapped field values from a ONES issue dict."""
    values: dict[str, Any] = {}
    field_map: dict[str, Any] = {
        cf["field_uuid"]: cf.get("value")
        for cf in issue.get("custom_fields", [])
        if "field_uuid" in cf
    }

    # Also extract OpenAPI v2 fieldValues array
    for fv in issue.get("fieldValues", []):
        fid = fv.get("fieldID")
        if fid:
            field_map[fid] = fv.get("value")

    for fm in field_mappings:
        field_id = fm["field_id"]
        ones_field = fm.get("ones_field")
        ones_field_uuid = fm.get("ones_field_uuid")

        # Target-only fallback/default rule (no ONES source field configured)
        if not ones_field and not ones_field_uuid:
            values[field_id] = None
            continue

        val = None
        if ones_field_uuid and ones_field_uuid in field_map:
            val = field_map[ones_field_uuid]
        elif ones_field and ones_field in field_map:
            val = field_map[ones_field]
        elif ones_field and ones_field in issue:
            val = issue.get(ones_field)
        elif ones_field_uuid and ones_field_uuid in issue:
            val = issue.get(ones_field_uuid)
        elif field_id in field_map:
            val = field_map[field_id]
        elif field_id in issue:
            val = issue.get(field_id)

        # Common alias fallbacks
        if val is None:
            if ones_field in ("summary", "name", "title") or ones_field_uuid in ("summary", "name", "title") or field_id in ("summary", "title"):
                val = issue.get("title") or issue.get("summary") or issue.get("name")
            elif ones_field in ("description", "desc") or ones_field_uuid in ("description", "desc") or field_id == "description":
                val = issue.get("description") or issue.get("desc")

        values[field_id] = val

    return values


def _extract_jira_fields(issue: dict, field_mappings: list[dict], *, side: str = "b") -> dict[str, Any]:
    """Extract mapped field values from a Jira issue dict for Side A ('a') or Side B ('b')."""
    values: dict[str, Any] = {}
    fields = issue.get("fields", {})

    for fm in field_mappings:
        field_id = fm["field_id"]
        if side == "a":
            raw_key = fm.get("ones_field_uuid") or fm.get("ones_field")
        else:
            raw_key = fm.get("jira_field_id") or fm.get("jira_field")
        if not raw_key:
            values[field_id] = None
            continue

        # Handle dot notation: "priority.name" → fields["priority"]["name"]
        if raw_key and "." in raw_key:
            parts = raw_key.split(".")
            val = fields.get(parts[0])
            if isinstance(val, dict):
                val = val.get(parts[1])
            values[field_id] = val
        else:
            values[field_id] = fields.get(raw_key)

    return values


# ── Field Value Transformation ────────────────────────────────────────────────

def _transform_value(
    value: Any,
    field_type: str,
    direction: str,  # "ones_to_jira" or "jira_to_ones"
    field_mapping: dict,
    user_map: dict,
    summary: str = "",
) -> Any:
    """
    Transform a field value from the source system's format to the destination's.

    Handles:
      - Type-aware transformations (Text trim/casing/HTML stripping, Numeric casting, Date formatting, Boolean)
      - Fallback defaults for missing/empty values (preventing fallout)
      - Value_map lookups & user resolution
    """
    fm = field_mapping
    options = fm.get("options") or {}
    transform = options.get("transform", "direct")
    value_map: dict = fm.get("value_map", {}).get(direction, {})

    # Fallback Handling in case of fallout (empty, missing, null)
    if value is None or value == "":
        fallback = options.get("fallback_value")
        if fallback is not None and fallback != "":
            if fallback in ("[CURRENT_TIMESTAMP]", "[NOW]"):
                value = datetime.now(timezone.utc).isoformat()
            elif fallback in ("[SOURCE_SUMMARY]", "[SUMMARY]"):
                value = summary or "Synchronized item"
            else:
                value = fallback
        else:
            return None

    norm_type = (field_type or "text").lower()

    # 1. Text & String Transformations
    if norm_type in ("text", "string"):
        if value_map:
            mapped = value_map.get(str(value))
            if mapped is None:
                mapped = next(
                    (v for k, v in value_map.items() if k.lower() == str(value).lower()),
                    None,
                )
            if mapped is None:
                mapped = value_map.get("default") or value_map.get("*") or options.get("fallback_value")
            if mapped is not None:
                return mapped

        s = str(value)
        if transform == "trim":
            s = s.strip()
        elif transform == "uppercase":
            s = s.upper()
        elif transform == "lowercase":
            s = s.lower()
        elif transform == "capitalize":
            s = s.title()
        elif transform == "strip_html":
            s = re.sub(r"<[^>]+>", "", s).strip()

        prefix = options.get("prefix", "")
        suffix = options.get("suffix", "")
        if prefix or suffix:
            s = f"{prefix}{s}{suffix}"
        max_len = options.get("max_length")
        if max_len and len(s) > max_len:
            s = s[: max_len - 3] + "..."
        return s

    # 2. Rich Text (HTML / ADF)
    elif norm_type == "rich_text":
        if transform == "strip_html":
            raw_text = re.sub(r"<[^>]+>", "", str(value)).strip()
            if direction == "ones_to_jira":
                return html_to_adf(f"<p>{raw_text}</p>")
            return raw_text

        if direction == "ones_to_jira":
            html = value if isinstance(value, str) else ""
            return html_to_adf(html)
        else:
            if isinstance(value, str):
                return value
            adf = value if isinstance(value, dict) else {}
            return adf_to_html(adf)

    # 3. Select / Dropdown & Status
    elif norm_type in ("select", "status"):
        v_name = None
        v_id = None
        if isinstance(value, dict):
            v_name = value.get("name") or value.get("value")
            v_id = value.get("id")
            val_lookup = str(v_name or v_id or value)
        else:
            val_lookup = str(value)

        if value_map:
            mapped = value_map.get(val_lookup)
            if mapped is None and v_id:
                mapped = value_map.get(str(v_id))
            if mapped is None and v_name:
                mapped = value_map.get(str(v_name))
            if mapped is None:
                # Try case-insensitive match
                mapped = next(
                    (v for k, v in value_map.items() if k.lower() == val_lookup.lower() or (v_name and k.lower() == str(v_name).lower())),
                    None,
                )
            if mapped is None:
                mapped = value_map.get("default") or value_map.get("*") or options.get("fallback_value")
            res_val = mapped
        else:
            res_val = v_name or value

        return res_val

    # 4. Multiselect
    elif norm_type == "multiselect":
        if not isinstance(value, list):
            value = [value]
        if value_map:
            out = []
            for v in value:
                if v is None:
                    continue
                if isinstance(v, dict):
                    vn = str(v.get("name") or v.get("value") or "")
                    vi = str(v.get("id") or "")
                    mapped = value_map.get(vn) or value_map.get(vi)
                    if mapped is None and vn:
                        mapped = next((mv for mk, mv in value_map.items() if mk.lower() == vn.lower()), None)
                    out.append(mapped if mapped is not None else (vn or vi))
                else:
                    sv = str(v)
                    mapped = value_map.get(sv) or next((mv for mk, mv in value_map.items() if mk.lower() == sv.lower()), None)
                    out.append(mapped if mapped is not None else v)
            return out
        return [
            (v.get("name") or v.get("value") or v.get("id")) if isinstance(v, dict) else v
            for v in value
            if v is not None
        ]

    # 5. User Resolution
    elif norm_type == "user":
        # Resolve user ID across systems (or fall back to Transformation Window default ID)
        fallback_user = str(options.get("fallback_value") or "").strip()
        if direction == "ones_to_jira":
            ones_uuid = value.get("uuid") if isinstance(value, dict) else str(value)
            jira_account_id = user_map.get(f"ones:{ones_uuid}")
            if jira_account_id:
                return {"accountId": jira_account_id}
            if fallback_user:
                return {"accountId": fallback_user}
            logger.warning("user_not_mapped", ones_uuid=ones_uuid)
            return None  # will be skipped per on_missing_user config
        else:
            jira_user_id = (
                value.get("accountId")
                or value.get("name")
                or value.get("key")
                if isinstance(value, dict)
                else str(value)
            )
            ones_uuid = user_map.get(f"jira:{jira_user_id}")
            if ones_uuid:
                return {"uuid": ones_uuid} if isinstance(ones_uuid, str) else ones_uuid
            if fallback_user:
                return {"uuid": fallback_user}
            logger.warning("user_not_mapped_reverse", jira_account_id=jira_user_id)
            return None

    # 6. Numeric Casting
    elif norm_type in ("number", "integer", "float"):
        try:
            n = float(value)
            if transform == "float_to_int" or options.get("round_to_integer"):
                return int(round(n))
            elif transform in ("int_to_float", "float_to_double"):
                return float(n)
            elif transform == "round_2_decimals":
                return round(n, 2)
            elif transform == "abs":
                return abs(n)
            return n
        except (TypeError, ValueError):
            return None

    # 7. Date & Timestamp Conversion
    elif norm_type in ("date", "datetime"):
        if transform == "date_only":
            s_val = str(value)
            return s_val.split("T")[0] if "T" in s_val else s_val.split(" ")[0]
        elif transform == "ms_to_iso":
            try:
                ms = int(value)
                return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat()
            except Exception:
                return str(value)
        elif transform == "iso_to_ms":
            try:
                dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
                return int(dt.timestamp() * 1000)
            except Exception:
                return value
        return str(value) if value else None

    # 8. Boolean
    elif norm_type == "boolean":
        if transform == "invert":
            return not bool(value)
        if isinstance(value, str):
            lower = value.strip().lower()
            if lower in ("yes", "true", "1", "y"):
                return True
            if lower in ("no", "false", "0", "n"):
                return False
        return bool(value)

    else:
        return value


# ── Build Jira Payload ────────────────────────────────────────────────────────

def _build_jira_update_payload(
    changed_fields: list[dict],
    field_mappings_by_id: dict[str, dict],
    user_map: dict,
    *,
    target_side: str = "b",
    transform_direction: str = "ones_to_jira",
    source_is_jira: bool = False,
    summary: str = "",
) -> dict:
    """Build the 'fields' dict for a Jira issue update (supports ONES->Jira and Jira->Jira)."""
    payload: dict[str, Any] = {}

    for cf in changed_fields:
        field_id = cf["field_id"]
        fm = field_mappings_by_id.get(field_id, {})
        field_type = fm.get("field_type", "text")

        if field_type == "status":
            # Status is handled separately via Transitions API — skip here
            continue

        raw_val = cf["value"]
        # Normalize Jira source rich_text (ADF dict or plain text) into HTML before ones_to_jira transform
        if source_is_jira and (field_type or "").lower() == "rich_text" and raw_val is not None:
            if isinstance(raw_val, dict):
                raw_val = adf_to_html(raw_val)
            elif isinstance(raw_val, str):
                raw_val = f"<p>{raw_val}</p>" if not raw_val.strip().startswith("<") else raw_val

        transformed = _transform_value(
            value=raw_val,
            field_type=field_type,
            direction=transform_direction,
            field_mapping=fm,
            user_map=user_map,
            summary=summary,
        )
        if transformed is None:
            continue

        if target_side == "a":
            jira_key = fm.get("ones_field_uuid") or fm.get("ones_field")
        else:
            jira_key = fm.get("jira_field_id") or fm.get("jira_field")
        if not jira_key:
            continue

        # Normalize user dict when Jira->Jira outputs {"uuid": "..."} from jira_to_ones
        if field_type == "user" and isinstance(transformed, dict) and "uuid" in transformed and "accountId" not in transformed:
            transformed = {"accountId": transformed["uuid"]}

        # Format Jira select/option fields properly (DB-picker fields require raw scalar strings, not {"id": ...})
        is_scalar_jira = (fm.get("options") or {}).get("jira_value_format") == "scalar"
        if field_type in ("select", "option"):
            if is_scalar_jira:
                if isinstance(transformed, dict):
                    s = str(transformed.get("id") or transformed.get("value") or transformed.get("name") or "").strip()
                elif isinstance(transformed, (str, int)):
                    s = str(transformed).strip()
                else:
                    s = ""
                transformed = s if (s and s.lower() not in ("null", "none", "undefined")) else None
            elif isinstance(transformed, dict):
                val_id = str(transformed.get("id") or "").strip()
                val_str = str(transformed.get("value") or transformed.get("name") or "").strip()
                if val_id.lower() in ("null", "none", "undefined", "") and val_str.lower() in ("null", "none", "undefined", ""):
                    transformed = None
                elif val_str and not val_id:
                    transformed = {"value": val_str}
            elif isinstance(transformed, (str, int)):
                s = str(transformed).strip()
                if s and s.lower() not in ("null", "none", "undefined", ""):
                    transformed = {"id": s} if s.isdigit() else {"value": s}
                else:
                    transformed = None
            else:
                transformed = None
        elif field_type == "multiselect":
            if isinstance(transformed, list):
                res_list = []
                for item in transformed:
                    if is_scalar_jira:
                        s = str(item.get("id") or item.get("value") or item.get("name") if isinstance(item, dict) else item).strip()
                        if s:
                            res_list.append(s)
                    elif isinstance(item, dict) and ("id" in item or "value" in item):
                        res_list.append(item)
                    elif isinstance(item, (str, int)):
                        s = str(item).strip()
                        if s:
                            res_list.append({"id": s} if s.isdigit() else {"value": s})
                transformed = res_list
            elif isinstance(transformed, (str, int)):
                s = str(transformed).strip()
                if is_scalar_jira:
                    transformed = [s] if s else []
                else:
                    transformed = [{"id": s} if s.isdigit() else {"value": s}] if s else []

        if transformed is None:
            continue

        # For dot-notation fields like "priority.name", set the parent object
        if "." in jira_key:
            parts = jira_key.split(".", 1)
            parent = parts[0]
            child = parts[1]
            if parent not in payload:
                payload[parent] = {}
            payload[parent][child] = transformed
        else:
            payload[jira_key] = transformed

    return payload


def _build_ones_update_payload(
    changed_fields: list[dict],
    field_mappings_by_id: dict[str, dict],
    user_map: dict,
    *,
    summary: str = "",
) -> dict:
    """Build the payload dict for a ONES issue update."""
    standard: dict[str, Any] = {}
    custom: list[dict] = []
    field_values: list[dict] = []

    for cf in changed_fields:
        field_id = cf["field_id"]
        fm = field_mappings_by_id.get(field_id, {})
        field_type = fm.get("field_type", "text")

        transformed = _transform_value(
            value=cf["value"],
            field_type=field_type,
            direction="jira_to_ones",
            field_mapping=fm,
            user_map=user_map,
            summary=summary,
        )
        if transformed is None:
            continue

        ones_field_uuid = fm.get("ones_field_uuid")
        ones_field = fm.get("ones_field")

        if ones_field_uuid:
            custom.append({"field_uuid": ones_field_uuid, "value": transformed})
            field_values.append({"fieldID": ones_field_uuid, "value": transformed})
        elif ones_field:
            standard[ones_field] = transformed
            field_values.append({"fieldID": ones_field, "value": transformed})

        # Set root title if summary/title (case-insensitive)
        is_title = False
        if ones_field and str(ones_field).lower() in ("title", "summary", "name"):
            is_title = True
        elif ones_field_uuid and str(ones_field_uuid).lower() in ("title", "summary", "name"):
            is_title = True
        elif field_id and str(field_id).lower() in ("summary", "title", "name"):
            is_title = True

        if is_title and transformed:
            standard["title"] = str(transformed).strip()

        # Set status explicitly if this is a status field
        if field_type == "status" or field_id == "status" or (ones_field and str(ones_field).lower() == "status"):
            standard["status"] = transformed
            if not any(f.get("fieldID") == (ones_field_uuid or "status") for f in field_values):
                field_values.append({"fieldID": ones_field_uuid or "status", "value": transformed})

    payload = dict(standard)
    if custom:
        payload["custom_fields"] = custom
    if field_values:
        payload["fieldValues"] = field_values
    return payload


def _match_ones_option(raw_val: Any, options: list[dict]) -> tuple[Any, bool]:
    """Match a choice value against live ONES option UUIDs or display names."""
    if raw_val is None or raw_val == "":
        return raw_val, False
    s_raw = str(raw_val).strip()
    s_lower = s_raw.lower()
    for opt in options:
        uid = str(opt.get("uuid") or opt.get("id") or "").strip()
        if uid and uid == s_raw:
            return uid, True
    for opt in options:
        uid = str(opt.get("uuid") or opt.get("id") or "").strip()
        name = str(opt.get("name") or opt.get("value") or "").strip()
        if uid and name and name.lower() == s_lower:
            return uid, True
    return raw_val, False


async def _resolve_ones_option_uuids(
    ones_client: ONESClient,
    ones_project_uuid: str,
    ones_payload: dict[str, Any],
    field_mappings: list[dict],
    fields_skipped: list[str] | None = None,
    issue_type_uuid: str | None = None,
) -> None:
    """Resolve status/select option names in a ONES payload to live option UUIDs."""
    fm_by_key: dict[str, dict] = {}
    for fm in field_mappings:
        for k in (fm.get("ones_field_uuid"), fm.get("ones_field")):
            if k:
                fm_by_key[str(k)] = fm

    status_opts: list[dict] | None = None
    if ones_payload.get("status"):
        status_opts = await ones_client.get_issue_statuses()
        if status_opts:
            resolved, matched = _match_ones_option(ones_payload["status"], status_opts)
            if matched:
                ones_payload["status"] = resolved

    resolved_fv: list[dict] = []
    for entry in ones_payload.get("fieldValues") or []:
        fid = str(entry.get("fieldID") or "")
        fm = fm_by_key.get(fid, {})
        ftype = (fm.get("field_type") or "").lower()
        val = entry.get("value")

        if ftype in ("status", "select", "option", "priority", "multiselect") and val is not None:
            opts = await ones_client.get_field_options(
                ones_project_uuid,
                fid,
                issue_type_uuid=issue_type_uuid,
            )
            if opts:
                if ftype == "multiselect" and isinstance(val, list):
                    matched_list = []
                    for item in val:
                        r_item, ok = _match_ones_option(item, opts)
                        if ok:
                            matched_list.append(r_item)
                    if not matched_list:
                        if fields_skipped is not None:
                            fields_skipped.append(f"{fid}:unmapped_options")
                        continue
                    entry["value"] = matched_list
                else:
                    r_val, ok = _match_ones_option(val, opts)
                    if not ok:
                        logger.warning(
                            "ones_option_not_found_skipping",
                            field_id=fid,
                            value=str(val),
                        )
                        if fields_skipped is not None:
                            fields_skipped.append(f"{fid}:unmapped_option({val})")
                        continue
                    entry["value"] = r_val
                    if ftype == "status":
                        ones_payload["status"] = r_val
        resolved_fv.append(entry)

    if "fieldValues" in ones_payload:
        ones_payload["fieldValues"] = resolved_fv

    if ones_payload.get("custom_fields"):
        resolved_cf: list[dict] = []
        valid_by_id = {str(e.get("fieldID")): e.get("value") for e in resolved_fv if e.get("fieldID")}
        for cf in ones_payload["custom_fields"]:
            fuuid = str(cf.get("field_uuid") or "")
            fm = fm_by_key.get(fuuid, {})
            ftype = (fm.get("field_type") or "").lower()
            if ftype in ("status", "select", "option", "priority", "multiselect") and fuuid not in valid_by_id:
                continue
            if fuuid in valid_by_id:
                cf["value"] = valid_by_id[fuuid]
            resolved_cf.append(cf)
        ones_payload["custom_fields"] = resolved_cf


async def _enrich_ones_option_names(
    ones_client: ONESClient,
    ones_project_uuid: str,
    changed_list: list[dict],
    field_mappings_by_id: dict[str, dict],
    issue_type_uuid: str | None = None,
) -> None:
    """
    Resolve ONES option/status UUIDs returned by /issues/{uuid} into {id, name, value}
    dicts using live ONES option metadata so readable ValueMappings match seamlessly.
    """
    for cf in changed_list:
        fm = field_mappings_by_id.get(cf["field_id"], {})
        ftype = (fm.get("field_type") or "").lower()
        val = cf.get("value")
        if ftype not in ("select", "option", "status", "priority", "multiselect") or val is None:
            continue

        fid = fm.get("ones_field_uuid") or fm.get("ones_field") or cf["field_id"]
        try:
            opts = await ones_client.get_field_options(
                ones_project_uuid,
                str(fid),
                issue_type_uuid=issue_type_uuid,
            )
        except Exception:
            opts = []
        if not opts:
            continue

        by_uuid = {
            str(o.get("uuid") or o.get("id")): o
            for o in opts
            if o.get("uuid") or o.get("id")
        }
        if isinstance(val, list):
            cf["value"] = [
                {
                    "id": str(item),
                    "name": by_uuid[str(item)].get("name") or by_uuid[str(item)].get("value"),
                    "value": by_uuid[str(item)].get("value") or by_uuid[str(item)].get("name"),
                }
                if isinstance(item, (str, int)) and str(item) in by_uuid
                else item
                for item in val
            ]
        elif isinstance(val, (str, int)) and str(val) in by_uuid:
            opt = by_uuid[str(val)]
            label = opt.get("name") or opt.get("value") or str(val)
            cf["value"] = {"id": str(val), "name": label, "value": label}


# ── Main Event Processors ─────────────────────────────────────────────────────

async def process_ones_event(
    event: dict,
    db: AsyncSession,
    sync_log_id: int | None = None,
) -> None:
    """
    Process a ONES issue event across one or more matching ProjectPairs (multi-connector fan-out).
    """
    config = get_mapping_config()
    ones_id: str = event.get("ones_id", "")
    ones_project_uuid: str = event.get("ones_project_uuid", "")
    event_type: str = event.get("event_type", "updated")
    explicit_pair_id = event.get("project_pair_id")
    ones_connection_id = event.get("ones_connection_id")

    logger.debug(
        "process_ones_event_start",
        ones_id=ones_id,
        event_type=event_type,
        project_pair_id=explicit_pair_id,
    )

    project_repo = ProjectPairRepository(db)
    twin_repo = TwinLinkRepository(db)

    if explicit_pair_id is not None:
        pair = await project_repo.get_by_id(int(explicit_pair_id))
        matching_pairs = [pair] if (pair and pair.enabled) else []
    else:
        if not ones_project_uuid and ones_id:
            any_twin = await twin_repo.get_by_ones_id(ones_id)
            if any_twin:
                ones_project_uuid = any_twin.ones_project_uuid
        matching_pairs = (
            await project_repo.get_all_by_ones_uuid(
                ones_project_uuid,
                ones_connection_id=ones_connection_id,
            )
            if ones_project_uuid
            else []
        )

    if matching_pairs:
        for db_pair in matching_pairs:
            await _process_ones_event_for_pair(
                event,
                db,
                db_pair=db_pair,
                sync_log_id=sync_log_id if len(matching_pairs) == 1 else None,
            )
        return

    project_config = config.get_project_by_ones_uuid(ones_project_uuid) if config else None
    if not project_config or not project_config.enabled:
        logger.info("process_ones_event_no_project", ones_id=ones_id, uuid=ones_project_uuid)
        return

    await _process_ones_event_for_pair(
        event,
        db,
        db_pair=None,
        project_config=project_config,
        sync_log_id=sync_log_id,
    )


async def _process_ones_event_for_pair(
    event: dict,
    db: AsyncSession,
    *,
    db_pair: Any = None,
    project_config: Any = None,
    sync_log_id: int | None = None,
) -> None:
    """
    Execute ONES -> Jira sync for a single resolved ProjectPair (or YAML ProjectConfig).
    """
    event_id = str(uuid.uuid4())
    start_ms = int(time.time() * 1000)
    settings = get_settings()
    config = get_mapping_config()

    ones_id: str = event.get("ones_id", "")
    ones_project_uuid: str = event.get("ones_project_uuid", "") or (db_pair.ones_project_uuid if db_pair else project_config.ones_project_uuid)
    event_type: str = event.get("event_type", "updated")
    pair_scope = db_pair.id if db_pair else None

    # ── Step 1: Loop Guard ──────────────────────────────────────────────────
    marker_uuid = config.loop_guard.ones_marker_field_uuid if (config and config.loop_guard) else None
    if should_skip_event(
        source="ones",
        item_id=ones_id,
        ones_marker_field_uuid=marker_uuid,
        scope=pair_scope,
    ):
        logger.debug("process_ones_event_skipped_loop_guard", ones_id=ones_id, project_pair_id=pair_scope)
        return

    # ── Step 2: Resolve Twin & Connections ──────────────────────────────────
    twin_repo = TwinLinkRepository(db)
    twin = await twin_repo.get_by_ones_id(ones_id, project_pair_id=pair_scope)

    if db_pair and db_pair.enabled:
        jira_project_key = db_pair.jira_project_key
        ones_conn = db_pair.ones_connection
        jira_conn = db_pair.jira_connection
        sync_creation = db_pair.sync_ticket_creation
        field_mappings = _format_db_field_mappings(db_pair.field_mappings)
    else:
        jira_project_key = project_config.jira_project_key
        ones_conn = None
        jira_conn = None
        sync_creation = getattr(project_config, "sync_ticket_creation", True)
        field_mappings = config.get_field_mappings(ones_project_uuid)

    field_mappings_by_id = {fm["field_id"]: fm for fm in field_mappings}
    field_types_by_id = {fm["field_id"]: fm.get("field_type", "text") for fm in field_mappings}

    # Initialize Audit Record in 'pending' status
    summary = event.get("raw_payload", {}).get("summary") or event.get("raw_payload", {}).get("title") or ""
    log_repo = SyncLogRepository(db)
    log_entry = None
    if sync_log_id:
        log_entry = await log_repo.get_by_id(sync_log_id)
        if log_entry:
            await log_repo.update(
                sync_log_id,
                status="pending",
                summary=summary or log_entry.summary,
                ones_id=ones_id or log_entry.ones_id,
                jira_key=twin.jira_key if twin else log_entry.jira_key,
            )

    if not log_entry:
        log_entry = await log_repo.create(
            event_id=uuid.UUID(event_id),
            source="ones",
            event_type=event_type,
            status="pending",
            ones_id=ones_id,
            jira_key=twin.jira_key if twin else None,
            summary=summary,
            payload=event,
        )

    # ── Step 3: Fetch Full Issue from ONES ──────────────────────────────────
    fields_synced: list[str] = []
    fields_skipped: list[str] = []
    fields_ignored: list[str] = []
    error_message = None

    try:
        async with ONESClient(connection=ones_conn) as ones:
            issue = await ones.get_issue(ones_project_uuid, ones_id)
            if isinstance(issue, dict):
                summary = issue.get("title") or issue.get("summary") or issue.get("name") or summary

            # ── Step 4: Extract + Diff Fields ──────────────────────────────────
            field_values = _extract_ones_fields(issue, field_mappings)
            stored_hashes = _get_system_hashes(twin.field_hash, "ones") if twin else {}
            diff_result = diff_fields(field_values, stored_hashes, field_types_by_id)

            if not diff_result.has_changes and twin:
                logger.debug("process_ones_event_no_changes", ones_id=ones_id)
                await log_repo.update(
                    log_entry.id,
                    status="skipped",
                    summary=summary,
                    fields_skipped=["no_changes"],
                    duration_ms=int(time.time() * 1000) - start_ms,
                )
                return

            # ── Step 5: User Mapping ────────────────────────────────────────────
            user_repo = UserMappingRepository(db)
            all_users = await user_repo.get_all()
            user_map = _build_user_map(
                all_users,
                direction="ones_to_jira",
                ones_conn_id=db_pair.ones_connection_id if db_pair else None,
                jira_conn_id=db_pair.jira_connection_id if db_pair else None,
            )

            # ── Step 6: Build Jira Payload ──────────────────────────────────────
            changed_list = []
            for fd in diff_result.changed_fields:
                fm = field_mappings_by_id.get(fd.field_id, {})
                direction = fm.get("direction", "both")

                # Target-only fallback rules only apply when creating new tickets
                has_ones_source = bool(fm.get("ones_field") or fm.get("ones_field_uuid"))
                if twin and not has_ones_source:
                    continue

                # Skip field if strictly configured as jira_to_ones
                if direction == "jira_to_ones":
                    fields_skipped.append(f"{fd.field_id}:direction_jira_to_ones")
                    continue

                # Respect explicit jira_wins override if present
                per_field_resolution = fm.get("conflict_resolution", "last_write_wins")
                if twin and per_field_resolution == "jira_wins":
                    fields_ignored.append(fd.field_id)
                    continue

                changed_list.append({"field_id": fd.field_id, "value": fd.new_value})

            # Translate ONES option/status UUIDs (e.g. UVuHxCkT) into {id, name} dicts for value_map matching
            ones_issue_type = (
                (db_pair.ones_issue_type if (db_pair and db_pair.ones_issue_type) else None)
                or (issue.get("type") if isinstance(issue, dict) else None)
            )
            await _enrich_ones_option_names(
                ones,
                ones_project_uuid,
                changed_list,
                field_mappings_by_id,
                issue_type_uuid=ones_issue_type,
            )

        jira_fields_payload = _build_jira_update_payload(
            changed_list,
            field_mappings_by_id,
            user_map,
            summary=summary,
        )

        # Find status change (needs Transitions API)
        status_fm = next((fm for fm in field_mappings if fm.get("field_type") == "status"), None)
        new_status = None
        if status_fm and status_fm.get("direction", "both") != "jira_to_ones":
            enriched_status = next((c["value"] for c in changed_list if c["field_id"] == status_fm["field_id"]), None)
            status_diff = next((fd for fd in diff_result.changed_fields if fd.field_id == status_fm["field_id"]), None)
            if enriched_status is not None or status_diff:
                raw_status = enriched_status if enriched_status is not None else status_diff.new_value
                status_name = None
                status_id = None
                if isinstance(raw_status, dict):
                    status_name = raw_status.get("name") or raw_status.get("value")
                    status_id = raw_status.get("id")
                elif isinstance(raw_status, str):
                    status_name = raw_status.strip()
                    status_id = raw_status.strip()

                vm = status_fm.get("value_map", {}).get("ones_to_jira", {})
                if status_id and str(status_id) in vm:
                    new_status = vm[str(status_id)]
                elif status_name and str(status_name) in vm:
                    new_status = vm[str(status_name)]
                elif status_name:
                    new_status = next(
                        (v for k, v in vm.items() if k.lower() == str(status_name).lower()),
                        None,
                    )

                # Fallback to YAML config mapping if DB value_map is empty
                if not new_status and config:
                    cfg_fm = next((f for f in getattr(config, "fields", []) if f.get("field_type") == "status" or f.get("id") == "status"), None)
                    if cfg_fm:
                        cfg_vm = cfg_fm.get("value_map", {}).get("ones_to_jira", {})
                        if status_name and str(status_name) in cfg_vm:
                            new_status = cfg_vm[str(status_name)]
                        elif status_name:
                            new_status = next(
                                (v for k, v in cfg_vm.items() if k.lower() == str(status_name).lower()),
                                None,
                            )

                # Final fallback: use status_name directly (e.g. "To Do", "In Progress", "Done")
                if not new_status and status_name:
                    new_status = status_name

        # ── Step 7: Write to Jira ───────────────────────────────────────────────
        async with JiraClient(connection=jira_conn) as jira:
            if not twin:
                # CREATE new Jira issue
                if not sync_creation:
                    logger.info("ticket_creation_sync_disabled_skipping_jira", ones_id=ones_id)
                    await log_repo.update(
                        log_entry.id,
                        status="skipped",
                        summary=summary,
                        fields_skipped=["creation_sync_disabled"],
                        duration_ms=int(time.time() * 1000) - start_ms,
                    )
                    return

                jira_issue_type = "Story"
                if db_pair and db_pair.jira_issue_type:
                    jira_issue_type = db_pair.jira_issue_type
                elif config and config.artifact_types:
                    issue_type_map = {it["ones_type"]: it["jira_issue_type"] for it in config.artifact_types}
                    ones_type = issue.get("type", "task")
                    jira_issue_type = issue_type_map.get(ones_type, "Story")

                marker_label = (
                    config.loop_guard.jira_marker_label
                    if (config and config.loop_guard and config.loop_guard.jira_marker_label)
                    else "synced-from-ones"
                )
                create_payload = {
                    "fields": {
                        "project": {"key": jira_project_key},
                        "issuetype": {"name": jira_issue_type},
                        "labels": [marker_label],
                        **jira_fields_payload,
                    }
                }

                created = await jira.create_issue(create_payload)
                jira_key = created["key"]

                # Create twin link with dual system field hashes
                ones_hashes = diff_result.new_field_hash
                jira_hashes = {}
                for fm in field_mappings:
                    fid = fm["field_id"]
                    ftype = fm.get("field_type", "text")
                    jk = fm.get("jira_field_id") or fm.get("jira_field")
                    if jk:
                        if "." in jk:
                            parts = jk.split(".", 1)
                            val = create_payload["fields"].get(parts[0], {}).get(parts[1])
                        else:
                            val = create_payload["fields"].get(jk)
                        if val is not None:
                            jira_hashes[fid] = compute_hash(ftype, val)
                    if fid not in jira_hashes and fid in ones_hashes:
                        jira_hashes[fid] = ones_hashes[fid]

                twin = await twin_repo.create(
                    ones_id=ones_id,
                    ones_type=issue.get("type", "task"),
                    ones_project_uuid=ones_project_uuid,
                    jira_key=jira_key,
                    jira_project_key=jira_project_key,
                    direction=db_pair.direction if db_pair else "both",
                    field_hash={
                        "ones": ones_hashes,
                        "jira": jira_hashes,
                    },
                    project_pair_id=db_pair.id if db_pair else None,
                    ones_connection_id=db_pair.ones_connection_id if db_pair else None,
                    jira_connection_id=db_pair.jira_connection_id if db_pair else None,
                )
                fields_synced = list(jira_fields_payload.keys())
                logger.info(
                    "jira_issue_created",
                    message=f"Created Jira ticket {jira_key} from ONES {ones_id}",
                    key=jira_key,
                    ones_id=ones_id,
                )

                if new_status:
                    transition_options = status_fm.get("jira_transition_options", {}) if status_fm else {}
                    resolution_map = transition_options.get("resolution_map", {})
                    ok = await jira.transition_to_status(jira_key, new_status, resolution_map)
                    if ok:
                        fields_synced.append("status")

            else:
                # UPDATE existing Jira issue
                jira_key = twin.jira_key
                if jira_fields_payload:
                    await jira.update_issue(jira_key, jira_fields_payload)
                    fields_synced = list(jira_fields_payload.keys())

                # Handle status transition
                if new_status:
                    transition_options = status_fm.get("jira_transition_options", {}) if status_fm else {}
                    resolution_map = transition_options.get("resolution_map", {})
                    ok = await jira.transition_to_status(jira_key, new_status, resolution_map)
                    if ok:
                        fields_synced.append("status")
                    else:
                        fields_skipped.append("status:no_transition")

                # Update dual stored hashes
                existing_ones = _get_system_hashes(twin.field_hash, "ones")
                existing_jira = _get_system_hashes(twin.field_hash, "jira")
                updated_ones = merge_hashes(existing_ones, diff_result.new_field_hash)
                updated_jira = dict(existing_jira)

                for fd in diff_result.changed_fields:
                    fid = fd.field_id
                    fm = field_mappings_by_id.get(fid, {})
                    jk = fm.get("jira_field_id") or fm.get("jira_field")
                    ftype = fm.get("field_type", "text")
                    if jk:
                        if "." in jk:
                            parts = jk.split(".", 1)
                            val = jira_fields_payload.get(parts[0], {}).get(parts[1])
                        else:
                            val = jira_fields_payload.get(jk)
                        if val is not None:
                            updated_jira[fid] = compute_hash(ftype, val)
                    if ftype == "status" and new_status:
                        updated_jira[fid] = compute_hash("status", new_status)

                new_field_hash = {
                    "ones": updated_ones,
                    "jira": updated_jira,
                }
                await twin_repo.update_field_hash(twin, new_field_hash)
                logger.info(
                    "jira_issue_updated",
                    message=f"Updated Jira {jira_key} from ONES {ones_id} ({len(fields_synced)} field(s))",
                    key=jira_key,
                    ones_id=ones_id,
                    fields=fields_synced,
                )

            # Mark written to prevent bounce-back across polling and webhooks
            mark_written("jira", twin.jira_key, ttl_seconds=180, scope=pair_scope)
            mark_written("ones", twin.ones_id, ttl_seconds=180, scope=pair_scope)

    except Exception as exc:
        error_message = str(exc)
        logger.error("process_ones_event_failed", ones_id=ones_id, error=error_message)

    # ── Step 8: Update Sync Log ──────────────────────────────────────────────
    duration_ms = int(time.time() * 1000) - start_ms
    await log_repo.update(
        log_entry.id,
        status="failed" if error_message else "success",
        ones_id=ones_id,
        jira_key=twin.jira_key if twin else None,
        summary=summary,
        fields_synced=fields_synced,
        fields_skipped=fields_skipped,
        fields_ignored=[],
        error_message=error_message,
        duration_ms=duration_ms,
    )


async def process_jira_event(
    event: dict,
    db: AsyncSession,
    sync_log_id: int | None = None,
) -> None:
    """
    Process a Jira issue event across one or more matching ProjectPairs (multi-connector fan-out).
    """
    config = get_mapping_config()
    jira_key: str = event.get("jira_key", "")
    jira_project_key: str = event.get("jira_project_key", "")
    event_type: str = event.get("event_type", "updated")
    explicit_pair_id = event.get("project_pair_id")
    jira_connection_id = event.get("jira_connection_id")

    logger.debug(
        "process_jira_event_start",
        jira_key=jira_key,
        event_type=event_type,
        project_pair_id=explicit_pair_id,
    )

    project_repo = ProjectPairRepository(db)
    twin_repo = TwinLinkRepository(db)

    if explicit_pair_id is not None:
        pair = await project_repo.get_by_id(int(explicit_pair_id))
        matching_pairs = [pair] if (pair and pair.enabled) else []
    else:
        if not jira_project_key and jira_key:
            any_twin = await twin_repo.get_by_jira_key(jira_key)
            if any_twin:
                jira_project_key = any_twin.jira_project_key
        matching_pairs = (
            await project_repo.get_all_by_jira_key(
                jira_project_key,
                jira_connection_id=jira_connection_id,
            )
            if jira_project_key
            else []
        )

    if matching_pairs:
        for db_pair in matching_pairs:
            await _process_jira_event_for_pair(
                event,
                db,
                db_pair=db_pair,
                sync_log_id=sync_log_id if len(matching_pairs) == 1 else None,
            )
        return

    project_config = config.get_project_by_jira_key(jira_project_key) if config else None
    if not project_config or not project_config.enabled:
        logger.info("process_jira_event_no_project", jira_key=jira_key)
        return

    await _process_jira_event_for_pair(
        event,
        db,
        db_pair=None,
        project_config=project_config,
        sync_log_id=sync_log_id,
    )


async def _process_jira_event_for_pair(
    event: dict,
    db: AsyncSession,
    *,
    db_pair: Any = None,
    project_config: Any = None,
    sync_log_id: int | None = None,
) -> None:
    """
    Execute Jira -> ONES (or Jira <-> Jira) sync for a single resolved ProjectPair.
    """
    if db_pair and (getattr(db_pair, "source_platform", "ones") or "ones").lower() == "jira" and (getattr(db_pair, "target_platform", "jira") or "jira").lower() == "jira":
        await _process_jira_to_jira_for_pair(event, db, db_pair=db_pair, sync_log_id=sync_log_id)
        return

    event_id = str(uuid.uuid4())
    start_ms = int(time.time() * 1000)
    config = get_mapping_config()
    settings = get_settings()

    jira_key: str = event.get("jira_key", "")
    jira_project_key: str = event.get("jira_project_key", "") or (db_pair.jira_project_key if db_pair else project_config.jira_project_key)
    event_type: str = event.get("event_type", "updated")
    raw_issue: dict = event.get("raw_issue", {})
    pair_scope = db_pair.id if db_pair else None

    # ── Step 1: Loop Guard ──────────────────────────────────────────────────
    jira_label = config.loop_guard.jira_marker_label if (config and config.loop_guard) else "synced-from-ones"
    if should_skip_event(
        source="jira",
        item_id=jira_key,
        raw_issue=raw_issue,
        jira_marker_label=jira_label,
        scope=pair_scope,
    ):
        logger.debug("process_jira_event_skipped_loop_guard", jira_key=jira_key, project_pair_id=pair_scope)
        return

    # ── Step 2: Resolve Twin & Connections ──────────────────────────────────
    twin_repo = TwinLinkRepository(db)
    twin = await twin_repo.get_by_jira_key(jira_key, project_pair_id=pair_scope)

    if db_pair and db_pair.enabled:
        ones_project_uuid = db_pair.ones_project_uuid
        ones_conn = db_pair.ones_connection
        jira_conn = db_pair.jira_connection
        sync_creation = db_pair.sync_ticket_creation
        field_mappings = _format_db_field_mappings(db_pair.field_mappings)
    else:
        ones_project_uuid = project_config.ones_project_uuid
        ones_conn = None
        jira_conn = None
        sync_creation = getattr(project_config, "sync_ticket_creation", True)
        field_mappings = config.get_field_mappings(ones_project_uuid)

    field_mappings_by_id = {fm["field_id"]: fm for fm in field_mappings}
    field_types_by_id = {fm["field_id"]: fm.get("field_type", "text") for fm in field_mappings}

    # Initialize Audit Record in 'pending' status
    summary = raw_issue.get("fields", {}).get("summary") or ""
    log_repo = SyncLogRepository(db)
    log_entry = None
    if sync_log_id:
        log_entry = await log_repo.get_by_id(sync_log_id)
        if log_entry:
            await log_repo.update(
                sync_log_id,
                status="pending",
                summary=summary or log_entry.summary,
                ones_id=twin.ones_id if twin else log_entry.ones_id,
                jira_key=jira_key or log_entry.jira_key,
            )

    if not log_entry:
        log_entry = await log_repo.create(
            event_id=uuid.UUID(event_id),
            source="jira",
            event_type=event_type,
            status="pending",
            ones_id=twin.ones_id if twin else None,
            jira_key=jira_key,
            summary=summary,
            payload=event,
        )

    # ── Step 3: Fetch Full Issue from Jira ──────────────────────────────────
    fields_synced: list[str] = []
    fields_skipped: list[str] = []
    fields_ignored: list[str] = []
    error_message = None

    try:
        async with JiraClient(connection=jira_conn) as jira:
            issue = await jira.get_issue(jira_key)
            if isinstance(issue, dict):
                summary = issue.get("fields", {}).get("summary") or summary

        # ── Step 4: Extract + Diff ──────────────────────────────────────────────
        field_values = _extract_jira_fields(issue, field_mappings)
        stored_hashes = _get_system_hashes(twin.field_hash, "jira") if twin else {}
        diff_result = diff_fields(field_values, stored_hashes, field_types_by_id)

        if not diff_result.has_changes and twin:
            logger.debug("process_jira_event_no_changes", jira_key=jira_key)
            await log_repo.update(
                log_entry.id,
                status="skipped",
                summary=summary,
                fields_skipped=["no_changes"],
                duration_ms=int(time.time() * 1000) - start_ms,
            )
            return

        # ── Step 5: Field Direction & Conflict Resolution (Last-Write-Wins) ──
        # Fetch current ONES issue only if an explicit 'ones_wins' override is present
        has_ones_wins_override = any(
            fm.get("conflict_resolution") == "ones_wins"
            for fm in field_mappings
        )
        ones_current_values: dict = {}
        if twin and has_ones_wins_override:
            try:
                async with ONESClient(connection=ones_conn) as ones:
                    ones_issue = await ones.get_issue(ones_project_uuid, twin.ones_id)
                ones_current_values = _extract_ones_fields(ones_issue, field_mappings)
            except Exception as e:
                logger.warning("conflict_check_ones_fetch_failed", error=str(e))

        changed_to_sync = []

        for fd in diff_result.changed_fields:
            fm = field_mappings_by_id.get(fd.field_id, {})
            direction = fm.get("direction", "both")

            # Target-only fallback rules only apply when creating new tickets
            has_jira_source = bool(fm.get("jira_field") or fm.get("jira_field_id"))
            if twin and not has_jira_source:
                continue

            # 1. Directional check: if field is strictly ones_to_jira, skip writing to ONES
            if direction == "ones_to_jira":
                logger.info(
                    "skip_jira_field_unidirectional",
                    field=fd.field_id,
                    jira_key=jira_key,
                    direction=direction,
                )
                fields_skipped.append(f"{fd.field_id}:direction_ones_to_jira")
                continue

            # 2. Conflict resolution: defaults to 'last_write_wins' for true bidirectional sync
            per_field_resolution = fm.get("conflict_resolution", "last_write_wins")

            if twin and per_field_resolution == "ones_wins":
                ones_val = ones_current_values.get(fd.field_id)
                if ones_val is not None and str(ones_val).strip():
                    # Explicit ONES-wins override: ignore Jira's change
                    logger.info(
                        "conflict_ones_wins",
                        field=fd.field_id,
                        jira_key=jira_key,
                        ones_value=ones_val,
                    )
                    fields_ignored.append(fd.field_id)
                    continue

            changed_to_sync.append({"field_id": fd.field_id, "value": fd.new_value})

        # ── Step 6: User Mapping ────────────────────────────────────────────────
        user_repo = UserMappingRepository(db)
        all_users = await user_repo.get_all()
        user_map = _build_user_map(
            all_users,
            direction="jira_to_ones",
            ones_conn_id=db_pair.ones_connection_id if db_pair else None,
            jira_conn_id=db_pair.jira_connection_id if db_pair else None,
        )

        # ── Step 7: Write to ONES ───────────────────────────────────────────────
        ones_payload = _build_ones_update_payload(
            changed_to_sync,
            field_mappings_by_id,
            user_map,
            summary=summary,
        )

        target_ones_type = db_pair.ones_issue_type if (db_pair and db_pair.ones_issue_type) else None
        async with ONESClient(connection=ones_conn) as ones:
            # Resolve option/status labels to live ONES option UUIDs from the connected instance
            await _resolve_ones_option_uuids(
                ones,
                ones_project_uuid,
                ones_payload,
                field_mappings,
                fields_skipped=fields_skipped,
                issue_type_uuid=target_ones_type,
            )

            # Normalize assignee dict -> UUID string if mapped or fallback-configured
            if isinstance(ones_payload.get("assignee"), dict):
                ones_payload["assignee"] = (
                    ones_payload["assignee"].get("uuid")
                    or ones_payload["assignee"].get("id")
                    or ""
                )

            if not twin:
                # CREATE new ONES issue
                if not sync_creation:
                    logger.info("ticket_creation_sync_disabled_skipping_ones", jira_key=jira_key)
                    await log_repo.update(
                        log_entry.id,
                        status="skipped",
                        summary=summary,
                        fields_skipped=["creation_sync_disabled"],
                        duration_ms=int(time.time() * 1000) - start_ms,
                    )
                    return

                ones_type = "task"
                if db_pair and db_pair.ones_issue_type:
                    ones_type = db_pair.ones_issue_type
                elif config and config.artifact_types:
                    issue_type_map = {it["jira_issue_type"]: it["ones_type"] for it in config.artifact_types}
                    jira_type = issue.get("fields", {}).get("issuetype", {}).get("name", "Story")
                    ones_type = issue_type_map.get(jira_type, "task")

                ones_payload["type"] = ones_type
                ones_payload["issueTypeID"] = ones_type
                ones_payload["projectID"] = ones_project_uuid

                # Ensure mandatory 'title' at root of payload
                raw_summary = (
                    ones_payload.get("title")
                    or summary
                    or (issue.get("fields", {}) if isinstance(issue, dict) else {}).get("summary")
                    or f"Issue {jira_key}"
                )
                final_title = str(raw_summary).strip() or f"Issue {jira_key}"
                ones_payload["title"] = final_title

                if ones_payload.get("assignee") and not ones_payload.get("watchers"):
                    ones_payload["watchers"] = [ones_payload["assignee"]]

                created = await ones.create_issue(ones_project_uuid, ones_payload)
                ones_id = ""
                if isinstance(created, dict):
                    ones_id = (
                        created.get("id")
                        or created.get("uuid")
                        or created.get("data", {}).get("id")
                        or created.get("data", {}).get("uuid", "")
                    )
                if not ones_id:
                    raise RuntimeError(f"ONES create_issue returned no valid ID: {created}")

                # Create twin link with dual system field hashes
                jira_hashes = diff_result.new_field_hash
                ones_hashes = {}
                for fm in field_mappings:
                    fid = fm["field_id"]
                    ftype = fm.get("field_type", "text")
                    ouuid = fm.get("ones_field_uuid")
                    ofld = fm.get("ones_field")
                    val = None
                    if ofld and ofld in ones_payload:
                        val = ones_payload[ofld]
                    else:
                        val = next((f.get("value") for f in ones_payload.get("fieldValues", []) if f.get("fieldID") in (ouuid, ofld)), None)
                    if val is not None:
                        ones_hashes[fid] = compute_hash(ftype, val)
                    if fid not in ones_hashes and fid in jira_hashes:
                        ones_hashes[fid] = jira_hashes[fid]

                twin = await twin_repo.create(
                    ones_id=ones_id,
                    ones_type=ones_type,
                    ones_project_uuid=ones_project_uuid,
                    jira_key=jira_key,
                    jira_project_key=jira_project_key,
                    direction=db_pair.direction if db_pair else "both",
                    field_hash={
                        "ones": ones_hashes,
                        "jira": jira_hashes,
                    },
                    project_pair_id=db_pair.id if db_pair else None,
                    ones_connection_id=db_pair.ones_connection_id if db_pair else None,
                    jira_connection_id=db_pair.jira_connection_id if db_pair else None,
                )
                fields_synced = [f.get("fieldID", "") for f in ones_payload.get("fieldValues", [])]
                logger.info(
                    "ones_issue_created",
                    message=f"Created ONES issue {ones_id} from Jira {jira_key}",
                    ones_id=ones_id,
                    jira_key=jira_key,
                )

            else:
                ones_id = twin.ones_id
                if ones_payload.get("fieldValues") or ones_payload.get("title"):
                    await ones.update_issue(ones_project_uuid, ones_id, ones_payload)
                    fields_synced = [f.get("fieldID", "") for f in ones_payload.get("fieldValues", [])]

                existing_jira = _get_system_hashes(twin.field_hash, "jira")
                existing_ones = _get_system_hashes(twin.field_hash, "ones")
                updated_jira = merge_hashes(existing_jira, diff_result.new_field_hash)
                updated_ones = dict(existing_ones)

                # Record hashes for ONES fields that were updated
                for fd in changed_to_sync:
                    fid = fd["field_id"]
                    fm = field_mappings_by_id.get(fid, {})
                    ftype = fm.get("field_type", "text")
                    ouuid = fm.get("ones_field_uuid")
                    ofld = fm.get("ones_field")
                    val = None
                    if ofld and ofld in ones_payload:
                        val = ones_payload[ofld]
                    else:
                        val = next((f.get("value") for f in ones_payload.get("fieldValues", []) if f.get("fieldID") in (ouuid, ofld)), None)
                    if val is not None:
                        updated_ones[fid] = compute_hash(ftype, val)

                new_field_hash = {
                    "ones": updated_ones,
                    "jira": updated_jira,
                }
                await twin_repo.update_field_hash(twin, new_field_hash)
                logger.info(
                    "ones_issue_updated",
                    message=f"Updated ONES {ones_id} from Jira {jira_key} ({len(fields_synced)} field(s))",
                    ones_id=ones_id,
                    jira_key=jira_key,
                    fields=fields_synced,
                )

            mark_written("ones", twin.ones_id, ttl_seconds=180, scope=pair_scope)
            mark_written("jira", twin.jira_key, ttl_seconds=180, scope=pair_scope)

    except Exception as exc:
        error_message = str(exc)
        logger.error("process_jira_event_failed", jira_key=jira_key, error=error_message)

    # ── Step 8: Update Sync Log ──────────────────────────────────────────────
    duration_ms = int(time.time() * 1000) - start_ms
    await log_repo.update(
        log_entry.id,
        status="failed" if error_message else "success",
        ones_id=twin.ones_id if twin else None,
        jira_key=jira_key,
        summary=summary,
        fields_synced=fields_synced,
        fields_skipped=fields_skipped,
        fields_ignored=fields_ignored,
        error_message=error_message,
        duration_ms=duration_ms,
    )


async def _process_jira_to_jira_for_pair(
    event: dict,
    db: AsyncSession,
    *,
    db_pair: Any,
    sync_log_id: int | None = None,
) -> None:
    """Execute bidirectional or unidirectional Jira <-> Jira sync for a ProjectPair."""
    event_id = str(uuid.uuid4())
    start_ms = int(time.time() * 1000)

    jira_key: str = event.get("jira_key", "")
    jira_project_key: str = event.get("jira_project_key", "")
    event_type: str = event.get("event_type", "updated")
    raw_issue: dict = event.get("raw_issue", {})

    # Determine whether this event came from Side A ('a') or Side B ('b')
    incoming_side = event.get("side")
    if incoming_side not in ("a", "b"):
        ev_conn = event.get("jira_connection_id")
        if ev_conn is not None and ev_conn == db_pair.ones_connection_id and (not jira_project_key or jira_project_key == db_pair.ones_project_uuid):
            incoming_side = "a"
        elif ev_conn is not None and ev_conn == db_pair.jira_connection_id and (not jira_project_key or jira_project_key == db_pair.jira_project_key):
            incoming_side = "b"
        elif jira_project_key == db_pair.ones_project_uuid and jira_project_key != db_pair.jira_project_key:
            incoming_side = "a"
        else:
            incoming_side = "b"

    dst_side = "b" if incoming_side == "a" else "a"

    if incoming_side == "a":
        src_conn, dst_conn = db_pair.ones_connection, db_pair.jira_connection
        src_proj, dst_proj = db_pair.ones_project_uuid, db_pair.jira_project_key
        dst_issue_type = db_pair.jira_issue_type or "Task"
        src_hash_slot, dst_hash_slot = "ones", "jira"
        skip_direction = "jira_to_ones"
        transform_direction = "ones_to_jira"
    else:
        src_conn, dst_conn = db_pair.jira_connection, db_pair.ones_connection
        src_proj, dst_proj = db_pair.jira_project_key, db_pair.ones_project_uuid
        dst_issue_type = db_pair.ones_issue_type or "Task"
        src_hash_slot, dst_hash_slot = "jira", "ones"
        skip_direction = "ones_to_jira"
        transform_direction = "jira_to_ones"

    # Debounce check scoped to (pair_id, side)
    if should_skip_event(
        source="jira",
        item_id=jira_key,
        scope=f"{db_pair.id}:{incoming_side}",
    ):
        logger.debug("process_jira_to_jira_skipped_loop_guard", jira_key=jira_key, pair_id=db_pair.id, side=incoming_side)
        return

    twin_repo = TwinLinkRepository(db)
    twin = (
        await twin_repo.get_by_ones_id(jira_key, project_pair_id=db_pair.id)
        if incoming_side == "a"
        else await twin_repo.get_by_jira_key(jira_key, project_pair_id=db_pair.id)
    )

    field_mappings = _format_db_field_mappings(db_pair.field_mappings)
    field_mappings_by_id = {fm["field_id"]: fm for fm in field_mappings}
    field_types_by_id = {fm["field_id"]: fm.get("field_type", "text") for fm in field_mappings}

    summary = raw_issue.get("fields", {}).get("summary") or ""
    log_repo = SyncLogRepository(db)
    log_entry = await log_repo.get_by_id(sync_log_id) if sync_log_id else None
    if log_entry:
        await log_repo.update(
            log_entry.id,
            status="pending",
            summary=summary or log_entry.summary,
            ones_id=twin.ones_id if twin else (jira_key if incoming_side == "a" else log_entry.ones_id),
            jira_key=twin.jira_key if twin else (jira_key if incoming_side == "b" else log_entry.jira_key),
        )
    else:
        log_entry = await log_repo.create(
            event_id=uuid.UUID(event_id),
            source="jira",
            event_type=event_type,
            status="pending",
            ones_id=twin.ones_id if twin else (jira_key if incoming_side == "a" else None),
            jira_key=twin.jira_key if twin else (jira_key if incoming_side == "b" else None),
            summary=summary,
            payload=event,
        )

    fields_synced: list[str] = []
    fields_skipped: list[str] = []
    fields_ignored: list[str] = []
    error_message = None

    try:
        async with JiraClient(connection=src_conn) as src_jira:
            issue = await src_jira.get_issue(jira_key)
            if isinstance(issue, dict):
                summary = issue.get("fields", {}).get("summary") or summary

        field_values = _extract_jira_fields(issue, field_mappings, side=incoming_side)
        stored_hashes = _get_system_hashes(twin.field_hash, src_hash_slot) if twin else {}
        diff_result = diff_fields(field_values, stored_hashes, field_types_by_id)

        if not diff_result.has_changes and twin:
            logger.debug("process_jira_to_jira_no_changes", jira_key=jira_key, pair_id=db_pair.id)
            await log_repo.update(
                log_entry.id,
                status="skipped",
                summary=summary,
                fields_skipped=["no_changes"],
                duration_ms=int(time.time() * 1000) - start_ms,
            )
            return

        changed_to_sync = []
        for fd in diff_result.changed_fields:
            fm = field_mappings_by_id.get(fd.field_id, {})
            has_src = bool(
                (fm.get("ones_field") or fm.get("ones_field_uuid"))
                if incoming_side == "a"
                else (fm.get("jira_field") or fm.get("jira_field_id"))
            )
            if twin and not has_src:
                continue
            if fm.get("direction", "both") == skip_direction:
                fields_skipped.append(f"{fd.field_id}:direction_{skip_direction}")
                continue
            changed_to_sync.append({"field_id": fd.field_id, "value": fd.new_value})

        user_repo = UserMappingRepository(db)
        all_users = await user_repo.get_all()
        user_map = _build_user_map(
            all_users,
            direction=transform_direction,
            ones_conn_id=db_pair.ones_connection_id,
            jira_conn_id=db_pair.jira_connection_id,
        )

        dst_payload = _build_jira_update_payload(
            changed_to_sync,
            field_mappings_by_id,
            user_map,
            target_side=dst_side,
            transform_direction=transform_direction,
            source_is_jira=True,
            summary=summary,
        )

        # Resolve status transition if status changed
        status_fm = next((fm for fm in field_mappings if fm.get("field_type") == "status"), None)
        new_status = None
        if status_fm and status_fm.get("direction", "both") != skip_direction:
            status_diff = next((fd for fd in diff_result.changed_fields if fd.field_id == status_fm["field_id"]), None)
            if status_diff and status_diff.new_value is not None:
                transformed_status = _transform_value(
                    value=status_diff.new_value,
                    field_type="status",
                    direction=transform_direction,
                    field_mapping=status_fm,
                    user_map=user_map,
                )
                if isinstance(transformed_status, dict):
                    new_status = transformed_status.get("name") or transformed_status.get("value")
                elif transformed_status:
                    new_status = str(transformed_status).strip()

        async with JiraClient(connection=dst_conn) as dst_jira:
            if not twin:
                if not db_pair.sync_ticket_creation:
                    await log_repo.update(
                        log_entry.id,
                        status="skipped",
                        summary=summary,
                        fields_skipped=["creation_sync_disabled"],
                        duration_ms=int(time.time() * 1000) - start_ms,
                    )
                    return

                if not dst_payload.get("summary"):
                    dst_payload["summary"] = summary or f"Synced from {jira_key}"

                create_payload = {
                    "fields": {
                        "project": {"key": dst_proj},
                        "issuetype": {"name": dst_issue_type},
                        "labels": [f"synced-from-{src_proj.lower()}"],
                        **dst_payload,
                    }
                }
                created = await dst_jira.create_issue(create_payload)
                dst_key = created["key"]
                fields_synced = list(dst_payload.keys())

                if new_status:
                    ok = await dst_jira.transition_to_status(dst_key, new_status)
                    if ok:
                        fields_synced.append("status")

                src_hashes = diff_result.new_field_hash
                dst_hashes = dict(src_hashes)
                side_a_key = jira_key if incoming_side == "a" else dst_key
                side_b_key = dst_key if incoming_side == "a" else jira_key
                twin = await twin_repo.create(
                    ones_id=side_a_key,
                    ones_type=dst_issue_type,
                    ones_project_uuid=db_pair.ones_project_uuid,
                    jira_key=side_b_key,
                    jira_project_key=db_pair.jira_project_key,
                    direction=db_pair.direction,
                    field_hash={
                        src_hash_slot: src_hashes,
                        dst_hash_slot: dst_hashes,
                    },
                    project_pair_id=db_pair.id,
                    ones_connection_id=db_pair.ones_connection_id,
                    jira_connection_id=db_pair.jira_connection_id,
                )
                logger.info(
                    "jira_to_jira_issue_created",
                    message=f"Created Jira {dst_key} from {jira_key} (Bridge #{db_pair.id})",
                    src=jira_key,
                    dst=dst_key,
                    pair_id=db_pair.id,
                )
            else:
                dst_key = twin.jira_key if incoming_side == "a" else twin.ones_id
                if dst_payload:
                    await dst_jira.update_issue(dst_key, dst_payload)
                    fields_synced = list(dst_payload.keys())
                if new_status:
                    ok = await dst_jira.transition_to_status(dst_key, new_status)
                    if ok:
                        fields_synced.append("status")
                    else:
                        fields_skipped.append("status:no_transition")

                existing_src = _get_system_hashes(twin.field_hash, src_hash_slot)
                existing_dst = _get_system_hashes(twin.field_hash, dst_hash_slot)
                updated_src = merge_hashes(existing_src, diff_result.new_field_hash)
                updated_dst = merge_hashes(existing_dst, diff_result.new_field_hash)
                await twin_repo.update_field_hash(
                    twin,
                    {src_hash_slot: updated_src, dst_hash_slot: updated_dst},
                )
                logger.info(
                    "jira_to_jira_issue_updated",
                    message=f"Updated Jira {dst_key} from {jira_key} ({len(fields_synced)} field(s))",
                    src=jira_key,
                    dst=dst_key,
                    fields=fields_synced,
                )

            mark_written("jira", jira_key, ttl_seconds=180, scope=f"{db_pair.id}:{incoming_side}")
            mark_written("jira", dst_key, ttl_seconds=180, scope=f"{db_pair.id}:{dst_side}")

    except Exception as exc:
        error_message = str(exc)
        logger.error("process_jira_to_jira_failed", jira_key=jira_key, pair_id=db_pair.id, error=error_message)

    duration_ms = int(time.time() * 1000) - start_ms
    await log_repo.update(
        log_entry.id,
        status="failed" if error_message else "success",
        ones_id=twin.ones_id if twin else (jira_key if incoming_side == "a" else None),
        jira_key=twin.jira_key if twin else (jira_key if incoming_side == "b" else None),
        summary=summary,
        fields_synced=fields_synced,
        fields_skipped=fields_skipped,
        fields_ignored=fields_ignored,
        error_message=error_message,
        duration_ms=duration_ms,
    )
