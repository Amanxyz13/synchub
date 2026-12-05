# Dry Run: ONES ↔ Jira Bidirectional Sync
## Full Flow Trace — No Code, Just Logic

---

## 🚨 Critical Discovery: ONES Event Model is NOT a Simple Webhook

> [!IMPORTANT]
> **This changes the architecture significantly.**
>
> ONES does **not** let you register an arbitrary webhook URL to receive events like Jira does.
> Instead, ONES requires you to build and install a **ONES App** (`.opkx` package) into your ONES instance.
> The app declares which events it subscribes to in a manifest (`opkx.json`), and ONES calls your backend's event endpoint.

### What This Means
| Jira | ONES |
|---|---|
| `POST /rest/api/3/webhook` → register URL | Must build + install a ONES App package |
| Jira calls your URL on events | ONES calls your app's declared event URL |
| No app store involved | Must upload `.opkx` to ONES App Center |

### ONES App Event Flow
```
1. You build a ONES App with opkx.json declaring:
   {
     "app": {
       "events": {
         "url": "/webhooks/ones",          ← your FastAPI endpoint (relative to app backend)
         "types": [
           { "eventType": "ones:project:issue:created" },
           { "eventType": "ones:project:issue:updated" },
           { "eventType": "ones:project:issue:deleted" }
         ]
       }
     }
   }

2. ONES App is packaged (.opkx) and installed in ONES instance

3. When an issue is created/updated in ONES,
   ONES POSTs to your registered backend URL:
   POST https://your-cloudrun-url/webhooks/ones
   Body: { eventType, timestamp, data: { issue } }

4. You MUST respond 200/204 immediately — then process async
```

### ⚠️ Architecture Impact
Your FastAPI service is BOTH:
- The **app backend** that ONES calls (via the ONES App framework)
- The **sync worker** that calls Jira's REST API

You don't need to install the ONES CLI or their SDK for the backend part — you just need to:
1. Expose the correct HTTP endpoint
2. Handle the ONES App authentication/verification headers
3. Respond within their timeout window

---

## API Inventory

### ONES Cloud API (v2)

| Operation | Endpoint | Method | Notes |
|---|---|---|---|
| **Auth** | Personal API Key in header: `Ones-Auth-Token` + `Ones-User-Id` | — | For server-to-server calls |
| **Get Issue** | `/project/api/project/{projectUUID}/issue/{issueUUID}` | GET | Fetches full issue |
| **Create Issue** | `/project/api/project/{projectUUID}/issue` | POST | Creates new issue |
| **Update Issue** | `/project/api/project/{projectUUID}/issue/{issueUUID}` | PUT | Updates fields |
| **List Fields** | `/project/api/project/{projectUUID}/field` | GET | Gets all field definitions |
| **Get Members** | `/project/api/team/{teamUUID}/members` | GET | For person reconciliation |
| **Get Comments** | `/project/api/project/{projectUUID}/issue/{issueUUID}/comments` | GET | Fetch all comments |
| **Add Comment** | `/project/api/project/{projectUUID}/issue/{issueUUID}/comment` | POST | Add comment |
| **Get Attachments** | `/project/api/project/{projectUUID}/issue/{issueUUID}/resources` | GET | List attachments |
| **Download Attachment** | `/project/api/project/{projectUUID}/issue/{issueUUID}/resources/{uuid}` | GET | Download binary |
| **Upload Attachment** | `/project/api/project/{projectUUID}/issue/{issueUUID}/resources` | POST (multipart) | Upload binary |
| **Events (subscribe)** | Via `opkx.json` manifest in ONES App | — | Not a REST call |

**ONES Auth Headers:**
```
Ones-Auth-Token: <personal_api_key>
Ones-User-Id: <user_uuid>
Content-Type: application/json
```

---

### Jira Cloud REST API v3

