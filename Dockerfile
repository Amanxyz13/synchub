## Dockerfile
## Unified multi-stage Cloud Run image for SyncHub (Frontend + Backend)
##
## Stage 1 (frontend-builder): Build React + Vite SPA into /frontend/dist
## Stage 2 (backend-builder):  Install Python dependencies into /install
## Stage 3 (runtime):          Minimal Python 3.12 runtime serving both API and React SPA
##
## Build from repository root:
##   docker build -t synchub-cloudrun .
##
## Local test (against external/Docker Postgres):
##   docker run -p 8080:8080 -e PORT=8080 -e DATABASE_URL=postgresql+asyncpg://... synchub-cloudrun

# ── Stage 1: Frontend Builder ─────────────────────────────────────────────────
FROM node:20-alpine AS frontend-builder

WORKDIR /frontend

COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci

COPY frontend/ ./
RUN npm run build

# ── Stage 2: Backend Builder ──────────────────────────────────────────────────
FROM python:3.12-slim AS backend-builder

WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

COPY backend/pyproject.toml ./
COPY backend/app/ ./app/

RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir --prefix=/install --no-warn-script-location .

# ── Stage 3: Unified Runtime ──────────────────────────────────────────────────
FROM python:3.12-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --shell /bin/bash appuser

WORKDIR /app

# Python packages from builder
COPY --from=backend-builder /install /usr/local

# Backend application, migrations, and default mapping config
COPY backend/app/ ./app/
COPY backend/migrations/ ./migrations/
COPY backend/alembic.ini ./
COPY config/mapping.yaml ./config/mapping.yaml

# Built React SPA assets from frontend-builder
COPY --from=frontend-builder /frontend/dist ./static/

RUN chown -R appuser:appuser /app
USER appuser

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8080 \
    ENVIRONMENT=production \
    LOG_LEVEL=INFO \
    SQL_ECHO=false \
    STATIC_DIR=/app/static \
    MAPPING_YAML_PATH=/app/config/mapping.yaml

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD python -c "import os, httpx; httpx.get(f'http://127.0.0.1:{os.getenv(\"PORT\", \"8080\")}/health').raise_for_status()"

# Cloud Run injects PORT; single uvicorn worker preserves the in-process poller and loop guard
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1 --proxy-headers --forwarded-allow-ips='*' --log-level info"]
