"""
Screen analysis endpoint.

This module handles screen content analysis requests, providing
AI-powered classification and distraction scoring.
"""

import logging
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.session import resolve_session_caller
from app.core.database import get_db
from app.models.requests import ScreenAnalyzeRequest
from app.models.responses import ScreenAnalysisResponse
from app.services.screen_service import ScreenService
from app.services.session_service import SessionService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analyze", tags=["Analysis"])


@router.post("/screen", response_model=ScreenAnalysisResponse)
async def analyze_screen(
    request: ScreenAnalyzeRequest,
    caller: Tuple[Optional[Dict[str, Any]], bool] = Depends(resolve_session_caller),
    session: AsyncSession = Depends(get_db),
):
    """Analyze screen content for educational value and distraction level.

    Event persistence (when ``session_id`` is provided) enforces the Phase A
    session ownership contract via ``record_event_validated``. Authorization/
    validation rejections (401/403/404) are not swallowed. DB persistence
    failures are logged and do not fail a valid analysis response.
    """
    try:
        logger.debug("📸 Screen analysis request")

        result = await ScreenService.analyze_screen(request.screenshot_data)

        if request.session_id:
            claims, clerk_configured = caller
            try:
                await SessionService.record_event_validated(
                    session_id=request.session_id,
                    event_type="screen_analysis",
                    content_type=result.content_type,
                    distraction_score=result.distraction_score,
                    claims=claims,
                    clerk_configured=clerk_configured,
                    focus_score=result.focus_score,
                    session=session,
                )
            except HTTPException:
                raise
            except (RuntimeError, Exception) as e:
                logger.error(
                    "❌ Screen analysis succeeded but event persistence failed "
                    "(session_id=%s, event_type=screen_analysis): %s",
                    request.session_id,
                    e,
                )

        return ScreenAnalysisResponse(
            success=True,
            analysis_type="screen",
            user_id=request.user_id,
            session_id=request.session_id,
            result=result,
        )

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"⚠️ Invalid screen analysis request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"❌ Screen analysis failed: {e}")
        raise HTTPException(status_code=500, detail="Screen analysis failed")
