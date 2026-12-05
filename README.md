# SyncHub — ONES ↔ Jira Sync Platform

> A self-hosted, open-source bidirectional sync service between **ONES.com** and **Jira Cloud** — with a full admin UI for configuration and monitoring.

---

## What is SyncHub?

SyncHub keeps your ONES and Jira projects in sync — automatically, bidirectionally, and in real time. It syncs issues, comments, attachments, custom fields, and status transitions between the two systems.

It comes with a **web-based admin UI** (like a mini Planview Hub) where you can:
- Map project pairs (ONES ↔ Jira)
- Map fields visually (drag fields from ONES column to Jira column)
- Map field values (e.g. "In Progress" → "In Progress", "1 - Critical" → "Highest")
- Map users (match ONES users to Jira users by email)
- Monitor sync activity via a live dashboard
- View sync logs with full audit trail
- Manage failed events in the Dead Letter Queue

---

## Architecture

```
ONES Cloud ──webhook/poll──► Gateway (Cloud Run)
Jira Cloud ──webhook──────►     │
                               │ publish
                          Cloud Pub/Sub
                               │ push
                          Worker (Cloud Run)
                               │
                    ┌──────────┼──────────┐
               Cloud SQL   Secret Mgr   Cloud Storage
            (PostgreSQL)   (API keys)  (mapping.yaml)
```

**Two Cloud Run services:**
- **Gateway** — receives webhooks/poll triggers, returns 200 fast, publishes to Pub/Sub
- **Worker** — processes sync jobs: diff → transform → write → log

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12 + FastAPI |
| Frontend | React 18 + TypeScript + Vite + Tailwind |
| Database | PostgreSQL 15 (Cloud SQL) |
| Queue | Google Cloud Pub/Sub |
| Storage | Google Cloud Storage (config) |
| Secrets | GCP Secret Manager |
| Deploy | GCP Cloud Run (asia-south1) |
| CI/CD | GitLab CI/CD |

---

## Project Structure

```
planviewhub-alternative/
├── backend/                    # FastAPI sync engine
│   ├── app/
│   │   ├── main.py             # App entrypoint
│   │   ├── config.py           # Settings (env vars)
│   │   ├── config_loader.py    # mapping.yaml loader
│   │   ├── connectors/
│   │   │   ├── ones/           # ONES API client
│   │   │   └── jira/           # Jira API client + ADF converter
│   │   ├── sync/               # Core sync engine
│   │   │   ├── engine.py       # Main orchestrator
│   │   │   ├── loop_guard.py   # Infinite loop prevention
│   │   │   ├── diff.py         # Hash-based change detection
│   │   │   └── field_types/    # Per-type field handlers
│   │   ├── webhooks/           # Webhook receivers
│   │   ├── pubsub/             # Pub/Sub publisher + worker
│   │   ├── api/                # Admin REST API (for frontend)
│   │   ├── db/                 # SQLAlchemy models + repositories
│   │   └── utils/              # Logger, retry, crypto
│   ├── migrations/             # Alembic DB migrations
│   ├── tests/
│   └── pyproject.toml
│
├── frontend/                   # React admin UI
│   ├── src/
│   │   ├── pages/
│   │   │   ├── DashboardPage.tsx   # Live monitoring dashboard
│   │   │   ├── ProjectsPage.tsx    # Project pair management
│   │   │   ├── FieldMapperPage.tsx # Field mapping UI
│   │   │   ├── UserMappingPage.tsx # User reconciliation
│   │   │   ├── SyncLogsPage.tsx    # Audit log viewer
│   │   │   ├── DLQPage.tsx         # Dead letter queue manager
│   │   │   └── SettingsPage.tsx    # Connection settings
│   │   ├── components/
│   │   │   ├── layout/             # Sidebar, Header, Layout
│   │   │   └── ui/                 # Button, Badge, Modal, Table...
│   │   ├── lib/
│   │   │   ├── api.ts              # All API calls (typed)
│   │   │   └── utils.ts            # Helper functions
│   │   └── types/index.ts          # TypeScript interfaces
│   └── package.json
│
├── config/
│   └── mapping.yaml            # Field mapping config (editable via UI or YAML)
│
├── docs/
│   ├── strategy.md             # Finalized design decisions
│   ├── dry_run.md              # Flow traces for all 6 sync scenarios
│   └── implementation_plan.md  # Original build plan
│
├── diagrams.html               # Interactive architecture diagrams
├── docker-compose.yml          # Local development stack
└── .gitlab-ci.yml              # CI/CD pipeline
```