| Operation | Endpoint | Method | Notes |
|---|---|---|---|
| **Auth** | Basic Auth: `email:api_token` (base64) | — | In `Authorization` header |
| **Get Issue** | `GET /rest/api/3/issue/{issueKey}` | GET | Full issue with all fields |
| **Create Issue** | `POST /rest/api/3/issue` | POST | description must be ADF |
| **Update Issue** | `PUT /rest/api/3/issue/{issueKey}` | PUT | Partial update of fields |
| **Get Fields** | `GET /rest/api/3/field` | GET | All fields including custom |
| **Get Transitions** | `GET /rest/api/3/issue/{key}/transitions` | GET | Available status transitions |
| **Do Transition** | `POST /rest/api/3/issue/{key}/transitions` | POST | Status change |
| **Get Comments** | `GET /rest/api/3/issue/{key}/comment` | GET | Paginated comments |
| **Add Comment** | `POST /rest/api/3/issue/{key}/comment` | POST | Body must be ADF |
| **Get Attachments** | Included in issue response: `fields.attachment[]` | — | Metadata only |
| **Download Attachment** | `GET {attachment.content}` URL (authenticated) | GET | Binary download |
| **Upload Attachment** | `POST /rest/api/3/issue/{key}/attachments` | POST (multipart) | `X-Atlassian-Token: no-check` header required |
| **Register Webhook** | `POST /rest/api/3/webhook` | POST | Register our URL |
| **Get Users** | `GET /rest/api/3/user/search?query=email` | GET | For person reconciliation |

**Jira Auth Header:**
```
Authorization: Basic base64(email:api_token)
Content-Type: application/json
X-Atlassian-Token: no-check  ← required ONLY for attachment upload
```

---

## Dry Run: Scenario 1 — New Issue Created in ONES

### Actors
- User "Alice" creates issue in ONES project "Alpha"
- Our sync service receives the event and creates a mirror issue in Jira project "ALPHA"

### Step-by-Step Trace

