# ONES.com ↔ Jira Sync Service — Implementation Plan

## Overview

A production-ready **bidirectional ticket sync service** between ONES.com and Jira, built with:
- **Python + FastAPI** — webhook receiver & REST API
- **GCP Cloud Run** — serverless container hosting
- **GCP Cloud Pub/Sub** — async event queue (replaces Redis/BullMQ)
- **GCP Cloud SQL (PostgreSQL 15)** — twin-link state + sync logs
- **GCP Secret Manager** — API keys & OAuth tokens
- **GCP Artifact Registry** — Docker image storage
- **GitLab CI/CD** — build, test, push, deploy pipeline

---

## Open Questions

> [!IMPORTANT]
> Please confirm these before I start building:

1. **Sync direction**: Bidirectional (ONES→Jira AND Jira→ONES)? Or start with one direction?
2. **Artifact types to sync**: Just Issues/Tasks? Or also Sub-tasks, Epics, Comments, Attachments?
3. **Field scope**: Which specific fields to sync? (title, description, status, priority, assignee, labels, custom fields?)
4. **Status mapping**: Do you have the exact ONES status names and Jira status names to map between?
5. **GitLab registry**: Are you using GitLab Container Registry or GCP Artifact Registry for Docker images?
6. **GCP Project ID**: Do you have a GCP project already set up, or should I include Terraform to create one from scratch?
7. **Terraform or manual GCP setup?**: Should I include Terraform `.tf` files to provision all GCP resources?
8. **ONES.com version**: Cloud or self-hosted? (affects API base URL)

---

## Proposed Changes

### Project Root Structure

```
planviewhub-alternative/
├── app/                          # FastAPI application
│   ├── main.py                   # App entrypoint + router registration
│   ├── config.py                 # Settings (from env/Secret Manager)
│   │
│   ├── connectors/               # API clients for each tool
│   │   ├── ones/
│   │   │   ├── client.py         # ONES REST API client (httpx async)
│   │   │   ├── models.py         # ONES Pydantic response models
│   │   │   └── auth.py           # OAuth2 / API key auth handler
│   │   └── jira/
│   │       ├── client.py         # Jira REST API v3 client
│   │       ├── models.py         # Jira Pydantic response models
│   │       ├── auth.py           # Jira API token auth
│   │       └── adf.py            # HTML ↔ ADF converter
│   │
│   ├── webhooks/                 # Webhook receivers
│   │   ├── ones_handler.py       # POST /webhooks/ones
│   │   └── jira_handler.py       # POST /webhooks/jira
│   │
│   ├── sync/                     # Core sync engine
│   │   ├── engine.py             # Orchestrates full sync flow
│   │   ├── field_mapper.py       # Field mapping + value transforms
│   │   ├── field_types/          # Per-type serializers/deserializers
│   │   │   ├── base.py
│   │   │   ├── text.py
│   │   │   ├── rich_text.py      # HTML ↔ ADF pipeline
│   │   │   ├── select.py         # Single + multi-select
│   │   │   ├── user.py           # Person reconciliation
│   │   │   ├── status.py         # Status + Jira transitions
│   │   │   ├── datetime_field.py # Timezone-safe datetime
│   │   │   └── attachment.py     # File download + re-upload
│   │   ├── loop_guard.py         # Infinite loop prevention
│   │   └── diff.py               # Canonical hash-based change detection
│   │
│   ├── pubsub/                   # GCP Pub/Sub integration
│   │   ├── publisher.py          # Publish events to topic
│   │   └── subscriber.py         # POST /worker — Pub/Sub push handler
│   │
│   ├── db/                       # Database layer
│   │   ├── database.py           # Async SQLAlchemy engine
│   │   ├── models.py             # ORM models
│   │   └── repositories/
│   │       ├── twin_links.py     # ONES↔Jira link CRUD
│   │       ├── user_map.py       # Person reconciliation table
│   │       └── sync_log.py       # Audit log queries
│   │
│   ├── api/                      # Internal REST API (admin/health)
│   │   ├── health.py             # GET /health
│   │   ├── links.py              # GET /admin/links — view twin links
│   │   └── sync_log.py           # GET /admin/logs — view sync history
│   │
│   └── utils/
│       ├── retry.py              # Exponential backoff decorator
│       ├── crypto.py             # HMAC webhook signature verification
│       └── logger.py             # Structured JSON logging
│
├── config/
│   └── mapping.yaml              # Field mapping configuration
│
├── migrations/                   # Alembic DB migrations
│   ├── env.py
│   └── versions/
│
├── tests/
│   ├── unit/
│   │   ├── test_field_types.py
│   │   ├── test_adf_converter.py
│   │   ├── test_loop_guard.py
│   │   └── test_field_mapper.py
│   ├── integration/
│   │   ├── test_ones_client.py
│   │   └── test_jira_client.py
│   └── conftest.py
│
├── infra/                        # GCP infrastructure
│   ├── terraform/                # (optional) IaC
│   │   ├── main.tf
│   │   ├── cloud_run.tf
│   │   ├── pubsub.tf
│   │   ├── cloud_sql.tf
│   │   └── variables.tf
│   └── cloudsql-proxy/           # local dev DB proxy config
│
├── .gitlab-ci.yml                # GitLab CI/CD pipeline
├── Dockerfile
├── docker-compose.yml            # Local development
├── pyproject.toml                # Dependencies (uv / pip)
├── requirements.txt
└── README.md
```

