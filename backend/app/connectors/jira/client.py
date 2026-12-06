"""
backend/app/connectors/jira/client.py
--------------------------------------
Async HTTP client for Jira REST APIs.

Supports both:
  1. Jira Cloud: REST API v3, Basic Auth (email:api_token), ADF rich text format.
  2. Jira Server / Jira Data Center: REST API v2, Personal Access Token (Bearer <PAT>)
     or Basic Auth (username:password), plain text / wiki markup.
     (Ref: https://confluence.atlassian.com/enterprise/using-personal-access-tokens-1026032365.html)

Handles all communication with Jira:
  - Issue CRUD & payload normalization (Cloud vs Data Center)
  - Status transitions (cannot set status directly — must use Transitions API)
  - Comments (ADF for Cloud, text for Data Center)
  - Attachments (requires X-Atlassian-Token: no-check header)
  - Field schema discovery
  - User search & options mapping
  - Webhook registration
"""

from __future__ import annotations

import base64
import mimetypes
import time
from typing import Any

import httpx

from app.config import get_settings
from app.connectors.jira.adf import adf_to_text
from app.utils.logger import get_logger
from app.utils.retry import with_retry_async

logger = get_logger(__name__)


class JiraClient:
    """
    Async client for Jira REST API.
    Auto-detects Jira Cloud vs Jira Data Center / Server and configures
    appropriate API version (v3 vs v2) and authentication (Basic vs Bearer PAT).
    """

    def __init__(self, connection: Any = None) -> None:
        if connection is not None:
            if isinstance(connection, dict):
                self._base_url = connection.get("base_url", "").rstrip("/")
                self._username = connection.get("username")
                self._api_token = connection.get("api_token") or ""
            else:
                self._base_url = connection.base_url.rstrip("/")
                self._username = connection.username
                self._api_token = connection.api_token or ""
        else:
            settings = get_settings()
            self._base_url = settings.JIRA_BASE_URL.rstrip("/")
            self._username = settings.JIRA_EMAIL
            self._api_token = settings.JIRA_API_TOKEN or ""

        # Auto-detect Jira Data Center / Server vs Jira Cloud
        # Jira Cloud URLs are on .atlassian.net; on-prem / DC instances are on custom enterprise domains.
        self._is_server = not ("atlassian.net" in self._base_url.lower())
        self._api_version = "2" if self._is_server else "3"

        # Determine authorization header
        auth_header = self._build_auth_header(self._username, self._api_token, self._is_server)

        self._headers = {
            "Authorization": auth_header,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        self._client: httpx.AsyncClient | None = None
        self._createmeta_cache: dict[str, tuple[float, dict[str, list[dict]]]] = {}
        self._observed_options_cache: dict[tuple[str, str], tuple[float, list[dict]]] = {}

    @staticmethod
    def _build_auth_header(username: str | None, token: str, is_server: bool) -> str:
        """Construct the Authorization header based on instance type and token format."""
        if not token:
            return ""
        # If user explicitly prefixed the token with Bearer or Basic, honor it
        if token.startswith("Bearer ") or token.startswith("Basic "):
            return token

        if is_server:
            # Per Atlassian docs for Jira Data Center:
            # Personal Access Tokens (PATs) must be sent as 'Authorization: Bearer <token>'
            return f"Bearer {token}"
        else:
            # Jira Cloud uses Basic auth with base64(email:api_token)
            creds = base64.b64encode(f"{username or ''}:{token}".encode()).decode()
            return f"Basic {creds}"

    def _build_url(self, path: str) -> str:
        """Construct the full API URL, ensuring correct version (v2 vs v3) and avoiding double prefixes."""
        if path.startswith("/rest/"):
            # If path already includes /rest/api/3 but running against Jira Server/DC, rewrite to v2
            if self._is_server and "/rest/api/3" in path:
                return path.replace("/rest/api/3", "/rest/api/2", 1)
            return path
        clean_path = path.lstrip("/")
        return f"/rest/api/{self._api_version}/{clean_path}"

    async def __aenter__(self) -> "JiraClient":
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
            raise RuntimeError("JiraClient must be used as async context manager")
        return self._client

    async def _get(self, path: str, params: dict | None = None) -> Any:
        client = self._client_or_raise()
        target_url = self._build_url(path)
        logger.debug("jira_api_get", path=target_url, params=params)
        resp = await client.get(target_url, params=params)
        resp.raise_for_status()
        return resp.json()

    async def _post(self, path: str, json: dict) -> Any:
        client = self._client_or_raise()
        target_url = self._build_url(path)
        logger.debug("jira_api_post", path=target_url)
        resp = await client.post(target_url, json=json)
        try:
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            try:
                err_body = resp.json()
            except Exception:
                err_body = resp.text
            raise RuntimeError(f"Jira API error ({resp.status_code}): {err_body}") from exc

        if resp.status_code == 204:
            return {}
        return resp.json()

    async def _put(self, path: str, json: dict) -> Any:
        client = self._client_or_raise()
        target_url = self._build_url(path)
        logger.debug("jira_api_put", path=target_url)
        resp = await client.put(target_url, json=json)
        try:
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            try:
                err_body = resp.json()
            except Exception:
                err_body = resp.text
            raise RuntimeError(f"Jira API error ({resp.status_code}): {err_body}") from exc

        if resp.status_code == 204:
            return {}
        return resp.json()

    # ── Issues ────────────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_issue(self, issue_key: str, fields: list[str] | None = None) -> dict:
        """Fetch a Jira issue by key (e.g. 'PROJ-42')."""
        params = {}
        if fields:
            params["fields"] = ",".join(fields)
        data = await self._get(f"/issue/{issue_key}", params=params or None)
        logger.info("jira_get_issue", key=issue_key)
        return data

    @with_retry_async()
    async def create_issue(self, payload: dict) -> dict:
        """
        Create a new Jira issue.
        Normalizes fields for Jira Server / DC (plain text description, username assignee).
        """
        adapted_payload = dict(payload)
        fields = dict(adapted_payload.get("fields", {}))

        if self._is_server:
            # Jira Server / DC expects plain text strings for all text/rich-text fields (not ADF JSON dicts)
            for k, v in list(fields.items()):
                if isinstance(v, dict) and v.get("type") == "doc":
                    fields[k] = adf_to_text(v)
            # In Jira Server, assignee is identified by 'name' instead of 'accountId'
            if "assignee" in fields and isinstance(fields["assignee"], dict):
                if "accountId" in fields["assignee"] and "name" not in fields["assignee"]:
                    fields["assignee"] = {"name": fields["assignee"]["accountId"]}

        adapted_payload["fields"] = fields
        try:
            data = await self._post("/issue", adapted_payload)
        except RuntimeError as exc:
            err_text = str(exc)
            if "not on the appropriate screen" in err_text or "unknown" in err_text:
                omitted = []
                for field_name in list(fields.keys()):
                    if f"'{field_name}'" in err_text or f'"{field_name}"' in err_text:
                        del fields[field_name]
                        omitted.append(field_name)
                if omitted:
                    logger.warning("jira_create_issue_omitted_off_screen_fields", omitted=omitted)
                    adapted_payload["fields"] = fields
                    data = await self._post("/issue", adapted_payload)
                else:
                    raise
            else:
                raise

        logger.info(
            "jira_create_issue",
            key=data.get("key"),
            project=fields.get("project", {}).get("key"),
        )
        return data

    @with_retry_async()
    async def update_issue(self, issue_key: str, fields: dict) -> dict:
        """
        Update fields on an existing issue.
        Normalizes fields for Jira Server / DC.
        NOTE: Status cannot be updated here — use do_transition() instead.
        """
        adapted_fields = dict(fields)
        if self._is_server:
            # Jira Server / DC expects plain text strings for all text/rich-text fields (not ADF JSON dicts)
            for k, v in list(adapted_fields.items()):
                if isinstance(v, dict) and v.get("type") == "doc":
                    adapted_fields[k] = adf_to_text(v)
            if "assignee" in adapted_fields and isinstance(adapted_fields["assignee"], dict):
                if "accountId" in adapted_fields["assignee"] and "name" not in adapted_fields["assignee"]:
                    adapted_fields["assignee"] = {"name": adapted_fields["assignee"]["accountId"]}

        payload = {"fields": adapted_fields}
        try:
            data = await self._put(f"/issue/{issue_key}", payload)
        except RuntimeError as exc:
            err_text = str(exc)
            if "not on the appropriate screen" in err_text or "unknown" in err_text:
                omitted = []
                for field_name in list(adapted_fields.keys()):
                    if f"'{field_name}'" in err_text or f'"{field_name}"' in err_text:
                        del adapted_fields[field_name]
                        omitted.append(field_name)
                if omitted and adapted_fields:
                    logger.warning("jira_update_issue_omitted_off_screen_fields", key=issue_key, omitted=omitted)
                    payload = {"fields": adapted_fields}
                    data = await self._put(f"/issue/{issue_key}", payload)
                elif not adapted_fields:
                    logger.info("jira_update_issue_no_remaining_fields_after_screen_filter", key=issue_key)
                    return {}
                else:
                    raise
            else:
                raise

        logger.info("jira_update_issue", key=issue_key, fields=list(adapted_fields.keys()))
        return data

    # ── Status Transitions ────────────────────────────────────────────────────

    @with_retry_async()
    async def get_transitions(self, issue_key: str) -> list[dict]:
        """Get the list of available transitions for an issue."""
        data = await self._get(f"/issue/{issue_key}/transitions")
        transitions = data.get("transitions", [])
        logger.debug("jira_get_transitions", key=issue_key, count=len(transitions))
        return transitions

    @with_retry_async()
    async def do_transition(
        self,
        issue_key: str,
        transition_id: str,
        fields: dict | None = None,
    ) -> dict:
        """Execute a status transition on an issue."""
        payload: dict = {"transition": {"id": transition_id}}
        if fields:
            payload["fields"] = fields
        data = await self._post(f"/issue/{issue_key}/transitions", payload)
        logger.info("jira_do_transition", key=issue_key, transition_id=transition_id)
        return data

    async def transition_to_status(
        self,
        issue_key: str,
        target_status: str,
        resolution_map: dict[str, str] | None = None,
    ) -> bool:
        """High-level helper: transition an issue to a target status name."""
        transitions = await self.get_transitions(issue_key)
        match = next(
            (t for t in transitions if t.get("to", {}).get("name", "").lower() == target_status.lower()),
            None,
        )
        if not match:
            logger.warning(
                "jira_no_transition_found",
                key=issue_key,
                target=target_status,
                available=[t.get("to", {}).get("name") for t in transitions],
            )
            return False

        extra_fields = {}
        if resolution_map and target_status in resolution_map:
            extra_fields["resolution"] = {"name": resolution_map[target_status]}

        await self.do_transition(issue_key, match["id"], extra_fields or None)
        return True

    # ── Field Schema ──────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_fields(self) -> list[dict]:
        """Get all Jira fields (system + custom)."""
        data = await self._get("/field")
        logger.info("jira_get_fields", count=len(data) if isinstance(data, list) else 0)
        return data if isinstance(data, list) else []

    @with_retry_async()
    async def get_create_meta(self, project_key: str, issue_type: str) -> dict:
        """Get required/available fields when creating an issue."""
        data = await self._get(
            "/issue/createmeta",
            params={
                "projectKeys": project_key,
                "issuetypeNames": issue_type,
                "expand": "projects.issuetypes.fields",
            },
        )
        return data

    @with_retry_async()
    async def search_issues(
        self,
        jql: str,
        max_results: int = 50,
        fields: list[str] | None = None,
    ) -> list[dict]:
        """
        Search for Jira issues using JQL query.
        Works seamlessly across both Jira Cloud (v3) and Jira Server/Data Center (v2).
        """
        payload = {
            "jql": jql,
            "maxResults": max_results,
            "fields": fields or ["key", "summary", "project", "issuetype", "updated"],
        }
        data = await self._post("/search", payload)
        issues = data.get("issues", []) if isinstance(data, dict) else []
        logger.info("jira_search_issues", jql=jql, count=len(issues))
        return issues

    # ── Users ─────────────────────────────────────────────────────────────────

    @with_retry_async()
    async def search_users(self, query: str) -> list[dict]:
        """
        Search for Jira users by email or display name / username.
        Cloud uses 'query' param; Server/DC uses 'username' param.
        """
        params = {"maxResults": 10}
        if self._is_server:
            params["username"] = query
        else:
            params["query"] = query
        data = await self._get("/user/search", params=params)
        return data if isinstance(data, list) else []

    # ── Comments ──────────────────────────────────────────────────────────────

    @with_retry_async()
    async def get_comments(self, issue_key: str) -> list[dict]:
        """Get all comments on an issue."""
        data = await self._get(f"/issue/{issue_key}/comment", params={"maxResults": 500})
        return data.get("comments", [])

    @with_retry_async()
    async def add_comment(self, issue_key: str, adf_body: Any) -> dict:
        """Add a comment to a Jira issue. Adapts ADF to plain text for Jira Server/DC."""
        if self._is_server:
            body_val = adf_to_text(adf_body) if isinstance(adf_body, dict) else str(adf_body)
            data = await self._post(f"/issue/{issue_key}/comment", {"body": body_val})
        else:
            data = await self._post(f"/issue/{issue_key}/comment", {"body": adf_body})
        logger.info("jira_add_comment", key=issue_key)
        return data

    # ── Attachments ───────────────────────────────────────────────────────────

    async def download_attachment(self, content_url: str) -> bytes:
        """Download attachment bytes from a Jira attachment content URL."""
        client = self._client_or_raise()
        logger.debug("jira_download_attachment", url=content_url)
        resp = await client.get(content_url)
        resp.raise_for_status()
        return resp.content

    @with_retry_async()
    async def upload_attachment(
        self,
        issue_key: str,
        file_bytes: bytes,
        filename: str,
    ) -> list[dict]:
        """Upload an attachment to a Jira issue."""
        client = self._client_or_raise()
        mime_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        headers = {
            "Authorization": self._headers["Authorization"],
            "X-Atlassian-Token": "no-check",
        }
        resp = await client.post(
            self._build_url(f"/issue/{issue_key}/attachments"),
            files={"file": (filename, file_bytes, mime_type)},
            headers=headers,
        )
        resp.raise_for_status()
        return resp.json()

    # ── Webhooks ──────────────────────────────────────────────────────────────

    async def register_webhook(self, url: str, events: list[str], jql: str) -> dict:
        payload = {
            "url": url,
            "webhooks": [{"events": events, "jqlFilter": jql}],
        }
        return await self._post("/webhook", payload)

    # ── Connection Test ───────────────────────────────────────────────────────

    async def test_connection(self) -> dict:
        """
        Test Jira connectivity. Returns current user info if successful.
        Supports:
          - Jira Data Center / Server via API v2 with Personal Access Token (Bearer <PAT>)
          - Jira Cloud via API v3 / v2 with Basic Auth
          - Dynamic fallback: if 401 or 403 occurs with initial auth or API version,
            retries with alternate auth (Bearer vs Basic) and version (v2 vs v3).
        """
        try:
            data = await self._get("/myself")
            return self._format_user_info(data)
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            logger.warning(
                "jira_test_connection_initial_failed",
                status=status,
                url=str(exc.request.url),
                is_server=self._is_server,
                api_version=self._api_version,
            )

            # If 401 or 403, attempt alternative auth scheme & API v2
            if status in (401, 403) and self._api_token and self._client:
                current_auth = self._headers.get("Authorization", "")
                alt_auth = None

                if current_auth.startswith("Bearer "):
                    # Try Basic Auth fallback
                    creds = base64.b64encode(f"{self._username or ''}:{self._api_token}".encode()).decode()
                    alt_auth = f"Basic {creds}"
                elif current_auth.startswith("Basic "):
                    # Try Bearer Auth fallback (PAT)
                    alt_auth = f"Bearer {self._api_token}"

                # Test with alternative auth header
                if alt_auth:
                    self._headers["Authorization"] = alt_auth
                    self._client.headers["Authorization"] = alt_auth

                    # Ensure v2 is tested (DC/Server doesn't have v3)
                    orig_version = self._api_version
                    self._api_version = "2"
                    try:
                        data = await self._get("/myself")
                        logger.info(
                            "jira_connection_succeeded_with_fallback",
                            auth_type=alt_auth.split()[0],
                            api_version="2",
                        )
                        return self._format_user_info(data)
                    except Exception:
                        # Revert if fallback also failed
                        self._api_version = orig_version
                        self._headers["Authorization"] = current_auth
                        self._client.headers["Authorization"] = current_auth

            # If v3 returned 403/404, try v2 with existing auth
            if status in (403, 404) and self._api_version != "2":
                self._api_version = "2"
                try:
                    data = await self._get("/myself")
                    logger.info("jira_connection_succeeded_with_v2")
                    return self._format_user_info(data)
                except Exception:
                    pass

            # Raise original error with helpful context
            err_msg = (
                f"Jira API returned HTTP {status}. "
                f"Verify your Personal Access Token (PAT) has REST API permissions "
                f"and that {self._base_url} is reachable."
            )
            raise RuntimeError(err_msg) from exc

    @staticmethod
    def _format_user_info(data: dict) -> dict:
        """Normalize user info across Cloud (accountId) and Server/DC (name/key)."""
        account_id = data.get("accountId") or data.get("name") or data.get("key")
        display_name = data.get("displayName") or data.get("name") or account_id
        email = data.get("emailAddress") or data.get("email") or ""
        return {
            "ok": True,
            "account_id": account_id,
            "display_name": display_name,
            "email": email,
        }

    # ── Projects & Issue Types ────────────────────────────────────────────────

    @with_retry_async()
    async def get_projects(self) -> list[dict]:
        """Fetch all accessible projects in Jira (Cloud or Server/DC)."""
        data = await self._get("/project")
        if isinstance(data, list):
            return [
                {
                    "id": p.get("id", ""),
                    "key": p.get("key", ""),
                    "name": p.get("name", ""),
                    "project_type": p.get("projectTypeKey", "software"),
                    "avatar_url": p.get("avatarUrls", {}).get("48x48", ""),
                }
                for p in data
            ]
        return []

    @with_retry_async()
    async def get_issue_types(self, project_key: str) -> list[dict]:
        """Fetch all issue types available for a specific Jira project."""
        try:
            proj = await self._get(f"/project/{project_key}")
            issue_types = proj.get("issueTypes", [])
            if issue_types:
                return [
                    {
                        "id": str(it.get("id", "")),
                        "name": it.get("name", ""),
                        "description": it.get("description", ""),
                        "subtask": it.get("subtask", False),
                        "icon_url": it.get("iconUrl", ""),
                    }
                    for it in issue_types
                ]
        except Exception as exc:
            logger.warning("jira_get_project_issue_types_failed", project=project_key, error=str(exc))

        # Fallback to global issuetypes
        try:
            data = await self._get("/issuetype")
            if isinstance(data, list):
                return [
                    {
                        "id": str(it.get("id", "")),
                        "name": it.get("name", ""),
                        "description": it.get("description", ""),
                        "subtask": it.get("subtask", False),
                    }
                    for it in data
                ]
        except Exception:
            pass
        return []

    @with_retry_async()
    async def get_field_options(self, project_key: str, field_id: str) -> list[dict]:
        """
        Fetch allowed dropdown/choice values for a Jira field.
        Supports:
          1. Standard system fields (status, priority, resolution, components, versions, issuetype)
          2. Jira Cloud Custom Field Options API:
             - /field/{fieldId}/context/{contextId}/option
             - /customField/{fieldId}/option
             (Ref: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-custom-field-options/)
          3. Modern Jira Createmeta API (Cloud & Data Center):
             - /issue/createmeta/{projectKey}/issuetypes
             - /issue/createmeta/{projectKey}/issuetypes/{issueTypeId}
          4. Legacy createmeta fallback (older Jira versions)
        """
        norm_field = field_id.lower().strip()

        # ── 1. Standard Fields ────────────────────────────────────────────────
        # Status
        if norm_field in ("status", "status.name"):
            try:
                statuses_data = await self._get(f"/project/{project_key}/statuses")
                options = []
                seen = set()
                for it in (statuses_data or []):
                    for st in it.get("statuses", []):
                        name = st.get("name", "")
                        if name and name not in seen:
                            seen.add(name)
                            options.append({"id": str(st.get("id", name)), "name": name, "value": name})
                if options:
                    return options
            except Exception as e:
                logger.warning("jira_get_statuses_failed", error=str(e))

        # Priority
        if norm_field in ("priority", "priority.name"):
            try:
                priorities = await self._get("/priority")
                if isinstance(priorities, list):
                    return [
                        {"id": str(p.get("id", "")), "name": p.get("name", ""), "value": p.get("name", "")}
                        for p in priorities
                    ]
            except Exception as e:
                logger.warning("jira_get_priorities_failed", error=str(e))

        # Resolution
        if norm_field in ("resolution", "resolution.name"):
            try:
                resolutions = await self._get("/resolution")
                if isinstance(resolutions, list):
                    return [
                        {"id": str(r.get("id", "")), "name": r.get("name", ""), "value": r.get("name", "")}
                        for r in resolutions
                    ]
            except Exception as e:
                logger.warning("jira_get_resolutions_failed", error=str(e))

        # Components
        if norm_field in ("components", "component"):
            try:
                comps = await self._get(f"/project/{project_key}/components")
                if isinstance(comps, list):
                    return [
                        {"id": str(c.get("id", "")), "name": c.get("name", ""), "value": c.get("name", "")}
                        for c in comps
                    ]
            except Exception as e:
                logger.warning("jira_get_components_failed", error=str(e))

        # Fix Versions / Affected Versions
        if norm_field in ("fixversions", "versions", "version"):
            try:
                versions = await self._get(f"/project/{project_key}/versions")
                if isinstance(versions, list):
                    return [
                        {"id": str(v.get("id", "")), "name": v.get("name", ""), "value": v.get("name", "")}
                        for v in versions
                    ]
            except Exception as e:
                logger.warning("jira_get_versions_failed", error=str(e))

        # Issue Type
        if norm_field in ("issuetype", "issue_type"):
            try:
                types_data = await self._get(f"/project/{project_key}/statuses")
                if isinstance(types_data, list):
                    return [
                        {"id": str(t.get("id", "")), "name": t.get("name", ""), "value": t.get("name", "")}
                        for t in types_data
                    ]
            except Exception:
                pass

        # ── 2. Jira Cloud Custom Field Options API ────────────────────────────
        # Reference: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-custom-field-options/
        if field_id.startswith("customfield_") or "custom" in norm_field:
            # 2a. Context-based options: /field/{fieldId}/context -> /field/{fieldId}/context/{contextId}/option
            try:
                ctx_data = await self._get(f"/field/{field_id}/context")
                contexts = ctx_data.get("values", []) if isinstance(ctx_data, dict) else []
                options = []
                seen_opt = set()
                for ctx in contexts:
                    ctx_id = ctx.get("id")
                    if ctx_id:
                        opts_data = await self._get(f"/field/{field_id}/context/{ctx_id}/option")
                        for opt in opts_data.get("values", []):
                            opt_id = str(opt.get("id") or opt.get("value", ""))
                            opt_val = str(opt.get("value") or opt.get("name", opt_id))
                            if opt_val not in seen_opt:
                                seen_opt.add(opt_val)
                                options.append({
                                    "id": opt_id,
                                    "name": opt_val,
                                    "value": opt_val,
                                })
                if options:
                    return options
            except Exception:
                pass

            # 2b. Direct Custom Field Options endpoint: /customField/{fieldId}/option
            try:
                opts_data = await self._get(f"/customField/{field_id}/option")
                if isinstance(opts_data, dict) and "values" in opts_data:
                    return [
                        {
                            "id": str(opt.get("id") or opt.get("value", "")),
                            "name": str(opt.get("value") or opt.get("name", "")),
                            "value": str(opt.get("value") or opt.get("name", "")),
                        }
                        for opt in opts_data.get("values", [])
                    ]
            except Exception:
                pass

        # ── 3. Modern Jira Createmeta API (Cloud & Data Center) ───────────────
        now = time.time()
        cached_entry = getattr(self, "_createmeta_cache", {}).get(project_key)
        if cached_entry and (now - cached_entry[0]) < 600:
            createmeta_map = cached_entry[1]
        else:
            createmeta_map: dict[str, list[dict]] = {}
            try:
                types_res = await self._get(f"/issue/createmeta/{project_key}/issuetypes")
                issue_types = types_res.get("values", []) if isinstance(types_res, dict) else []
                for it in issue_types:
                    it_id = it.get("id")
                    if not it_id:
                        continue
                    meta = await self._get(f"/issue/createmeta/{project_key}/issuetypes/{it_id}")
                    fields = meta.get("values", []) if isinstance(meta, dict) else []
                    for f in fields:
                        fid = str(f.get("fieldId") or f.get("key") or "")
                        fname = str(f.get("name") or "").lower()
                        av = f.get("allowedValues", [])
                        if av:
                            parsed_opts = [
                                {
                                    "id": str(opt.get("id", opt.get("value", opt.get("name", "")))),
                                    "name": opt.get("value", opt.get("name", str(opt))),
                                    "value": opt.get("value", opt.get("name", str(opt))),
                                }
                                for opt in av
                            ]
                            if fid and fid not in createmeta_map:
                                createmeta_map[fid] = parsed_opts
                            if fname and fname not in createmeta_map:
                                createmeta_map[fname] = parsed_opts

                if not hasattr(self, "_createmeta_cache"):
                    self._createmeta_cache = {}
                self._createmeta_cache[project_key] = (now, createmeta_map)
            except Exception as e:
                logger.debug("jira_modern_createmeta_failed", project=project_key, error=str(e))

        if field_id in createmeta_map:
            return createmeta_map[field_id]
        if norm_field in createmeta_map:
            return createmeta_map[norm_field]

        # ── 4. Legacy Createmeta Fallback (older Jira versions) ────────────────
        try:
            meta = await self._get(
                f"/issue/createmeta?projectKeys={project_key}&expand=projects.issuetypes.fields"
            )
            for p in meta.get("projects", []):
                for it in p.get("issuetypes", []):
                    fields = it.get("fields", {})
                    if field_id in fields:
                        allowed = fields[field_id].get("allowedValues", [])
                        if allowed:
                            return [
                                {
                                    "id": str(opt.get("id", opt.get("value", opt.get("name", "")))),
                                    "name": opt.get("value", opt.get("name", str(opt))),
                                    "value": opt.get("value", opt.get("name", str(opt))),
                                }
                                for opt in allowed
                            ]
        except Exception as e:
            logger.debug("jira_legacy_createmeta_failed", error=str(e))

        # ── 5. Observed Values Fallback (DB Pickers / Dynamic Custom Fields) ───
        if field_id.startswith("customfield_"):
            obs_key = (project_key, field_id)
            obs_cached = self._observed_options_cache.get(obs_key)
            if obs_cached and (now - obs_cached[0]) < 600:
                return obs_cached[1]

            try:
                search_res = await self._get(
                    "/search",
                    params={
                        "jql": f"project = {project_key} ORDER BY updated DESC",
                        "maxResults": 50,
                        "fields": field_id,
                    },
                )
                raw_vals: set[str] = set()
                for iss in search_res.get("issues", []):
                    val = (iss.get("fields") or {}).get(field_id)
                    if val is None or val == "":
                        continue
                    items = val if isinstance(val, list) else [val]
                    for item in items:
                        if isinstance(item, dict):
                            s = str(item.get("value") or item.get("name") or item.get("id") or "").strip()
                        else:
                            s = str(item).strip()
                        if s and s.lower() not in ("null", "none", "undefined"):
                            raw_vals.add(s)

                sorted_vals = sorted(raw_vals, key=lambda v: (0, int(v)) if v.isdigit() else (1, v.lower()))
                observed_opts = [
                    {
                        "id": v,
                        "name": f"{v} (Used in {project_key})",
                        "value": v,
                        "observed": True,
                    }
                    for v in sorted_vals
                ]
                self._observed_options_cache[obs_key] = (now, observed_opts)
                if observed_opts:
                    logger.info(
                        "jira_observed_field_options",
                        project=project_key,
                        field_id=field_id,
                        count=len(observed_opts),
                    )
                    return observed_opts
            except Exception as e:
                logger.debug("jira_observed_field_options_failed", field_id=field_id, error=str(e))

        return []
