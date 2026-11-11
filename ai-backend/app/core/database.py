"""
Database configuration and connection management.

PostgreSQL is the sole persistence layer. This module exposes the SQLAlchemy
async engine, the async session factory, and the FastAPI dependency used by
all repositories/services:

    get_db()
        -> PostgreSQL AsyncSession (SQLAlchemy / asyncpg)
"""

import logging
from typing import AsyncGenerator, Optional

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from .config import get_settings

logger = logging.getLogger(__name__)

# Global PostgreSQL async engine and async session factory
_async_engine: Optional[AsyncEngine] = None
_async_session_factory = None


def get_async_engine() -> AsyncEngine:
    """
    Get the shared SQLAlchemy AsyncEngine for PostgreSQL.

    The engine is created once from the configured DATABASE_URL
    (postgresql+asyncpg) and reused via SQLAlchemy connection pooling.

    Returns:
        AsyncEngine: SQLAlchemy asynchronous engine

    Raises:
        RuntimeError: If database_url is not configured
    """
    global _async_engine, _async_session_factory

    if _async_engine is None or _async_session_factory is None:
        settings = get_settings()

        if not settings.database_url:
            raise RuntimeError(
                "❌ DATABASE_URL is not configured for PostgreSQL"
            )

        _async_engine = create_async_engine(
            settings.database_url,
            echo=False,
            pool_pre_ping=True,
        )

        _async_session_factory = async_sessionmaker(
            bind=_async_engine,
            class_=AsyncSession,
            expire_on_commit=False,
        )

    return _async_engine


def get_async_session_factory() -> async_sessionmaker:
    """
    Get the reusable SQLAlchemy async session factory for PostgreSQL.

    Returns:
        async_sessionmaker: Async session factory bound to the PostgreSQL engine
    """
    global _async_session_factory

    if _async_session_factory is None:
        _async_session_factory = async_sessionmaker(
            bind=get_async_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )

    return _async_session_factory


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    Get PostgreSQL database session using dependency injection pattern.

    Provides an AsyncSession to future FastAPI routes/services.

    Yields:
        AsyncSession: SQLAlchemy async session

    Note:
        Transaction/commit policy belongs to the repository/service layer
        and will be designed in a later phase.
    """
    async_session = get_async_session_factory()()
    try:
        yield async_session
    finally:
        await async_session.close()


async def check_postgresql_connectivity(timeout_seconds: float = 5.0) -> tuple[bool, str | None]:
    """
    Verify PostgreSQL connectivity with a lightweight real query.

    Uses the existing SQLAlchemy async engine (no separate stack). Returns
    (ok, error_detail). error_detail is a non-sensitive summary (no credentials).
    """
    import asyncio
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine
    from .config import get_settings

    try:
        settings = get_settings()
        if not settings.database_url:
            return False, "unavailable"
        # Use a dedicated short-lived engine for the probe to avoid
        # cross-event-loop pooled-connection issues (e.g. asyncio.run in tests).
        engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    except Exception as e:
        logger.error("❌ PostgreSQL connectivity check: engine/config unavailable (%s)", type(e).__name__)
        return False, "unavailable"

    try:
        async with asyncio.timeout(timeout_seconds):
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
        return True, None
    except Exception as e:
        logger.error("❌ PostgreSQL connectivity check failed (%s)", type(e).__name__)
        return False, "unreachable"
    finally:
        try:
            await engine.dispose()
        except Exception:
            pass


async def close_postgresql_connection() -> None:
    """
    Dispose the SQLAlchemy async engine (PostgreSQL cleanup).

    Called during application shutdown.
    """
    global _async_engine, _async_session_factory

    if _async_engine is not None:
        await _async_engine.dispose()
        _async_engine = None
        _async_session_factory = None
        logger.info("🔌 PostgreSQL connection closed")