```
STEP 1: ONES fires event
─────────────────────────────────────────────────────
ONES → POST https://our-cloudrun-url/webhooks/ones
Body:
{
  "eventType": "ones:project:issue:created",
  "timestamp": 1710489600000,
  "data": {
    "issue": {
      "uuid": "abc123",
      "title": "Login button broken on mobile",
      "type": "bug",
      "status": "To Do",
      "priority": "2 - High",
      "assignee": { "uuid": "user-uuid-456", "name": "Bob" },
      "description": "<p>Steps to reproduce...</p>",   ← HTML
      "custom_fields": [
        { "field_uuid": "cf-001", "value": "iOS" }     ← custom field
      ]
    }
  }
}

STEP 2: FastAPI webhook handler
─────────────────────────────────────────────────────
POST /webhooks/ones receives request
→ Immediately return 200 OK              ← MUST be fast (< 3 seconds)
→ Publish to Cloud Pub/Sub topic "sync-events":
  {
    "event_id": "uuid-generated",
    "source": "ones",
    "event_type": "created",
    "ones_id": "abc123",
    "raw_payload": { ...full body... }
  }

STEP 3: Pub/Sub delivers to worker endpoint
─────────────────────────────────────────────────────
Cloud Pub/Sub → POST /worker
Worker picks up the message

STEP 4: Loop Guard Check
─────────────────────────────────────────────────────
Worker checks: "Did WE cause this event?"
→ Query twin_links WHERE ones_id = 'abc123'
→ Result: No row found → this is a genuine new issue from ONES
→ Check if ones_id in recent_sync_writes (in-memory set with TTL)
→ Not found → proceed

STEP 5: Fetch full issue from ONES (enrich)
─────────────────────────────────────────────────────
GET https://ones.com/project/api/project/{projectUUID}/issue/abc123
Headers: Ones-Auth-Token + Ones-User-Id
Response: Full issue object including all custom fields

STEP 6: Resolve Assignee (Person Reconciliation)
─────────────────────────────────────────────────────
ones_user_uuid = "user-uuid-456"
→ Query user_mappings WHERE ones_uuid = 'user-uuid-456'
→ Found: jira_account_id = "5b10a2844c20165700ede21g"
→ If NOT found:
   → GET /rest/api/3/user/search?query=bob@company.com
   → Try to match by email
   → If still not found: set assignee = null, log warning

STEP 7: Transform Fields
─────────────────────────────────────────────────────
ones.title          → jira.summary       : "Login button broken on mobile"
                                           (truncate to 255 chars, strip control chars)

ones.description    → jira.description   : HTML → ADF conversion
  Input:  "<p>Steps to reproduce...</p>"
  Output: {
    "version": 1, "type": "doc",
    "content": [{ "type": "paragraph",
      "content": [{ "type": "text", "text": "Steps to reproduce..." }]
    }]
  }

ones.status         → NO DIRECT SET      : Status is set via issue type default on create
                                           (Jira creates as "To Do" by default)

ones.priority       → jira.priority      : "2 - High" → value_map → "High"
                      jira format: { "name": "High" }

ones.assignee       → jira.assignee      : { "accountId": "5b10a2844c20165700ede21g" }

ones.type (bug)     → jira.issuetype     : { "name": "Bug" }

ones.cf-001 (iOS)   → jira.customfield_10200 : "iOS"
                      (must look up Jira custom field ID from field schema)

STEP 8: Fetch Jira field metadata (cached, refreshed every hour)
─────────────────────────────────────────────────────
GET /rest/api/3/field
→ Build field schema map: { "Platform": "customfield_10200", ... }

STEP 9: Fetch Jira create metadata (cached per project/issue type)
─────────────────────────────────────────────────────
GET /rest/api/3/issue/createmeta?projectKeys=ALPHA&issuetypeNames=Bug
→ Check which fields are available + required for Bug in project ALPHA
→ Validate our payload against this schema

STEP 10: Create Jira Issue
─────────────────────────────────────────────────────
POST /rest/api/3/issue
Headers: Authorization: Basic <base64>
Body:
{
  "fields": {
    "project": { "key": "ALPHA" },
    "issuetype": { "name": "Bug" },
    "summary": "Login button broken on mobile",
    "description": { ...ADF... },
    "priority": { "name": "High" },
    "assignee": { "accountId": "5b10a2844c20165700ede21g" },
    "customfield_10200": "iOS",
    "labels": ["synced-from-ones"]        ← loop guard label
  }
}
Response: { "key": "ALPHA-42", "id": "10100" }

STEP 11: Store Twin Link
─────────────────────────────────────────────────────
INSERT INTO twin_links (ones_id, ones_type, jira_key, jira_project, field_hash)
VALUES ('abc123', 'bug', 'ALPHA-42', 'ALPHA', {
  "summary": hash("Login button broken on mobile"),
  "description": hash(normalized_adf),
  "priority": hash("High"),
  "assignee": hash("5b10a2844c20165700ede21g")
})

STEP 12: Write Back Traceability Link to ONES
─────────────────────────────────────────────────────
PUT /project/api/project/{projectUUID}/issue/abc123
Body: { "jira_link": "https://yourco.atlassian.net/browse/ALPHA-42" }
(stored in a custom field designated for this purpose)

→ Add ones_id to recent_sync_writes with TTL=30s  ← prevents bounce-back

INSERT INTO sync_logs (event_id, source, ones_id, jira_key, event_type, status, fields_synced)
VALUES ('uuid', 'ones', 'abc123', 'ALPHA-42', 'created', 'success', [...])
```

---

## Dry Run: Scenario 2 — Issue Updated in ONES

### Example: Alice changes priority from "High" → "Critical" and updates description