---

## Quick Start (Local Development)

### Prerequisites
- Docker + Docker Compose
- Node.js 20+ (for frontend development without Docker)
- Python 3.12+ (for backend development without Docker)

### 1. Clone and configure

```bash
git clone <your-gitlab-repo>
cd planviewhub-alternative

# Copy and edit environment config
cp backend/.env.example backend/.env
# Edit backend/.env with your ONES and Jira credentials
```

### 2. Start all services

```bash
docker compose up
```

This starts:
- PostgreSQL on port `5432`
- Backend API on port `8000` → http://localhost:8000
- Frontend admin UI on port `5173` → http://localhost:5173

### 3. Run database migrations

```bash
docker compose exec backend alembic upgrade head
```

### 4. Open the admin UI

Visit http://localhost:5173 to access the SyncHub admin dashboard.

---

## Configuration

### Credentials (required before first use)

Edit `backend/.env`:

```bash
# ONES Cloud
ONES_BASE_URL=https://your-team.ones.com
ONES_AUTH_TOKEN=your_personal_api_key
ONES_USER_ID=your_user_uuid
ONES_TEAM_UUID=your_team_uuid

# Jira Cloud
JIRA_BASE_URL=https://your-domain.atlassian.net
JIRA_EMAIL=service-account@yourcompany.com
JIRA_API_TOKEN=your_jira_api_token
```

Or set these via the **Settings** page in the admin UI.

### Field Mapping

The easiest way to configure field mappings is via the **Projects → Field Mapper** page in the UI.

Alternatively, edit `config/mapping.yaml` directly and reload:

```bash
curl -X POST http://localhost:8000/api/config/reload
```

---

## API Endpoints

| Endpoint | Description |
|---|---|
| `GET /health` | Health check |
| `GET /ready` | Readiness check (DB connection) |
| `POST /webhooks/ones` | ONES App event callback |
| `POST /webhooks/jira` | Jira webhook receiver |
| `GET /internal/poll` | Triggered by Cloud Scheduler for polling |
| `POST /worker` | Cloud Pub/Sub push handler (internal) |
| `GET /api/projects` | List project pairs |
| `GET /api/logs` | Sync audit log |
| `GET /api/dlq` | Dead letter queue |
| `GET /api/stats/overview` | Dashboard stats |
| `GET /api/docs` | FastAPI interactive API docs (Swagger UI) |

---

## Jira Webhook Setup (Manual)

Since Jira API Token auth doesn't support programmatic webhook registration, set it up manually:

1. Go to Jira Admin → **Settings → System → WebHooks**
2. Click **Create a WebHook**
3. URL: `https://your-cloudrun-gateway-url/webhooks/jira`
4. Events: ✅ Issue Created, ✅ Issue Updated, ✅ Comment Created, ✅ Comment Updated
5. JQL filter: `project in (PROJ1, PROJ2)` — only your mapped projects
6. Click **Create**

---

## Deployment (GCP)

See `.gitlab-ci.yml` for the full pipeline. Required GitLab variables:

| Variable | Description |
|---|---|
| `GCP_PROJECT_ID` | Your GCP project ID |
| `GCP_REGION` | e.g. `asia-south1` |
| `GCP_SA_KEY` | Service account JSON (masked) |
| `ARTIFACT_REPO` | Artifact Registry repo name |
| `CLOUD_RUN_SA` | Cloud Run service account email |

Push to `develop` → auto-deploys to staging  
Push to `main` → manual gate → deploys to production

---

## Development

### Backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

### Run tests

```bash
cd backend
pytest tests/unit/ -v
```

### Lint

```bash
cd backend && ruff check app/
cd frontend && npx tsc --noEmit
```
