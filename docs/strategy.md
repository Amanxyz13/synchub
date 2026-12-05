# Finalized Sync Strategy
## All Design Decisions Locked In

---

## Confirmed Answers

| Question | Answer | Impact |
|---|---|---|
| ONES description format | **HTML** | ADF converter input = HTML |
| ONES event payload | **Changed fields only** | Must always `GET /issue/{id}` after event |
| Priority mapping | **Configurable YAML** | No hardcoded maps |
| Project mapping | **Configurable — specific projects only** | Scoped, not all-projects |
| Conflict resolution | **ONES wins** | ONES is source of truth |
| ONES App installation | See section below | Changes event detection approach |

---

## Clarification: What Is a "ONES App"?

> [!NOTE]
> You asked "did not understand" — here is the plain explanation.

**The problem:** ONES Cloud does not let you simply say "call my URL when something changes."
Instead, ONES has a concept of "Apps" — small packages you install into your ONES workspace,
similar to how you install a plugin or extension.

**To receive events from ONES, you have two choices:**

### Choice A: Build & Install a ONES App (Real-time)
```
1. You create a config file (opkx.json) that says:
   "When an issue is created or updated → call https://our-service.cloudrun.app/webhooks/ones"

2. You package this into a .opkx file (just a zip with a config)

3. You go to ONES Admin → App Center → Install this package

4. From that point on, ONES will call your URL whenever issues change
   (real-time, within seconds)
```

**This requires:**
- Access to your ONES instance's Admin / App Center
- A one-time install (no ongoing cost, no code review by ONES)
- Your Cloud Run URL must be publicly accessible (it already will be)

### Choice B: Polling (No App Required, Simpler)
```
Every 5 minutes, our service asks ONES:
"Give me all issues updated in the last 5 minutes"

GET /project/api/project/{uuid}/issues?updated_since=1710489600
```

**Polling is slower (5 min delay vs seconds) but requires zero ONES setup.**

### Decision for This Project
We will use **both**:
- **Phase 1:** Polling (immediate to build, works without app install)
- **Phase 2:** ONES App for real-time events (install once, then near-instant sync)

The code is the same — polling just calls the same sync logic on a schedule.

---

## Conflict Resolution: ONES Wins

When ONES and Jira both have different values for the same field, **ONES is the source of truth**.

### What This Means Concretely

```
Scenario: ONES priority = "Critical", Jira priority = "High"
          (someone manually edited Jira directly)

Resolution: → Sync ONES value to Jira → Jira becomes "Highest"
              ONES value is never overwritten by Jira

Rule: Changes flow ONES → Jira freely.
      Changes flow Jira → ONES ONLY for fields where ONES has no value set
      (i.e. Jira can create new issues in ONES, but cannot overwrite ONES fields)
```

### Implementation of "ONES Wins"

```python
# When processing a Jira → ONES sync:
for field in changed_fields:
    ones_current_value = fetch_ones_field(ones_id, field)
    jira_new_value = event.get_field(field)
    
    if ones_current_value is not None and ones_current_value != "":
        # ONES has a value → ONES wins → skip this field
        log.info(f"Skipping {field}: ONES wins ({ones_current_value})")
        continue
    
    # ONES field is empty → accept Jira's value
    sync_to_ones(ones_id, field, jira_new_value)
```

### Fields Always Synced Both Ways (Read-only in ONES wins logic)
- Comments: Both sides can add comments (additive, not overwrite)
- Attachments: Both sides can add attachments (additive)
- Status: ONES wins if ONES has a non-null status

---

## Full Configuration System

Everything is driven by `config/mapping.yaml`. No hardcoding anywhere.

### Complete `mapping.yaml` Schema

