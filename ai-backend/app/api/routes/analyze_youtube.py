"""
YouTube video classification endpoint (Layer 2).

This module handles YouTube video classification requests using the
Youtube-Video-Filter (YVF) ANN classifier. It wraps the classifier
service and provides the standardized response format expected by
the Chrome extension.

Accepted input:
  POST /analyze/youtube
  { "video_id": "dMG_ROukJ0w" }

Response:
  { "success": bool,
    "classification": "EDUCATION_WORK"|"DISTRACTION"|"ERROR",
    "video_id": "dMG_ROukJ0w",
    "raw_result": "<YVF output string>",    # original YVF output string
    "error": null | "<message>",           # null if no error
    "cached": bool }
"""

import logging
from fastapi import APIRouter, HTTPException
from app.models.requests import YoutubeClassifyRequest
from app.models.responses import YoutubeClassifyResponse
from app.services.youtube_service import classify_video

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analyze", tags=["Analysis"])


@router.post("/youtube", response_model=YoutubeClassifyResponse)
async def analyze_youtube(request: YoutubeClassifyRequest):
    """
    WorkSpace Layer 2: YouTube video classification.

    Accepts a YouTube video ID (NOT the full URL) and returns whether the
    video is educational or a distraction, using the Youtube-Video-Filter
    ANN classifier.

    Request:
        { "video_id": "dMG_ROukJ0w" }

    Response (success):
        {
            "success": true,
            "classification": "EDUCATION_WORK" | "DISTRACTION",
            "video_id": "dMG_ROukJ0w",
            "raw_result": "<YVF output string>",
            "error": null,
            "cached": false
        }

    Response (classifier error — fail-open):
        {
            "success": false,
            "classification": "ERROR",
            "video_id": "...",
            "raw_result": null,
            "error": "<description>"
        }

    Failure policy:
        When the classifier is unavailable or returns an error, the response
        carries classification="ERROR". The Chrome extension treats ERROR as
        ALLOW (fail-open), consistent with the Layer 3 not-yet-implemented
        allow-through behaviour.
    """
    video_id = request.video_id

    # Run classification via the unified service
    try:
        result = classify_video(video_id)
    except Exception as exc:
        logger.error(f"[WorkSpace][L2] Unexpected error classifying video_id={video_id}: {exc}")
        result = {
            "classification": "ERROR",
            "raw_result": None,
            "error": f"Unexpected classifier error: {exc}",
            "cached": False
        }

    classification = result.get("classification")
    success = classification != "ERROR"

    # Build response consistent with YVF model output mapping
    response = {
        "success": success,
        "classification": classification,
        "video_id": video_id,
        "raw_result": result.get("raw_result"),
        "error": result.get("error"),
        "cached": result.get("cached", False),
    }

    return YoutubeClassifyResponse(**response)