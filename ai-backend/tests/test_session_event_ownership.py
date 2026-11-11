"""
Phase C Part 1 — Session event ownership + persistence security tests.

Covers the shared validated event-recording contract across all 4
analyze routes, including caller resolution, ownership enforcement,
user_id spoofing protection, and DB failure handling behavior.
"""

from __future__ import annotations

import asyncio
import re
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

from app.api.routes import analyze_focus, analyze_posture, analyze_screen, analyze_tab
from app.api.routes.session import resolve_session_caller
from app.models.requests import (
    FocusAnalyzeRequest,
    PostureAnalyzeRequest,
    ScreenAnalyzeRequest,
    TabAnalyzeRequest,
)
from app.services.session_service import SessionService

UUID_RE = re.compile(r"^session_[0-9a-f]{32}$")


def run(coro):
    return asyncio.run(coro)


VALID_SCREEN = "data:image/png;base64," + ("A" * 120)
VALID_FRAME = "data:image/png;base64," + ("A" * 120)

ROUTES = [
    ("tab", analyze_tab.analyze_tab, "TabService", "analyze_tab", TabAnalyzeRequest, {"url": "https://example.edu", "session_id": "s1"}),
    ("screen", analyze_screen.analyze_screen, "ScreenService", "analyze_screen", ScreenAnalyzeRequest, {"screenshot_data": VALID_SCREEN, "session_id": "s1"}),
    ("focus", analyze_focus.analyze_focus, "FocusService", "analyze_focus", FocusAnalyzeRequest, {"frame_data": VALID_FRAME, "session_id": "s1"}),
    ("posture", analyze_posture.analyze_posture, "PostureService", "analyze_posture", PostureAnalyzeRequest, {"frame_data": VALID_FRAME, "session_id": "s1"}),
]


def _fake_analysis_ok(kind: str):
    from app.models.responses import AnalysisResult, PostureAnalysisResult, TabAnalysisResult

    if kind == "tab":
        return TabAnalysisResult(
            content_type="educational", distraction_score=5.0, focus_score=90.0, fatigue_score=None,
            detected_indicators=[], is_distraction=False, severity="low", site_name="example.edu",
            warning_level="none", recommended_action="none",
        )
    if kind in ("screen", "focus"):
        return AnalysisResult(
            content_type="educational", distraction_score=5.0, focus_score=90.0,
            fatigue_score=2.0 if kind == "focus" else None, detected_indicators=[],
        )
    if kind == "posture":
        return PostureAnalysisResult(posture_status="good", analysis_timestamp="2026-01-01T00:00:00Z", recommendations=[])
    raise ValueError(kind)


def _install_fake_session(session_id: str, owner_user_id: str):
    rec = MagicMock()
    rec.id = session_id
    rec.user_id = owner_user_id
    return patch(
        "app.services.session_service.SessionRepository.get_by_id",
        new_callable=AsyncMock,
        return_value=rec,
    )


# ---------------------------------------------------------------------------
# 1-4,6,7 Ownership / validation (validated service, deterministic)
# ---------------------------------------------------------------------------


def test_guest_event_write_to_own_guest_session():
    db = AsyncMock()
    with _install_fake_session("s1", "guest"), patch(
        "app.services.session_service.SessionEventRepository.create", new_callable=AsyncMock
    ) as create_evt:
        ok = run(
            SessionService.record_event_validated(
                session_id="s1", event_type="tab_analysis", content_type="educational",
                distraction_score=1.0, claims=None, clerk_configured=False, session=db,
            )
        )
    assert ok is True
    db.commit.assert_awaited()
    assert create_evt.await_args.kwargs["user_id"] == "guest"


def test_guest_cannot_write_to_authenticated_session():
    db = AsyncMock()
    with _install_fake_session("s1", "user_clerk_1"):
        with pytest.raises(HTTPException) as ei:
            run(
                SessionService.record_event_validated(
                    session_id="s1", event_type="tab_analysis", content_type="educational",
                    distraction_score=1.0, claims=None, clerk_configured=False, session=db,
                )
            )
    assert ei.value.status_code == 403
    db.commit.assert_not_awaited()


def test_authenticated_can_write_to_own_session():
    db = AsyncMock()
    with _install_fake_session("s1", "user_clerk_1"), patch(
        "app.services.session_service.SessionEventRepository.create", new_callable=AsyncMock
    ) as create_evt:
        ok = run(
            SessionService.record_event_validated(
                session_id="s1", event_type="focus_analysis", content_type="educational",
                distraction_score=2.0, claims={"sub": "user_clerk_1"}, clerk_configured=True, session=db,
            )
        )
    assert ok is True
    assert create_evt.await_args.kwargs["user_id"] == "user_clerk_1"


def test_authenticated_cross_user_write_rejected():
    db = AsyncMock()
    with _install_fake_session("s1", "user_clerk_1"):
        with pytest.raises(HTTPException) as ei:
            run(
                SessionService.record_event_validated(
                    session_id="s1", event_type="focus_analysis", content_type="educational",
                    distraction_score=2.0, claims={"sub": "user_clerk_2"}, clerk_configured=True, session=db,
                )
            )
    assert ei.value.status_code == 403
    db.commit.assert_not_awaited()