```yaml
# ─────────────────────────────────────────────────
# PROJECT SCOPE
# Only these ONES projects ↔ Jira projects will sync
# ─────────────────────────────────────────────────
projects:
  - ones_project_uuid: "ABC123"        # ONES project UUID
    ones_project_name: "Mobile App"    # Human label (for logs)
    jira_project_key: "MOBILE"         # Jira project key
    direction: "both"                  # "ones_to_jira" | "jira_to_ones" | "both"
    enabled: true

  - ones_project_uuid: "DEF456"
    ones_project_name: "Backend Services"
    jira_project_key: "BACKEND"
    direction: "both"
    enabled: false                     # Disabled — easy toggle

# ─────────────────────────────────────────────────
# ARTIFACT TYPE MAPPING
# ─────────────────────────────────────────────────
artifact_types:
  - ones_type: "task"
    jira_issue_type: "Story"
  - ones_type: "bug"
    jira_issue_type: "Bug"
  - ones_type: "feature"
    jira_issue_type: "Epic"
  - ones_type: "sub_task"
    jira_issue_type: "Subtask"
  # Types not listed here will be skipped with a log warning

# ─────────────────────────────────────────────────
# FIELD MAPPINGS
# ─────────────────────────────────────────────────
fields:
  # ── TEXT FIELDS ──────────────────────────────────
  - id: title
    ones_field: "summary"
    jira_field: "summary"
    type: "text"
    direction: "both"
    options:
      max_length: 255               # Jira hard limit
      truncate_strategy: "ellipsis" # "ellipsis" | "hard_cut"

  - id: description
    ones_field: "description"
    jira_field: "description"
    type: "rich_text"
    direction: "both"
    options:
      ones_format: "html"           # "html" | "markdown"
      jira_format: "adf"            # always "adf" for Jira v3
      fallback_on_convert_error: "plain_text"

  # ── STATUS (Special — uses Jira Transitions API) ──
  - id: status
    ones_field: "status"
    jira_field: "status"
    type: "status"
    direction: "both"
    conflict_resolution: "ones_wins"   # overrides global setting for this field
    value_map:
      ones_to_jira:
        "To Do":       "To Do"
        "In Progress": "In Progress"
        "In Review":   "In Review"
        "Testing":     "In Review"     # many-to-one is fine
        "Done":        "Done"
        "Cancelled":   "Won't Do"
      jira_to_ones:
        "To Do":             "To Do"
        "Backlog":           "To Do"
        "Selected for Dev":  "To Do"
        "In Progress":       "In Progress"
        "In Review":         "In Review"
        "Done":              "Done"
        "Won't Do":          "Cancelled"
    jira_transition_options:
      # When transitioning to "Done", Jira requires a resolution
      resolution_map:
        "Done":     "Fixed"
        "Won't Do": "Won't Fix"
    on_missing_transition: "dlq"    # "skip" | "dlq" | "error"

  # ── PRIORITY ────────────────────────────────────
  - id: priority
    ones_field: "priority"
    jira_field: "priority.name"
    type: "select"
    direction: "both"
    value_map:
      ones_to_jira:
        "1 - Critical": "Highest"
        "2 - High":     "High"
        "3 - Medium":   "Medium"
        "4 - Low":      "Low"
        "5 - Minimal":  "Lowest"
      jira_to_ones:
        "Highest": "1 - Critical"
        "High":    "2 - High"
        "Medium":  "3 - Medium"
        "Low":     "4 - Low"
        "Lowest":  "5 - Minimal"
    on_missing_value: "use_default"
    default_ones: "3 - Medium"
    default_jira: "Medium"

  # ── ASSIGNEE (Person Reconciliation) ─────────────
  - id: assignee
    ones_field: "assignee"
    jira_field: "assignee"
    type: "user"
    direction: "both"
    on_missing_user: "skip"          # "skip" | "use_default" | "error"
    default_jira_account_id: null    # set to a fallback user if needed

  # ── LABELS / TAGS ────────────────────────────────
  - id: labels
    ones_field: "tags"
    jira_field: "labels"
    type: "multiselect"
    direction: "both"
    options:
      jira_no_spaces: true           # replaces spaces with underscores in Jira
      merge_strategy: "replace"      # "replace" | "union"
    exclude_values:
      - "synced-from-jira"           # internal labels — never sync these
      - "synced-from-ones"
      - "do-not-sync"

  # ── STANDARD CUSTOM FIELDS ───────────────────────
  # Add as many as needed — fully generic
  - id: platform
    label: "Platform"               # human label for logs
    ones_field_uuid: "cf-uuid-001"  # UUID from ONES field list API
    jira_field_id: "customfield_10200"  # ID from Jira field API
    type: "select"
    direction: "both"
    value_map:
      ones_to_jira:
        "iOS": "iOS"
        "Android": "Android"
        "Web": "Web"
      jira_to_ones:
        "iOS": "iOS"
        "Android": "Android"
        "Web": "Web"
    on_missing_value: "skip"

  - id: story_points
    label: "Story Points"
    ones_field: "estimate"
    jira_field_id: "customfield_10016"   # story_points field ID
    type: "number"
    direction: "both"
    options:
      round_to_integer: true             # Jira story points = integers only
      min: 0
      max: 100

  - id: sprint
    label: "Sprint"
    ones_field: "iteration"
    jira_field_id: "customfield_10020"   # Sprint field ID
    type: "sprint"
    direction: "jira_to_ones"           # one-way only — Jira manages sprints
    options:
      match_by: "name"                   # "name" | "id"
      on_missing_sprint: "skip"

  # ── FIELDS TO NEVER SYNC ─────────────────────────
  # These are system fields — read-only in one or both systems
  excluded_fields:
    - "created_at"
    - "updated_at"
    - "created_by"
    - "jira_id"                          # internal IDs
    - "ones_uuid"

# ─────────────────────────────────────────────────
# COMMENT SYNC
# ─────────────────────────────────────────────────
comments:
  enabled: true
  direction: "both"
  prefix:
    ones_to_jira: "[From ONES - {author}]: "   # prepended to synced comments
    jira_to_ones: "[From Jira - {author}]: "   # so users know where it came from
  sync_edits: false             # edit existing comment or add new one?
  sync_deletes: false           # never delete — too risky

# ─────────────────────────────────────────────────
# ATTACHMENT SYNC
# ─────────────────────────────────────────────────
attachments:
  enabled: true
  direction: "both"
  max_size_mb: 10               # skip files larger than this
  allowed_mime_types:           # null = allow all
    - "image/png"
    - "image/jpeg"
    - "image/gif"
    - "application/pdf"
    - "text/plain"
  blocked_mime_types:
    - "application/x-msdownload"  # .exe
    - "application/x-sh"          # shell scripts
  sync_deletes: false           # never delete attachments — irreversible

# ─────────────────────────────────────────────────
# LOOP GUARD
# ─────────────────────────────────────────────────
loop_guard:
  ones_marker_field_uuid: "cf-uuid-sync-source"   # custom field in ONES: "synced-by: jira"
  jira_marker_label: "synced-from-ones"            # label added to Jira issues we created
  write_debounce_ttl_seconds: 60                   # how long to block bounce-backs after a write

# ─────────────────────────────────────────────────
# POLLING (Phase 1, before ONES App is installed)
# ─────────────────────────────────────────────────
polling:
  enabled: true
  interval_minutes: 5
  lookback_minutes: 6           # slightly more than interval to avoid gaps
  jira_jql_filter: "project in (MOBILE, BACKEND) AND updated >= -{lookback}m"

# ─────────────────────────────────────────────────
# ONES APP EVENTS (Phase 2, after ONES App install)
# ─────────────────────────────────────────────────
ones_app:
  enabled: false                # flip to true after .opkx is installed
  event_types:
    - "ones:project:issue:created"
    - "ones:project:issue:updated"
    - "ones:project:issue:deleted"

# ─────────────────────────────────────────────────
# ERROR HANDLING
# ─────────────────────────────────────────────────
error_handling:
  max_retries: 3
  retry_backoff_seconds: [5, 30, 120]   # retry after 5s, 30s, 2min
  dlq_enabled: true
  alert_on_consecutive_failures: 5      # alert after 5 consecutive failures per integration

# ─────────────────────────────────────────────────
# SYNC SCOPE (global override)
# ─────────────────────────────────────────────────
sync:
  conflict_resolution: "ones_wins"      # global default
  initial_sync_enabled: false           # whether to bulk sync existing issues on startup
  initial_sync_lookback_days: 30        # how far back to go on initial sync
```