---

## Tech Stack

| Layer | Choice | Reason |
|---|---|---|
| **Language** | Python 3.12 | FastAPI native, rich ecosystem |
| **Web Framework** | FastAPI | Async, Pydantic v2, auto-docs |
| **HTTP Client** | `httpx` (async) | Native async, retries |
| **ORM** | SQLAlchemy 2.0 (async) | Async support, Alembic migrations |
| **DB Migrations** | Alembic | Industry standard for SQLAlchemy |
| **Validation** | Pydantic v2 | Already in FastAPI |
| **Rich Text** | `markdownify` + custom ADF builder | HTML→MD→ADF pipeline |
| **Config** | Pydantic Settings | Reads from env + Secret Manager |
| **Testing** | pytest + pytest-asyncio | Async test support |
| **Linting** | ruff | Fast Python linter |
| **Container** | Docker (Python 3.12-slim) | Minimal image |
| **CI/CD** | GitLab CI/CD | As requested |
| **IaC** | Terraform (optional) | GCP resource provisioning |

---

## Database Schema

```sql
-- Tracks ONES ↔ Jira twin relationships
CREATE TABLE twin_links (
    id              SERIAL PRIMARY KEY,
    ones_id         VARCHAR(64) NOT NULL UNIQUE,
    ones_type       VARCHAR(32) NOT NULL,          -- 'task', 'bug', 'feature'
    jira_key        VARCHAR(32) NOT NULL UNIQUE,   -- e.g. 'PROJ-123'
    jira_project    VARCHAR(32) NOT NULL,
    direction       VARCHAR(16) DEFAULT 'both',    -- 'ones_to_jira', 'jira_to_ones', 'both'
    field_hash      JSONB,                         -- { field_name: canonical_hash }
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- User identity mapping across systems
CREATE TABLE user_mappings (
    id              SERIAL PRIMARY KEY,
    ones_uuid       VARCHAR(64) NOT NULL,
    jira_account_id VARCHAR(64) NOT NULL,
    email           VARCHAR(255),
    display_name    VARCHAR(255),
    verified        BOOLEAN DEFAULT FALSE,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Full audit log of every sync operation
CREATE TABLE sync_logs (
    id              SERIAL PRIMARY KEY,
    event_id        UUID NOT NULL UNIQUE,          -- idempotency key
    source          VARCHAR(16) NOT NULL,          -- 'ones' or 'jira'
    ones_id         VARCHAR(64),
    jira_key        VARCHAR(32),
    event_type      VARCHAR(32) NOT NULL,          -- 'created', 'updated', 'deleted'
    fields_synced   JSONB,                         -- list of fields that were synced
    fields_skipped  JSONB,                         -- fields skipped (no change / error)
    status          VARCHAR(16) NOT NULL,          -- 'success', 'failed', 'skipped', 'dlq'
    error_message   TEXT,
    retry_count     SMALLINT DEFAULT 0,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Dead letter queue for failed events
CREATE TABLE dead_letter_queue (
    id              SERIAL PRIMARY KEY,
    event_id        UUID NOT NULL,
    payload         JSONB NOT NULL,
    error_message   TEXT,
    retry_count     SMALLINT DEFAULT 0,
    resolved        BOOLEAN DEFAULT FALSE,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    resolved_at     TIMESTAMPTZ
);
```

