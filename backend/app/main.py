"""
app/main.py
===========
FastAPI application factory for the ONES ↔ Jira sync service.

Responsibilities
----------------
- Assemble the FastAPI app with all middleware and routers.
- CORS middleware using origins from Settings.
- Request-ID middleware: generates a UUID per request, injects it into:
    - the ``X-Request-ID`` response header
    - the structlog context (so all log lines for a request share the ID).
- Startup lifespan event: initialise the database and hot-load mapping config.
- Global exception handler: catches unhandled errors and returns a consistent
  JSON envelope ``{ data: null, error: {...}, meta: {} }``.
- /health (liveness) and /ready (readiness + DB check) endpoints.
- Placeholder routers mounted under /api/* and /webhooks /internal.

Router modules are expected at:
    app/routers/{projects,fields,users,logs,dlq,stats,config,webhooks,internal}.py

If a router module is not yet implemented, the app silently skips it so that
the foundation can run without every feature branch being merged.
"""

from __future__ import annotations

import asyncio
import importlib
import os
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.db.database import check_db_connection, init_db
from app.utils.logger import REQUEST_ID_CTX_VAR, configure_logging, get_logger

# ---------------------------------------------------------------------------
# Bootstrap logging before anything else runs
# ---------------------------------------------------------------------------
_settings = get_settings()
configure_logging(
    environment=_settings.ENVIRONMENT,
    log_level=_settings.LOG_LEVEL,
    sql_echo=_settings.SQL_ECHO,
)
logger = get_logger(__name__)


# ---------------------------------------------------------------------------
# Router registry
# ---------------------------------------------------------------------------
# Each entry is (prefix, module_path, tags).  Routers that don't exist yet are
# skipped gracefully so the app boots even in a partial state.
_ROUTER_REGISTRY: list[tuple[str, str, list[str]]] = [
    ("/api/projects",  "app.api.projects",  ["projects"]),
    ("/api/fields",    "app.api.field_mappings",    ["fields"]),
    ("/api/users",     "app.api.users",     ["users"]),
    ("/api/logs",      "app.api.logs",      ["logs"]),
    ("/api/dlq",       "app.api.dlq",       ["dlq"]),
    ("/api/stats",     "app.api.stats",     ["stats"]),
    ("/api/config",    "app.api.config",    ["config"]),
    ("/api/connections", "app.api.connections", ["connections"]),
    ("/webhooks",        "app.webhooks.handlers",   ["webhooks"]),
]


def _include_routers(app: FastAPI) -> None:
    """Attempt to import and register each router module.

    Missing modules are logged as a warning rather than crashing the server.
    This lets the backend foundation run independently of feature branches.
    """
    for prefix, module_path, tags in _ROUTER_REGISTRY:
        try:
            mod = importlib.import_module(module_path)
            router = getattr(mod, "router")
            # Modules define their own prefixes in APIRouter(prefix=...)
            app.include_router(router, tags=tags)
            logger.debug("router_registered", prefix=prefix, module=module_path)
        except ModuleNotFoundError:
            logger.warning(
                "router_module_not_found",
                module=module_path,
                prefix=prefix,
            )
        except AttributeError:
            logger.error(
                "router_missing_router_attr",
                module=module_path,
                note="Module exists but has no 'router' attribute.",
            )


# ---------------------------------------------------------------------------
# Application lifespan
# ---------------------------------------------------------------------------

@asynccontextmanager
async def _lifespan(app: FastAPI):  # type: ignore[type-arg]
    """Handle startup and shutdown events.

    Startup:
        1. Initialise the database (create tables in dev; in production Alembic
           should be run before the app starts).
        2. Load the mapping config from disk / GCS.

    Shutdown:
        - Nothing critical to do (connection pool drains automatically).
    """
    settings = get_settings()

    # 1. Database
    logger.info("startup_db_init_begin")
    await init_db()
    logger.info("startup_db_init_done")

    # 2. Mapping config
    logger.info("startup_config_load_begin")
    try:
        from app.config_loader import MappingConfig  # noqa: PLC0415

        # Try GCS first only in production when GCS_BUCKET_NAME is configured; else local YAML
        if settings.ENVIRONMENT == "production" and settings.GCS_BUCKET_NAME:
            await MappingConfig.load_from_gcs(
                bucket=settings.GCS_BUCKET_NAME,
                path=settings.MAPPING_YAML_PATH,
            )
        else:
            MappingConfig.load_from_file(settings.MAPPING_YAML_PATH)
        logger.info("startup_config_load_done")
    except Exception as exc:
        # Config load failure is non-fatal at startup (mapping may be
        # bootstrapped via the UI later).
        logger.warning("startup_config_load_failed", error=str(exc))

    # 3. Background Polling Reconciliation Loop (runs every 60s)
    async def _background_poller():
        await asyncio.sleep(5)  # grace period after startup
        logger.info("background_poller_started")
        while True:
            try:
                from app.db.database import AsyncSessionLocal
                from app.sync.poller import poll_all_projects
                async with AsyncSessionLocal() as session:
                    await poll_all_projects(session, lookback_minutes=15)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("background_poller_error", error=str(exc))
            await asyncio.sleep(60)

    poller_task = asyncio.create_task(_background_poller())

    yield  # --- application runs here ---

    if poller_task:
        poller_task.cancel()
        try:
            await poller_task
        except asyncio.CancelledError:
            pass

    logger.info("shutdown_complete")


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------

