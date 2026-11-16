"""
Package 3 — CORS and debug/diagnostic endpoint runtime verification.

Builds isolated FastAPI app instances with controlled settings (module reload)
to verify middleware/routing behavior without mutating the developer's .env.
No CORS middleware or route behavior under test is mocked.
No database mutation is performed.
"""

from __future__ import annotations

import asyncio
import importlib
import os
import sys
from contextlib import contextmanager
from pathlib import Path

import httpx

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))


def run(coro):
    return asyncio.run(coro)


def _restore_default_app():
    """Restore default app modules after isolated reloads."""
    for k in [
        "DEBUG",
        "ENABLE_DEBUG_LAYER2_ENDPOINT",
        "ENABLE_METRICS",
        "ENABLE_CORS",
        "ALLOWED_ORIGINS",
        "FRONTEND_URL",
        "FRONTEND_VERCEL_URL",
        "PRODUCTION_FRONTEND_URL",
        "CHROME_EXTENSION_ORIGINS",
    ]:
        os.environ.pop(k, None)
    try:
        from app.core.config import get_settings

        get_settings.cache_clear()
    except Exception:
        pass
    try:
        import app.core.config as config_mod
        import app.core.database as db_mod
        import app.main as main_mod

        db_mod._async_engine = None
        db_mod._async_session_factory = None
        importlib.reload(config_mod)
        importlib.reload(main_mod)
    except Exception:
        pass


@contextmanager
def isolated_app(env_overrides: dict):
    """Yield (app, settings) for a fresh app built with controlled env settings."""
    old_env = {k: os.environ.get(k) for k in env_overrides}
    try:
        os.environ.update({k: str(v) for k, v in env_overrides.items()})
        import app.core.config as config_mod
        import app.core.database as db_mod

        importlib.reload(config_mod)
        try:
            config_mod.get_settings.cache_clear()
        except Exception:
            pass
        db_mod._async_engine = None
        db_mod._async_session_factory = None

        # Reload route/main modules so conditional registration reflects new settings.
        for mod_name in [
            "app.api.routes.debug_layer2",
            "app.api.routes.metrics",
            "app.api.routes.health",
            "app.main",
        ]:
            try:
                if mod_name in sys.modules:
                    importlib.reload(sys.modules[mod_name])
            except Exception:
                pass
        import app.main as main_mod

        importlib.reload(main_mod)
        settings = config_mod.get_settings()
        yield main_mod.app, settings
    finally:
        for k, v in old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        _restore_default_app()


async def _client_for(app):
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://testserver")


# -------------------- CORS runtime verification --------------------


def test_cors_allowed_origin_and_credentials_and_auth_header_preflight():
    env = {
        "DEBUG": "false",
        "ENABLE_CORS": "true",
        "ENABLE_METRICS": "false",
        "FRONTEND_URL": "https://app.example.test",
        # pydantic-settings may parse complex list env vars as JSON in this environment
        "ALLOWED_ORIGINS": '["http://localhost:3000","http://localhost:8000"]',
    }
    with isolated_app(env) as (app, settings):
        assert "https://app.example.test" in settings.allowed_origins
        assert "*" not in settings.allowed_origins

        async def go():
            async with await _client_for(app) as client:
                preflight = await client.options(
                    "/session/start",
                    headers={
                        "Origin": "https://app.example.test",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization,content-type",
                    },
                )
                actual = await client.get("/", headers={"Origin": "https://app.example.test"})
                return preflight, actual

        preflight, actual = run(go())
        assert preflight.status_code in (200, 204)
        assert preflight.headers.get("access-control-allow-origin") == "https://app.example.test"
        assert "POST" in preflight.headers.get("access-control-allow-methods", "").upper()
        allow_headers = preflight.headers.get("access-control-allow-headers", "").lower()
        assert "authorization" in allow_headers
        assert preflight.headers.get("access-control-allow-credentials", "").lower() == "true"

        assert actual.status_code == 200
        assert actual.headers.get("access-control-allow-origin") == "https://app.example.test"
        assert actual.headers.get("access-control-allow-credentials", "").lower() == "true"


def test_cors_denied_origin_preflight_and_actual_request():
    env = {
        "DEBUG": "false",
        "ENABLE_METRICS": "false",
        "FRONTEND_URL": "https://app.example.test",
        "ALLOWED_ORIGINS": '["http://localhost:3000"]',
    }
    with isolated_app(env) as (app, settings):
        assert "https://evil.example.test" not in settings.allowed_origins

        async def go():
            async with await _client_for(app) as client:
                preflight = await client.options(
                    "/session/start",
                    headers={
                        "Origin": "https://evil.example.test",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization,content-type",
                    },
                )
                actual = await client.get("/", headers={"Origin": "https://evil.example.test"})
                return preflight, actual

        preflight, actual = run(go())
        assert preflight.status_code in (400, 403)
        assert preflight.headers.get("access-control-allow-origin") != "https://evil.example.test"

        assert actual.status_code == 200
        assert actual.headers.get("access-control-allow-origin") != "https://evil.example.test"


def test_cors_missing_origin_requests_not_rejected_as_cors_error():
    env = {
        "DEBUG": "false",
        "FRONTEND_URL": "https://app.example.test",
    }
    with isolated_app(env) as (app, _settings):
        async def go():
            async with await _client_for(app) as client:
                root = await client.get("/")
                health = await client.get("/health")
                return root, health

        root, health = run(go())
        assert root.status_code == 200
        assert health.status_code == 200
        assert root.headers.get("access-control-allow-origin") in (None, "")