def test_invalid_token_rejected_by_resolve_session_caller():
    class S:
        clerk_jwks_url = "https://example/jwks"

    async def fake_verify(_):
        return None

    from app.api.routes import session as session_mod

    with patch.object(session_mod, "get_settings", return_value=S()), patch.object(
        session_mod, "verify_clerk_token", side_effect=fake_verify
    ):
        with pytest.raises(HTTPException) as ei:
            run(resolve_session_caller(authorization="Bearer bad"))
    assert ei.value.status_code == 401


def test_nonexistent_session_rejected():
    db = AsyncMock()
    with patch(
        "app.services.session_service.SessionRepository.get_by_id",
        new_callable=AsyncMock, return_value=None,
    ):
        with pytest.raises(HTTPException) as ei:
            run(
                SessionService.record_event_validated(
                    session_id="missing_session", event_type="tab_analysis", content_type="educational",
                    distraction_score=1.0, claims=None, clerk_configured=False, session=db,
                )
            )
    assert ei.value.status_code == 404
    db.commit.assert_not_awaited()


def test_client_user_id_spoofing_ignored_persists_session_owner():
    db = AsyncMock()
    with _install_fake_session("s1", "guest"), patch(
        "app.services.session_service.SessionEventRepository.create", new_callable=AsyncMock
    ) as create_evt:
        run(
            SessionService.record_event_validated(
                session_id="s1", event_type="screen_analysis", content_type="neutral",
                distraction_score=10.0, claims=None, clerk_configured=False, session=db,
            )
        )
    assert create_evt.await_args.kwargs["user_id"] == "guest"
    assert create_evt.await_args.kwargs["user_id"] != "attacker"


# ---------------------------------------------------------------------------
# 8. Event insertion failure and rollback
# ---------------------------------------------------------------------------


def test_event_insertion_failure_rolls_back():
    db = AsyncMock()
    with _install_fake_session("s1", "guest"), patch(
        "app.services.session_service.SessionEventRepository.create",
        new_callable=AsyncMock, side_effect=RuntimeError("db down"),
    ):
        with pytest.raises(RuntimeError):
            run(
                SessionService.record_event_validated(
                    session_id="s1", event_type="tab_analysis", content_type="educational",
                    distraction_score=1.0, claims=None, clerk_configured=False, session=db,
                )
            )
    db.rollback.assert_awaited()
    db.commit.assert_not_awaited()


# ---------------------------------------------------------------------------
# 9. All four analysis routes use consistent caller resolution + ownership
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("kind,fn,svc,method,ReqModel,payload", ROUTES, ids=[r[0] for r in ROUTES])
def test_route_rejects_cross_user_event_not_swallowed(kind, fn, svc, method, ReqModel, payload):
    req = ReqModel(**payload, user_id="spoofed")
    mod = __import__(f"app.api.routes.analyze_{kind}", fromlist=[svc])
    with patch.object(getattr(mod, svc), method, new_callable=AsyncMock, return_value=_fake_analysis_ok(kind)), patch.object(
        SessionService, "record_event_validated", new_callable=AsyncMock,
        side_effect=HTTPException(status_code=403, detail="Access denied"),
    ):
        with pytest.raises(HTTPException) as ei:
            run(fn(request=req, caller=({"sub": "user_clerk_2"}, True), session=AsyncMock()))
    assert ei.value.status_code == 403


@pytest.mark.parametrize("kind,fn,svc,method,ReqModel,payload", ROUTES, ids=[r[0] for r in ROUTES])
def test_route_rejects_invalid_token_context(kind, fn, svc, method, ReqModel, payload):
    req = ReqModel(**payload)
    mod = __import__(f"app.api.routes.analyze_{kind}", fromlist=[svc])
    with patch.object(getattr(mod, svc), method, new_callable=AsyncMock, return_value=_fake_analysis_ok(kind)), patch.object(
        SessionService, "record_event_validated", new_callable=AsyncMock,
        side_effect=HTTPException(status_code=401, detail="Invalid or missing authentication token"),
    ):
        with pytest.raises(HTTPException) as ei:
            run(fn(request=req, caller=(None, True), session=AsyncMock()))
    assert ei.value.status_code == 401


@pytest.mark.parametrize("kind,fn,svc,method,ReqModel,payload", ROUTES, ids=[r[0] for r in ROUTES])
def test_route_nonexistent_session_rejected(kind, fn, svc, method, ReqModel, payload):
    req = ReqModel(**payload)
    mod = __import__(f"app.api.routes.analyze_{kind}", fromlist=[svc])
    with patch.object(getattr(mod, svc), method, new_callable=AsyncMock, return_value=_fake_analysis_ok(kind)), patch.object(
        SessionService, "record_event_validated", new_callable=AsyncMock,
        side_effect=HTTPException(status_code=404, detail="Session not found"),
    ):
        with pytest.raises(HTTPException) as ei:
            run(fn(request=req, caller=(None, False), session=AsyncMock()))
    assert ei.value.status_code == 404


