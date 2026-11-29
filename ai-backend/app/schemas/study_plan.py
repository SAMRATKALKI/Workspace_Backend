"""Schemas for timetable / study plan template and daily plan APIs."""

from __future__ import annotations

from datetime import date
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class TimetableColumnInput(BaseModel):
    column_key: str = Field(..., min_length=1, max_length=64)
    label: str = Field(..., min_length=1, max_length=255)
    position: int = Field(0, ge=0)
    config: Optional[Dict[str, Any]] = None


class TemplateCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    columns: List[TimetableColumnInput] = Field(default_factory=list)


class TemplateUpdateRequest(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    columns: Optional[List[TimetableColumnInput]] = None


class DailyPlanEntryInput(BaseModel):
    entry_type: Optional[str] = Field(None, max_length=32)
    start_time: Optional[str] = Field(None, max_length=16)
    end_time: Optional[str] = Field(None, max_length=16)
    cells: Dict[str, Any] = Field(default_factory=dict)
    position: int = Field(0, ge=0)
    # Preserve authoritative completion; omission must not reset to pending.
    completed: bool = Field(default=False)


class DailyPlanCreateRequest(BaseModel):
    plan_date: date
    template_id: Optional[str] = None
    entries: List[DailyPlanEntryInput] = Field(default_factory=list)


class DailyPlanUpdateRequest(BaseModel):
    entries: Optional[List[DailyPlanEntryInput]] = None
