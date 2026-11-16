"""
Package 2 — Clerk authentication audit/completion verification.

Exercises actual FastAPI auth dependencies/routes over HTTP (ASGI) with
deterministic JWT/JWKS fixtures and controlled external JWKS boundary.
DB-backed identity mapping checks use real PostgreSQL (workspace_test) with
exact runtime DB-name guard.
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

# Explicit test DB selection (same pattern as Package 1 ownership tests)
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


# --- Key/JWT helpers ---
_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_RSA_KEY_2 = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIV_PEM = _RSA_KEY.private_bytes(
    encoding=serialization.Encoding.PEM,
    format=serialization.PrivateFormat.PKCS8,
    encryption_algorithm=serialization.NoEncryption(),
)
_PRIV_PEM_2 = _RSA_KEY_2.private_bytes(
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
JWKS_KID2 = _jwks_for_key(_RSA_KEY_2, "kid-2")


def _make_token(
    sub: str = "user_pkg2_a",
    kid: str = "kid-1",
    key_pem=_PRIV_PEM,
    issuer: Optional[str] = ISSUER,
    audience: Optional[str] = AUDIENCE,
    exp_delta_seconds: int = 300,
    nbf_delta_seconds: int = -30,
    include_sub: bool = True,
    extra_claims: Optional[Dict[str, Any]] = None,
) -> str:
    now = int(time.time())
    claims: Dict[str, Any] = {
        "iat": now,
        "nbf": now + nbf_delta_seconds,
        "exp": now + exp_delta_seconds,
    }
    if include_sub:
        claims["sub"] = sub
    if issuer is not None:
        claims["iss"] = issuer
    if audience is not None:
        claims["aud"] = audience
    if extra_claims:
        claims.update(extra_claims)
    headers = {"kid": kid, "alg": "RS256", "typ": "JWT"}
    return jwt.encode(claims, key_pem, algorithm="RS256", headers=headers)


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
async def _auth_env(
    *,
    jwks_url: Optional[str] = JWKS_URL,
    issuer: Optional[str] = ISSUER,
    audience: Optional[str] = AUDIENCE,
    jwks_payload: Optional[Dict[str, Any]] = None,
    jwks_fetch_error: Optional[Exception] = None,
):
    """Configure Clerk settings (env-backed) and controlled external JWKS boundary."""
    orig_env = {
        "CLERK_JWKS_URL": os.environ.get("CLERK_JWKS_URL"),
        "CLERK_JWT_ISSUER": os.environ.get("CLERK_JWT_ISSUER"),
        "CLERK_JWT_AUDIENCE": os.environ.get("CLERK_JWT_AUDIENCE"),
    }
    orig_verify_route = session_routes.verify_clerk_token
    orig_verify_core = auth_core.verify_clerk_token
    orig_get_jwks = auth_core.get_jwks
    orig_cache = auth_core._jwks_cache
    orig_cache_exp = auth_core._jwks_cache_expires_at

    def _set_env(name: str, value: Optional[str]):
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value

    _set_env("CLERK_JWKS_URL", jwks_url)
    _set_env("CLERK_JWT_ISSUER", issuer)
    _set_env("CLERK_JWT_AUDIENCE", audience)
    get_settings.cache_clear()

    payload = jwks_payload if jwks_payload is not None else JWKS_KID1

    async def fake_get_jwks(force_refresh: bool = False):
        if jwks_fetch_error is not None:
            raise jwks_fetch_error
        return payload

    # Control external JWKS retrieval boundary; keep real verify/dependencies/routes.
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
        auth_core.verify_clerk_token = orig_verify_core
        auth_core.get_jwks = orig_get_jwks
        auth_core._jwks_cache = orig_cache
        auth_core._jwks_cache_expires_at = orig_cache_exp
        get_settings.cache_clear()
        await _reset_app_db_engine()


@requires_pg
def test_get_current_user_dependency_valid_and_rejects_invalid_cases():
    async def scenario():
        async with _auth_env():
            async with _http_client() as client:
                # metrics uses get_current_user (registered only when enabled)
                probe = await client.get("/metrics")
                if probe.status_code == 404:
                    pytest.skip("metrics router not enabled in current app configuration")

                ok = await client.get(
                    "/metrics",
                    headers={"Authorization": f"Bearer {_make_token(sub='pkg2_metrics_user')}"},
                )
                assert ok.status_code == 200

                malformed = await client.get("/metrics", headers={"Authorization": "Bearer not.a.jwt"})
                assert malformed.status_code == 401

                bad_sig = await client.get(
                    "/metrics",
                    headers={"Authorization": f"Bearer {_make_token(key_pem=_PRIV_PEM_2)}"},
                )
                assert bad_sig.status_code == 401

                expired = await client.get(
                    "/metrics",
                    headers={"Authorization": f"Bearer {_make_token(exp_delta_seconds=-120)}"},
                )
                assert expired.status_code == 401

                bad_iss = await client.get(
                    "/metrics",
                    headers={"Authorization": f"Bearer {_make_token(issuer='https://evil/issuer')}"},
                )
                assert bad_iss.status_code == 401

                bad_aud = await client.get(
                    "/metrics",
                    headers={"Authorization": f"Bearer {_make_token(audience='wrong-aud')}"},
                )
                assert bad_aud.status_code == 401

                missing = await client.get("/metrics")
                assert missing.status_code == 401

    run(scenario())


@requires_pg
def test_jwks_unavailable_and_timeout_fail_closed_for_protected_routes():
    async def scenario():
        async with _auth_env(jwks_fetch_error=RuntimeError("jwks unavailable")):
            async with _http_client() as client:
                probe = await client.get("/metrics")
                if probe.status_code == 404:
                    pytest.skip("metrics router not enabled")
                r = await client.get("/metrics", headers={"Authorization": f"Bearer {_make_token()}"})
                assert r.status_code == 401

        async with _auth_env(jwks_fetch_error=TimeoutError("jwks timeout")):
            async with _http_client() as client:
                probe = await client.get("/metrics")
                if probe.status_code == 404:
                    pytest.skip("metrics router not enabled")
                r = await client.get("/metrics", headers={"Authorization": f"Bearer {_make_token()}"})
                assert r.status_code == 401

    run(scenario())


@requires_pg
def test_optional_auth_and_invalid_token_never_downgrades_to_guest():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        try:
            async with _auth_env(), _http_client() as client:
                # intelligent-assistant uses get_optional_user (optional-auth endpoint)
                anon = await client.get("/intelligent-assistant/motivation")
                assert anon.status_code == 200

                invalid = await client.get(
                    "/intelligent-assistant/motivation",
                    headers={"Authorization": "Bearer not.valid.token"},
                )
                assert invalid.status_code == 401

                bad_start = await client.post(
                    "/session/start",
                    json={"subject": "PKG2_BAD", "goal_minutes": 5},
                    headers={"Authorization": "Bearer invalid-presented"},
                )
                assert bad_start.status_code == 401
                async with factory() as db:
                    rows = (
                        await db.execute(select(SessionRow).where(SessionRow.subject == "PKG2_BAD"))
                    ).scalars().all()
                assert rows == []
        finally:
            async with factory() as db:
                await db.execute(delete(SessionRow).where(SessionRow.subject.like("PKG2_%")))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_clerk_unconfigured_behavior_matches_contract():
    async def scenario():
        async with _auth_env(jwks_url=None):
            async with _http_client() as client:
                probe = await client.get("/metrics")
                if probe.status_code != 404:
                    r = await client.get("/metrics", headers={"Authorization": "Bearer anything"})
                    assert r.status_code == 503
                anon = await client.get("/intelligent-assistant/motivation")
                assert anon.status_code == 200

    run(scenario())


@requires_pg
def test_identity_mapping_and_study_plan_protected_flow_real_db():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        clerk_sub = "pkg2_clerk_user_identity"
        try:
            async with _auth_env(), _http_client() as client:
                r = await client.get("/study-plans/templates")
                assert r.status_code in (401, 403)

                token = _make_token(sub=clerk_sub)
                ok = await client.get(
                    "/study-plans/templates", headers={"Authorization": f"Bearer {token}"}
                )
                assert ok.status_code == 200
                body = ok.json()
                assert body.get("success") is True

                async with factory() as db:
                    user = (
                        await db.execute(select(User).where(User.clerk_user_id == clerk_sub))
                    ).scalar_one_or_none()
                    assert user is not None
                    assert str(user.clerk_user_id) == clerk_sub
        finally:
            async with factory() as db:
                u = (
                    await db.execute(select(User).where(User.clerk_user_id == clerk_sub))
                ).scalar_one_or_none()
                if u:
                    await db.execute(delete(User).where(User.id == u.id))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_session_ownership_with_real_verified_jwt_claims_still_enforced():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        created = []
        try:
            async with _auth_env(), _http_client() as client:
                t_a = _make_token(sub="pkg2_owner_a")
                t_b = _make_token(sub="pkg2_owner_b")
                r1 = await client.post(
                    "/session/start",
                    json={"subject": "PKG2_A", "goal_minutes": 10},
                    headers={"Authorization": f"Bearer {t_a}"},
                )
                r2 = await client.post(
                    "/session/start",
                    json={"subject": "PKG2_B", "goal_minutes": 10},
                    headers={"Authorization": f"Bearer {t_b}"},
                )
                assert r1.status_code == 200 and r2.status_code == 200
                s1 = r1.json()["data"]["session"]["id"]
                s2 = r2.json()["data"]["session"]["id"]
                created.extend([s1, s2])
                assert r1.json()["data"]["session"]["user_id"] == "pkg2_owner_a"
                assert r2.json()["data"]["session"]["user_id"] == "pkg2_owner_b"

                cross = await client.get(f"/session/{s2}", headers={"Authorization": f"Bearer {t_a}"})
                assert cross.status_code in (403, 404)
                focus = await client.get("/session/focus/current", headers={"Authorization": f"Bearer {t_a}"})
                assert focus.status_code == 200 and focus.json().get("session_active") is True
        finally:
            async with factory() as db:
                if created:
                    await db.execute(delete(SessionRow).where(SessionRow.id.in_(created)))
                await db.execute(delete(SessionRow).where(SessionRow.subject.like("PKG2_%")))
                await db.commit()
            await engine.dispose()

    run(scenario())
