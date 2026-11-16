"""
Package 4 — API routing, validation, response contract, and error behavior checks.

Uses real FastAPI app/ASGI transport, actual routing/middleware/validation,
and real PostgreSQL (workspace_test) for DB-backed cases with exact DB-name
fail-closed guard. External Clerk/JWKS is controlled at boundary where needed.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, Optional

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwt
from jose.utils import base64url_encode
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

# Explicit test DB selection
_TEST_DB_URL_OVERRIDE = os.getenv("WORKSPACE_TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
if _TEST_DB_URL_OVERRIDE:
    os.environ["DATABASE_URL"] = _TEST_DB_URL_OVERRIDE

from app.core import database as db_core  # noqa: E402
from app.core.config import get_settings  # noqa: E402

try:
    get_settings.cache_clear()
except Exception:
    pass
db_core._async_engine = None
db_core._async_session_factory = None

import app.core.auth as auth_core  # noqa: E402
import app.api.routes.session as session_routes  # noqa: E402
from app.main import app  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402
from app.models.db.user import User  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
ISSUER = "https://clerk.test/issuer"
AUDIENCE = "workspace-test-audience"
JWKS_URL = "https://clerk.test/.well-known/jwks.json"


def run(coro):
    return asyncio.run(coro)


# --- JWT/JWKS helpers (deterministic external boundary) ---
_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIV_PEM = _RSA_KEY.private_bytes(
    encoding=serialization.Encoding.PEM,
    format=serialization.PrivateFormat.PKCS8,
    encryption_algorithm=serialization.NoEncryption(),
)


def _jwks_for_key(key, kid: str) -> Dict[str, Any]:
    pub = key.public_key().public_numbers()
    n = base64url_encode(pub.n.to_bytes((pub.n.bit_length() + 7) // 8, "big")).decode()
    e = base64url_encode(pub.e.to_bytes((pub.e.bit_length() + 7) // 8, "big")).decode()
    return {"keys": [{"kty": "RSA", "use": "sig", "kid": kid, "alg": "RS256", "n": n, "e": e}]}


JWKS_KID1 = _jwks_for_key(_RSA_KEY, "kid-1")


def _make_token(sub: str = "pkg4_user", exp_delta_seconds: int = 300) -> str:
    now = int(time.time())
    claims = {
        "sub": sub,
        "iss": ISSUER,
        "aud": AUDIENCE,
        "iat": now,
        "nbf": now - 30,
        "exp": now + exp_delta_seconds,
    }
    return jwt.encode(
        claims,
        _PRIV_PEM,
        algorithm="RS256",
        headers={"kid": "kid-1", "alg": "RS256", "typ": "JWT"},
    )


def _pg_available() -> bool:
    settings = get_settings()
    if not settings.database_url:
        return False
    try:
        async def ping():
            eng = create_async_engine(settings.database_url, pool_pre_ping=True)
            try:
                async with asyncio.timeout(5):
                    async with eng.connect() as conn:
                        await conn.execute(text("SELECT 1"))
                return True
            finally:
                await eng.dispose()

        return run(ping())
    except Exception:
        return False


PG_AVAILABLE = _pg_available()
requires_pg = pytest.mark.skipif(not PG_AVAILABLE, reason="PostgreSQL not available/reachable")


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


async def _db_factory():
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    return engine, factory


async def _assert_expected_test_database(factory):
    async with factory() as db:
        result = await db.execute(text("SELECT current_database()"))
        current_db = result.scalar_one()
    assert current_db == EXPECTED_TEST_DB_NAME, (
        f"Refusing to run: connected database is '{current_db}', expected '{EXPECTED_TEST_DB_NAME}'"
    )


async def _reset_app_db_engine():
    try:
        await db_core.close_postgresql_connection()
    except Exception:
        pass


@asynccontextmanager
async def _auth_env():
    orig_env = {
        "CLERK_JWKS_URL": os.environ.get("CLERK_JWKS_URL"),
        "CLERK_JWT_ISSUER": os.environ.get("CLERK_JWT_ISSUER"),
        "CLERK_JWT_AUDIENCE": os.environ.get("CLERK_JWT_AUDIENCE"),
    }
    orig_verify_route = session_routes.verify_clerk_token
    orig_get_jwks = auth_core.get_jwks
    orig_cache = auth_core._jwks_cache
    orig_cache_exp = auth_core._jwks_cache_expires_at
    os.environ["CLERK_JWKS_URL"] = JWKS_URL
    os.environ["CLERK_JWT_ISSUER"] = ISSUER
    os.environ["CLERK_JWT_AUDIENCE"] = AUDIENCE
    get_settings.cache_clear()

    async def fake_get_jwks(force_refresh: bool = False):
        return JWKS_KID1

    auth_core.get_jwks = fake_get_jwks
    session_routes.verify_clerk_token = auth_core.verify_clerk_token
    auth_core._jwks_cache = None
    auth_core._jwks_cache_expires_at = 0.0
    await _reset_app_db_engine()
    try:
        yield
    finally:
        for k, v in orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        session_routes.verify_clerk_token = orig_verify_route
        auth_core.get_jwks = orig_get_jwks
        auth_core._jwks_cache = orig_cache
        auth_core._jwks_cache_expires_at = orig_cache_exp
        get_settings.cache_clear()
        await _reset_app_db_engine()


# -------------------- Routing / resolution / methods --------------------


def test_routing_unknown_path_and_method_behavior():
    async def go():
        async with _http_client() as client:
            unknown = await client.get("/definitely-not-a-real-route-xyz")
            method_not_allowed = await client.delete("/session/start")
            post_root = await client.post("/")
            return unknown, method_not_allowed, post_root

    unknown, method_not_allowed, post_root = run(go())
    assert unknown.status_code == 404
    assert method_not_allowed.status_code == 405
    assert post_root.status_code == 405


@requires_pg
def test_routing_static_dynamic_resolution_and_prefixes():
    async def scenario():
        # Ensure app DB engine is healthy for DB-backed focus/current resolution in default env.
        await _reset_app_db_engine()
        try:
            async with _http_client() as client:
                focus = await client.get("/session/focus/current")
                health = await client.get("/health")
                detailed = await client.get("/health/detailed")
                root = await client.get("/")
            return focus, health, detailed, root
        finally:
            await _reset_app_db_engine()

    focus, health, detailed, root = run(scenario())
    # focus/current must resolve to intended handler (not captured as /session/{session_id})
    assert focus.status_code in (200, 401, 403, 503)
    if focus.status_code == 401:
        assert "authentication" in str(focus.json()).lower() or "token" in str(focus.json()).lower()
    assert health.status_code == 200
    assert root.status_code == 200
    assert detailed.status_code in (200, 503)


def test_openapi_includes_registered_api_paths():
    spec = app.openapi()
    paths = set(spec.get("paths", {}).keys())
    expected = {
        "/",
        "/health",
        "/health/detailed",
        "/session/start",
        "/session/focus/current",
        "/session/user/{user_id}",
        "/session/{session_id}",
        "/session/{session_id}/end",
        "/analyze/screen",
        "/analyze/focus",
        "/analyze/tab",
        "/analyze/posture",
        "/analyze/youtube",
        "/intelligent-assistant/voice-command",
        "/intelligent-assistant/analyze-context",
        "/intelligent-assistant/motivation",
        "/study-plans/templates",
        "/study-plans/templates/{template_id}",
        "/study-plans/daily",
        "/study-plans/daily/{plan_id}",
        "/debug/layer2/event",
        "/metrics",
        "/metrics/prometheus",
        "/metrics/reset",
        "/metrics/health",
    }
    missing = expected - paths
    assert not missing, f"OpenAPI missing expected paths: {sorted(missing)}"


# -------------------- Validation behavior --------------------


def test_validation_missing_required_and_invalid_types_return_422():
    async def go():
        async with _http_client() as client:
            cases = [
                ("POST", "/session/start", {}),
                ("POST", "/session/start", {"subject": 123}),
                ("POST", "/session/start", {"subject": "ok", "goal_minutes": "ten"}),
                ("POST", "/session/start", {"subject": "ok", "goal_minutes": 0}),
                ("POST", "/session/start", {"subject": "ok", "goal_minutes": 481}),
                ("POST", "/analyze/screen", {}),
                ("POST", "/analyze/tab", {"url": 123}),
                ("POST", "/analyze/youtube", {}),
                ("POST", "/analyze/youtube", {"video_id": "short"}),
                ("POST", "/analyze/youtube", {"video_id": "https://youtube.com/watch?v=abc"}),
                ("POST", "/intelligent-assistant/voice-command", {}),
                ("POST", "/intelligent-assistant/voice-command", {"command": 123}),
                ("POST", "/debug/layer2/event", {"event": "NOT_A_REAL_EVENT"}),
            ]
            results = []
            for method, path, payload in cases:
                r = await client.post(path, json=payload)
                results.append((path, payload, r))
            # missing required query param (protected endpoint): auth dependency may run before query validation
            r = await client.get("/study-plans/daily")
            results.append(("/study-plans/daily?date missing", None, r))
            return results

    results = run(go())
    for path, payload, r in results:
        if path == "/study-plans/daily?date missing":
            assert r.status_code in (401, 422, 503), f"expected 401/422/503 for {path}, got {r.status_code} body={r.text}"
        else:
            assert r.status_code == 422, f"expected 422 for {path} payload={payload}, got {r.status_code} body={r.text}"
        body = r.json()
        assert "detail" in body
        text = str(body).lower()
        assert "traceback" not in text
        assert "postgresql" not in text


def test_study_plan_invalid_uuid_uses_auth_contract_before_business_validation():
    async def go():
        async with _http_client() as client:
            bad_get = await client.get("/study-plans/templates/not-a-uuid")
            bad_patch = await client.patch("/study-plans/templates/not-a-uuid", json={"name": "x"})
            bad_delete = await client.delete("/study-plans/templates/not-a-uuid")
            bad_daily = await client.patch("/study-plans/daily/not-a-uuid", json={})
            return bad_get, bad_patch, bad_delete, bad_daily

    for r in run(go()):
        # Clerk-protected dependency runs first: 401 when configured, 503 when unconfigured
        assert r.status_code in (401, 503), r.text


# -------------------- Auth / ownership / identity spoofing --------------------


@requires_pg
def test_authenticated_identity_cannot_be_overridden_and_ownership_enforced():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        created = []
        try:
            async with _auth_env(), _http_client() as client:
                t_a = _make_token("pkg4_owner_a")
                t_b = _make_token("pkg4_owner_b")
                # start with spoofed user_id in body -> must be ignored
                start = await client.post(
                    "/session/start",
                    json={"subject": "PKG4_A", "goal_minutes": 15, "user_id": "pkg4_owner_b"},
                    headers={"Authorization": f"Bearer {t_a}"},
                )
                assert start.status_code == 200, start.text
                s = start.json()["data"]["session"]
                created.append(s["id"])
                assert s["user_id"] == "pkg4_owner_a"

                # cross-user access denied
                cross_get = await client.get(f"/session/{s['id']}", headers={"Authorization": f"Bearer {t_b}"})
                assert cross_get.status_code in (403, 404)

                cross_end = await client.put(
                    f"/session/{s['id']}/end",
                    json={"session_id": s["id"], "user_id": "pkg4_owner_a", "average_focus": 10.0, "scores": [10.0]},
                    headers={"Authorization": f"Bearer {t_b}"},
                )
                assert cross_end.status_code in (403, 404)

                # owner can end
                end_ok = await client.put(
                    f"/session/{s['id']}/end",
                    json={"session_id": s["id"], "average_focus": 88.0, "scores": [80.0, 96.0]},
                    headers={"Authorization": f"Bearer {t_a}"},
                )
                assert end_ok.status_code == 200
                assert end_ok.json()["data"]["session"]["status"] == "completed"

                # listing path user_id cannot be spoofed/enumerated cross-user
                list_self = await client.get("/session/user/pkg4_owner_a", headers={"Authorization": f"Bearer {t_a}"})
                assert list_self.status_code == 200
                list_other = await client.get("/session/user/pkg4_owner_a", headers={"Authorization": f"Bearer {t_b}"})
                assert list_other.status_code == 403
        finally:
            async with factory() as db:
                if created:
                    await db.execute(delete(SessionRow).where(SessionRow.id.in_(created)))
                await db.execute(delete(SessionRow).where(SessionRow.subject.like("PKG4_%")))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_session_get_missing_and_invalid_token_behavior():
    async def scenario():
        async with _auth_env(), _http_client() as client:
            missing = await client.get("/session/session_missing_pkg4")
            assert missing.status_code == 404
            invalid = await client.get(
                "/session/session_missing_pkg4",
                headers={"Authorization": "Bearer bad.token.value"},
            )
            assert invalid.status_code == 401

    run(scenario())


# -------------------- Response contract checks (focused) --------------------


def test_health_and_root_response_contracts():
    async def go():
        async with _http_client() as client:
            h = await client.get("/health")
            r = await client.get("/")
            return h, r

    h, r = run(go())
    assert h.status_code == 200
    hb = h.json()
    assert hb.get("status") == "ok"
    assert hb.get("python") is True
    assert isinstance(hb.get("time"), str)

    assert r.status_code == 200
    rb = r.json()
    assert "name" in rb and "version" in rb and "status" in rb and "docs" in rb


def test_analyze_youtube_fail_open_contract_shape_on_classifier_error():
    async def go():
        async with _http_client() as client:
            # valid format; classifier may be unavailable -> ERROR fail-open contract
            resp = await client.post("/analyze/youtube", json={"video_id": "dMG_ROukJ0w"})
            return resp

    resp = run(go())
    assert resp.status_code == 200
    body = resp.json()
    assert body.get("video_id") == "dMG_ROukJ0w"
    assert body.get("classification") in ("EDUCATION_WORK", "DISTRACTION", "ERROR")
    assert isinstance(body.get("success"), bool)
    if body.get("classification") == "ERROR":
        assert body.get("success") is False
    text = str(body).lower()
    assert "traceback" not in text
    assert "youtube_service.py" not in text


def test_debug_endpoint_validation_and_safe_response():
    settings = get_settings()

    async def go():
        async with _http_client() as client:
            ok = await client.post("/debug/layer2/event", json={"event": "EDUCATION_STORED", "video_id": "abc123def45"})
            bad = await client.post("/debug/layer2/event", json={"event": "NOPE"})
            return ok, bad

    ok, bad = run(go())
    if settings.debug or getattr(settings, "enable_debug_layer2_endpoint", False):
        assert ok.status_code == 200
        assert ok.json() == {"success": True}
        assert bad.status_code == 422
    else:
        assert ok.status_code == 404
        assert bad.status_code == 404
