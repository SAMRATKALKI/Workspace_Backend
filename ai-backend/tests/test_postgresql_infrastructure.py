"""
Phase B — PostgreSQL infrastructure hardening tests.

Covers:
- Startup connectivity probe (check_postgresql_connectivity) success/failure
- /health/detailed reflects real PostgreSQL query results
- get_db session lifecycle closes sessions
- Basic liveness + route registration unaffected
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

from app.api.routes import health as health_routes
from app.core import database


def run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------------------------
# 1-2. PostgreSQL startup/connectivity probe
# ---------------------------------------------------------------------------


def _pg_available() -> bool:
    try:
        from app.core.config import get_settings

        url = get_settings().database_url
        if not url or "mock" in str(url).lower():
            return False

        async def ping():
            ok, _ = await database.check_postgresql_connectivity(timeout_seconds=5.0)
            return ok

        return asyncio.run(ping())
    except Exception:
        return False


pg_ok = _pg_available()
requires_pg = pytest.mark.skipif(not pg_ok, reason="PostgreSQL DATABASE_URL not available")


@requires_pg
def test_startup_probe_succeeds_when_database_available():
    ok, err = asyncio.run(database.check_postgresql_connectivity())
    assert ok is True, f"probe failed: {err}"
    assert err is None


def test_startup_probe_handles_connection_failure():
    # Probe imports create_async_engine/get_settings inside the function.
    class FakeCM:
        async def __aenter__(self):
            raise RuntimeError("connection refused")

        async def __aexit__(self, *a):
            return False

    class FakeEngine:
        def connect(self):
            return FakeCM()

        async def dispose(self):
            return None

    with patch("sqlalchemy.ext.asyncio.create_async_engine", return_value=FakeEngine()), patch(
        "app.core.config.get_settings",
        return_value=type("S", (), {"database_url": "postgresql+asyncpg://x/y"})(),
    ):
        ok, err = run(database.check_postgresql_connectivity(timeout_seconds=1.0))
    assert ok is False
    assert err == "unreachable"


def test_startup_probe_handles_engine_unavailable():
    with patch(
        "app.core.config.get_settings",
        return_value=type("S", (), {"database_url": None})(),
    ):
        ok, err = run(database.check_postgresql_connectivity())
    assert ok is False
    assert err == "unavailable"


# ---------------------------------------------------------------------------
# 3-4. PostgreSQL health reporting (real query result)
# ---------------------------------------------------------------------------


@requires_pg
def test_detailed_health_reports_healthy_after_successful_query():
    resp = run(health_routes.detailed_health_check())
    assert resp.status == "ok"
    assert resp.python is True


def test_detailed_health_reports_unhealthy_when_pg_query_fails():
    fake_engine = MagicMock()
    fake_cm = AsyncMock()
    fake_cm.__aenter__.side_effect = RuntimeError("timeout")
    fake_engine.connect.return_value = fake_cm
    with patch.object(health_routes, "get_async_engine", return_value=fake_engine):
        with pytest.raises(HTTPException) as ei:
            run(health_routes.detailed_health_check())
    assert ei.value.status_code == 503
    assert ei.value.detail["postgres"] == "disconnected"
    assert ei.value.detail["status"] == "degraded"


def test_basic_health_liveness_unaffected():
    resp = run(health_routes.health_check())
    assert resp.status == "ok"
    assert resp.python is True


# ---------------------------------------------------------------------------
# 5. Database session lifecycle (get_db closes)
# ---------------------------------------------------------------------------


def test_get_db_closes_session_on_normal_exit():
    fake_session = AsyncMock()
    fake_factory = MagicMock(return_value=fake_session)
    with patch.object(database, "get_async_session_factory", return_value=fake_factory):
        async def consume():
            agen = database.get_db()
            s = await agen.__anext__()
            assert s is fake_session
            with pytest.raises(StopAsyncIteration):
                await agen.__anext__()

        run(consume())
    fake_session.close.assert_awaited_once()


def test_get_db_closes_session_on_exception():
    fake_session = AsyncMock()
    fake_factory = MagicMock(return_value=fake_session)
    with patch.object(database, "get_async_session_factory", return_value=fake_factory):
        async def consume():
            agen = database.get_db()
            await agen.__anext__()
            try:
                raise RuntimeError("boom")
            finally:
                await agen.aclose()

        with pytest.raises(RuntimeError):
            run(consume())
    fake_session.close.assert_awaited_once()


# ---------------------------------------------------------------------------
# 6. Existing backend routes remain unaffected (sanity)
# ---------------------------------------------------------------------------


def test_existing_routes_still_registered():
    # Verify route modules still expose expected endpoints (unaffected by Phase B).
    # Note: router paths are relative to the router prefix (e.g. health prefix="/health").
    from app.api.routes import analyze_tab, health, session

    def paths(router):
        return {getattr(r, "path", "") for r in router.routes}

    hp = paths(health.router)
    assert "/health" in hp or "" in hp  # base liveness
    assert "/detailed" in hp or "/health/detailed" in hp
    sp = paths(session.router)
    assert "/start" in sp or "/session/start" in sp
    assert "/{session_id}" in sp or "/session/{session_id}" in sp
    assert "/{session_id}/end" in sp or "/session/{session_id}/end" in sp
    assert "/user/{user_id}" in sp or "/session/user/{user_id}" in sp
    ap = paths(analyze_tab.router)
    assert "/tab" in ap or "/analyze/tab" in ap
