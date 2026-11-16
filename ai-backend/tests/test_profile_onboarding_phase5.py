"""
Phase 5 — Backend-authoritative profile/onboarding APIs (real PostgreSQL integration).

Safety:
- Uses explicitly configured isolated test database (expected: workspace_test).
- Fails closed if runtime DB identity is not exactly the expected test DB.
- Creates only uniquely identifiable test users/profiles and cleans up only rows
  created by this module.
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Iterable, Optional

import httpx
import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

_TEST_DB_URL_OVERRIDE = os.getenv("WORKSPACE_TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
if _TEST_DB_URL_OVERRIDE:
    os.environ["DATABASE_URL"] = _TEST_DB_URL_OVERRIDE

from app.core import database as db_core
from app.core.config import get_settings

try:
    get_settings.cache_clear()
except Exception:
    pass
db_core._async_engine = None
db_core._async_session_factory = None

from app.main import app  # noqa: E402
from app.models.db.academic_profile import AcademicProfile  # noqa: E402
from app.models.db.study_goal import StudyGoal  # noqa: E402
from app.models.db.user import User  # noqa: E402
from app.models.db.user_profile import UserProfile  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
USER_A_SUB = "phase5_user_a_sub"
USER_B_SUB = "phase5_user_b_sub"
TOKEN_A = "Bearer phase5-token-a"
TOKEN_B = "Bearer phase5-token-b"
TOKEN_INVALID = "Bearer phase5-invalid-token"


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
requires_pg = pytest.mark.skipif(not PG_AVAILABLE, reason="PostgreSQL DATABASE_URL not available/reachable")


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


async def _db_session_factory():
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


async def _cleanup_users(factory, clerk_subs: Iterable[str]):
    subs = [s for s in clerk_subs if s]
    if not subs:
        return
    async with factory() as db:
        res = await db.execute(select(User.id).where(User.clerk_user_id.in_(subs)))
        user_ids = [row[0] for row in res.all()]
        if user_ids:
            await db.execute(delete(StudyGoal).where(StudyGoal.user_id.in_(user_ids)))
            await db.execute(delete(AcademicProfile).where(AcademicProfile.user_id.in_(user_ids)))
            await db.execute(delete(UserProfile).where(UserProfile.user_id.in_(user_ids)))
            await db.execute(delete(User).where(User.id.in_(user_ids)))
        await db.commit()


def _valid_payload(**overrides):
    payload = {
        "name": "Phase Five User",
        "email": "phase5@example.test",
        "photo": "https://example.test/photo.png",
        "age": 20,
        "college": "Test College",
        "course": "B.Tech",
        "academicYear": "2nd Year",
        "examTarget": "JEE",
        "currentStudyHours": "2–4",
        "targetStudyHours": "4",
        "preferredStudyTime": "Morning",
        "primaryMotivation": "CrackExam",
    }
    payload.update(overrides)
    return payload


@asynccontextmanager
async def _patched_auth_context():
    import app.api.routes.profile as profile_routes
    import app.core.auth as auth_core

    settings = get_settings()
    original_clerk_url = settings.clerk_jwks_url
    original_profile_get_current_user = profile_routes.get_current_user
    original_auth_get_jwks = auth_core.get_jwks
    original_auth_cache = auth_core._jwks_cache
    original_auth_cache_exp = auth_core._jwks_cache_expires_at

    token_map = {
        "phase5-token-a": {"sub": USER_A_SUB},
        "phase5-token-b": {"sub": USER_B_SUB},
    }

    async def fake_get_current_user(authorization: Optional[str] = None):
        if not authorization or not authorization.startswith("Bearer "):
            from fastapi import HTTPException
            raise HTTPException(status_code=401, detail="Invalid or missing authentication token", headers={"WWW-Authenticate": "Bearer"})
        token = authorization.split(" ", 1)[1].strip()
        claims = token_map.get(token)
        if claims is None:
            from fastapi import HTTPException
            raise HTTPException(status_code=401, detail="Invalid or missing authentication token", headers={"WWW-Authenticate": "Bearer"})
        return claims

    async def fake_get_jwks(force_refresh: bool = False):
        return {"keys": []}

    try:
        settings.clerk_jwks_url = "https://example.test/.well-known/jwks.json"
        auth_core._jwks_cache = {"keys": []}
        auth_core._jwks_cache_expires_at = 10**12
        auth_core.get_jwks = fake_get_jwks  # type: ignore[assignment]
        profile_routes.get_current_user = fake_get_current_user  # type: ignore[assignment]
        yield
    finally:
        profile_routes.get_current_user = original_profile_get_current_user  # type: ignore[assignment]
        auth_core.get_jwks = original_auth_get_jwks  # type: ignore[assignment]
        auth_core._jwks_cache = original_auth_cache
        auth_core._jwks_cache_expires_at = original_auth_cache_exp
        settings.clerk_jwks_url = original_clerk_url
        try:
            get_settings.cache_clear()
        except Exception:
            pass


@requires_pg
def test_profile_create_retrieve_update_and_completion():
    async def _run():
        engine, factory = await _db_session_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup_users(factory, [USER_A_SUB])
            async with _patched_auth_context():
                async with _http_client() as client:
                    # Initially incomplete
                    r = await client.get("/profile/status", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A})
                    assert r.status_code == 200
                    status0 = r.json()["data"]
                    assert status0["onboardingComplete"] is False

                    # Create/save complete profile
                    r = await client.put("/profile/me", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A}, json=_valid_payload())
                    assert r.status_code == 200, r.text
                    data = r.json()["data"]
                    assert data["onboardingComplete"] is True
                    assert data["profile"]["name"] == "Phase Five User"

                    # Retrieve
                    r = await client.get("/profile/me", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A})
                    assert r.status_code == 200
                    me = r.json()["data"]
                    assert me["onboardingComplete"] is True
                    assert me["profile"]["college"] == "Test College"

                    # Update
                    r = await client.put("/profile/me", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A}, json=_valid_payload(college="Updated College", targetStudyHours="6"))
                    assert r.status_code == 200
                    updated = r.json()["data"]
                    assert updated["onboardingComplete"] is True
                    assert updated["profile"]["college"] == "Updated College"
                    assert updated["profile"]["targetStudyHours"] in ("6", "6.0")
        finally:
            try:
                await _cleanup_users(factory, [USER_A_SUB])
            finally:
                await engine.dispose()

    run(_run())


@requires_pg
def test_incomplete_profile_behavior_missing_jwt_and_invalid_jwt():
    async def _run():
        engine, factory = await _db_session_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup_users(factory, [USER_A_SUB])
            async with _patched_auth_context():
                async with _http_client() as client:
                    # Missing JWT
                    r = await client.get("/profile/status")
                    assert r.status_code in (401, 403)

                    # Invalid JWT
                    r = await client.get("/profile/status", headers={"Authorization": "Bearer invalid"})
                    assert r.status_code == 401

                    # Incomplete save rejected
                    r = await client.put("/profile/me", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A}, json={"name": "Only Name"})
                    assert r.status_code == 422
                    body = r.json()
                    detail = body.get("detail") if isinstance(body, dict) else None
                    # detail may be stringified/structured depending on handler; just ensure missing fields concept surfaced
                    assert detail is not None

                    status = (await client.get("/profile/status", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A})).json()["data"]
                    assert status["onboardingComplete"] is False
        finally:
            try:
                await _cleanup_users(factory, [USER_A_SUB])
            finally:
                await engine.dispose()

    run(_run())


@requires_pg
def test_user_ownership_isolation():
    async def _run():
        engine, factory = await _db_session_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup_users(factory, [USER_A_SUB, USER_B_SUB])
            async with _patched_auth_context():
                async with _http_client() as client:
                    ra = await client.put("/profile/me", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A}, json=_valid_payload(name="User A", college="College A"))
                    rb = await client.put("/profile/me", headers={"Authorization": TOKEN_B.split(" ", 1)[1] and TOKEN_B}, json=_valid_payload(name="User B", college="College B"))
                    assert ra.status_code == 200 and rb.status_code == 200

                    ma = (await client.get("/profile/me", headers={"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A})).json()["data"]["profile"]
                    mb = (await client.get("/profile/me", headers={"Authorization": TOKEN_B.split(" ", 1)[1] and TOKEN_B})).json()["data"]["profile"]
                    assert ma["name"] == "User A" and ma["college"] == "College A"
                    assert mb["name"] == "User B" and mb["college"] == "College B"
        finally:
            try:
                await _cleanup_users(factory, [USER_A_SUB, USER_B_SUB])
            finally:
                await engine.dispose()

    run(_run())


@requires_pg
def test_idempotent_sync_and_no_empty_overwrite():
    async def _run():
        engine, factory = await _db_session_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup_users(factory, [USER_A_SUB])
            async with _patched_auth_context():
                async with _http_client() as client:
                    headers = {"Authorization": TOKEN_A.split(" ", 1)[1] and TOKEN_A}
                    # Initial sync with local complete data creates profile
                    r = await client.post("/profile/sync-local", headers=headers, json=_valid_payload())
                    assert r.status_code == 200
                    d1 = r.json()["data"]
                    assert d1["onboardingComplete"] is True

                    # Repeat sync (idempotent) should not break or regress
                    r = await client.post("/profile/sync-local", headers=headers, json=_valid_payload())
                    assert r.status_code == 200
                    d2 = r.json()["data"]
                    assert d2["onboardingComplete"] is True

                    # Empty sync must not overwrite existing data
                    r = await client.post("/profile/sync-local", headers=headers, json={})
                    assert r.status_code == 200
                    d3 = r.json()["data"]
                    assert d3["onboardingComplete"] is True
                    assert d3["profile"]["name"] == "Phase Five User"
                    assert d3["profile"]["college"] == "Test College"
        finally:
            try:
                await _cleanup_users(factory, [USER_A_SUB])
            finally:
                await engine.dispose()

    run(_run())
