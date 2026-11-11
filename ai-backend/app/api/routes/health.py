"""
Health check endpoint.

This module provides basic health check functionality to verify
that the API service is running and accessible.
"""

import logging
from datetime import datetime

from fastapi import APIRouter, HTTPException
from sqlalchemy import text

from app.core.database import get_async_engine
from app.models.responses import HealthResponse

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/health", tags=["Health"])


@router.get("", response_model=HealthResponse)
async def health_check():
    """
    Basic liveness check. Does not verify downstream databases.
    """
    return HealthResponse(
        status="ok",
        python=True,
        time=datetime.utcnow().isoformat() + "Z",
    )


async def _check_postgres() -> bool:
    """Real PostgreSQL connectivity check via SELECT 1."""
    try:
        engine = get_async_engine()
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        return True
    except Exception as e:
        logger.error("❌ PostgreSQL health check failed (%s)", type(e).__name__)
        return False


@router.get("/detailed", response_model=HealthResponse)
async def detailed_health_check():
    """
    Detailed health/readiness-style check including database connectivity.

    PostgreSQL is the system of record and is checked with a real query.
    Returns 503 when PostgreSQL is unreachable, because the persistence
    path is not ready.
    """
    pg_ok = await _check_postgres()

    if not pg_ok:
        raise HTTPException(
            status_code=503,
            detail={
                "status": "degraded",
                "postgres": "disconnected",
            },
        )

    return HealthResponse(
        status="ok",
        python=True,
        time=datetime.utcnow().isoformat() + "Z",
    )