def test_cors_wildcard_origin_is_not_accepted_with_credentials_policy():
    env = {
        "DEBUG": "false",
        "ENABLE_METRICS": "false",
        "ALLOWED_ORIGINS": '["*","https://app.example.test"]',
        "CHROME_EXTENSION_ORIGINS": '["*","chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]',
    }
    with isolated_app(env) as (app, settings):
        assert "*" not in settings.allowed_origins
        assert "https://app.example.test" in settings.allowed_origins
        assert "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" in settings.allowed_origins

        async def go():
            async with await _client_for(app) as client:
                return await client.options(
                    "/session/start",
                    headers={
                        "Origin": "https://random-unconfigured.example",
                        "Access-Control-Request-Method": "POST",
                    },
                )

        resp = run(go())
        assert resp.headers.get("access-control-allow-origin") != "*"
        assert resp.headers.get("access-control-allow-origin") != "https://random-unconfigured.example"


def test_cors_development_vs_production_like_configuration():
    dev_env = {
        "DEBUG": "true",
        "ENABLE_METRICS": "false",
        "FRONTEND_URL": "http://localhost:3000",
        "ALLOWED_ORIGINS": '["http://localhost:3000","http://localhost:8000"]',
    }
    prod_env = {
        "DEBUG": "false",
        "ENABLE_DEBUG_LAYER2_ENDPOINT": "false",
        "ENABLE_METRICS": "false",
        "FRONTEND_URL": "https://prod.example.test",
        "ALLOWED_ORIGINS": '["https://prod.example.test"]',
    }

    with isolated_app(dev_env) as (app, settings):
        assert settings.debug is True

        async def go():
            async with await _client_for(app) as client:
                return await client.options(
                    "/session/start",
                    headers={
                        "Origin": "http://localhost:3000",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization",
                    },
                )

        resp = run(go())
        assert resp.status_code in (200, 204)
        assert resp.headers.get("access-control-allow-origin") == "http://localhost:3000"

    with isolated_app(prod_env) as (app, settings):
        assert settings.debug is False

        async def go():
            async with await _client_for(app) as client:
                allowed = await client.options(
                    "/session/start",
                    headers={
                        "Origin": "https://prod.example.test",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization",
                    },
                )
                denied = await client.options(
                    "/session/start",
                    headers={
                        "Origin": "http://localhost:3000",
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization",
                    },
                )
                return allowed, denied

        allowed, denied = run(go())
        assert allowed.headers.get("access-control-allow-origin") == "https://prod.example.test"
        assert denied.headers.get("access-control-allow-origin") != "http://localhost:3000"
        assert denied.status_code in (400, 403)


# -------------------- Debug/diagnostic endpoint verification --------------------


def _route_paths(app):
    return [getattr(r, "path", "") for r in app.routes]


def test_debug_endpoint_registered_in_development_debug_mode():
    env = {"DEBUG": "true", "ENABLE_DEBUG_LAYER2_ENDPOINT": "false", "ENABLE_METRICS": "false"}
    with isolated_app(env) as (app, settings):
        assert settings.debug is True

        async def go():
            async with await _client_for(app) as client:
                docs = await client.get("/docs")
                ok = await client.post(
                    "/debug/layer2/event", json={"event": "EDUCATION_STORED", "video_id": "abc123"}
                )
                bad = await client.post("/debug/layer2/event", json={"event": "NOT_A_REAL_EVENT"})
                return docs, ok, bad

        docs, ok, bad = run(go())
        assert docs.status_code == 200
        assert ok.status_code == 200
        assert ok.json() == {"success": True}  # no sensitive data, logging-only behavior contract
        assert bad.status_code == 422


def test_debug_endpoint_not_registered_in_production_like_mode():
    env = {"DEBUG": "false", "ENABLE_DEBUG_LAYER2_ENDPOINT": "false", "ENABLE_METRICS": "false"}
    with isolated_app(env) as (app, settings):
        assert settings.debug is False
        paths = _route_paths(app)
        assert "/debug/layer2/event" not in paths
        assert "/docs" not in paths
        assert "/redoc" not in paths

        async def go():
            async with await _client_for(app) as client:
                return await client.post("/debug/layer2/event", json={"event": "EDUCATION_STORED"})

        resp = run(go())
        assert resp.status_code == 404


def test_debug_endpoint_can_be_explicitly_enabled_without_debug_mode():
    env = {"DEBUG": "false", "ENABLE_DEBUG_LAYER2_ENDPOINT": "true", "ENABLE_METRICS": "false"}
    with isolated_app(env) as (app, settings):
        assert settings.debug is False
        assert settings.enable_debug_layer2_endpoint is True

        async def go():
            async with await _client_for(app) as client:
                docs = await client.get("/docs")
                resp = await client.post(
                    "/debug/layer2/event", json={"event": "ENFORCEMENT", "action": "REDIRECT"}
                )
                return docs, resp

        docs, resp = run(go())
        assert docs.status_code == 404  # docs remain disabled when debug=false
        assert resp.status_code == 200
        assert resp.json() == {"success": True}


def test_health_and_root_endpoints_remain_available_in_production_like_mode():
    env = {"DEBUG": "false", "ENABLE_DEBUG_LAYER2_ENDPOINT": "false", "ENABLE_METRICS": "false"}
    with isolated_app(env) as (app, _settings):
        async def go():
            async with await _client_for(app) as client:
                root = await client.get("/")
                health = await client.get("/health")
                return root, health

        root, health = run(go())
        assert root.status_code == 200
        assert root.json().get("status") == "running"
        assert root.json().get("docs") == "disabled"
        assert health.status_code == 200
        assert health.json().get("status") == "ok"
        body = health.json()
        assert "postgresql" not in str(body).lower()
        assert "clerk" not in str(body).lower()
