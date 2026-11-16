"""
Targeted Stage 1 readiness integration tests (HTTP/app-level).

Focus: verifiable security/contract behaviors added or required for Stage 1 gate.
Uses ASGI transport with dependency overrides/mocks to avoid requiring a live DB
for deterministic checks where possible.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.core.config import get_settings
from app.main import app


def run(coro):
    return asyncio.run(coro)


def _session_data(session_id: str, user_id: str):
    from app.models.responses import SessionData

    return SessionData(
        id=session_id,
        user_id=user_id,
        subject="focus",
        goal_minutes=30,
        status="active",
        start_time=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        end_time=None,
        average_focus=0.0,
        scores=[],
        timeline=[],
        sites=[],
    )


async def _client():
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://testserver")


def test_cors_preflight_allows_explicit_origin():
    get_settings.cache_clear()
    try:
        async def go():
            async with await _client() as client:
                resp = await client.options(
                    "/session/start",
                    headers={
                        "Origin": "http://localhost:3000",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization,content-type",
                    },
                )
            return resp

        resp = run(go())
        assert resp.status_code in (200, 204)
        assert resp.headers.get("access-control-allow-origin") == "http://localhost:3000"
        allow_methods = resp.headers.get("access-control-allow-methods", "")
        assert "POST" in allow_methods
    finally:
        get_settings.cache_clear()


def test_cors_preflight_rejects_unapproved_origin():
    get_settings.cache_clear()
    try:
        async def go():
            async with await _client() as client:
                resp = await client.options(
                    "/session/start",
                    headers={
                        "Origin": "https://evil-preview.vercel.app",
                        "Access-Control-Request-Method": "POST",
                    },
                )
            return resp

        resp = run(go())
        # Starlette/CORSMiddleware returns 400 for disallowed preflight origin.
        assert resp.headers.get("access-control-allow-origin") != "https://evil-preview.vercel.app"
        assert resp.status_code in (400, 403)
    finally:
        get_settings.cache_clear()


def test_debug_layer2_registration_matches_runtime_flags():
    """Debug endpoint registration is conditional on debug/explicit flag (app built at import)."""
    settings = get_settings()
    async def go():
        async with await _client() as client:
            return await client.post("/debug/layer2/event", json={"event": "EDUCATION_STORED"})

    resp = run(go())
    if settings.debug or getattr(settings, "enable_debug_layer2_endpoint", False):
        assert resp.status_code == 200
        assert resp.json().get("success") is True
    else:
        assert resp.status_code == 404


def test_metrics_protected_endpoint_fails_safe_when_clerk_unconfigured():
    # metrics router is only registered when enable_metrics=true; skip if not present.
    async def go():
        async with await _client() as client:
            r = await client.get("/metrics")
            if r.status_code == 404:
                pytest.skip("metrics router not enabled in current app configuration")
            return r

    resp = run(go())
    assert resp.status_code == 503
    assert resp.json().get("detail") == "Authentication is not configured"


def test_session_focus_current_returns_401_when_clerk_configured_and_anonymous():
    from app.api.routes import session as session_routes

    async def fake_resolve(_authorization=None):
        return (None, True)

    app.dependency_overrides[session_routes.resolve_session_caller] = fake_resolve
    try:
        async def go():
            async with await _client() as client:
                return await client.get("/session/focus/current")

        resp = run(go())
        assert resp.status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_session_focus_current_scopes_to_authenticated_user():
    from app.api.routes import session as session_routes
    from app.services.session_service import SessionService

    async def fake_resolve(_authorization=None):
        return ({"sub": "user_a"}, True)

    async def fake_db():
        yield object()

    app.dependency_overrides[session_routes.resolve_session_caller] = fake_resolve
    app.dependency_overrides[session_routes.get_db] = fake_db
    captured = {}

    async def fake_get_active(user_id, *, session):
        captured["user_id"] = user_id
        return [_session_data("session_" + "a" * 32, user_id)]

    try:
        with patch.object(SessionService, "get_active_sessions_for_user", side_effect=fake_get_active):
            async def go():
                async with await _client() as client:
                    return await client.get("/session/focus/current")

            resp = run(go())
        assert resp.status_code == 200
        assert captured["user_id"] == "user_a"
        body = resp.json()
        assert body["session_active"] is True
    finally:
        app.dependency_overrides.clear()


def test_session_focus_current_local_no_clerk_scopes_to_guest():
    from app.api.routes import session as session_routes
    from app.services.session_service import SessionService

    async def fake_resolve(_authorization=None):
        return (None, False)

    async def fake_db():
        yield object()

    app.dependency_overrides[session_routes.resolve_session_caller] = fake_resolve
    app.dependency_overrides[session_routes.get_db] = fake_db
    captured = {}

    async def fake_get_active(user_id, *, session):
        captured["user_id"] = user_id
        return []

    try:
        with patch.object(SessionService, "get_active_sessions_for_user", side_effect=fake_get_active):
            async def go():
                async with await _client() as client:
                    return await client.get("/session/focus/current")

            resp = run(go())
        assert resp.status_code == 200
        assert captured["user_id"] == "guest"
        assert resp.json()["session_active"] is False
    finally:
        app.dependency_overrides.clear()


def test_health_endpoints_contract_smoke():
    async def go():
        async with await _client() as client:
            r1 = await client.get("/health")
            r2 = await client.get("/")
            return r1, r2

    r1, r2 = run(go())
    assert r1.status_code == 200
    assert r1.json().get("status") == "ok"
    assert r2.status_code == 200
    assert "name" in r2.json() and "version" in r2.json()
