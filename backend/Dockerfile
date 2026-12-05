## backend/Dockerfile
## Multi-stage Docker image for SyncHub FastAPI backend
##
## Stage 1 (builder): Install Python dependencies
## Stage 2 (runtime): Minimal image with only what's needed to run
##
## Usage:
##   docker build -t synchub-backend .
##   docker run -p 8000:8000 --env-file .env synchub-backend

# ── Stage 1: Builder ──────────────────────────────────────────────────────────
FROM python:3.12-slim AS builder

WORKDIR /build

# Install system deps needed for building Python packages
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# Copy dependency spec first (for layer caching)
COPY pyproject.toml .
COPY app/ ./app/

# Install all dependencies to a target directory
RUN pip install --upgrade pip && \
    pip install --prefix=/install --no-warn-script-location .

# ── Stage 2: Runtime ──────────────────────────────────────────────────────────
FROM python:3.12-slim AS runtime

# Install only runtime system libs
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user for security
RUN useradd --create-home --shell /bin/bash appuser

WORKDIR /app

# Copy installed packages from builder
COPY --from=builder /install /usr/local

# Copy application source
COPY app/ ./app/
COPY migrations/ ./migrations/
COPY alembic.ini ./

# Create default config directory (can be overridden by GCS or volumes at runtime)
RUN mkdir -p config

# Set ownership
RUN chown -R appuser:appuser /app
USER appuser

# Expose port
EXPOSE 8000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD python -c "import httpx; httpx.get('http://localhost:8000/health').raise_for_status()"

# Run with uvicorn
# In production, min/max workers are controlled by Cloud Run concurrency settings
CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", \
     "--port", "8000", \
     "--workers", "2", \
     "--log-level", "info"]