---

## Field Mapping Config (`mapping.yaml`)

```yaml
artifact_type_map:
  - ones_type: "task"
    jira_issue_type: "Story"
  - ones_type: "bug"
    jira_issue_type: "Bug"
  - ones_type: "feature"
    jira_issue_type: "Epic"

fields:
  - id: title
    ones_field: "summary"
    jira_field: "summary"
    type: "text"
    max_length: 255
    direction: "both"

  - id: description
    ones_field: "description"
    jira_field: "description"
    type: "rich_text"
    direction: "both"

  - id: status
    ones_field: "status"
    jira_field: "status"
    type: "status"
    direction: "both"
    value_map:
      ones_to_jira:
        "To Do":       "To Do"
        "In Progress": "In Progress"
        "In Review":   "In Review"
        "Done":        "Done"
      jira_to_ones:
        "To Do":       "To Do"
        "In Progress": "In Progress"
        "In Review":   "In Review"
        "Done":        "Done"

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
      jira_to_ones:
        "Highest": "1 - Critical"
        "High":    "2 - High"
        "Medium":  "3 - Medium"
        "Low":     "4 - Low"
        "Lowest":  "4 - Low"
    on_missing_value: "use_default"
    default_value_ones: "3 - Medium"
    default_value_jira: "Medium"

  - id: assignee
    ones_field: "assignee"
    jira_field: "assignee"
    type: "user"
    direction: "both"
    on_missing_user: "skip"

  - id: labels
    ones_field: "tags"
    jira_field: "labels"
    type: "multiselect"
    direction: "both"
    exclude_values:
      - "synced-from-jira"
      - "synced-from-ones"

loop_guard:
  ones_marker_field: "custom_field_sync_source"
  jira_marker_label: "synced-from-ones"
```

---

## GitLab CI/CD Pipeline (`.gitlab-ci.yml`)