---

## How Customisation Works at Runtime

### Loading Config
```
Startup:
  1. Load config/mapping.yaml from GCS bucket (hot-reload without redeploy)
  2. Validate schema
  3. Build:
     - project_map: { ones_uuid → jira_key }
     - field_map: { field_id → FieldMapping }
     - value_maps: { field_id → { ones_val → jira_val } }
     - user_map: loaded from DB (user_mappings table)
     - field_schema_cache: from Jira API + ONES API
```

### Adding a New Field (Zero Redeploy)
```
1. Admin edits config/mapping.yaml in GCS bucket
2. Hits POST /admin/config/reload
3. New field starts syncing immediately — no code change, no redeploy
```

### Adding a New Project
```
1. Add entry under `projects:` in mapping.yaml
2. Reload config
3. That project pair starts syncing — others unaffected
```

### Disabling a Project
```
Set enabled: false under the project entry
→ Events for that project are received but immediately skipped
```

---

## Adjusted Dry Run: Changed Fields Only

Since ONES events only contain **changed fields**, the sync flow is:

```
ONES event received:
{
  "eventType": "ones:project:issue:updated",
  "data": {
    "issue": {
      "uuid": "abc123",
      "changed_fields": ["priority", "assignee"]   ← ONLY changed fields
      "priority": "1 - Critical",                   ← new value
      "assignee": { "uuid": "user-456" }            ← new value
      // description NOT included — it didn't change
    }
  }
}

Strategy:
  Step 1: Note which fields changed: ["priority", "assignee"]
  Step 2: GET /issue/abc123 → fetch FULL current state from ONES
           (never trust the event payload alone — it's partial)
  Step 3: For each changed field in our mapping:
           → compare full-state value with stored hash in twin_links.field_hash
           → if different → sync to Jira
  Step 4: Fields NOT in changed_fields list → still hash-check
           (defensive — ONES may not always report all changes)
```

