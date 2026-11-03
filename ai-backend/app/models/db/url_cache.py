"""
PostgreSQL ORM model for the WorkSpace `url_cache` table.

Maps the current MongoDB `url_cache` persistence contract (WorkSpace Phase 2.3
audit) onto a PostgreSQL relational model.

Design decisions (Phase 2.4 — model design only):

- `url` is the primary key and cache key.
- `result` is stored as JSONB.
- `expires_at` is a timezone-aware PostgreSQL timestamp, indexed.

No database tables are created by this module.
"""

from datetime import datetime
from typing import Any, Dict

from sqlalchemy import String
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base


class UrlCache(Base):
    """PostgreSQL ORM model for URL analysis caching."""

    __tablename__ = "url_cache"

    url: Mapped[str] = mapped_column(String, primary_key=True, nullable=False)
    result: Mapped[Dict[str, Any]] = mapped_column(JSONB, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, index=True
    )
