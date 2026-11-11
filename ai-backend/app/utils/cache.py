"""
URL caching utility for tab analysis results (PostgreSQL-backed).

Preserves the public ``URLCache`` async interface. Runtime storage uses the
PostgreSQL ``url_cache`` table via SQLAlchemy (request/session-scoped
AsyncSession when provided). Cache is an optimization; failures are non-fatal.
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.db.url_cache import UrlCache
from app.models.responses import TabAnalysisResult

logger = logging.getLogger(__name__)


class URLCache:
    """Utility class for caching URL analysis results (PostgreSQL)."""

    @staticmethod
    def _serialize(result: TabAnalysisResult):
        if hasattr(result, "model_dump"):
            return result.model_dump()
        return result.dict()

    @staticmethod
    async def get(
        url: str, *, session: Optional[AsyncSession] = None
    ) -> Optional[TabAnalysisResult]:
        """Get cached analysis result for URL (non-expired only)."""
        try:
            if not url or session is None:
                return None
            res = await session.execute(select(UrlCache).where(UrlCache.url == url))
            row = res.scalar_one_or_none()
            if not row:
                return None
            expires_at = row.expires_at
            now = datetime.now(timezone.utc)
            if expires_at is not None and expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=timezone.utc)
            if expires_at is None or expires_at <= now:
                return None
            if not isinstance(row.result, dict):
                return None
            return TabAnalysisResult(**row.result)
        except Exception as e:
            try:
                if session is not None:
                    await session.rollback()
            except Exception:
                pass
            logger.warning(f"⚠️ Failed to get cached URL analysis: {e}")
            return None

    @staticmethod
    async def set(
        url: str,
        result: TabAnalysisResult,
        ttl_seconds: Optional[int] = None,
        *,
        session: Optional[AsyncSession] = None,
    ) -> bool:
        """Cache analysis result for URL (upsert)."""
        try:
            if not url or not result or session is None:
                return False
            settings = get_settings()
            ttl = max(0, int(ttl_seconds if ttl_seconds is not None else getattr(settings, "url_cache_ttl", 60)))
            expires_at = datetime.now(timezone.utc) + timedelta(seconds=ttl)
            payload = URLCache._serialize(result)
            stmt = insert(UrlCache).values(url=url, result=payload, expires_at=expires_at)
            stmt = stmt.on_conflict_do_update(
                index_elements=[UrlCache.url],
                set_={"result": payload, "expires_at": expires_at},
            )
            await session.execute(stmt)
            await session.commit()
            logger.debug(f"📋 Cached analysis result for {url}")
            return True
        except Exception as e:
            try:
                await session.rollback()
            except Exception:
                pass
            logger.warning(f"⚠️ Failed to cache URL analysis: {e}")
            return False

    @staticmethod
    async def clear_expired(*, session: Optional[AsyncSession] = None) -> int:
        """Clear expired cache entries."""
        try:
            if session is None:
                return 0
            now = datetime.now(timezone.utc)
            res = await session.execute(delete(UrlCache).where(UrlCache.expires_at < now))
            await session.commit()
            count = int(res.rowcount or 0)
            if count > 0:
                logger.info(f"🧹 Cleared {count} expired cache entries")
            return count
        except Exception as e:
            try:
                await session.rollback()
            except Exception:
                pass
            logger.error(f"❌ Failed to clear expired cache: {e}")
            return 0

    @staticmethod
    async def clear_all(*, session: Optional[AsyncSession] = None) -> int:
        """Clear all cache entries."""
        try:
            if session is None:
                return 0
            res = await session.execute(delete(UrlCache))
            await session.commit()
            count = int(res.rowcount or 0)
            logger.info(f"🧹 Cleared all {count} cache entries")
            return count
        except Exception as e:
            try:
                await session.rollback()
            except Exception:
                pass
            logger.error(f"❌ Failed to clear cache: {e}")
            return 0