```yaml
stages:
  - lint
  - test
  - build
  - deploy-staging
  - deploy-prod

variables:
  IMAGE: ${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/${ARTIFACT_REPO}/sync-service
  PYTHON_VERSION: "3.12"

lint:
  stage: lint
  image: python:3.12-slim
  script:
    - pip install ruff
    - ruff check app/ tests/
    - ruff format --check app/ tests/

test:unit:
  stage: test
  image: python:3.12-slim
  services:
    - postgres:15-alpine
  variables:
    POSTGRES_DB: sync_test
    POSTGRES_USER: test
    POSTGRES_PASSWORD: test
    DATABASE_URL: postgresql+asyncpg://test:test@postgres/sync_test
  script:
    - pip install -r requirements.txt
    - pytest tests/unit/ -v --tb=short

build:
  stage: build
  image: docker:24
  services:
    - docker:24-dind
  before_script:
    - echo "${GCP_SA_KEY}" | docker login -u _json_key --password-stdin
        https://${GCP_REGION}-docker.pkg.dev
  script:
    - docker build -t ${IMAGE}:${CI_COMMIT_SHA} -t ${IMAGE}:latest .
    - docker push ${IMAGE}:${CI_COMMIT_SHA}
    - docker push ${IMAGE}:latest
  only:
    - main
    - develop

deploy:staging:
  stage: deploy-staging
  image: google/cloud-sdk:slim
  before_script:
    - echo "${GCP_SA_KEY}" | gcloud auth activate-service-account --key-file=-
    - gcloud config set project ${GCP_PROJECT_ID}
  script:
    - gcloud run deploy sync-service-staging
        --image=${IMAGE}:${CI_COMMIT_SHA}
        --region=${GCP_REGION}
        --platform=managed
        --no-allow-unauthenticated
        --set-env-vars="ENV=staging"
        --set-secrets="ONES_API_KEY=ones-api-key:latest,
                       JIRA_API_TOKEN=jira-api-token:latest,
                       DATABASE_URL=database-url-staging:latest"
        --service-account=${CLOUD_RUN_SA}
  environment:
    name: staging
  only:
    - develop

deploy:prod:
  stage: deploy-prod
  image: google/cloud-sdk:slim
  before_script:
    - echo "${GCP_SA_KEY}" | gcloud auth activate-service-account --key-file=-
    - gcloud config set project ${GCP_PROJECT_ID}
  script:
    - gcloud run deploy sync-service
        --image=${IMAGE}:${CI_COMMIT_SHA}
        --region=${GCP_REGION}
        --platform=managed
        --no-allow-unauthenticated
        --set-env-vars="ENV=production"
        --set-secrets="ONES_API_KEY=ones-api-key:latest,
                       JIRA_API_TOKEN=jira-api-token:latest,
                       DATABASE_URL=database-url-prod:latest"
        --service-account=${CLOUD_RUN_SA}
        --min-instances=1
  environment:
    name: production
  when: manual
  only:
    - main
```

---

## GCP Variables Required in GitLab

| Variable | Description |
|---|---|
| `GCP_PROJECT_ID` | Your GCP project ID |
| `GCP_REGION` | e.g. `asia-south1` (Mumbai) |
| `GCP_SA_KEY` | GCP Service Account JSON key |
| `ARTIFACT_REPO` | Artifact Registry repo name |
| `CLOUD_RUN_SA` | Cloud Run service account email |

---

## Phased Build Order

### Phase 1 — Foundation (Week 1)
- [ ] Project scaffold + `pyproject.toml` + `Dockerfile`
- [ ] FastAPI skeleton + health endpoint + `config.py`
- [ ] SQLAlchemy async + Alembic + DB models
- [ ] GitLab CI/CD pipeline (lint + test + build)
- [ ] `docker-compose.yml` for local dev (PostgreSQL + app)

### Phase 2 — Connectors (Week 2)
- [ ] Jira API client (create, update, get, transitions)
- [ ] ONES.com API client (create, update, get, webhooks)
- [ ] ADF converter (HTML ↔ ADF)
- [ ] Webhook receivers + HMAC verification

### Phase 3 — Sync Engine (Week 2–3)
- [ ] Loop guard
- [ ] Hash-based diff detection
- [ ] All field type handlers
- [ ] Field mapper (reads mapping.yaml)
- [ ] Sync engine orchestrator
- [ ] Pub/Sub publisher + worker endpoint

### Phase 4 — Reliability & Deploy (Week 3–4)
- [ ] Retry + DLQ
- [ ] Admin API + structured logging
- [ ] Full unit test suite
- [ ] Cloud Run deploy (staging → prod)

---

## Verification Plan

### Automated Tests
```bash
pytest tests/unit/ -v
pytest tests/integration/ -v
```

### Manual Checks
1. Create task in ONES → Jira issue appears within 10s
2. Update Jira status → ONES status updates
3. Simultaneous edit both sides → no infinite loop
4. Check `twin_links` table populated correctly
5. Check Cloud Logging for structured sync entries