Why fetch full state even when we know which fields changed?
- Event payload may omit related fields (e.g. priority changed but current assignee needed for Jira payload)
- Jira create/update payloads often need multiple fields together
- Protects against partial event payloads from ONES

---

## Conflict Resolution: ONES Wins — Full Decision Tree

```mermaid
flowchart TD
    EV[Event Received] --> SRC{Source?}
    
    SRC -->|ONES event| OF[Fetch full ONES state]
    OF --> OD[Diff vs stored hash]
    OD --> OC{Field changed?}
    OC -->|No| SKIP1[Skip field]
    OC -->|Yes| SYNC_OJ[Sync ONES→Jira]
    SYNC_OJ --> UH1[Update field hash in DB]
    
    SRC -->|Jira event| JF[Fetch full Jira state]
    JF --> JD[Diff vs stored hash]
    JD --> JC{Field changed?}
    JC -->|No| SKIP2[Skip field]
    JC -->|Yes| OW{ONES has\nnon-null value?}
    OW -->|Yes - ONES wins| LOG1[Log: Jira change ignored\nONES is source of truth]
    OW -->|No - ONES is empty| SYNC_JO[Sync Jira→ONES]
    SYNC_JO --> UH2[Update field hash in DB]
    
    SYNC_OJ --> ADDITIVE{Additive field?\nComment or Attachment}
    ADDITIVE -->|Yes| ADD[Always add — never overwrite]
    ADDITIVE -->|No| NORMAL[Standard field replace]
```

---

## Updated Architecture: Two Cloud Run Services

After the dry run, we realised one service gets complex. Split into two:

```
┌─────────────────────────────────────────────────────────────┐
│  Cloud Run Service 1: GATEWAY                               │
│  - POST /webhooks/ones     (ONES App callback)              │
│  - POST /webhooks/jira     (Jira webhook)                   │
│  - GET  /internal/poll     (Cloud Scheduler trigger)        │
│  - GET  /health            (health check)                   │
│  - POST /admin/config/reload                                │
│  - GET  /admin/links       (view twin_links)                │
│  - GET  /admin/logs        (view sync_logs)                 │
│                                                             │
│  Logic: validate → strip PII from logs → publish to Pub/Sub │
│  Response time: < 200ms always                              │
└─────────────────────────────────────────────────────────────┘
         │
         │ Pub/Sub topic: "sync-events"
         ▼
┌─────────────────────────────────────────────────────────────┐
│  Cloud Run Service 2: WORKER                                │
│  - POST /worker  (Pub/Sub push subscription)                │
│                                                             │
│  Logic:                                                     │
│  1. Parse event                                             │
│  2. Loop guard check                                        │
│  3. Fetch full issue state (ONES or Jira API)               │
│  4. Load field mappings from config                         │
│  5. Diff all fields (hash comparison)                       │
│  6. Transform changed fields                                │
│  7. Person reconciliation                                   │
│  8. Rich text conversion (HTML → ADF or ADF → HTML)        │
│  9. Write to destination API                                │
│  10. Update twin_links + sync_logs                          │
│  11. Write traceability link back                           │
│                                                             │
│  Response time: up to 30 seconds OK (Pub/Sub ack timeout)  │
└─────────────────────────────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────────────────────────────┐
│  Cloud SQL (PostgreSQL)                                     │
│  - twin_links                                               │
│  - comment_links                                            │
│  - attachment_links                                         │
│  - user_mappings                                            │
│  - sync_logs                                                │
│  - dead_letter_queue                                        │
└─────────────────────────────────────────────────────────────┘
```

---

## Complete DB Schema (Final)

```sql
-- Core twin tracking
CREATE TABLE twin_links (
    id                   SERIAL PRIMARY KEY,
    ones_id              VARCHAR(64) NOT NULL UNIQUE,
    ones_type            VARCHAR(32) NOT NULL,
    ones_project_uuid    VARCHAR(64) NOT NULL,
    jira_key             VARCHAR(32) NOT NULL UNIQUE,
    jira_project_key     VARCHAR(16) NOT NULL,
    direction            VARCHAR(16) DEFAULT 'both',
    field_hash           JSONB DEFAULT '{}',      -- { field_id: sha256_of_canonical_value }
    last_synced_at       TIMESTAMPTZ,
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    updated_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Comment cross-system linking
CREATE TABLE comment_links (
    id                   SERIAL PRIMARY KEY,
    twin_link_id         INTEGER REFERENCES twin_links(id) ON DELETE CASCADE,
    ones_comment_uuid    VARCHAR(64),
    jira_comment_id      VARCHAR(32),
    source               VARCHAR(16) NOT NULL,    -- 'ones' | 'jira'
    content_hash         VARCHAR(64),             -- to detect edits
    created_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Attachment cross-system linking  
CREATE TABLE attachment_links (
    id                   SERIAL PRIMARY KEY,
    twin_link_id         INTEGER REFERENCES twin_links(id) ON DELETE CASCADE,
    ones_attachment_uuid VARCHAR(64),
    jira_attachment_id   VARCHAR(32),
    filename             VARCHAR(255),
    source               VARCHAR(16) NOT NULL,    -- 'ones' | 'jira'
    size_bytes           INTEGER,
    created_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Person reconciliation
CREATE TABLE user_mappings (
    id                   SERIAL PRIMARY KEY,
    ones_uuid            VARCHAR(64) NOT NULL UNIQUE,
    jira_account_id      VARCHAR(64) NOT NULL,
    email                VARCHAR(255),
    display_name         VARCHAR(255),
    auto_matched         BOOLEAN DEFAULT FALSE,   -- matched by email automatically
    verified             BOOLEAN DEFAULT FALSE,   -- manually confirmed
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    updated_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Full audit log
CREATE TABLE sync_logs (
    id                   SERIAL PRIMARY KEY,
    event_id             UUID NOT NULL UNIQUE,
    source               VARCHAR(16) NOT NULL,    -- 'ones' | 'jira' | 'poll'
    ones_id              VARCHAR(64),
    jira_key             VARCHAR(32),
    event_type           VARCHAR(32) NOT NULL,    -- 'created' | 'updated' | 'deleted'
    fields_synced        JSONB DEFAULT '[]',
    fields_skipped       JSONB DEFAULT '[]',      -- reason included per field
    fields_ignored       JSONB DEFAULT '[]',      -- ones_wins overrides
    status               VARCHAR(16) NOT NULL,
    error_message        TEXT,
    retry_count          SMALLINT DEFAULT 0,
    duration_ms          INTEGER,
    created_at           TIMESTAMPTZ DEFAULT NOW()
);

-- Dead letter queue
CREATE TABLE dead_letter_queue (
    id                   SERIAL PRIMARY KEY,
    event_id             UUID NOT NULL,
    payload              JSONB NOT NULL,
    failure_reason       VARCHAR(64),             -- 'invalid_transition' | 'user_not_found' | ...
    error_message        TEXT,
    retry_count          SMALLINT DEFAULT 0,
    resolved             BOOLEAN DEFAULT FALSE,
    resolved_by          VARCHAR(64),
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    resolved_at          TIMESTAMPTZ
);

-- Polling state tracker
CREATE TABLE poll_state (
    id                   SERIAL PRIMARY KEY,
    source               VARCHAR(16) NOT NULL,    -- 'ones' | 'jira'
    project_id           VARCHAR(64) NOT NULL,    -- ones_project_uuid or jira_project_key
    last_polled_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_event_count     INTEGER DEFAULT 0,
    UNIQUE(source, project_id)
);
```

