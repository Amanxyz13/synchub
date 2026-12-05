"""
app/utils/retry.py
==================
Retry decorators with exponential back-off built on *tenacity*.

Two decorators are provided:
- ``@with_retry``       – for synchronous functions
- ``@with_retry_async`` – for async / coroutine functions

Both log each retry attempt at WARNING level so operators can see when
transient failures are happening.

Usage
-----
    from app.utils.retry import with_retry, with_retry_async

    @with_retry(max_attempts=5, wait_min=2, wait_max=60)
    def call_external_api() -> dict:
        ...

    @with_retry_async(max_attempts=3)
    async def fetch_from_jira(url: str) -> dict:
        ...
"""

from __future__ import annotations

import asyncio
import functools
from collections.abc import Awaitable, Callable
from typing import Any, ParamSpec, TypeVar

from tenacity import (
    AsyncRetrying,
    RetryCallState,
    Retrying,
    retry_if_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from app.utils.logger import get_logger

logger = get_logger(__name__)

# ---------------------------------------------------------------------------
# Generic type variables for decorator signatures
# ---------------------------------------------------------------------------
P = ParamSpec("P")
R = TypeVar("R")


# ---------------------------------------------------------------------------
# Internal log callback
# ---------------------------------------------------------------------------

def _make_before_sleep_log(func_name: str) -> Callable[[RetryCallState], None]:
    """Return a tenacity ``before_sleep`` callback that logs the retry attempt."""

    def _log(retry_state: RetryCallState) -> None:
        exc = retry_state.outcome.exception() if retry_state.outcome else None
        logger.warning(
            "retry_attempt",
            function=func_name,
            attempt=retry_state.attempt_number,
            wait_seconds=round(retry_state.next_action.sleep if retry_state.next_action else 0, 2),
            exception_type=type(exc).__name__ if exc else None,
            exception_message=str(exc) if exc else None,
        )

    return _log


# ---------------------------------------------------------------------------
# Synchronous decorator
# ---------------------------------------------------------------------------

def with_retry(
    max_attempts: int = 3,
    wait_min: float = 1.0,
    wait_max: float = 30.0,
    retry_on: tuple[type[Exception], ...] = (Exception,),
) -> Callable[[Callable[P, R]], Callable[P, R]]:
    """Decorator that retries a **synchronous** function with exponential back-off.

    Parameters
    ----------
    max_attempts:
        Total maximum number of attempts (first call + retries).
    wait_min:
        Minimum wait time in seconds between attempts.
    wait_max:
        Maximum wait time in seconds between attempts.
    retry_on:
        Tuple of exception types that should trigger a retry.
        Defaults to all exceptions.

    Returns
    -------
    Callable
        A wrapped callable with retry logic applied.
    """

    def decorator(func: Callable[P, R]) -> Callable[P, R]:
        @functools.wraps(func)
        def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
            before_sleep = _make_before_sleep_log(func.__qualname__)
            for attempt in Retrying(
                stop=stop_after_attempt(max_attempts),
                wait=wait_exponential(multiplier=1, min=wait_min, max=wait_max),
                retry=retry_if_exception_type(retry_on),
                before_sleep=before_sleep,
                reraise=True,
            ):
                with attempt:
                    return func(*args, **kwargs)
            # Unreachable – tenacity reraises on exhaustion – but satisfies mypy.
            raise RuntimeError("Retry loop exited unexpectedly")  # pragma: no cover

        return wrapper

    return decorator


# ---------------------------------------------------------------------------
# Asynchronous decorator
# ---------------------------------------------------------------------------

def with_retry_async(
    max_attempts: int = 3,
    wait_min: float = 1.0,
    wait_max: float = 30.0,
    retry_on: tuple[type[Exception], ...] = (Exception,),
) -> Callable[[Callable[P, Awaitable[R]]], Callable[P, Awaitable[R]]]:
    """Decorator that retries an **async** coroutine function with exponential back-off.

    Parameters
    ----------
    max_attempts:
        Total maximum number of attempts (first call + retries).
    wait_min:
        Minimum wait time in seconds between attempts.
    wait_max:
        Maximum wait time in seconds between attempts.
    retry_on:
        Tuple of exception types that should trigger a retry.
        Defaults to all exceptions.

    Returns
    -------
    Callable
        A wrapped async callable with retry logic applied.
    """

    def decorator(func: Callable[P, Awaitable[R]]) -> Callable[P, Awaitable[R]]:
        @functools.wraps(func)
        async def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
            before_sleep = _make_before_sleep_log(func.__qualname__)
            async for attempt in AsyncRetrying(
                stop=stop_after_attempt(max_attempts),
                wait=wait_exponential(multiplier=1, min=wait_min, max=wait_max),
                retry=retry_if_exception_type(retry_on),
                before_sleep=before_sleep,
                reraise=True,
            ):
                with attempt:
                    return await func(*args, **kwargs)
            raise RuntimeError("Async retry loop exited unexpectedly")  # pragma: no cover

        return wrapper  # type: ignore[return-value]

    return decorator  # type: ignore[return-value]