```
STEP 1: ONES fires update event
─────────────────────────────────────────────────────
POST /webhooks/ones
{
  "eventType": "ones:project:issue:updated",
  "data": {
    "issue": { "uuid": "abc123", ... all current field values ... }
  }
}

STEP 2: Respond 200, publish to Pub/Sub

STEP 3: Loop Guard Check
─────────────────────────────────────────────────────
→ Check: is "abc123" in recent_sync_writes? 
  YES → Skip. (This update was caused by US writing the traceability link back)
  NO  → Proceed

STEP 4: Lookup Twin
─────────────────────────────────────────────────────
SELECT * FROM twin_links WHERE ones_id = 'abc123'
→ Found: jira_key = 'ALPHA-42'

STEP 5: Transform + Diff
─────────────────────────────────────────────────────
For each mapped field:
  new_canonical = canonicalize(field_type, new_value)
  old_hash = twin_links.field_hash[field_name]
  
  if sha256(new_canonical) != old_hash:
    → this field changed, include in sync payload

Results:
  priority: "2 - High" → "1 - Critical"
    new_canonical = "highest"
    old_hash = hash("high") ← different → CHANGED
    
  description: same text → UNCHANGED (hash matches) → skip

STEP 6: Build Jira Update Payload (only changed fields)
─────────────────────────────────────────────────────
PUT /rest/api/3/issue/ALPHA-42
Body: {
  "fields": {
    "priority": { "name": "Highest" }
  }
}

STEP 7: Update field_hash in DB
─────────────────────────────────────────────────────
UPDATE twin_links SET field_hash = { ..., "priority": hash("highest") }
WHERE ones_id = 'abc123'

STEP 8: Log
─────────────────────────────────────────────────────
INSERT INTO sync_logs (..., fields_synced: ["priority"], fields_skipped: ["description"])
```

---

## Dry Run: Scenario 3 — Status Change in ONES

This is the trickiest scenario. ONES has a simple status string. Jira uses transitions.

```
STEP 1: ones.status changed from "To Do" → "In Progress"

STEP 2: Transform status
─────────────────────────────────────────────────────
ones_status = "In Progress"
jira_target_status = status_map["In Progress"] = "In Progress"

STEP 3: Get current Jira status
─────────────────────────────────────────────────────
GET /rest/api/3/issue/ALPHA-42?fields=status
→ current_jira_status = "To Do"

If current == target → skip (already there)

STEP 4: Get available transitions
─────────────────────────────────────────────────────
GET /rest/api/3/issue/ALPHA-42/transitions
→ [
    { "id": "21", "name": "Start Progress", "to": { "name": "In Progress" } },
    { "id": "31", "name": "Done",           "to": { "name": "Done" } }
  ]

Find transition where to.name == "In Progress" → id = "21"

If NOT found:
→ Log: "No transition from 'To Do' to 'In Progress' available"
→ Send to DLQ

STEP 5: Execute transition
─────────────────────────────────────────────────────
POST /rest/api/3/issue/ALPHA-42/transitions
Body: {
  "transition": { "id": "21" }
}
→ Response: 204 No Content ✅

NOTE: If transition requires a resolution field (e.g. closing to "Done"):
POST body must include:
{
  "transition": { "id": "31" },
  "fields": { "resolution": { "name": "Fixed" } }
}
```

---

## Dry Run: Scenario 4 — Comment Added in ONES

