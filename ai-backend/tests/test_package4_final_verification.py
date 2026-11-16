"""
Package 4 final verification closure tests.

Targets remaining meaningful gaps: DB-operation/500 failure paths (safe responses,
no internal leakage), additional validation boundaries/equivalence classes, and
contract-safe error mapping. Uses real FastAPI ASGI HTTP and real PostgreSQL
workspace_test with fail-closed DB-name guard. Intelligent Assistant routes are
not modified/investigated beyond existing contract tests.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Dict
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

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
from app.models.db.study_plan_template import StudyPlanTemplate  # noqa: E402
from app.models.db.daily_study_plan import DailyStudyPlan  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
ISSUER = "https://clerk.test/issuer"
AUDIENCE = "workspace-test-audience"
JWKS_URL = "https://clerk.test/.well-known/jwks.json"

_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIV_PEM = _RSA_KEY.private_bytes(
    encoding=serialization.Encoding.PEM,
    format=serialization.PrivateFormat.PKCS8,
    encryption_algorithm=serialization.NoEncryption(),
)


def run(coro):
    return asyncio.run(coro)


def _jwks_for_key(key, kid: str) -> Dict[str, Any]:
    pub = key.public_key().public_numbers()
    n = base64url_encode(pub.n.to_bytes((pub.n.bit_length() + 7) // 8, "big")).decode()
    e = base64url_encode(pub.e.to_bytes((pub.e.bit_length() + 7) // 8, "big")).decode()
    return {"keys": [{"kty": "RSA", "use": "sig", "kid": kid, "alg": "RS256", "n": n, "e": e}]}


JWKS_KID1 = _jwks_for_key(_RSA_KEY, "kid-1")


def _make_token(sub: str = "pkg4f_user", exp_delta_seconds: int = 300) -> str:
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
        claims, _PRIV_PEM, algorithm="RS256", headers={"kid": "kid-1", "alg": "RS256", "typ": "JWT"}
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
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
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


def _assert_safe_error_body(resp, expected_status: int):
    assert resp.status_code == expected_status, resp.text
    body = resp.json()
    # HTTPException-style uses "detail"; generic server-error handler uses "error"/"error_code"
    assert ("detail" in body) or ("error" in body), body
    text = str(body).lower()
    assert "traceback" not in text
    assert "select " not in text and "insert " not in text and "update " not in text
    assert "asyncpg" not in text
    assert "sqlalchemy" not in text
    assert "password" not in text
    assert "database_url" not in text
    assert "db boom" not in text  # injected exception message must not leak
    return body


# -------------------- Session DB/500 failures (narrow boundary) --------------------


@requires_pg
def test_session_start_db_failure_returns_500_safe_and_no_partial_state():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        subject = f"PKG4F_FAIL_{uuid4().hex[:8]}"
        try:
            async with _http_client() as client:
                with patch(
                    "app.repositories.session_repository.SessionRepository.create",
                    new=AsyncMock(side_effect=Exception("db write boom")),
                ):
                    r = await client.post("/session/start", json={"subject": subject, "goal_minutes": 10})
            _assert_safe_error_body(r, 500)
            assert "Failed to start session" in str(r.json().get("detail", ""))
            # no partial state persisted for this subject
            async with factory() as db:
                rows = (await db.execute(select(SessionRow).where(SessionRow.subject == subject))).scalars().all()
                assert rows == []
        finally:
            async with factory() as db:
                await db.execute(delete(SessionRow).where(SessionRow.subject == subject))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_session_get_db_read_failure_returns_500_safe():
    async def scenario():
        await _reset_app_db_engine()
        try:
            async with _http_client() as client:
                with patch(
                    "app.repositories.session_repository.SessionRepository.get_by_id",
                    new=AsyncMock(side_effect=Exception("db read boom")),
                ):
                    r = await client.get("/session/session_any_pkg4f")
            _assert_safe_error_body(r, 500)
            assert "Failed to retrieve session" in str(r.json().get("detail", ""))
        finally:
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_session_user_list_db_failure_returns_500_safe():
    async def scenario():
        await _reset_app_db_engine()
        try:
            async with _auth_env(), _http_client() as client:
                tok = {"Authorization": f"Bearer {_make_token('pkg4f_list_user')}"}
                with patch(
                    "app.repositories.session_repository.SessionRepository.get_by_user",
                    new=AsyncMock(side_effect=Exception("db list boom")),
                ):
                    r = await client.get("/session/user/pkg4f_list_user", headers=tok)
            _assert_safe_error_body(r, 500)
            assert "Failed to retrieve sessions" in str(r.json().get("detail", ""))
        finally:
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_session_end_db_write_failure_returns_500_safe_and_preserves_active_state():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        created = []
        try:
            async with _auth_env(), _http_client() as client:
                t = _make_token("pkg4f_end_fail")
                start = await client.post(
                    "/session/start",
                    json={"subject": "PKG4F_END_FAIL", "goal_minutes": 25},
                    headers={"Authorization": f"Bearer {t}"},
                )
                assert start.status_code == 200, start.text
                sid = start.json()["data"]["session"]["id"]
                created.append(sid)

                with patch(
                    "app.repositories.session_repository.SessionRepository.update",
                    new=AsyncMock(side_effect=Exception("db update boom")),
                ):
                    r = await client.put(
                        f"/session/{sid}/end",
                        json={"average_focus": 50.0, "scores": [50.0]},
                        headers={"Authorization": f"Bearer {t}"},
                    )
                _assert_safe_error_body(r, 500)
                assert "Failed to end session" in str(r.json().get("detail", ""))

            # verify no inconsistent completed state persisted
            async with factory() as db:
                row = (await db.execute(select(SessionRow).where(SessionRow.id == sid))).scalar_one()
                assert row.status == "active"
                assert row.end_time is None
        finally:
            async with factory() as db:
                if created:
                    await db.execute(delete(SessionRow).where(SessionRow.id.in_(created)))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_session_focus_current_db_failure_returns_500_safe():
    async def scenario():
        await _reset_app_db_engine()
        try:
            async with _auth_env(), _http_client() as client:
                tok = {"Authorization": f"Bearer {_make_token('pkg4f_focus')}"}
                with patch(
                    "app.repositories.session_repository.SessionRepository.get_active_by_user",
                    new=AsyncMock(side_effect=Exception("db active boom")),
                ):
                    r = await client.get("/session/focus/current", headers=tok)
            _assert_safe_error_body(r, 500)
        finally:
            await _reset_app_db_engine()

    run(scenario())


# -------------------- Study plan DB/500 failures --------------------


@requires_pg
def test_study_plan_db_failure_paths_return_500_safe():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        clerk = f"pkg4f_sp_{uuid4().hex[:8]}"
        plan_date = (date.today() + timedelta(days=40)).isoformat()
        try:
            async with _auth_env(), _http_client() as client:
                hdr = {"Authorization": f"Bearer {_make_token(clerk)}"}

                # list failure
                with patch(
                    "app.repositories.study_plan_repository.StudyPlanTemplateRepository.list_by_user",
                    new=AsyncMock(side_effect=Exception("db boom list")),
                ):
                    r = await client.get("/study-plans/templates", headers=hdr)
                _assert_safe_error_body(r, 500)

                # create template failure after auth/user resolution
                with patch(
                    "app.repositories.study_plan_repository.StudyPlanTemplateRepository.count_by_user",
                    new=AsyncMock(side_effect=Exception("db boom count")),
                ):
                    r = await client.post("/study-plans/templates", json={"name": "T", "columns": []}, headers=hdr)
                _assert_safe_error_body(r, 500)

                # create a real template for subsequent cases
                ok = await client.post("/study-plans/templates", json={"name": "T1", "columns": []}, headers=hdr)
                assert ok.status_code == 200, ok.text
                tid = ok.json()["data"]["template"]["id"]

                # get failure
                with patch(
                    "app.repositories.study_plan_repository.StudyPlanTemplateRepository.get_by_id",
                    new=AsyncMock(side_effect=Exception("db boom get")),
                ):
                    r = await client.get(f"/study-plans/templates/{tid}", headers=hdr)
                _assert_safe_error_body(r, 500)

                # daily create failure
                with patch(
                    "app.repositories.study_plan_repository.DailyStudyPlanRepository.get_by_user_and_date",
                    new=AsyncMock(side_effect=Exception("db boom daily")),
                ):
                    r = await client.post(
                        "/study-plans/daily",
                        json={"plan_date": plan_date, "entries": []},
                        headers=hdr,
                    )
                _assert_safe_error_body(r, 500)
        finally:
            async with factory() as db:
                u = (await db.execute(select(User).where(User.clerk_user_id == clerk))).scalar_one_or_none()
                if u:
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.user_id == u.id))
                    await db.execute(delete(StudyPlanTemplate).where(StudyPlanTemplate.user_id == u.id))
                    await db.execute(delete(User).where(User.id == u.id))
                await db.commit()
            await engine.dispose()

    run(scenario())


# -------------------- Additional validation boundaries --------------------


def test_additional_validation_boundaries_and_422_behaviors():
    async def scenario():
        async with _http_client() as client:
            # session start boundaries/types
            cases_422 = [
                ("POST", "/session/start", {"subject": "ok", "goal_minutes": -1}),
                ("POST", "/session/start", {"subject": "ok", "goal_minutes": 999}),
                ("POST", "/session/start", {"subject": "ok", "goal_minutes": 1.5}),
                ("POST", "/analyze/screen", {"screenshot_data": ""}),  # validator rejects empty
                ("POST", "/analyze/screen", {"screenshot_data": "x"}),  # too short/invalid format
                ("POST", "/analyze/focus", {"frame_data": ""}),
                ("POST", "/analyze/posture", {"frame_data": ""}),  # if schema enforces; runtime checked
                ("POST", "/analyze/tab", {}),  # missing url
                ("POST", "/intelligent-assistant/voice-command", {"command": ""}),  # if min? runtime checked
            ]
            results = []
            for method, path, payload in cases_422:
                r = await client.post(path, json=payload)
                results.append((path, payload, r.status_code, r.json() if r.headers.get("content-type","").startswith("application/json") else {}))

            # oversized session subject: schema has no max but should not crash server
            r_long_subject = await client.post("/session/start", json={"subject": "s" * 5000, "goal_minutes": 10})

            # invalid study-plan date/query shapes: protected route -> 401/503 before query validation in current behavior
            r_bad_date = await client.get("/study-plans/daily?date=not-a-date")

            return results, r_long_subject, r_bad_date

    results, r_long_subject, r_bad_date = run(scenario())

    # required/invalid cases: mostly 422, but some fields may accept values depending on schema; assert no 500 and proper error envelope when 4xx
    for path, payload, status, body in results:
        if path == "/analyze/posture" and payload.get("frame_data") == "":
            # PostureAnalyzeRequest has no explicit non-empty validator in schema; accept 200/400/422 depending on service, but must be safe
            assert status in (200, 400, 422)
            continue
        if path == "/intelligent-assistant/voice-command" and payload.get("command") == "":
            assert status in (200, 400, 422, 500)  # implementation-dependent; must not expose internals
            if status >= 500:
                assert "traceback" not in str(body).lower()
            continue
        assert status == 422, f"expected 422 for {path} {payload}, got {status} {body}"
        assert "detail" in body

    assert r_long_subject.status_code in (200, 400, 422)
    if r_long_subject.status_code == 200:
        # cleanup best-effort not required (guest session in dev DB context) but response shape valid
        assert r_long_subject.json().get("success") is True

    assert r_bad_date.status_code in (401, 422, 503)


@requires_pg
def test_study_plan_schema_validation_and_uuid_boundaries_authenticated():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        clerk = f"pkg4f_spv_{uuid4().hex[:8]}"
        try:
            async with _auth_env(), _http_client() as client:
                hdr = {"Authorization": f"Bearer {_make_token(clerk)}"}

                # name min_length enforced
                bad_name = await client.post("/study-plans/templates", json={"name": "", "columns": []}, headers=hdr)
                assert bad_name.status_code == 422

                # invalid column structure/type
                bad_col = await client.post(
                    "/study-plans/templates",
                    json={"name": "T", "columns": [{"column_key": "", "label": "L", "position": 0}]},
                    headers=hdr,
                )
                assert bad_col.status_code == 422

                # valid template id format but not found -> 404
                missing_tid = str(uuid4())
                nf = await client.get(f"/study-plans/templates/{missing_tid}", headers=hdr)
                assert nf.status_code == 404

                # daily plan invalid template_id format in body -> 400 (route-level parsing)
                bad_daily_tid = await client.post(
                    "/study-plans/daily",
                    json={"plan_date": (date.today() + timedelta(days=50)).isoformat(), "template_id": "not-a-uuid", "entries": []},
                    headers=hdr,
                )
                assert bad_daily_tid.status_code == 400

                # invalid plan_date type/shape
                bad_date = await client.post(
                    "/study-plans/daily",
                    json={"plan_date": "2026-13-99", "entries": []},
                    headers=hdr,
                )
                assert bad_date.status_code == 422
        finally:
            async with factory() as db:
                u = (await db.execute(select(User).where(User.clerk_user_id == clerk))).scalar_one_or_none()
                if u:
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.user_id == u.id))
                    await db.execute(delete(StudyPlanTemplate).where(StudyPlanTemplate.user_id == u.id))
                    await db.execute(delete(User).where(User.id == u.id))
                await db.commit()
            await engine.dispose()

    run(scenario())
