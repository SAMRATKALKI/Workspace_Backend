"""
Phase D — PostgreSQL URL cache tests.

Covers the cache contract previously served by MongoDB:
miss / hit / write / upsert / expiration / invalidation / serialization /
failure non-fatality (mocked) + real-PostgreSQL integration (skipped when
DATABASE_URL/connectivity unavailable).

Only rows with unique ``phase_d://`` test keys are created; they are always
cleaned up. Existing session/session-event records are never touched.
"""

from __future__ import annotations

import asyncio
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

from app.models.responses import TabAnalysisResult
from app.services.tab_service import TabService
from app.utils.cache import URLCache


def run(coro):
    return asyncio.run(coro)


def _key(tag: str) -> str:
    return f"phase_d://{tag}/{uuid.uuid4().hex}"


def _result(**over) -> TabAnalysisResult:
    data = dict(
        content_type="educational",
        distraction_score=5.0,
        is_distraction=False,
        severity="low",
        site_name="example.com",
        warning_level="none",
        recommended_action="none",
    )
    data.update(over)
    return TabAnalysisResult(**data)


# ---------------------------------------------------------------------------
# 1. Mocked failure behaviour (non-fatal, no credentials leaked)
# ---------------------------------------------------------------------------


def test_cache_without_session_is_noop():
    assert run(URLCache.get("https://x.example", session=None)) is None
    assert run(URLCache.set("https://x.example", _result(), session=None)) is False
    assert run(URLCache.clear_expired(session=None)) == 0
    assert run(URLCache.clear_all(session=None)) == 0
    assert run(TabService._get_cached_analysis("x", session=None)) is None


def test_cache_read_failure_returns_none_and_rolls_back():
    broken = AsyncMock()
    broken.execute.side_effect = RuntimeError("connection refused (simulated)")
    assert run(URLCache.get("https://x.example", session=broken)) is None
    broken.rollback.assert_awaited()
    assert run(TabService._get_cached_analysis("x", session=broken)) is None


def test_cache_write_failure_returns_false_and_rolls_back():
    broken = AsyncMock()
    broken.execute.side_effect = RuntimeError("disk full (simulated)")
    assert run(URLCache.set("https://x.example", _result(), session=broken)) is False
    broken.rollback.assert_awaited()


def test_malformed_payload_returns_none():
    class Row:
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=60)
        result = "not-a-dict"

    fake = AsyncMock()
    res = AsyncMock()
    res.scalar_one_or_none.return_value = Row()
    fake.execute.return_value = res
    assert run(URLCache.get("https://x.example", session=fake)) is None


def test_get_skips_expired_entry():
    class Row:
        expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        result = dict(content_type="educational", distraction_score=5.0)

    fake = AsyncMock()
    res = AsyncMock()
    res.scalar_one_or_none.return_value = Row()
    fake.execute.return_value = res
    assert run(URLCache.get("https://x.example", session=fake)) is None


def test_cache_serialization_roundtrip():
    payload = URLCache._serialize(_result(distraction_score=12.5))
    assert isinstance(payload, dict) and payload["distraction_score"] == 12.5
    restored = TabAnalysisResult(**payload)
    assert restored.content_type == "educational"


def test_tab_analysis_continues_when_cache_session_absent():
    # Frontend URLs short-circuit; no cache session must not break analysis.
    res = run(TabService.analyze_tab("http://localhost:3000/x", "t", session=None))
    assert res.content_type == "educational"


# ---------------------------------------------------------------------------
# 2. Real PostgreSQL integration (skipped if unavailable)
# ---------------------------------------------------------------------------


def _pg_available() -> bool:
    try:
        from app.core.config import get_settings

        url = get_settings().database_url
        if not url or "mock" in str(url).lower():
            return False
        from sqlalchemy import text
        from sqlalchemy.ext.asyncio import create_async_engine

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


pg_ok = _pg_available()
requires_pg = pytest.mark.skipif(not pg_ok, reason="PostgreSQL DATABASE_URL not available")


@requires_pg
def test_pg_cache_miss_write_hit_upsert_expire_and_clear():
    from sqlalchemy import delete, select, text
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.core.config import get_settings
    from app.models.db.url_cache import UrlCache

    keys = [_key("a"), _key("b"), _key("expire")]

    async def runq():
        # fresh engine per loop (pool is not loop-safe)
        eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
        fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
        # miss
        async with fac() as db:
            assert await URLCache.get(keys[0], session=db) is None
        # write + hit, payload association
        async with fac() as db:
            assert await URLCache.set(keys[0], _result(distraction_score=11.0), session=db) is True
            got = await URLCache.get(keys[0], session=db)
            assert got is not None and got.distraction_score == 11.0
        # upsert updates existing key
        async with fac() as db:
            assert await URLCache.set(keys[0], _result(distraction_score=22.0), session=db) is True
            got = await URLCache.get(keys[0], session=db)
            assert got is not None and got.distraction_score == 22.0
        # second key + TTL; force-expire row; read must miss; clear_expired removes it
        async with fac() as db:
            assert await URLCache.set(keys[2], _result(), ttl_seconds=0, session=db) is True
            await db.execute(
                text("update url_cache set expires_at=:p where url=:u"),
                {"p": datetime.now(timezone.utc) - timedelta(seconds=1), "u": keys[2]},
            )
            await db.commit()
            assert await URLCache.get(keys[2], session=db) is None
            n = await URLCache.clear_expired(session=db)
            assert n >= 1
        async with fac() as db:
            await db.execute(delete(UrlCache).where(UrlCache.url.in_(keys)))
            await db.commit()
            for k in keys:
                assert await URLCache.get(k, session=db) is None
        await eng.dispose()

    try:
        asyncio.run(runq())
    finally:
        async def cleanup():
            # fresh engine for the cleanup loop (pool is not loop-safe)
            ceng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
            cfac = async_sessionmaker(bind=ceng, class_=AsyncSession, expire_on_commit=False)
            async with cfac() as db:
                await db.execute(delete(UrlCache).where(UrlCache.url.in_(keys)))
                await db.commit()
            await ceng.dispose()

        asyncio.run(cleanup())


@requires_pg
def test_pg_tab_service_cache_roundtrip():
    from sqlalchemy import delete
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.core.config import get_settings
    from app.models.db.url_cache import UrlCache

    url = _key("tab")

    async def runq():
        eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
        fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
        try:
            async with fac() as db:
                assert await TabService._cache_analysis(url, _result(distraction_score=33.0), session=db) is True
            async with fac() as db:
                hit = await TabService._get_cached_analysis(url, session=db)
                assert hit is not None and hit.distraction_score == 33.0
            async with fac() as db:
                # NOTE: clear_all_cache() deletes the entire table and is
                # deliberately NOT exercised here (would destroy real data).
                assert await TabService.clear_expired_cache(session=db) >= 0
                assert await TabService._get_cached_analysis(url, session=db) is not None
            async with fac() as db:
                await db.execute(delete(UrlCache).where(UrlCache.url == url))
                await db.commit()
        finally:
            await eng.dispose()

    async def cleanup():
        ceng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
        cfac = async_sessionmaker(bind=ceng, class_=AsyncSession, expire_on_commit=False)
        async with cfac() as db:
            await db.execute(delete(UrlCache).where(UrlCache.url == url))
            await db.commit()
        await ceng.dispose()

    try:
        asyncio.run(runq())
    finally:
        asyncio.run(cleanup())
