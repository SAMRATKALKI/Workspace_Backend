"""
Focus analysis endpoint.

This module handles focus detection from video frames, analyzing
user attention and concentration levels.
"""

import logging
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.session import resolve_session_caller
from app.core.database import get_db
from app.models.requests import FocusAnalyzeRequest
from app.models.responses import FocusAnalysisResponse
from app.services.focus_service import FocusService
from app.services.session_service import SessionService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analyze", tags=["Analysis"])


@router.post("/focus", response_model=FocusAnalysisResponse)
async def analyze_focus(
    request: FocusAnalyzeRequest,
    caller: Tuple[Optional[Dict[str, Any]], bool] = Depends(resolve_session_caller),
    session: AsyncSession = Depends(get_db),
):
    """Analyze user focus from video frame data.

    Event persistence (when ``session_id`` is provided) enforces the Phase A
    session ownership contract via ``record_event_validated``. Authorization/
    validation rejections (401/403/404) are not swallowed. DB persistence
    failures are logged and do not fail a valid analysis response.
    """
    try:
        logger.debug("👁️ Focus analysis request")

        result = await FocusService.analyze_focus(request.frame_data)

        if request.session_id:
            claims, clerk_configured = caller
            try:
                await SessionService.record_event_validated(
                    session_id=request.session_id,
                    event_type="focus_analysis",
                    content_type=result.content_type,
                    distraction_score=result.distraction_score,
                    claims=claims,
                    clerk_configured=clerk_configured,
                    focus_score=result.focus_score,
                    fatigue_score=result.fatigue_score,
                    session=session,
                )
            except HTTPException:
                raise
            except (RuntimeError, Exception) as e:
                logger.error(
                    "❌ Focus analysis succeeded but event persistence failed "
                    "(session_id=%s, event_type=focus_analysis): %s",
                    request.session_id,
                    e,
                )

        return FocusAnalysisResponse(
            success=True,
            analysis_type="focus",
            user_id=request.user_id,
            session_id=request.session_id,
            result=result,
        )

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"⚠️ Invalid focus analysis request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"❌ Focus analysis failed: {e}")
        raise HTTPException(status_code=500, detail="Focus analysis failed")