```
STEP 1: ONES fires event (comment created or issue updated)
─────────────────────────────────────────────────────
eventType: "ones:project:issue:updated"  ← comments may come via issue update event
OR there may be a dedicated comment event (check event list)

STEP 2: Detect comment change
─────────────────────────────────────────────────────
Fetch current comments from ONES:
GET /project/api/project/{uuid}/issue/abc123/comments
→ [
    { "uuid": "cmt-001", "text": "Can you repro on Android?", "author": {...}, "created_at": ... }
  ]

Compare with stored comment_ids in twin_links.comment_sync_state
→ cmt-001 is NEW

STEP 3: Transform comment
─────────────────────────────────────────────────────
ones.comment.text (HTML) → ADF:
{
  "version": 1, "type": "doc",
  "content": [{
    "type": "paragraph",
    "content": [
      { "type": "text", "text": "[Synced from ONES - Bob]: " },
      { "type": "text", "text": "Can you repro on Android?" }
    ]
  }]
}

STEP 4: Create comment in Jira
─────────────────────────────────────────────────────
POST /rest/api/3/issue/ALPHA-42/comment
Body: { "body": { ...ADF... } }
Response: { "id": "10200" }

STEP 5: Store comment mapping
─────────────────────────────────────────────────────
UPDATE twin_links SET comment_sync_state = {
  "ones_cmt_ids": ["cmt-001"],
  "jira_comment_ids": ["10200"],
  "mapping": { "cmt-001": "10200" }
}

Problem: Comment edits and deletes need to track mapping individually
→ Separate comment_links table may be needed
```

---

## Dry Run: Scenario 5 — Attachment Added in ONES

```
STEP 1: Detect new attachment in ONES issue update event
─────────────────────────────────────────────────────
GET /project/api/project/{uuid}/issue/abc123/resources
→ [
    {
      "uuid": "att-001",
      "name": "screenshot.png",
      "size": 204800,         ← 200KB
      "mime_type": "image/png",
      "download_url": "https://ones-cdn.com/..."
    }
  ]

Compare with stored attachment_ids → att-001 is NEW

STEP 2: Download attachment from ONES (authenticated)
─────────────────────────────────────────────────────
GET https://ones-cdn.com/... 
Headers: Ones-Auth-Token + Ones-User-Id
→ Binary bytes (200KB)

Store temporarily in memory (or GCS temp bucket for large files)

STEP 3: Upload attachment to Jira
─────────────────────────────────────────────────────
POST /rest/api/3/issue/ALPHA-42/attachments
Headers:
  Authorization: Basic <base64>
  X-Atlassian-Token: no-check    ← REQUIRED! Without this: 403 Forbidden
  Content-Type: multipart/form-data

Body: multipart form with file field "file" → binary bytes
Response: [{ "id": "30000", "filename": "screenshot.png", ... }]

STEP 4: Store attachment mapping
─────────────────────────────────────────────────────
UPDATE twin_links SET attachment_sync_state = {
  "ones_att_ids": ["att-001"],
  "jira_att_ids": ["30000"],
  "mapping": { "att-001": "30000" }
}

CRITICAL NOTES:
- Jira attachment size limit: 10MB default
- Must check mime type before upload
- If att-001 exists in mapping already → SKIP (already synced)
- If att-001 deleted from ONES → DO NOT delete from Jira (irreversible, safer to skip)
```

---

## Dry Run: Scenario 6 — Issue Created in Jira (Reverse Sync)

### How we receive Jira events

```
STEP 0: One-time Setup (at service startup)
─────────────────────────────────────────────────────
POST /rest/api/3/webhook
Body:
{
  "url": "https://our-cloudrun-url/webhooks/jira",
  "webhooks": [{
    "events": ["jira:issue_created", "jira:issue_updated", "comment_created"],
    "jqlFilter": "project = ALPHA"
  }]
}
→ Returns webhook_id (store this, needed for cleanup)

NOTE: Jira programmatic webhook registration requires OAuth App or Connect App.
With API Token (Basic Auth), you may need to register webhook via Jira Admin UI manually.
→ This is a BLOCKER to investigate.
```

