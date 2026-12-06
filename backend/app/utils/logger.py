"""
app/utils/logger.py
===================
Structured logging configuration using *structlog*.

Behaviour
---------
- **Development / non-production**: human-readable, coloured console output
  via ``structlog.dev.ConsoleRenderer``.
- **Production**: newline-delimited JSON via ``structlog.processors.JSONRenderer``
  so that log aggregators (Cloud Logging, Datadog, …) can parse each line.

The ``request_id`` context variable is automatically injected into every log
record when it is present in the current ``contextvars.Context``.

Usage
-----
    from app.utils.logger import get_logger

    logger = get_logger(__name__)
    logger.info("user_registered", user_id=user.id, email=user.email)

Setting request context (in middleware)::

    from app.utils.logger import REQUEST_ID_CTX_VAR

    token = REQUEST_ID_CTX_VAR.set(str(uuid4()))
    try:
        ...
    finally:
        REQUEST_ID_CTX_VAR.reset(token)
"""

from __future__ import annotations

import logging
import sys
from contextvars import ContextVar
from typing import Any

import structlog

# ---------------------------------------------------------------------------
# Context variable that middleware will populate per request.
# ---------------------------------------------------------------------------
REQUEST_ID_CTX_VAR: ContextVar[str | None] = ContextVar("request_id", default=None)


def _inject_request_id(
    logger: Any,  # noqa: ANN401 – structlog passes its own internal type
    method: str,
    event_dict: structlog.types.EventDict,
) -> structlog.types.EventDict:
    """Structlog processor that reads REQUEST_ID_CTX_VAR and adds it to the
    log record when available."""
    request_id = REQUEST_ID_CTX_VAR.get()
    if request_id is not None:
        event_dict["request_id"] = request_id
    return event_dict


def _add_log_level(
    logger: Any,  # noqa: ANN401
    method: str,
    event_dict: structlog.types.EventDict,
) -> structlog.types.EventDict:
    """Ensure 'level' is always present in the event dict (structlog doesn't
    add it automatically when using standard-library integration)."""
    event_dict.setdefault("level", method.upper())
    return event_dict


class _HealthcheckAccessFilter(logging.Filter):
    """Drop repetitive Docker/load-balancer probe access logs (/health, /ready)."""

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        return '"GET /health ' not in msg and '"GET /ready ' not in msg


def configure_logging(
    environment: str = "development",
    log_level: str = "INFO",
    sql_echo: bool = False,
) -> None:
    """Bootstrap structlog and the standard-library logging handler.

    Call this **once** at application startup (``app/main.py``).

    Parameters
    ----------
    environment:
        One of ``"development"``, ``"staging"``, or ``"production"``.
    log_level:
        Minimum log level string, e.g. ``"INFO"``.
    """
    is_production = environment == "production"
    level: int = getattr(logging, log_level.upper(), logging.INFO)

    # ------------------------------------------------------------------
    # Shared processors applied in every context
    # ------------------------------------------------------------------
    shared_processors: list[structlog.types.Processor] = [
        structlog.contextvars.merge_contextvars,
        _inject_request_id,
        structlog.stdlib.add_logger_name,
        _add_log_level,
        structlog.stdlib.PositionalArgumentsFormatter(),
        structlog.processors.TimeStamper(
            fmt="iso" if is_production else "%Y-%m-%d %H:%M:%S",
            utc=True,
        ),
        structlog.processors.StackInfoRenderer(),
    ]

    if is_production:
        # JSON output for log aggregators
        renderer: structlog.types.Processor = structlog.processors.JSONRenderer()
    else:
        # Pretty coloured console output for local dev
        renderer = structlog.dev.ConsoleRenderer(colors=True)

    # ------------------------------------------------------------------
    # Configure structlog itself
    # ------------------------------------------------------------------
    structlog.configure(
        processors=[
            *shared_processors,
            structlog.processors.format_exc_info,
            renderer,
        ],
        wrapper_class=structlog.make_filtering_bound_logger(level),
        context_class=dict,
        logger_factory=structlog.PrintLoggerFactory(file=sys.stdout),
        cache_logger_on_first_use=True,
    )

    # ------------------------------------------------------------------
    # Route standard-library logging through structlog so that third-party
    # libraries (uvicorn, sqlalchemy, httpx, …) also emit structured records.
    # ------------------------------------------------------------------
    logging.basicConfig(
        format="%(message)s",
        stream=sys.stdout,
        level=level,
        force=True,
    )

    # Keep third-party HTTP/DB/watcher internals quiet so sync logs stay readable.
    logging.getLogger("sqlalchemy.engine").setLevel(
        logging.INFO if sql_echo else logging.WARNING
    )
    for noisy_logger in (
        "sqlalchemy.pool",
        "sqlalchemy.orm",
        "sqlalchemy.dialects",
        "httpx",
        "httpcore",
        "urllib3",
        "watchfiles",
        "asyncio",
    ):
        logging.getLogger(noisy_logger).setLevel(logging.WARNING)

    uvicorn_access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, _HealthcheckAccessFilter) for f in uvicorn_access.filters):
        uvicorn_access.addFilter(_HealthcheckAccessFilter())

    # Structlog interceptor for stdlib records
    structlog.stdlib.recreate_defaults(log_level=level)


def get_logger(name: str) -> structlog.stdlib.BoundLogger:
    """Return a named structlog logger.

    Parameters
    ----------
    name:
        Typically ``__name__`` of the calling module.

    Returns
    -------
    structlog.stdlib.BoundLogger
        A logger that supports keyword-argument structured context.
    """
    return structlog.get_logger(name)
