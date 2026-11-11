"""
Posture analysis endpoint.

This module handles posture detection from video frames, analyzing
physical positioning and providing ergonomic recommendations.
"""

import logging
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.session import resolve_session_caller
from app.core.database import get_db
from app.models.requests import PostureAnalyzeRequest
from app.models.responses import PostureAnalysisResponse
from app.services.posture_service import PostureService
from app.services.session_service import SessionService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analyze", tags=["Analysis"])


@router.post("/posture", response_model=PostureAnalysisResponse)
async def analyze_posture(
    request: PostureAnalyzeRequest,
    caller: Tuple[Optional[Dict[str, Any]], bool] = Depends(resolve_session_caller),
    session: AsyncSession = Depends(get_db),
):
    """Analyze user posture from video frame data.

    Event persistence (when ``session_id`` is provided) enforces the Phase A
    session ownership contract via ``record_event_validated``. Authorization/
    validation rejections (401/403/404) are not swallowed. DB persistence
    failures are logged and do not fail a valid analysis response.
    """
    try:
        logger.debug("🪑 Posture analysis request")

        result = await PostureService.analyze_posture(request.frame_data)

        if request.session_id:
            posture_distraction_map = {"good": 10.0, "ok": 30.0, "poor": 70.0}
            distraction_score = posture_distraction_map.get(result.posture_status, 50.0)
            claims, clerk_configured = caller
            try:
                await SessionService.record_event_validated(
                    session_id=request.session_id,
                    event_type="posture_analysis",
                    content_type="neutral",
                    distraction_score=distraction_score,
                    claims=claims,
                    clerk_configured=clerk_configured,
                    focus_score=max(0, 100 - distraction_score),
                    session=session,
                )
            except HTTPException:
                raise
            except (RuntimeError, Exception) as e:
                logger.error(
                    "❌ Posture analysis succeeded but event persistence failed "
                    "(session_id=%s, event_type=posture_analysis): %s",
                    request.session_id,
                    e,
                )

        return PostureAnalysisResponse(
            success=True,
            analysis_type="posture",
            user_id=request.user_id,
            session_id=request.session_id,
            result=result,
        )

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"⚠️ Invalid posture analysis request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"❌ Posture analysis failed: {e}")
        raise HTTPException(status_code=500, detail="Posture analysis failed")
