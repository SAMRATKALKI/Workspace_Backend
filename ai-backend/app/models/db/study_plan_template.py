"""
PostgreSQL ORM models for reusable study plan templates.

Templates store reusable grid structure (columns/config), not daily task data.
Max 5 templates per user is enforced transactionally in the service layer.
"""

import uuid
from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base


class StudyPlanTemplate(Base):
    """Reusable timetable/grid template owned by a user."""

    __tablename__ = "study_plan_templates"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    user: Mapped["User"] = relationship(back_populates="study_plan_templates")
    columns: Mapped[List["TimetableColumn"]] = relationship(
        back_populates="template",
        cascade="all, delete-orphan",
        order_by="TimetableColumn.position",
    )
    daily_plans: Mapped[List["DailyStudyPlan"]] = relationship(back_populates="template")


class TimetableColumn(Base):
    """Column definition for a reusable study plan template."""

    __tablename__ = "timetable_columns"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    template_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("study_plan_templates.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    column_key: Mapped[str] = mapped_column(String(64), nullable=False)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    config: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSONB, nullable=True)

    template: Mapped["StudyPlanTemplate"] = relationship(back_populates="columns")
