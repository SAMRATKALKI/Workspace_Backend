"""
PostgreSQL ORM model for the WorkSpace `study_goals` table.

One current mutable goal per user (no historical tracking in this phase).
"""

import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import CheckConstraint, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import TIMESTAMP, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base


class StudyGoal(Base):
    """Current mutable study goal for an internal user (1:1)."""

    __tablename__ = "study_goals"
    __table_args__ = (
        CheckConstraint(
            "target_daily_minutes > 0", name="ck_study_goals_target_positive"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    target_daily_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    preferred_study_time: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    primary_motivation: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    custom_motivation: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    user: Mapped["User"] = relationship(back_populates="study_goal")