```
STEP 1: Jira fires event
─────────────────────────────────────────────────────
Jira → POST https://our-cloudrun-url/webhooks/jira
Body:
{
  "webhookEvent": "jira:issue_created",
  "timestamp": 1710489700000,
  "issue": {
    "key": "ALPHA-99",
    "fields": {
      "summary": "Payment fails on checkout",
      "issuetype": { "name": "Bug" },
      "status": { "name": "To Do" },
      "priority": { "name": "High" },
      "assignee": { "accountId": "abc", "emailAddress": "charlie@co.com" },
      "description": { ...ADF... },
      "labels": [],
      "customfield_10200": "Web"
    }
  }
}

STEP 2: Respond 200 immediately, publish to Pub/Sub

STEP 3: Loop Guard Check
─────────────────────────────────────────────────────
Check: does "ALPHA-99" have label "synced-from-ones"?
→ NO → this is a genuine Jira-native issue
Check: is "ALPHA-99" in recent_sync_writes?
→ NO → proceed

STEP 4: Transform Fields (reverse direction)
─────────────────────────────────────────────────────
jira.summary        → ones.title         : "Payment fails on checkout"
jira.description    → ones.description   : ADF → HTML conversion
  ADF paragraph → "<p>...</p>"

jira.issuetype.name → ones.type          : "Bug" → "bug"
jira.priority.name  → ones.priority      : "High" → "2 - High"
jira.status.name    → ones.status        : "To Do" → "To Do"
jira.assignee       → ones.assignee      :
  accountId "abc" → resolve via user_mappings → ones uuid
  
jira.customfield_10200 → ones.cf-001     : "Web" → reverse value_map → check

STEP 5: Create Issue in ONES
─────────────────────────────────────────────────────
POST /project/api/project/{projectUUID}/issue
Headers: Ones-Auth-Token + Ones-User-Id
Body:
{
  "title": "Payment fails on checkout",
  "type": "bug",
  "priority": "2 - High",
  "assignee": { "uuid": "ones-user-uuid-charlie" },
  "description": "<p>...</p>",
  "custom_fields": [
    { "field_uuid": "cf-001", "value": "Web" }
  ]
}
Response: { "uuid": "xyz789" }

STEP 6: Store Twin Link
─────────────────────────────────────────────────────
INSERT INTO twin_links (ones_id, jira_key, ...) VALUES ('xyz789', 'ALPHA-99', ...)

STEP 7: Write traceability back to Jira
─────────────────────────────────────────────────────
Add label "synced-to-ones" to ALPHA-99 (loop guard)
PUT /rest/api/3/issue/ALPHA-99
Body: { "fields": { "labels": ["synced-to-ones"] } }
→ Add "ALPHA-99" to recent_sync_writes with TTL=30s
```

---

## Problems Discovered During Dry Run

### 🔴 BLOCKER 1: ONES Event Subscription Requires App Framework

ONES events are **not a simple webhook endpoint registration**. You must:
1. Build a ONES App with `opkx.json` manifest
2. Package it as `.opkx`
3. Install it in the ONES instance via App Center
4. ONES then calls your backend URL

**Impact:** Adds app packaging/deployment step. But the backend HTTP endpoint itself is standard FastAPI.

**Workaround for testing:** ONES also supports polling via their REST API. We can fall back to:
```
Every N minutes:
  GET /project/api/project/{uuid}/issues?updated_since={last_poll_time}
  Compare with known state → detect changes
```
This eliminates the app requirement for development, ship polling first, webhook via app second.

---

### 🔴 BLOCKER 2: Jira Webhook Registration Requires OAuth App

`POST /rest/api/3/webhook` **only works with OAuth 2.0 (3LO) apps**, not API Token (Basic Auth).

With a plain API Token, you must register webhooks **manually in Jira Admin UI**:
`Settings → System → WebHooks → Create`

**Workaround:** Document manual webhook setup, OR use polling for Jira too (same as ONES above).

---

### 🟡 RISK 1: ONES Event Payload May Not Include Full Fields

The ONES event body may only include **changed fields**, not the full issue state.
You must always follow up with a `GET /issue/{uuid}` to fetch the complete current state.

---

### 🟡 RISK 2: Comment Sync Needs Its Own Link Table

Comments need:
- `ones_comment_uuid` ↔ `jira_comment_id` mapping
- To detect new vs. updated vs. deleted comments
- A separate `comment_links` table (not just a JSONB column)

