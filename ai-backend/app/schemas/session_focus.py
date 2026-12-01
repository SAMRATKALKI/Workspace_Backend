"""Pydantic schemas for per-session Focus Monitoring metrics.

All durations are non-negative finite seconds. Duration consistency
(non-overlapping intervals) is validated server-side:

    monitoring_duration_seconds ==
        focused_duration_seconds + away_duration_seconds + unknown_duration_seconds

Focus score, when present, must be 0..100 and is reproducible from durations.
"""

from __future__ import annotations

import math
from typing import Optional

from pydantic import BaseModel, Field, field_validator, model_validator

# Tolerance for floating-point sum checks (seconds).
DURATION_SUM_TOLERANCE_SECONDS = 0.5

FOCUS_STATUS_CHECKPOINT = "checkpoint"
FOCUS_STATUS_FINAL = "final"


def _reject_non_finite(v: Optional[float]) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, bool):
        raise ValueError("boolean is not a valid numeric value")
    if not isinstance(v, (int, float)):
        raise ValueError("must be a number")
    if not math.isfinite(float(v)):
        raise ValueError("must be a finite number (no NaN/Infinity)")
    return float(v)


class SessionFocusMetricsUpdate(BaseModel):
    """Aggregate duration payload for a checkpoint or finalization."""

    focused_duration_seconds: float = Field(..., ge=0, description="Focused duration seconds")
    away_duration_seconds: float = Field(..., ge=0, description="Away duration seconds")
    unknown_duration_seconds: float = Field(..., ge=0, description="Unknown duration seconds")
    # Optional; if provided it is validated, then recomputed server-side for storage.
    monitoring_duration_seconds: Optional[float] = Field(
        None, ge=0, description="Total monitoring duration seconds (must equal focused+away+unknown)"
    )
    # Optional; if provided it is validated, then recomputed server-side for storage.
    focus_score: Optional[float] = Field(None, ge=0, le=95, description="Final focus score 0..95 or null")

    @field_validator(
        "focused_duration_seconds",
        "away_duration_seconds",
        "unknown_duration_seconds",
        "monitoring_duration_seconds",
        "focus_score",
        mode="before",
    )
    @classmethod
    def _finite(cls, v):
        return _reject_non_finite(v)

    @model_validator(mode="after")
    def _validate_consistency(self):
        focused = float(self.focused_duration_seconds)
        away = float(self.away_duration_seconds)
        unknown = float(self.unknown_duration_seconds)
        total = focused + away + unknown

        if self.monitoring_duration_seconds is not None:
            provided = float(self.monitoring_duration_seconds)
            if abs(provided - total) > DURATION_SUM_TOLERANCE_SECONDS:
                raise ValueError(
                    "monitoring_duration_seconds must equal "
                    "focused_duration_seconds + away_duration_seconds + unknown_duration_seconds "
                    f"(got {provided}, expected ~{total})"
                )

        # If a focus score is supplied, it must match the durations (unknown excluded).
        if self.focus_score is not None:
            valid = focused + away
            if valid <= 0:
                # No valid observations => score must be null, not a number.
                raise ValueError("focus_score must be null when there is no valid (focused+away) duration")
            # range checked; reproducible vs camera-only score capped at 95; server recomputes combined score
            camera = min(95.0, max(0.0, (focused / valid) * 100.0))
            if abs(float(self.focus_score) - camera) > 1.0:
                raise ValueError(f"focus_score invalid (got {self.focus_score}, camera ~{camera})")
        return self


class SessionFocusMetricsFinalize(SessionFocusMetricsUpdate):
    """Finalization payload (same invariants; marks record final)."""

    pass


class FocusMonitoringConsentUpdate(BaseModel):
    """App-level Focus Monitoring consent (distinct from browser camera permission)."""

    consent: bool


class FocusMonitoringConsentResponse(BaseModel):
    consent: bool
    consent_at: Optional[str] = None
    # Informational only; browser permission is verified separately in the browser.
    camera_permission_note: str = (
        "Application-level consent only. Browser-level camera permission is "
        "controlled by the browser per origin and must be verified separately."
    )


class SessionFocusMetricsResponse(BaseModel):
    id: int
    session_id: str
    focus_score: Optional[float] = None
    monitoring_duration_seconds: float = 0.0
    focused_duration_seconds: float = 0.0
    away_duration_seconds: float = 0.0
    unknown_duration_seconds: float = 0.0
    status: str = FOCUS_STATUS_CHECKPOINT
    is_finalized: bool = False
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    # Part 2
    camera_focus_score: Optional[float] = None
    unique_distraction_attempts: int = 0
    enforcement_events: int = 0
    blocked_navigation_attempts: int = 0
    youtube_distraction_detections: int = 0
    successful_interventions: int = 0
    browser_penalty: float = 0.0
    points_per_unique_distraction: float = 1.0
    scoring_version: str = "v2-cap95-browser"
    telemetry_available: bool = True


# ── Browser distraction / enforcement event (Layer1/Layer2 telemetry; additive) ──
# No enforcement/classification change; only telemetry + session tagging.
class SessionBrowserEvent(BaseModel):
    """A browser distraction/enforcement event attributed to a session.

    Camera frames are NOT part of this. Only metadata. One incident counted once.
    """
    event_type: str = Field(..., max_length=64, description="raw event name e.g. DISTRACTION_DETECTED, BLOCKED_NAVIGATION, ENFORCEMENT_SUCCESS")
    event_class: str = Field(..., max_length=64, description="distraction_attempt|blocked_navigation|youtube_distraction|enforcement|successful_intervention|enforcement_event|other")
    content_type: str = Field("browser", max_length=64)
    incident_id: Optional[str] = Field(None, max_length=128, description="stable incident id reused across retries/redirects/emissions")
    dedup_key: Optional[str] = Field(None, max_length=256, description="idempotent delivery key; ON CONFLICT DO NOTHING")
    distraction_score: float = Field(0.0, ge=0, le=100)
    timestamp_ms: Optional[float] = Field(None, description="client event time (ms); server records receipt time separately")
