"""
Main FastAPI application for WorkSpace AI Backend.

This module sets up the FastAPI application with middleware,
routes, and startup/shutdown events. It follows clean architecture
principles with proper separation of concerns.
"""

import os
import sys

# ── Unicode fix (Windows) ────────────────────────────────────────────────────
# Ensure UTF-8 encoding is used at every level BEFORE any imports that might
# trigger encoding issues (e.g., YVF model.py contains Hindi Unicode text).
os.environ["PYTHONUTF8"] = "1"
os.environ["PYTHONIOENCODING"] = "utf-8:replace"
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
# ─────────────────────────────────────────────────────────────────────────────

import logging
import re
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, Response, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# Add ai-backend directory to path for imports
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.core.config import get_settings
from app.core.database import (
    check_postgresql_connectivity,
    close_postgresql_connection,
)
from app.core.errors import setup_error_handlers
from app.core.rate_limiting import RateLimitMiddleware
from app.core.logging import RequestLoggingMiddleware
from app.api.routes import (
    health,
    analyze_screen,
    analyze_focus,
    analyze_tab,
    analyze_posture,
    analyze_youtube,
    intelligent_assistant,
    session,
    metrics,
    debug_layer2,
    study_plan,
    profile,
    session_focus,
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Application lifespan manager.
    
    Handles startup and shutdown events for the FastAPI application.
    """
    # Startup
    logger.info("🚀 Starting WorkSpace AI Backend...")

    # PostgreSQL connectivity probe (system of record). Uses existing async
    # engine + SELECT 1. Decision: do NOT fail-fast startup on PG probe
    # failure. Rationale: hard-failing here would take down the whole
    # process even when the DB is only temporarily unreachable.
    # Instead, log clearly and rely on /health/detailed (real query) to report
    # PostgreSQL readiness as 503 until connectivity is restored.
    pg_ok, _ = await check_postgresql_connectivity()
    if pg_ok:
        logger.info("✅ PostgreSQL connectivity verified (startup probe)")
    else:
        logger.error(
            "❌ PostgreSQL startup probe failed; application will start but "
            "PostgreSQL-dependent operations and /health/detailed readiness "
            "will report unhealthy until connectivity is restored."
        )

    try:
        settings = get_settings()
        logger.info(f"🔧 Configuration loaded - Debug: {settings.debug}")
        logger.info(f"🌐 CORS origins: {settings.allowed_origins}")
    except Exception as e:
        logger.error(f"❌ Startup configuration logging failed: {e}")
        raise
    
    yield
    
    # Shutdown
    logger.info("🛑 Shutting down WorkSpace AI Backend...")
    try:
        # Dispose SQLAlchemy async engine (PostgreSQL)
        await close_postgresql_connection()
        logger.info("✅ PostgreSQL shutdown completed")
    except Exception as e:
        logger.error(f"❌ PostgreSQL shutdown error: {e}")
    logger.info("✅ Shutdown completed")


# Create FastAPI application
app = FastAPI(
    title="WorkSpace AI Backend",
    description="Production-grade AI backend for cognitive performance system",
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/docs" if get_settings().debug else None,
    redoc_url="/redoc" if get_settings().debug else None
)


def setup_middleware():
    """Configure application middleware."""
    settings = get_settings()
    
    # Request logging middleware (add first to capture all requests)
    if settings.enable_request_logging:
        app.add_middleware(RequestLoggingMiddleware)
        logger.info("📝 Request logging middleware enabled")
    
    # Rate limiting middleware
    if settings.enable_rate_limiting:
        app.add_middleware(RateLimitMiddleware)
        logger.info("🚫 Rate limiting middleware enabled")
    
    # CORS middleware (explicit origins only; no wildcard/regex broad matching)
    if settings.enable_cors:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.allowed_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH", "HEAD"],
            allow_headers=["Content-Type", "Authorization", "X-Requested-With", "Accept", "Origin"],
            expose_headers=["Content-Type"],
            max_age=3600,
        )

        logger.info(f"🌐 CORS configured with {len(settings.allowed_origins)} explicit origins")
    
    # Error handlers
    setup_error_handlers(app)
    logger.info("🛡️ Error handlers configured")


def setup_routes():
    """Configure API routes."""
    
    # Health check routes
    app.include_router(health.router)
    
    # Analysis routes
    app.include_router(analyze_screen.router)
    app.include_router(analyze_focus.router)
    app.include_router(analyze_tab.router)
    app.include_router(analyze_posture.router)
    app.include_router(analyze_youtube.router)
    
    # AI Assistant routes
    app.include_router(intelligent_assistant.router)
    
    # Session management routes
    app.include_router(session.router)

    # Focus Monitoring (camera consent + per-session focus metrics)
    app.include_router(session_focus.router)

    # Study plan / timetable routes (Phase F)
    app.include_router(study_plan.router)

    # Profile/onboarding routes (Phase 5)
    app.include_router(profile.router)

    # Layer 2 diagnostic event logging (terminal visibility only — no decisions)
    # Disabled by default outside debug/development-style configuration.
    settings = get_settings()
    if settings.debug or settings.enable_debug_layer2_endpoint:
        app.include_router(debug_layer2.router)
        logger.info("🪲 Debug Layer 2 endpoint enabled")
    else:
        logger.info("🪲 Debug Layer 2 endpoint disabled")
    
    # Metrics routes (only if enabled)
    if get_settings().enable_metrics:
        app.include_router(metrics.router)
        logger.info("📊 Metrics routes enabled")
    
    logger.info("🛣️ API routes configured")


# Initialize application components
setup_middleware()
setup_routes()


# Root endpoint
@app.get("/")
async def root():
    """Root endpoint with basic information."""
    settings = get_settings()
    return {
        "name": settings.app_name,
        "version": settings.app_version,
        "status": "running",
        "docs": "/docs" if settings.debug else "disabled"
    }


if __name__ == "__main__":
    import uvicorn
    
    settings = get_settings()
    
    logger.info(f"🚀 Starting WorkSpace AI Backend on port {settings.python_port}")
    logger.info("🔌 AI detection endpoints enabled")
    logger.info("📊 Session management enabled")
    
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=settings.python_port,
        reload=settings.debug,
        log_level=settings.log_level.lower()
    )