---

### 🟡 RISK 3: ONES Rich Text Format

Need to confirm: does ONES store `description` as:
- HTML (most likely)
- Markdown
- Custom ONES format

Our ADF converter pipeline depends on this. **Must test against real ONES API response.**

---

### 🟡 RISK 4: Custom Field Discovery

Before syncing custom fields, we must:
1. Call ONES field list API → build `{ field_name: field_uuid }` map
2. Call Jira field API → build `{ field_name: customfield_XXXXX }` map
3. Match by name (case-insensitive) or require explicit config

Fields not in `mapping.yaml` → skipped silently.

---

### 🟢 NOTE: Attachment Loop Prevention

When Jira creates an attachment (synced from ONES), the Jira webhook fires.
We need to:
- Track attachment IDs that WE uploaded to Jira
- When receiving a Jira attachment event, check if `att_id` is in our `attachment_sync_state`
- If yes → skip (we uploaded it)

---

## Revised Architecture (Post Dry Run)

```mermaid
flowchart TD
    subgraph ONES["ONES Cloud"]
        OI[Issue Created/Updated]
        OC[Comment Added]
        OA[Attachment Added]
    end

    subgraph Jira["Jira Cloud"]
        JI[Issue Created/Updated]
        JC[Comment Added]
        JA[Attachment Added]
    end

    subgraph Gateway["FastAPI on Cloud Run"]
        WO[POST /webhooks/ones\nONES App Backend]
        WJ[POST /webhooks/jira\nJira Webhook]
        POLL[GET /internal/poll\nFallback Polling\nCloud Scheduler every 5min]
        WORKER[POST /worker\nPub/Sub Push Handler]
        HEALTH[GET /health]
        ADMIN[GET /admin/*]
    end

    subgraph GCP["GCP Services"]
        PS[Cloud Pub/Sub]
        SQL[Cloud SQL PostgreSQL]
        SM[Secret Manager]
        LOG[Cloud Logging]
        SCH[Cloud Scheduler]
    end

    OI -->|ONES App callback| WO
    OC -->|ONES App callback| WO
    OA -->|ONES App callback| WO
    JI -->|Jira Webhook| WJ
    JC -->|Jira Webhook| WJ
    JA -->|Jira Webhook| WJ
    SCH -->|Every 5 min| POLL
    WO -->|Publish event| PS
    WJ -->|Publish event| PS
    POLL -->|Publish events| PS
    PS -->|Push subscription| WORKER
    WORKER -->|Read/Write| SQL
    WORKER -->|Get secrets| SM
    WORKER -->|Write logs| LOG
    WORKER -->|Update issue| ONES
    WORKER -->|Update issue| Jira
```

---

## What We Need From Each Side Before Building

### From ONES
- [ ] Confirm exact API base URL format: `https://{team}.ones.com/project/api/...`
- [ ] Confirm `description` field format in API response (HTML? Markdown? Custom?)
- [ ] Confirm which event types cover comments (dedicated event or part of `issue:updated`?)
- [ ] Get list of custom fields in use and their `field_uuid` values
- [ ] Confirm ONES App installation process — can we install in cloud instance without code review?
- [ ] Test: does the event payload include full issue state or only changed fields?

### From Jira
- [ ] Confirm Jira project key (e.g., `ALPHA`)
- [ ] Get list of custom fields in use: `GET /rest/api/3/field`
- [ ] Confirm Jira workflow transitions: `GET /rest/api/3/issue/{key}/transitions`
- [ ] Decide: register Jira webhook via Admin UI (simpler) or OAuth App (programmatic)?
- [ ] Confirm story points field name: `story_points` or `customfield_10016`?

### From Team
- [ ] Define the exact priority mapping table
- [ ] Define the exact status mapping table
- [ ] Decide conflict resolution strategy: ONES as source of truth? or last-write-wins?
- [ ] Decide: sync ALL projects or specific ones only?
