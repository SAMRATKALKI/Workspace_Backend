"""
Layer 2 diagnostic event endpoint (debug only).

This module exists solely so that Layer 2 runtime events emitted by the
Chrome extension (classification results, enforcement outcomes) are visible
in the FastAPI terminal log while observing real browser behaviour.

Architecture rules honoured here:
  - The backend does NOT own Layer 2 state or enforcement decisions.
  - The Chrome extension is the source of truth for classification state,
    the latest educational restore target, and redirect outcomes.
  - This endpoint only validates + logs + acknowledges. It never decides,
    never redirects, never stores or modifies the educational target, and
    never persists anything to a database.

Endpoint:
  POST /debug/layer2/event
  { "event": "EDUCATION_STORED",
    "video_id": "nIB9BQwo01g",
    "url": "https://www.youtube.com/watch?v=nIB9BQwo01g",
    "tab_id": 123,
    "timestamp": 1762180000000 }

Response:
  { "success": true }

Failure of this endpoint MUST NOT affect enforcement. The extension calls it
fire-and-forget and ignores the result.
"""

import logging
from typing import Optional
from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/debug", tags=["Debug"])

# Diagnostic event contract (Layer 2 only). Keep small and explicit.
LAYER2_EVENTS = {
    "EDUCATION_STORED": "EDUCATION_STORED",
    "DISTRACTION_DETECTED": "DISTRACTION_DETECTED",
    "ENFORCEMENT": "ENFORCEMENT",
    "ENFORCEMENT_SUCCESS": "ENFORCEMENT_SUCCESS",
    "ENFORCEMENT_FAILED": "ENFORCEMENT_FAILED",
    "ENFORCEMENT_SKIPPED": "ENFORCEMENT_SKIPPED",
    "STALE_RESULT": "STALE_RESULT",
    "CLASSIFICATION_ERROR": "CLASSIFICATION_ERROR",
    # Additional required traceability events
    "YOUTUBE_NAVIGATION_DETECTED": "YOUTUBE_NAVIGATION_DETECTED",
    "VIDEO_ID_EXTRACTED": "VIDEO_ID_EXTRACTED",
    "CLASSIFICATION_STARTED": "CLASSIFICATION_STARTED",
    "CLASSIFICATION_RESPONSE_RECEIVED": "CLASSIFICATION_RESPONSE_RECEIVED",
    "CLASSIFICATION_STALE_RESPONSE_IGNORED": "CLASSIFICATION_STALE_RESPONSE_IGNORED",
    "EDUCATIONAL_TARGET_UPDATED": "EDUCATIONAL_TARGET_UPDATED",
    "RESTORE_TARGET_SELECTED": "RESTORE_TARGET_SELECTED",
    "ENFORCEMENT_STARTED": "ENFORCEMENT_STARTED",
}

# Reasons that may accompany an ENFORCEMENT_SKIPPED event.
# Listed for documentation/visibility; the endpoint does not reject unknown reasons.
#   NO_EDUCATIONAL_YOUTUBE_TARGET  - no educational video has been classified yet
#   INVALID_EDUCATIONAL_TARGET     - stored target failed URL/video-ID validation
#   TARGET_IS_CURRENT_VIDEO        - the only target is the distraction itself
LAYER2_SKIP_REASONS = (
    "NO_EDUCATIONAL_YOUTUBE_TARGET",
    "INVALID_EDUCATIONAL_TARGET",
    "TARGET_IS_CURRENT_VIDEO",
)

# Only these fields are ever written to the terminal log.
LOG_FIELDS = (
    "video_id",
    "url",
    "from_url",
    "target_url",
    "tab_id",
    "action",
    "reason",
    "error",
)


class Layer2EventRequest(BaseModel):
    """Diagnostic event payload reported by the Chrome extension."""

    event: str = Field(..., description="Layer 2 event name")
    video_id: Optional[str] = Field(None, description="YouTube video ID")
    url: Optional[str] = Field(None, description="URL the event relates to")
    from_url: Optional[str] = Field(None, description="Distraction URL (enforcement)")
    target_url: Optional[str] = Field(None, description="Educational target URL (enforcement)")
    tab_id: Optional[int] = Field(None, description="Chrome tab ID")
    action: Optional[str] = Field(None, description="Enforcement action (e.g. REDIRECT)")
    reason: Optional[str] = Field(None, description="Reason for skip/failure/stale")
    error: Optional[str] = Field(None, description="Error message")
    timestamp: Optional[int] = Field(None, description="Client-side event timestamp (ms)")

    @field_validator("event")
    @classmethod
    def validate_event(cls, v):
        """Only known Layer 2 diagnostic events are accepted."""
        if v not in LAYER2_EVENTS:
            raise ValueError(
                f"Unknown Layer 2 event '{v}'. "
                f"Expected one of: {', '.join(LAYER2_EVENTS)}"
            )
        return v


class Layer2EventResponse(BaseModel):
    """Minimal acknowledgement. Carries no Layer 2 decision."""

    success: bool = True


@router.post("/layer2/event", response_model=Layer2EventResponse)
async def layer2_event(request: Layer2EventRequest):
    """
    Log a Layer 2 diagnostic event to the backend terminal.

    The handler is intentionally side-effect free: it validates the payload,
    formats one labeled block into the server log, and acknowledges.
    """
    lines = [f"[Layer2][{request.event}]"]
    for field in LOG_FIELDS:
        value = getattr(request, field, None)
        if value is None or value == "":
            continue
        lines.append(f"{field}={value}")

    try:
        # Multiline block so each field is easy to read in the terminal.
        logger.info("\n".join(lines))
    except Exception as exc:  # pragma: no cover - logging must never fail the request
        logger.error(f"[Layer2][LOGGING_ERROR] error={exc}")

    return Layer2EventResponse(success=True)
