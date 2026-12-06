"""
backend/app/connectors/ones/client.py
--------------------------------------
Async HTTP client for the ONES REST API v2.

Handles all communication with ONES Cloud:
  - Issue CRUD
  - Comments
  - Attachments
  - Field discovery
  - Member listing (for person reconciliation)

Auth: Personal API Key via Ones-Auth-Token + Ones-User-Id headers.
Retries: uses @with_retry_async for transient 5xx errors.
Logging: every request/response is logged at DEBUG level.
"""

from __future__ import annotations

import mimetypes
import time
from typing import Any

import httpx

from app.config import get_settings
from app.utils.logger import get_logger
from app.utils.retry import with_retry_async

logger = get_logger(__name__)


class ONESClient:
    """
    Async client for the ONES Project Management API.

    Usage:
        async with ONESClient() as client:
            issue = await client.get_issue(project_uuid, issue_uuid)
    """

    def __init__(self, connection: Any = None) -> None:
        if connection is not None:
            # support either dict or ORM model for flexibility
            if isinstance(connection, dict):
                self._base_url = connection.get("base_url", "").rstrip("/")
                self._token = connection.get("api_token") or ""
                self._user_id = connection.get("username") or ""
                self._team_uuid = connection.get("team_uuid")
            else:
                self._base_url = connection.base_url.rstrip("/")
                self._token = connection.api_token or ""
                self._user_id = connection.username or ""
                self._team_uuid = connection.team_uuid
        else:
            settings = get_settings()
            self._base_url = settings.ONES_BASE_URL.rstrip("/")
            self._token = settings.ONES_AUTH_TOKEN or ""
            self._user_id = settings.ONES_USER_ID or ""
            self._team_uuid = settings.ONES_TEAM_UUID

        self._headers = {
            "Authorization": f"Bearer {self._token}" if self._token else "",
            "Ones-Auth-Token": self._token,
            "Ones-User-Id": self._user_id,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        self._client: httpx.AsyncClient | None = None
        self._options_cache: dict[str, list[dict]] | None = None
        self._options_cache_ts: float = 0.0
        self._field_alias_to_uuid: dict[str, str] = {}
        self._plugin_options_cache: dict[tuple[str, str, str], tuple[float, list[dict]]] = {}

    async def __aenter__(self) -> "ONESClient":
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            headers=self._headers,
            timeout=30.0,
        )
        return self

    async def __aexit__(self, *args: Any) -> None:
        if self._client:
            await self._client.aclose()

    def _client_or_raise(self) -> httpx.AsyncClient:
        if self._client is None:
            raise RuntimeError("ONESClient must be used as async context manager")
        return self._client

    def _project_url(self, project_uuid: str, path: str) -> str:
        return f"/project/api/project/{project_uuid}/{path}"

    def _team_url(self, path: str) -> str:
        return f"/project/api/team/{self._team_uuid}/{path}"

    async def _get(self, url: str, params: dict | None = None) -> Any:
        client = self._client_or_raise()
        logger.debug("ones_api_get", url=url, params=params)
        resp = await client.get(url, params=params)
        resp.raise_for_status()
        return resp.json()

    async def _post(self, url: str, json: dict, params: dict | None = None) -> Any:
        client = self._client_or_raise()
        logger.debug("ones_api_post", url=url, params=params)
        resp = await client.post(url, json=json, params=params)
        resp.raise_for_status()
        return resp.json()

    async def _put(self, url: str, json: dict, params: dict | None = None) -> Any:
        client = self._client_or_raise()
        logger.debug("ones_api_put", url=url, params=params)
        resp = await client.put(url, json=json, params=params)
        resp.raise_for_status()
        return resp.json()

    @with_retry_async()
    async def test_connection(self) -> dict:
        """Test API token validity using the standard ONES /oauth2/introspect endpoint."""
        url = "/oauth2/introspect"
        client = self._client_or_raise()
        logger.debug("ones_test_connection", url=url)
        resp = await client.get(url)
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data, dict):
            if data.get("active") is False:
                raise RuntimeError("ONES token is inactive or expired. Please check or regenerate your API token in ONES.")
            if data.get("result") == "FAIL":
                raise RuntimeError(data.get("errorMsg") or "ONES API token rejected by server.")
        return data

    # ── Issues ────────────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_issue(self, project_uuid: str, issue_uuid: str) -> dict:
        """Fetch a single issue by UUID — always returns full current state."""
        if self._team_uuid:
            try:
                base_clean = self._base_url.replace("/api", "").rstrip("/")
                url = f"{base_clean}/openapi/v2/project/issues/{issue_uuid}"
                data = await self._get(url, params={"teamID": self._team_uuid})
                logger.info("ones_get_issue_v2", issue=issue_uuid)
                return data.get("data", data)
            except Exception as e:
                logger.debug("ones_get_issue_v2_fallback", error=str(e))

        url = self._project_url(project_uuid, f"issue/{issue_uuid}")
        data = await self._get(url)
        logger.info("ones_get_issue", project=project_uuid, issue=issue_uuid)
        return data.get("data", data)

    @with_retry_async()
    async def create_issue(self, project_uuid: str, payload: dict) -> dict:
        """Create a new issue. Returns created issue with uuid."""
        if not payload.get("title") and payload.get("summary"):
            payload["title"] = payload["summary"]
        elif not payload.get("summary") and payload.get("title"):
            payload["summary"] = payload["title"]

        if self._team_uuid:
            base_clean = self._base_url.replace("/api", "").rstrip("/")
            url = f"{base_clean}/openapi/v2/project/issues"
            data = await self._post(url, json=payload, params={"teamID": self._team_uuid})
            if isinstance(data, dict) and data.get("result") == "FAIL":
                raise RuntimeError(f"ONES API create_issue rejected: {data.get('errorMsg') or data.get('errorCode')}")
            logger.info("ones_create_issue_v2", project=project_uuid)
            return data.get("data", data)

        url = self._project_url(project_uuid, "issue")
        data = await self._post(url, payload)
        if isinstance(data, dict) and data.get("result") == "FAIL":
            raise RuntimeError(f"ONES API create_issue rejected: {data.get('errorMsg') or data.get('errorCode')}")
        logger.info("ones_create_issue", project=project_uuid, title=payload.get("summary"))
        return data.get("data", data)

    @with_retry_async()
    async def update_issue(self, project_uuid: str, issue_uuid: str, payload: dict) -> dict:
        """Update fields on an existing issue. Payload should contain only changed fields."""
        if self._team_uuid:
            try:
                base_clean = self._base_url.replace("/api", "").rstrip("/")
                url = f"{base_clean}/openapi/v2/project/issues/{issue_uuid}"
                data = await self._put(url, json=payload, params={"teamID": self._team_uuid})
                logger.info("ones_update_issue_v2", issue=issue_uuid)
                return data.get("data", data)
            except Exception as e:
                logger.debug("ones_update_issue_v2_fallback", error=str(e))

        url = self._project_url(project_uuid, f"issue/{issue_uuid}")
        data = await self._put(url, payload)
        logger.info("ones_update_issue", project=project_uuid, issue=issue_uuid, fields=list(payload.keys()))
        return data.get("data", data)

    @with_retry_async()
    async def list_issues_since(
        self,
        project_uuid: str,
        since_ts_ms: int,
        issue_type: str | None = None,
        limit: int = 50,
    ) -> list[dict]:
        """
        List issues updated since a given timestamp (milliseconds epoch) using ONESQL v3 query.
        Used by the polling fallback to identify new and modified tickets.
        """
        type_filter = f"and uid(field007) == '{issue_type}'" if issue_type else ""
        query = f"""
        select
          uuid,
          field001,
          uid(field006) as project,
          uid(field007) as issue_type,
          uid(field010) as updatedAtMs
        from issue
        where uid(field010) >= {since_ts_ms}
          and uid(field006) == '{project_uuid}'
          {type_filter}
        order by uid(field010) desc
        limit {limit}
        """
        url = f"{self._base_url}/openapi/v3alpha/onesql/query"
        client = self._client_or_raise()
        resp = await client.post(
            url,
            params={"teamID": self._team_uuid},
            json={"query": query.strip()},
            headers=self._headers,
        )
        if resp.status_code == 200:
            data = resp.json()
            raw_items = data.get("data", {}).get("data", [])
            issues = []
            for wrapper in raw_items:
                item = wrapper.get("item", {})
                if item.get("uuid"):
                    issues.append({
                        "uuid": item.get("uuid"),
                        "title": item.get("field001", ""),
                        "project": item.get("project", project_uuid),
                        "type": item.get("issue_type", issue_type or ""),
                        "updated_at_ms": item.get("updatedAtMs", 0),
                    })
            logger.info("ones_list_issues_since", project=project_uuid, count=len(issues))
            return issues

        logger.warning(
            "ones_list_issues_since_failed",
            project=project_uuid,
            status=resp.status_code,
            body=resp.text[:200],
        )
        return []

    # ── Fields ────────────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_fields(self, project_uuid: str | None = None) -> list[dict]:
        """
        Fetch all issue field definitions from ONES catalog with pagination.
        Uses OpenAPI v2:
            GET /openapi/v2/project/searchIssueFields?teamID={team_uuid}&limit=500
        Reference: https://docs.ones.com/developer/openapi/api/search-issue-fields/
        Returns list of {uuid, name, type, required, raw_type} objects.
        """
        all_fields: list[dict] = []
        cursor: str | None = None
        max_pages = 6  # Cap up to 3000 fields

        # Normalization mapping from ONES OpenAPI field types to SyncHub standard types
        type_mapping = {
            "single_line_text": "text",
            "name": "text",
            "hyperlink": "text",
            "text": "text",
            "multi_line_text": "rich_text",
            "rich_desc": "rich_text",
            "richtext": "rich_text",
            "float": "number",
            "integer": "number",
            "plugin_float": "number",
            "story_point": "number",
            "estimated_manhour": "number",
            "recorded_manhour": "number",
            "remaining_manhour": "number",
            "total_actual_hours": "number",
            "total_estimated_hours": "number",
            "total_remaining_hours": "number",
            "estimate_variance": "number",
            "stay_count": "number",
            "stay_time": "number",
            "single_option": "select",
            "plugin_single_option": "select",
            "cascade_single_option": "select",
            "priority": "select",
            "multi_option": "multiselect",
            "plugin_multi_option": "multiselect",
            "tag": "multiselect",
            "date": "date",
            "datetime": "date",
            "create_time": "date",
            "update_time": "date",
            "plan_start_date": "date",
            "plan_end_date": "date",
            "single_member": "user",
            "multi_member": "user",
            "creator": "user",
            "assign": "user",
            "watcher": "user",
            "multi_user_group": "user",
            "status": "status",
            "status_category": "status",
        }

        for _ in range(max_pages):
            params: dict[str, Any] = {"limit": 500}
            if self._team_uuid:
                params["teamID"] = self._team_uuid
            if cursor:
                params["cursor"] = cursor

            try:
                data = await self._get("/openapi/v2/project/searchIssueFields", params=params)
            except Exception as exc:
                logger.debug("ones_search_issue_fields_openapi_failed", error=str(exc))
                break

            batch = []
            page_info = {}
            if isinstance(data, dict):
                inner = data.get("data")
                if isinstance(inner, dict):
                    batch = inner.get("list") or inner.get("items") or []
                    page_info = inner.get("pageInfo", {})
                elif isinstance(inner, list):
                    batch = inner
            elif isinstance(data, list):
                batch = data

            for f in batch:
                fid = str(f.get("id") or f.get("uuid") or "")
                fname = f.get("name") or fid
                raw_type = str(f.get("fieldType") or f.get("valueType") or "").lower()
                val_type = str(f.get("valueType") or "").lower()

                # Infer type
                if raw_type in type_mapping:
                    synchub_type = type_mapping[raw_type]
                elif val_type in type_mapping:
                    synchub_type = type_mapping[val_type]
                elif "float" in raw_type or "int" in raw_type or "hour" in raw_type or ("time" in raw_type and "date" not in raw_type):
                    synchub_type = "number"
                elif "option" in raw_type:
                    synchub_type = "multiselect" if "multi" in raw_type else "select"
                elif "text" in raw_type:
                    synchub_type = "rich_text" if ("multi" in raw_type or "rich" in raw_type) else "text"
                elif "member" in raw_type or "user" in raw_type:
                    synchub_type = "user"
                elif "date" in raw_type:
                    synchub_type = "date"
                else:
                    synchub_type = "text"

                if fid:
                    all_fields.append({
                        "uuid": fid,
                        "name": fname,
                        "type": synchub_type,
                        "required": bool(f.get("required", False)),
                        "raw_type": raw_type,
                    })

            if page_info.get("hasNextPage") and page_info.get("endCursor"):
                cursor = page_info["endCursor"]
            else:
                break

        if all_fields:
            # Sort fields alphabetically for optimal user experience
            all_fields.sort(key=lambda x: x["name"].lower())
            logger.info("ones_get_fields_catalog_succeeded", count=len(all_fields))
            return all_fields

        # Legacy fallback if searchIssueFields returned empty
        legacy_endpoints = [
            f"/project/team/{self._team_uuid}/field" if self._team_uuid else None,
            self._project_url(project_uuid, "field") if project_uuid else None,
        ]
        for ep in filter(None, legacy_endpoints):
            try:
                data = await self._get(ep)
                raw = data.get("data", []) if isinstance(data, dict) else data
                if isinstance(raw, list) and raw:
                    return [
                        {
                            "uuid": str(f.get("uuid") or f.get("id", "")),
                            "name": f.get("name", ""),
                            "type": f.get("type", "text"),
                            "required": bool(f.get("required", False)),
                        }
                        for f in raw
                        if f.get("uuid") or f.get("id")
                    ]
            except Exception:
                pass

        return []

    # ── Members ───────────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_members(self) -> list[dict]:
        """
        Get all team members. Used for person reconciliation.
        Returns list of {uuid, email, name} objects.
        """
        url = self._team_url("member")
        data = await self._get(url)
        members = data.get("data", [])
        logger.info("ones_get_members", count=len(members))
        return members

    # ── Comments ──────────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_comments(self, project_uuid: str, issue_uuid: str) -> list[dict]:
        """Get all comments on an issue, sorted by created_at ascending."""
        url = self._project_url(project_uuid, f"issue/{issue_uuid}/comment")
        data = await self._get(url)
        comments = data.get("data", [])
        logger.debug("ones_get_comments", project=project_uuid, issue=issue_uuid, count=len(comments))
        return comments

    @with_retry_async()
    async def add_comment(self, project_uuid: str, issue_uuid: str, body: str) -> dict:
        """
        Add a comment to an issue.
        body: HTML string (ONES stores comments as HTML)
        """
        url = self._project_url(project_uuid, f"issue/{issue_uuid}/comment")
        data = await self._post(url, {"content": body})
        logger.info("ones_add_comment", project=project_uuid, issue=issue_uuid)
        return data.get("data", data)

    # ── Attachments ───────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_attachments(self, project_uuid: str, issue_uuid: str) -> list[dict]:
        """List all attachments on an issue."""
        url = self._project_url(project_uuid, f"issue/{issue_uuid}/resources")
        data = await self._get(url)
        attachments = data.get("data", [])
        logger.debug("ones_get_attachments", project=project_uuid, issue=issue_uuid, count=len(attachments))
        return attachments

    async def download_attachment(self, download_url: str) -> bytes:
        """
        Download attachment bytes from the ONES CDN.
        Requires auth headers (ONES CDN URLs are authenticated).
        """
        client = self._client_or_raise()
        logger.debug("ones_download_attachment", url=download_url)
        resp = await client.get(download_url)
        resp.raise_for_status()
        return resp.content

    @with_retry_async()
    async def upload_attachment(
        self,
        project_uuid: str,
        issue_uuid: str,
        file_bytes: bytes,
        filename: str,
    ) -> dict:
        """Upload an attachment to an issue. Uses multipart/form-data."""
        client = self._client_or_raise()
        url = self._project_url(project_uuid, f"issue/{issue_uuid}/resources")
        mime_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        # Remove Content-Type from headers for multipart (httpx sets it automatically)
        headers = {k: v for k, v in self._headers.items() if k != "Content-Type"}
        resp = await client.post(
            url,
            files={"file": (filename, file_bytes, mime_type)},
            headers=headers,
        )
        resp.raise_for_status()
        data = resp.json()
        logger.info("ones_upload_attachment", project=project_uuid, issue=issue_uuid, filename=filename)
        return data.get("data", data)

    # ── Projects & Work Item Types ────────────────────────────────────────────

    @with_retry_async()
    async def get_projects(self) -> list[dict]:
        """
        Fetch all projects accessible in the ONES team with pagination.
        Uses OpenAPI v2:
            GET /openapi/v2/project/projects?teamID={team_uuid}&limit=100
        Reference: https://docs.ones.com/developer/openapi/api/01-get-team-project-list/
        """
        all_projects: list[dict] = []
        cursor: str | None = None
        max_pages = 10  # safety cap up to 1000 projects

        for _ in range(max_pages):
            params: dict[str, Any] = {"limit": 100}
            if self._team_uuid:
                params["teamID"] = self._team_uuid
            if cursor:
                params["cursor"] = cursor

            try:
                data = await self._get("/openapi/v2/project/projects", params=params)
            except Exception as exc:
                logger.debug("ones_get_projects_openapi_failed", error=str(exc))
                break

            batch = []
            page_info = {}
            if isinstance(data, dict):
                inner = data.get("data")
                if isinstance(inner, dict):
                    batch = inner.get("list") or inner.get("projects") or inner.get("items") or []
                    page_info = inner.get("pageInfo", {})
                elif isinstance(inner, list):
                    batch = inner
                if not batch:
                    batch = data.get("list") or data.get("projects") or data.get("items") or []
                    page_info = data.get("pageInfo", {})
            elif isinstance(data, list):
                batch = data

            for p in batch:
                pid = str(p.get("id") or p.get("uuid") or "")
                pname = p.get("name") or pid
                if pid:
                    all_projects.append({
                        "uuid": pid,
                        "name": pname,
                        "status": p.get("status", 1),
                        "description": p.get("desc") or p.get("description", ""),
                        "is_archive": bool(p.get("isArchive") or p.get("is_archive", False)),
                    })

            if page_info.get("hasNextPage") and page_info.get("endCursor"):
                cursor = page_info["endCursor"]
            else:
                break

        if all_projects:
            logger.info("ones_get_projects_succeeded", count=len(all_projects))
            return all_projects

        # Fallback to legacy endpoints if OpenAPI didn't return
        legacy_endpoints = [
            f"/project/projects?teamID={self._team_uuid}" if self._team_uuid else "/project/projects",
            self._team_url("project"),
            self._team_url("items"),
        ]
        for endpoint in legacy_endpoints:
            try:
                data = await self._get(endpoint)
                raw = []
                if isinstance(data, dict):
                    inner = data.get("data")
                    if isinstance(inner, dict):
                        raw = inner.get("projects") or inner.get("list") or inner.get("items") or []
                    elif isinstance(inner, list):
                        raw = inner
                    if not raw:
                        raw = data.get("projects") or data.get("list") or data.get("items") or []
                elif isinstance(data, list):
                    raw = data

                if raw:
                    return [
                        {
                            "uuid": str(p.get("id") or p.get("uuid") or ""),
                            "name": p.get("name", ""),
                            "status": p.get("status", 1),
                            "description": p.get("desc") or p.get("description", ""),
                        }
                        for p in raw
                        if p.get("id") or p.get("uuid")
                    ]
            except Exception:
                pass

        return []

    @with_retry_async()
    async def get_work_item_types(self, project_uuid: str) -> list[dict]:
        """
        Fetch work item / task types configured for a specific ONES project.
        Uses OpenAPI v2:
            GET /openapi/v2/project/issueTypes?teamID={team_uuid}&limit=100
        Reference: https://docs.ones.com/developer/openapi/api/get-a-list-of-issue-types/
        Paginates all issue types in team and filters strictly by project ID.
        """
        all_issue_types: list[dict] = []
        cursor: str | None = None
        max_pages = 10  # safety cap up to 1000 issue types

        for _ in range(max_pages):
            params: dict[str, Any] = {"limit": 100}
            if self._team_uuid:
                params["teamID"] = self._team_uuid
            if cursor:
                params["cursor"] = cursor

            try:
                data = await self._get("/openapi/v2/project/issueTypes", params=params)
            except Exception as exc:
                logger.debug("ones_get_issue_types_openapi_failed", error=str(exc))
                break

            batch = []
            page_info = {}
            if isinstance(data, dict):
                inner = data.get("data")
                if isinstance(inner, dict):
                    batch = inner.get("list") or inner.get("items") or inner.get("issueTypes") or []
                    page_info = inner.get("pageInfo", {})
                elif isinstance(inner, list):
                    batch = inner
                if not batch:
                    batch = data.get("list") or data.get("items") or data.get("issueTypes") or []
                    page_info = data.get("pageInfo", {})
            elif isinstance(data, list):
                batch = data

            all_issue_types.extend(batch)

            if page_info.get("hasNextPage") and page_info.get("endCursor"):
                cursor = page_info["endCursor"]
            else:
                break

        target_pid = str(project_uuid).strip()
        matched: list[dict] = []
        global_types: list[dict] = []

        for it in all_issue_types:
            it_id = str(it.get("id") or it.get("uuid") or "")
            it_name = it.get("name") or it_id
            if not it_id:
                continue

            entry = {
                "uuid": it_id,
                "name": it_name,
                "default": bool(it.get("default", False)),
            }

            # 1. Projects array (standard ONES OpenAPI structure: it['projects'] = [{'id': '...', 'name': '...'}, ...])
            projs = it.get("projects") or []
            if isinstance(projs, dict):
                projs = [projs]
            elif not isinstance(projs, list):
                projs = []

            # 2. Check singular 'project' object or ID
            single_p = it.get("project")
            if isinstance(single_p, dict):
                projs.append(single_p)
            elif isinstance(single_p, str):
                projs.append({"id": single_p})

            if it.get("project_id"):
                projs.append({"id": it["project_id"]})
            if it.get("projectId"):
                projs.append({"id": it["projectId"]})

            # Check if this issue type is linked to the target project
            is_project_match = any(
                str(p.get("id") or p.get("uuid") or "").strip() == target_pid
                or str(p.get("name", "")).strip().lower() == target_pid.lower()
                for p in projs
                if isinstance(p, dict)
            )

            if is_project_match:
                matched.append(entry)
            elif not projs:
                # Issue types with no project bindings are global
                global_types.append(entry)

        if matched:
            logger.info("ones_issue_types_matched_project", project=project_uuid, count=len(matched))
            return matched

        # If project has no explicitly linked issue types, return global types if available
        if global_types:
            logger.info("ones_issue_types_fallback_global", project=project_uuid, count=len(global_types))
            return global_types

        # Project-specific legacy fallback
        try:
            url = self._project_url(project_uuid, "task_type")
            data = await self._get(url)
            task_types = data.get("data", []) if isinstance(data, dict) else []
            if task_types:
                return [
                    {
                        "uuid": str(tt.get("uuid") or tt.get("id", "")),
                        "name": tt.get("name", ""),
                        "default": bool(tt.get("default", False)),
                    }
                    for tt in task_types
                    if tt.get("uuid") or tt.get("id")
                ]
        except Exception:
            pass

        # Standard default task types for ONES
        return [
            {"uuid": "task", "name": "Task"},
            {"uuid": "requirement", "name": "Requirement / Story"},
            {"uuid": "bug", "name": "Defect / Bug"},
        ]

    @with_retry_async()
    async def get_issue_statuses(self) -> list[dict]:
        """
        Fetch all issue status definitions using OpenAPI v2:
            GET /openapi/v2/project/issueStatuses?teamID={team_uuid}
        Reference: https://docs.ones.com/developer/openapi/api/get-a-list-of-issue-status/
        Returns list of {"uuid": id, "name": name, "value": name, "category": category}
        """
        now = time.time()
        cached = getattr(self, "_statuses_cache", None)
        cached_ts = getattr(self, "_statuses_cache_ts", 0.0)
        if cached is not None and (now - cached_ts) < 600:
            return cached

        base_clean = self._base_url.replace("/api", "").rstrip("/")
        url = f"{base_clean}/openapi/v2/project/issueStatuses"
        params: dict[str, Any] = {"limit": 100}
        if self._team_uuid:
            params["teamID"] = self._team_uuid

        statuses: list[dict] = []
        cursor: str | None = None
        max_pages = 10

        for _ in range(max_pages):
            if cursor:
                params["cursor"] = cursor
            try:
                res = await self._get(url, params=params)
            except Exception as exc:
                logger.warning("ones_get_issue_statuses_failed", error=str(exc))
                break

            data = res.get("data", {}) if isinstance(res, dict) else {}
            item_list = data.get("list", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])
            for item in item_list:
                sid = str(item.get("id") or item.get("uuid") or "")
                sname = str(item.get("name") or "")
                category = str(item.get("category") or "")
                if sid and sname:
                    statuses.append({
                        "uuid": sid,
                        "name": sname,
                        "value": sname,
                        "category": category,
                    })

            page_info = data.get("pageInfo", {}) if isinstance(data, dict) else {}
            if page_info.get("hasNextPage") and page_info.get("endCursor"):
                cursor = page_info["endCursor"]
            else:
                break

        self._statuses_cache = statuses
        self._statuses_cache_ts = now
        logger.info("ones_get_issue_statuses", count=len(statuses))
        return statuses

    async def _get_plugin_field_options(
        self,
        project_uuid: str,
        field_uuid: str,
        issue_type_uuid: str | None = None,
    ) -> list[dict]:
        """
        Fetch dynamic plugin-populated field options via ONES OpenAPI v3alpha:
        POST {host_root}/openapi/v3alpha/field/plugin-options
        """
        cache_key = (project_uuid or "", str(field_uuid), issue_type_uuid or "")
        now = time.time()
        cached_entry = self._plugin_options_cache.get(cache_key)
        if cached_entry and (now - cached_entry[0]) <= 600:
            return cached_entry[1]

        client = self._client_or_raise()
        # Strip any /api or /openapi/v2 path so we hit {host_root}/openapi/v3alpha/field/plugin-options
        host_root = str(client.base_url.copy_with(path="", query=None)).rstrip("/")
        plugin_options_url = f"{host_root}/openapi/v3alpha/field/plugin-options"

        resolved_issue_type = issue_type_uuid
        if issue_type_uuid and project_uuid:
            try:
                issue_types = await self.get_issue_types(project_uuid)
                by_id = {str(it.get("uuid") or "") for it in issue_types}
                if issue_type_uuid not in by_id:
                    matched_it = next(
                        (
                            it.get("uuid")
                            for it in issue_types
                            if str(it.get("name") or "").strip().lower() == str(issue_type_uuid).strip().lower()
                        ),
                        None,
                    )
                    if matched_it:
                        resolved_issue_type = str(matched_it)
            except Exception:
                pass

        context: dict[str, str] = {}
        if project_uuid:
            context["project_uuid"] = project_uuid
        if resolved_issue_type:
            context["issue_type_uuid"] = resolved_issue_type

        params = {"teamID": self._team_uuid} if self._team_uuid else {}
        page = 1
        size = 50
        plugin_options: list[dict] = []

        while True:
            post_body: dict[str, Any] = {
                "field_uuid": str(field_uuid),
                "pagination": {
                    "page": page,
                    "size": size,
                },
            }
            if context:
                post_body["context"] = context

            try:
                resp = await client.post(
                    plugin_options_url,
                    params=params,
                    json=post_body,
                )
            except Exception as exc:
                logger.warning(
                    "ones_plugin_options_request_failed",
                    field_uuid=field_uuid,
                    url=plugin_options_url,
                    error=str(exc),
                )
                break

            if resp.status_code != 200:
                logger.warning(
                    "ones_plugin_options_http_error",
                    field_uuid=field_uuid,
                    status=resp.status_code,
                    url=str(resp.url),
                    body=resp.text[:300],
                )
                break

            try:
                payload = resp.json()
            except Exception as exc:
                logger.warning(
                    "ones_plugin_options_invalid_json",
                    field_uuid=field_uuid,
                    body=resp.text[:300],
                    error=str(exc),
                )
                break
            if not isinstance(payload, dict) or payload.get("result") != "SUCCESS":
                logger.warning(
                    "ones_plugin_options_non_success",
                    field_uuid=field_uuid,
                    payload=str(payload)[:300],
                )
                break

            data = payload.get("data") or {}
            raw_options = data.get("options") or []
            if not raw_options:
                break

            for opt in raw_options:
                if not isinstance(opt, dict):
                    continue
                opt_id = str(opt.get("uuid") or opt.get("id") or "").strip()
                opt_label = str(opt.get("value") or opt.get("name") or opt_id).strip()
                if opt_id:
                    plugin_options.append({
                        "uuid": opt_id,
                        "name": opt_label,
                        "value": opt_label,
                    })

            page_result = data.get("page_result") or {}
            total = page_result.get("total")
            if total is None or page * size >= int(total):
                break
            page += 1

        if plugin_options:
            self._plugin_options_cache[cache_key] = (now, plugin_options)
            logger.info(
                "ones_plugin_options_fetched",
                field_uuid=field_uuid,
                project=project_uuid,
                count=len(plugin_options),
            )
        return plugin_options

    @with_retry_async()
    async def get_field_options(
        self,
        project_uuid: str,
        field_uuid: str,
        issue_type_uuid: str | None = None,
    ) -> list[dict]:
        """
        Fetch allowed dropdown / choice values for a ONES field.
        Uses /openapi/v2/project/issueStatuses for issue status (field005),
        /openapi/v2/project/issueFields for standard choice fields, and falls back
        to /openapi/v3alpha/field/plugin-options for ONEScript/plugin-driven fields.
        """
        target = str(field_uuid).strip()
        # Status field (field005) uses dedicated /openapi/v2/project/issueStatuses API
        if target.lower() in ("field005", "status", "task_status", "issue_status"):
            return await self.get_issue_statuses()
        now = time.time()
        cached = getattr(self, "_options_cache", None)
        cached_ts = getattr(self, "_options_cache_ts", 0.0)

        if cached is None or (now - cached_ts) > 600:
            options_map: dict[str, list[dict]] = {}
            cursor: str | None = None
            max_pages = 5

            for _ in range(max_pages):
                params: dict[str, Any] = {"limit": 500}
                if self._team_uuid:
                    params["teamID"] = self._team_uuid
                if cursor:
                    params["cursor"] = cursor

                try:
                    res = await self._get("/openapi/v2/project/issueFields", params=params)
                except Exception as exc:
                    logger.debug("ones_issue_fields_options_failed", error=str(exc))
                    break

                batch = []
                page_info = {}
                if isinstance(res, dict):
                    inner = res.get("data", {})
                    if isinstance(inner, dict):
                        batch = inner.get("list") or []
                        page_info = inner.get("pageInfo", {})
                    elif isinstance(inner, list):
                        batch = inner

                for item in batch:
                    fid = str(item.get("id") or item.get("uuid") or "")
                    fname = str(item.get("name") or "")
                    if fid:
                        self._field_alias_to_uuid[fid] = fid
                        if fname:
                            self._field_alias_to_uuid[fname.lower()] = fid
                        for alias in (item.get("aliases") or []):
                            if alias:
                                self._field_alias_to_uuid[str(alias)] = fid

                    raw_opts = item.get("options") or []
                    if raw_opts:
                        parsed = [
                            {
                                "uuid": str(o.get("id") or o.get("uuid") or o.get("value", "")),
                                "name": str(o.get("value") or o.get("name", "")),
                                "value": str(o.get("value") or o.get("name", "")),
                            }
                            for o in raw_opts
                            if isinstance(o, dict)
                        ]
                        if fid:
                            options_map[fid] = parsed
                        if fname:
                            options_map[fname.lower()] = parsed
                        for alias in (item.get("aliases") or []):
                            if alias:
                                options_map[str(alias)] = parsed

                if page_info.get("hasNextPage") and page_info.get("endCursor"):
                    cursor = page_info["endCursor"]
                else:
                    break

            self._options_cache = options_map
            self._options_cache_ts = now
            cached = options_map

        target = str(field_uuid).strip()
        if target in cached:
            return cached[target]
        if target.lower() in cached:
            return cached[target.lower()]

        # Case-insensitive search
        for k, v in cached.items():
            if k.lower() == target.lower():
                return v

        # Fallback to legacy fields options if present
        try:
            fields = await self.get_fields(project_uuid)
            for f in fields:
                if f.get("uuid") == field_uuid or str(f.get("name", "")).lower() == target.lower():
                    raw_options = f.get("options", [])
                    if raw_options:
                        return [
                            {
                                "uuid": str(opt.get("uuid", opt.get("value", ""))),
                                "name": opt.get("value", opt.get("name", str(opt))),
                                "value": opt.get("value", opt.get("name", str(opt))),
                            }
                            for opt in raw_options
                        ]
        except Exception:
            pass

        # Fallback for plugin-driven fields (e.g. plugin_single_option / ONEScript fields)
        canonical_field_uuid = (
            self._field_alias_to_uuid.get(target)
            or self._field_alias_to_uuid.get(target.lower())
            or target
        )
        return await self._get_plugin_field_options(
            project_uuid=project_uuid,
            field_uuid=canonical_field_uuid,
            issue_type_uuid=issue_type_uuid,
        )
