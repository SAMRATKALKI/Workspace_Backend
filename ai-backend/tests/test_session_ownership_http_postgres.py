"""
Package 1 — Real HTTP + PostgreSQL session ownership integration tests.

Exercises the actual FastAPI ASGI app, session routes, auth caller resolution,
services, repositories, and a real PostgreSQL database. Clerk verification is
deterministically controlled at the external verification boundary
(`app.api.routes.session.verify_clerk_token`) so no live Clerk/JWKS network
dependency is required. The real `resolve_session_caller`/route ownership logic
and SQLAlchemy/PostgreSQL queries are exercised.

Safety:
- Uses an explicitly configured isolated test database (expected: workspace_test).
- Fails closed if runtime DB identity is not exactly the expected test DB.
- Creates only uniquely identifiable test sessions/users and cleans up only rows
  created by this module. Does not modify legacy session_1793801022820.
"""

from __future__ import annotations

import asyncio
import os
import re
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Iterable, List, Optional

import httpx
import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

# Prefer explicit test DB configuration; do not silently fall back to dev/prod.
# The override must be applied before settings/app DB engine initialization.
_TEST_DB_URL_OVERRIDE = os.getenv("WORKSPACE_TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
if _TEST_DB_URL_OVERRIDE:
    os.environ["DATABASE_URL"] = _TEST_DB_URL_OVERRIDE

from app.core import database as db_core
from app.core.config import get_settings

# Ensure settings/engine reflect the selected test DB in a fresh process.
try:
    get_settings.cache_clear()
except Exception:
    pass
db_core._async_engine = None
db_core._async_session_factory = None

from app.main import app  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402

UUID_SESSION_RE = re.compile(r"^session_[0-9a-f]{32}$")
LEGACY_SESSION_ID = "session_1793801022820"

USER_A_SUB = "pkg1_user_a_sub"
USER_B_SUB = "pkg1_user_b_sub"
TOKEN_A = "Bearer test-token-user-a"
TOKEN_B = "Bearer test-token-user-b"
TOKEN_INVALID = "Bearer invalid-presented-token"
SUBJECT_PREFIX = "PKG1_OWNERSHIP_"
EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")


def run(coro):
    return asyncio.run(coro)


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
requires_pg = pytest.mark.skipif(
    not PG_AVAILABLE, reason="PostgreSQL DATABASE_URL not available/reachable"
)


def _auth(token: str) -> dict:
    return {"Authorization": token}


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as client:
        yield client


async def _db_session_factory():
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    return engine, factory


async def _assert_expected_test_database(factory):
    """Fail closed before any DB mutation if connected to unexpected database."""
    async with factory() as db:
        result = await db.execute(text("SELECT current_database()"))
        current_db = result.scalar_one()
    assert current_db == EXPECTED_TEST_DB_NAME, (
        f"Refusing to run: connected database is '{current_db}', "
        f"expected '{EXPECTED_TEST_DB_NAME}'"
    )


async def _cleanup_sessions(
    factory, session_ids: Iterable[str], user_ids: Iterable[str], subjects_like: str
):
    async with factory() as db:
        ids = [s for s in session_ids if s and s != LEGACY_SESSION_ID]
        users = [u for u in user_ids if u]
        if ids:
            await db.execute(delete(SessionRow).where(SessionRow.id.in_(ids)))
        if users:
            await db.execute(
                delete(SessionRow).where(
                    SessionRow.user_id.in_(users),
                    SessionRow.subject.like(subjects_like),
                    SessionRow.id != LEGACY_SESSION_ID,
                )
            )
        await db.commit()


async def _get_session_row(factory, session_id: str):
    async with factory() as db:
        res = await db.execute(select(SessionRow).where(SessionRow.id == session_id))
        return res.scalar_one_or_none()


@asynccontextmanager
async def _patched_auth_context():
    """Deterministic Clerk verification boundary and Clerk-configured auth path."""
    import app.api.routes.session as session_routes
    import app.core.auth as auth_core

    settings = get_settings()
    original_clerk_url = settings.clerk_jwks_url
    original_route_verify = session_routes.verify_clerk_token
    original_auth_verify = auth_core.verify_clerk_token
    original_get_jwks = auth_core.get_jwks
    original_cache = auth_core._jwks_cache
    original_cache_exp = auth_core._jwks_cache_expires_at

    token_map = {
        "test-token-user-a": {"sub": USER_A_SUB},
        "test-token-user-b": {"sub": USER_B_SUB},
    }

    async def fake_verify(authorization: Optional[str] = None):
        if not authorization or not authorization.startswith("Bearer "):
            return None
        token = authorization.split(" ", 1)[1].strip()
        return token_map.get(token)

    async def fake_get_jwks(force_refresh: bool = False):
        return {"keys": []}

    if not original_clerk_url:
        settings.clerk_jwks_url = "https://test.local/jwks"
    session_routes.verify_clerk_token = fake_verify
    auth_core.verify_clerk_token = fake_verify
    auth_core.get_jwks = fake_get_jwks
    auth_core._jwks_cache = {"keys": []}
    auth_core._jwks_cache_expires_at = float("inf")
    try:
        yield
    finally:
        settings.clerk_jwks_url = original_clerk_url
        session_routes.verify_clerk_token = original_route_verify
        auth_core.verify_clerk_token = original_auth_verify
        auth_core.get_jwks = original_get_jwks
        auth_core._jwks_cache = original_cache
        auth_core._jwks_cache_expires_at = original_cache_exp


async def _reset_app_db_engine():
    """Dispose cached app DB engine so each fresh event loop gets a clean pool."""
    try:
        from app.core import database as db_core

        await db_core.close_postgresql_connection()
    except Exception:
        pass


@requires_pg
def test_package1_session_ownership_http_postgres():
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        # Ensure app-level DB dependency/engine is initialized against the same verified test DB.
        await _reset_app_db_engine()
        created_ids: List[str] = []
        try:
            async with _patched_auth_context(), _http_client() as client:
                # A. Authenticated user isolation (create/retrieve/focus/list/mutate)
                r1 = await client.post(
                    "/session/start",
                    json={"subject": f"{SUBJECT_PREFIX}A1", "goal_minutes": 25},
                    headers=_auth(TOKEN_A),
                )
                r2 = await client.post(
                    "/session/start",
                    json={"subject": f"{SUBJECT_PREFIX}B1", "goal_minutes": 30},
                    headers=_auth(TOKEN_B),
                )
                assert r1.status_code == 200, r1.text
                assert r2.status_code == 200, r2.text
                sa = r1.json()["data"]["session"]
                sb = r2.json()["data"]["session"]
                created_ids.extend([sa["id"], sb["id"]])

                assert UUID_SESSION_RE.match(sa["id"])
                assert UUID_SESSION_RE.match(sb["id"])
                assert sa["user_id"] == USER_A_SUB
                assert sb["user_id"] == USER_B_SUB
                assert sa["id"] != sb["id"]

                row_a = await _get_session_row(factory, sa["id"])
                row_b = await _get_session_row(factory, sb["id"])
                assert row_a is not None and row_a.user_id == USER_A_SUB
                assert row_b is not None and row_b.user_id == USER_B_SUB

                ga = await client.get(f"/session/{sa['id']}", headers=_auth(TOKEN_A))
                gb = await client.get(f"/session/{sb['id']}", headers=_auth(TOKEN_B))
                assert ga.status_code == 200 and ga.json()["data"]["session"]["id"] == sa["id"]
                assert gb.status_code == 200 and gb.json()["data"]["session"]["id"] == sb["id"]

                xab = await client.get(f"/session/{sb['id']}", headers=_auth(TOKEN_A))
                xba = await client.get(f"/session/{sa['id']}", headers=_auth(TOKEN_B))
                assert xab.status_code in (403, 404)
                assert xba.status_code in (403, 404)
                assert sb["subject"] not in xab.text
                assert sa["subject"] not in xba.text

                fa = await client.get("/session/focus/current", headers=_auth(TOKEN_A))
                fb = await client.get("/session/focus/current", headers=_auth(TOKEN_B))
                assert fa.status_code == 200 and fb.status_code == 200
                assert fa.json().get("session_active") is True
                assert fb.json().get("session_active") is True

                async with factory() as db:
                    ra = (
                        await db.execute(
                            select(SessionRow)
                            .where(
                                SessionRow.user_id == USER_A_SUB,
                                SessionRow.status == "active",
                                SessionRow.subject.like(f"{SUBJECT_PREFIX}%"),
                            )
                            .order_by(SessionRow.start_time.desc())
                        )
                    ).scalars().first()
                    rb = (
                        await db.execute(
                            select(SessionRow)
                            .where(
                                SessionRow.user_id == USER_B_SUB,
                                SessionRow.status == "active",
                                SessionRow.subject.like(f"{SUBJECT_PREFIX}%"),
                            )
                            .order_by(SessionRow.start_time.desc())
                        )
                    ).scalars().first()
                    assert ra is not None and rb is not None and ra.id != rb.id
                    assert fa.json().get("session_start") == ra.start_time.isoformat().replace("+00:00", "Z")
                    assert fb.json().get("session_start") == rb.start_time.isoformat().replace("+00:00", "Z")

                la = await client.get(f"/session/user/{USER_A_SUB}", headers=_auth(TOKEN_A))
                lb = await client.get(f"/session/user/{USER_B_SUB}", headers=_auth(TOKEN_B))
                assert la.status_code == 200 and lb.status_code == 200
                ids_a = {s["id"] for s in la.json()["data"]["sessions"]}
                ids_b = {s["id"] for s in lb.json()["data"]["sessions"]}
                assert sa["id"] in ids_a and sb["id"] not in ids_a
                assert sb["id"] in ids_b and sa["id"] not in ids_b

                # B/F mutation ownership and missing behavior
                missing = await client.get("/session/session_does_not_exist_pkg1", headers=_auth(TOKEN_A))
                assert missing.status_code == 404

                anon = await client.get(f"/session/{sa['id']}")
                assert anon.status_code in (401, 403)

                end_attempt = await client.put(
                    f"/session/{sb['id']}/end",
                    json={"session_id": sb["id"], "average_focus": 50.0, "scores": [50.0]},
                    headers=_auth(TOKEN_A),
                )
                assert end_attempt.status_code in (403, 404)
                row_b_after = await _get_session_row(factory, sb["id"])
                assert row_b_after is not None and row_b_after.status == "active"

                end_ok = await client.put(
                    f"/session/{sb['id']}/end",
                    json={"session_id": sb["id"], "average_focus": 77.0, "scores": [70.0, 84.0]},
                    headers=_auth(TOKEN_B),
                )
                assert end_ok.status_code == 200
                row_b_done = await _get_session_row(factory, sb["id"])
                assert row_b_done is not None and row_b_done.status == "completed" and row_b_done.user_id == USER_B_SUB

                # E. invalid presented token must be rejected (never guest downgrade)
                bad = await client.get(f"/session/{sa['id']}", headers=_auth(TOKEN_INVALID))
                assert bad.status_code == 401
                bad_start = await client.post(
                    "/session/start",
                    json={"subject": f"{SUBJECT_PREFIX}BAD"},
                    headers=_auth(TOKEN_INVALID),
                )
                assert bad_start.status_code == 401
                bad_focus = await client.get("/session/focus/current", headers=_auth(TOKEN_INVALID))
                assert bad_focus.status_code == 401

                # spoofed user_id in body must not grant mutation access
                spoof_end = await client.put(
                    f"/session/{sa['id']}/end",
                    json={"session_id": sa["id"], "user_id": USER_A_SUB, "average_focus": 1.0, "scores": [1.0]},
                    headers=_auth(TOKEN_B),
                )
                assert spoof_end.status_code in (403, 404)
                row_a_still = await _get_session_row(factory, sa["id"])
                assert row_a_still is not None and row_a_still.status == "active" and row_a_still.user_id == USER_A_SUB

                # F. multiple active sessions and no-session behavior for a clean test user context (prefix-scoped)
                empty = await client.get("/session/focus/current", headers=_auth(TOKEN_A))
                assert empty.status_code == 200
                assert empty.json().get("session_active") is True  # sa still active

                await asyncio.sleep(0.02)
                s2 = await client.post(
                    "/session/start",
                    json={"subject": f"{SUBJECT_PREFIX}A2", "goal_minutes": 20},
                    headers=_auth(TOKEN_A),
                )
                assert s2.status_code == 200
                sa2 = s2.json()["data"]["session"]
                created_ids.append(sa2["id"])
                focus = await client.get("/session/focus/current", headers=_auth(TOKEN_A))
                assert focus.status_code == 200 and focus.json().get("session_active") is True
                async with factory() as db:
                    newest = (
                        await db.execute(
                            select(SessionRow)
                            .where(
                                SessionRow.user_id == USER_A_SUB,
                                SessionRow.status == "active",
                                SessionRow.subject.like(f"{SUBJECT_PREFIX}%"),
                            )
                            .order_by(SessionRow.start_time.desc())
                        )
                    ).scalars().first()
                    assert newest is not None and newest.id == sa2["id"]
                    assert focus.json().get("session_start") == newest.start_time.isoformat().replace("+00:00", "Z")

                listed_a = await client.get(f"/session/user/{USER_A_SUB}", headers=_auth(TOKEN_A))
                assert listed_a.status_code == 200
                listed_ids = {s["id"] for s in listed_a.json()["data"]["sessions"]}
                assert sa["id"] in listed_ids and sa2["id"] in listed_ids
                rnf = await client.get(f"/session/{sa['id']}", headers=_auth(TOKEN_B))
                assert rnf.status_code in (403, 404)

                # D. guest isolation/compatibility and legacy preservation
                async with factory() as db:
                    legacy = (await db.execute(select(SessionRow).where(SessionRow.id == LEGACY_SESSION_ID))).scalar_one_or_none()
                legacy_present = legacy is not None

                g = await client.post("/session/start", json={"subject": f"{SUBJECT_PREFIX}GUEST"}, headers={})
                if g.status_code == 200:
                    gs = g.json()["data"]["session"]
                    created_ids.append(gs["id"])
                    assert gs["user_id"] == "guest"
                    assert UUID_SESSION_RE.match(gs["id"])
                    gl = await client.get("/session/user/guest", headers={})
                    assert gl.status_code in (401, 403)
                    ga = await client.get(f"/session/{gs['id']}", headers=_auth(TOKEN_A))
                    assert ga.status_code in (403, 404)
                else:
                    assert g.status_code in (401, 403)

                gget = await client.get(f"/session/{sa['id']}", headers={})
                assert gget.status_code in (401, 403)

                if legacy_present:
                    async with factory() as db:
                        legacy_after = (await db.execute(select(SessionRow).where(SessionRow.id == LEGACY_SESSION_ID))).scalar_one_or_none()
                    assert legacy_after is not None
                    assert legacy_after.id == legacy.id
                    assert legacy_after.user_id == legacy.user_id
        finally:
            await _cleanup_sessions(factory, created_ids, [USER_A_SUB, USER_B_SUB, "guest"], f"{SUBJECT_PREFIX}%")
            await _reset_app_db_engine()
            await engine.dispose()

    run(scenario())