---

## What Still Needs to Be Collected

Before building, collect these values and put them in GCS / Secret Manager:

### ONES Credentials
```
ONES_BASE_URL=https://{your-team}.ones.com
ONES_AUTH_TOKEN=<personal api key>
ONES_USER_ID=<your user uuid>
ONES_TEAM_UUID=<team uuid>
```

### ONES Project UUIDs
```
For each project you want to sync:
  Project UUID → from ONES URL when you open the project
  e.g. https://your-team.ones.com/project/ABC123/... → ABC123
```

### ONES Custom Field UUIDs
```
GET https://{team}.ones.com/project/api/project/{uuid}/field
→ returns list of all fields with their UUIDs
→ populate ones_field_uuid in mapping.yaml for each custom field
```

### Jira Credentials
```
JIRA_BASE_URL=https://{your-domain}.atlassian.net
JIRA_EMAIL=service-account@company.com
JIRA_API_TOKEN=<api token from https://id.atlassian.com/manage-profile/security>
```

### Jira Custom Field IDs
```
GET https://{domain}.atlassian.net/rest/api/3/field
→ returns list of all fields with their IDs (customfield_XXXXX)
→ populate jira_field_id in mapping.yaml for each custom field
```

### Jira Webhook (Manual Setup)
```
Jira Admin → Settings → System → WebHooks → Create
URL: https://your-cloudrun-gateway-url/webhooks/jira
Events: Issue Created, Issue Updated, Comment Created, Comment Updated
JQL: project in (MOBILE, BACKEND)
```

---

## Build Order (Phase 1 → Live)

```
Week 1: Foundation
  ✦ Repo setup + pyproject.toml + ruff config
  ✦ FastAPI app skeleton (gateway + worker)
  ✦ Config loader (reads mapping.yaml from GCS)
  ✦ DB models + Alembic migrations
  ✦ Docker + docker-compose (local dev)
  ✦ GitLab CI pipeline (lint → test → build → push)

Week 2: Connectors
  ✦ ONES API client (httpx async)
  ✦ Jira API client (httpx async)
  ✦ ADF converter (HTML → ADF, ADF → HTML)
  ✦ Webhook receivers + signature verification
  ✦ Pub/Sub publisher + worker handler

Week 3: Sync Engine
  ✦ Field type handlers (text, rich_text, select, multi_select, user, status, number, date)
  ✦ Loop guard (label check + write debounce)
  ✦ Hash-based diff engine
  ✦ Sync orchestrator (wires all components together)
  ✦ Status transition resolver (Jira)
  ✦ Person reconciliation (email-based auto-match)

Week 4: Comments + Attachments + Reliability
  ✦ Comment sync (bidirectional, with prefix labeling)
  ✦ Attachment sync (download → re-upload pipeline)
  ✦ Retry logic + DLQ
  ✦ Polling fallback (Cloud Scheduler integration)
  ✦ Admin API endpoints
  ✦ Structured logging

Week 5: Deploy + Test
  ✦ Cloud Run staging deploy
  ✦ Manual E2E test all 6 scenarios from dry run
  ✦ Load test (100 events)
  ✦ ONES App package (.opkx) — Phase 2 real-time events
  ✦ Production deploy
```