# ---------------------------------------------------------------------------
# 10. Analysis succeeds when event persistence fails (DB failure, NOT auth)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("kind,fn,svc,method,ReqModel,payload", ROUTES, ids=[r[0] for r in ROUTES])
def test_route_analysis_succeeds_but_logs_when_event_persistence_fails(kind, fn, svc, method, ReqModel, payload, caplog):
    req = ReqModel(**payload)
    mod = __import__(f"app.api.routes.analyze_{kind}", fromlist=[svc])
    with patch.object(getattr(mod, svc), method, new_callable=AsyncMock, return_value=_fake_analysis_ok(kind)), patch.object(
        SessionService, "record_event_validated", new_callable=AsyncMock,
        side_effect=RuntimeError("db write failed"),
    ), caplog.at_level("ERROR"):
        resp = run(fn(request=req, caller=(None, False), session=AsyncMock()))
    assert resp.success is True
    assert any("event persistence failed" in r.message.lower() for r in caplog.records)


@pytest.mark.parametrize("kind,fn,svc,method,ReqModel,payload", ROUTES, ids=[r[0] for r in ROUTES])
def test_route_ignores_client_user_id_for_event_ownership(kind, fn, svc, method, ReqModel, payload):
    req = ReqModel(**payload, user_id="attacker_spoof")
    seen = {}
    mod = __import__(f"app.api.routes.analyze_{kind}", fromlist=[svc])

    async def capture(**kwargs):
        seen.update(kwargs)
        return True

    with patch.object(getattr(mod, svc), method, new_callable=AsyncMock, return_value=_fake_analysis_ok(kind)), patch.object(
        SessionService, "record_event_validated", new_callable=AsyncMock, side_effect=capture
    ):
        resp = run(fn(request=req, caller=(None, False), session=AsyncMock()))
    assert resp.success is True
    assert "claims" in seen and "clerk_configured" in seen
    assert "attacker_spoof" not in str(seen)


# ---------------------------------------------------------------------------
# 6. Real PostgreSQL integration
# ---------------------------------------------------------------------------


def _pg_available() -> bool:
    try:
        from app.core.config import get_settings
        from sqlalchemy import text
        from sqlalchemy.ext.asyncio import create_async_engine

        url = get_settings().database_url
        if not url or "mock" in str(url).lower():
            return False

        async def ping():
            eng = create_async_engine(url, pool_pre_ping=True)
            try:
                async with eng.connect() as c:
                    await c.execute(text("select 1"))
            finally:
                await eng.dispose()

        asyncio.run(ping())
        return True
    except Exception:
        return False


requires_pg = pytest.mark.skipif(not _pg_available(), reason="PostgreSQL DATABASE_URL not available")


@requires_pg
def test_pg_event_persisted_with_session_ownership():
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from app.core.config import get_settings

    async def runq():
        eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
        fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
        sid = None
        try:
            async with fac() as db:
                created = await SessionService.create_session(
                    subject="phase_c1_evt", user_id="guest", goal_minutes=5, session=db
                )
                sid = created.id
            assert UUID_RE.match(sid)
            async with fac() as db:
                ok = await SessionService.record_event_validated(
                    session_id=sid, event_type="tab_analysis", content_type="educational",
                    distraction_score=3.0, claims=None, clerk_configured=False, focus_score=80.0, session=db,
                )
                assert ok is True
            async with fac() as db:
                r = await db.execute(
                    text("select session_id, user_id, type from session_events where session_id=:sid order by id desc limit 1"),
                    {"sid": sid},
                )
                row = r.first()
                assert row is not None
                assert row[0] == sid and row[1] == "guest" and row[2] == "tab_analysis"
            async with fac() as db:
                with pytest.raises(HTTPException) as ei:
                    await SessionService.record_event_validated(
                        session_id=sid, event_type="tab_analysis", content_type="educational",
                        distraction_score=1.0, claims={"sub": "attacker"}, clerk_configured=True, session=db,
                    )
                assert ei.value.status_code == 403
        finally:
            if sid:
                async with fac() as db:
                    await db.execute(text("delete from session_events where session_id=:sid"), {"sid": sid})
                    await db.execute(text("delete from sessions where id=:sid"), {"sid": sid})
                    await db.commit()
            await eng.dispose()

    asyncio.run(runq())


@requires_pg
def test_pg_nonexistent_session_event_rejected_and_no_row():
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from app.core.config import get_settings

    async def runq():
        eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
        fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
        fake = "session_" + "0" * 32
        try:
            async with fac() as db:
                with pytest.raises(HTTPException) as ei:
                    await SessionService.record_event_validated(
                        session_id=fake, event_type="tab_analysis", content_type="educational",
                        distraction_score=1.0, claims=None, clerk_configured=False, session=db,
                    )
                assert ei.value.status_code == 404
            async with fac() as db:
                r = await db.execute(text("select count(*) from session_events where session_id=:sid"), {"sid": fake})
                assert r.scalar() == 0
        finally:
            await eng.dispose()

    asyncio.run(runq())
