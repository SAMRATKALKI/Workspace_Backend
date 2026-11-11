"""
Tab analysis endpoint.

This module handles tab content classification, focusing on educational
content detection and distraction scoring without making blocking decisions.
"""

import logging
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes.session import resolve_session_caller
from app.core.database import get_db
from app.models.requests import TabAnalyzeRequest
from app.models.responses import TabAnalysisResponse
from app.services.session_service import SessionService
from app.services.tab_service import TabService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analyze", tags=["Analysis"])


@router.post("/tab", response_model=TabAnalysisResponse)
async def analyze_tab(
    request: TabAnalyzeRequest,
    caller: Tuple[Optional[Dict[str, Any]], bool] = Depends(resolve_session_caller),
    session: AsyncSession = Depends(get_db),
):
    """Analyze tab content for educational value and distraction level.

    Event persistence (when ``session_id`` is provided) enforces the Phase A
    session ownership contract: caller identity is resolved via
    ``resolve_session_caller``; the target session must exist and belong to
    the caller (guest or verified Clerk identity). Client-supplied ``user_id``
    is never used for ownership. Ownership/authorization rejections (401/403/404)
    are not swallowed. Database persistence failures are logged and do not
    convert a valid analysis result into an analysis failure, but the event is
    not misreported as persisted (contract preserved; logged explicitly).
    """
    try:
        logger.debug(f"🔍 Tab analysis request: {request.url}")

        result = await TabService.analyze_tab(request.url, request.title, session=session)

        if request.session_id:
            claims, clerk_configured = caller
            try:
                await SessionService.record_event_validated(
                    session_id=request.session_id,
                    event_type="tab_analysis",
                    content_type=result.content_type,
                    distraction_score=result.distraction_score,
                    claims=claims,
                    clerk_configured=clerk_configured,
                    focus_score=result.focus_score,
                    session=session,
                )
            except HTTPException:
                # Ownership/authorization/validation failures must not be swallowed.
                raise
            except (RuntimeError, Exception) as e:
                logger.error(
                    "❌ Tab analysis succeeded but event persistence failed "
                    "(session_id=%s, event_type=tab_analysis): %s",
                    request.session_id,
                    e,
                )

        return TabAnalysisResponse(
            success=True,
            analysis_type="browser_tab",
            result=result,
        )

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"⚠️ Invalid tab analysis request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"❌ Tab analysis failed: {e}")
        raise HTTPException(status_code=500, detail="Tab analysis failed")