def create_app() -> FastAPI:
    """Construct and return the configured FastAPI application."""
    settings = get_settings()

    app = FastAPI(
        title="PlanviewHub Alternative – Sync API",
        description="ONES ↔ Jira bidirectional sync service",
        version="0.1.0",
        docs_url="/docs" if not settings.is_production else None,
        redoc_url="/redoc" if not settings.is_production else None,
        lifespan=_lifespan,
    )

    # ------------------------------------------------------------------
    # CORS
    # ------------------------------------------------------------------
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ------------------------------------------------------------------
    # Request-ID middleware
    # ------------------------------------------------------------------
    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next: Any) -> Response:
        """Attach a unique request ID to every request.

        - Reads ``X-Request-ID`` from inbound headers (respects upstream IDs).
        - Falls back to generating a new UUID4.
        - Stores the ID in a ContextVar so structlog can include it in every
          log line emitted during the request.
        - Adds ``X-Request-ID`` to the response headers.
        - Records ``X-Response-Time-Ms`` for convenience.
        """
        inbound_id = request.headers.get("x-request-id")
        request_id = inbound_id or str(uuid.uuid4())

        token = REQUEST_ID_CTX_VAR.set(request_id)
        start = time.monotonic()
        try:
            response: Response = await call_next(request)
        finally:
            elapsed_ms = round((time.monotonic() - start) * 1000, 2)
            REQUEST_ID_CTX_VAR.reset(token)

        response.headers["X-Request-ID"] = request_id
        response.headers["X-Response-Time-Ms"] = str(elapsed_ms)
        return response

    # ------------------------------------------------------------------
    # Built-in endpoints
    # ------------------------------------------------------------------

    @app.get("/health", tags=["ops"], summary="Liveness probe")
    async def health() -> dict[str, Any]:
        """Returns 200 OK as long as the process is alive.

        Kubernetes liveness probes should hit this endpoint.
        """
        return {
            "data": {"status": "ok", "environment": settings.ENVIRONMENT},
            "error": None,
            "meta": {},
        }

    @app.get("/ready", tags=["ops"], summary="Readiness probe")
    async def ready() -> JSONResponse:
        """Returns 200 if the database is reachable, 503 otherwise.

        Kubernetes readiness probes should hit this endpoint.
        """
        db_ok = await check_db_connection()
        status_code = 200 if db_ok else 503
        return JSONResponse(
            status_code=status_code,
            content={
                "data": {
                    "status": "ready" if db_ok else "not_ready",
                    "database": "up" if db_ok else "down",
                },
                "error": None if db_ok else {"code": "DB_UNREACHABLE"},
                "meta": {},
            },
        )

    # ------------------------------------------------------------------
    # Global exception handler
    # ------------------------------------------------------------------

    @app.exception_handler(Exception)
    async def global_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        """Catch-all handler that logs unhandled exceptions and returns a
        structured error envelope so the frontend always gets valid JSON.
        """
        request_id = REQUEST_ID_CTX_VAR.get() or "unknown"
        logger.error(
            "unhandled_exception",
            request_id=request_id,
            method=request.method,
            path=str(request.url.path),
            exc_type=type(exc).__name__,
            exc_message=str(exc),
            exc_info=True,
        )
        return JSONResponse(
            status_code=500,
            content={
                "data": None,
                "error": {
                    "code": "INTERNAL_SERVER_ERROR",
                    "message": "An unexpected error occurred.  Please try again.",
                    "request_id": request_id,
                },
                "meta": {},
            },
        )

    # ------------------------------------------------------------------
    # Register feature routers
    # ------------------------------------------------------------------
    _include_routers(app)

    # ------------------------------------------------------------------
    # Serve built React SPA when bundled (e.g. Cloud Run single-service image)
    # ------------------------------------------------------------------
    _mount_frontend(app)

    logger.info(
        "app_created",
        environment=settings.ENVIRONMENT,
        cors_origins=settings.cors_origins_list,
    )
    return app


def _mount_frontend(app: FastAPI) -> None:
    """Mount built Vite assets and SPA catch-all route if static/index.html exists."""
    static_dir = Path(os.getenv("STATIC_DIR", "/app/static")).resolve()
    index_file = static_dir / "index.html"
    if not index_file.is_file():
        return

    assets_dir = static_dir / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    reserved_prefixes = ("api/", "webhooks/", "webhook/")
    reserved_exact = {"api", "webhooks", "webhook", "health", "ready", "docs", "redoc", "openapi.json"}

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str) -> FileResponse:
        if full_path in reserved_exact or full_path.startswith(reserved_prefixes):
            raise HTTPException(status_code=404, detail="Not Found")

        if full_path:
            candidate = (static_dir / full_path).resolve()
            if candidate.is_relative_to(static_dir) and candidate.is_file():
                return FileResponse(candidate)

        return FileResponse(
            index_file,
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )

    logger.info("frontend_static_mounted", static_dir=str(static_dir))


# ---------------------------------------------------------------------------
# Module-level app instance (consumed by uvicorn)
# ---------------------------------------------------------------------------
app: FastAPI = create_app()
