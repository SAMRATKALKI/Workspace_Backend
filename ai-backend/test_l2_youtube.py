#!/usr/bin/env python3
"""
Unit and integration tests for WorkSpace Layer 2: YouTube Video Classifier.

Tests verify:
1. Input Contract: Only 11-character video IDs accepted; full URLs or empty IDs rejected with 400.
2. Category Mapping:
   - YVF "is an Educational content" -> EDUCATION_WORK
   - YVF "does not seem to be an educational content" -> DISTRACTION
   - Any non-educational string -> DISTRACTION
3. In-process Caching: Repeated requests return cached result.
4. Failure Handling: API/classifier failures return ERROR (fail-open contract).
"""

import sys
import os
import asyncio
from pathlib import Path
from unittest.mock import patch, MagicMock

# Add working directory to sys.path
ai_backend_dir = Path(__file__).parent
sys.path.insert(0, str(ai_backend_dir))

from fastapi import HTTPException
from working_main import (
    analyze_youtube,
    _YoutubeClassifyRequest,
    _youtube_cache,
    _run_yvf_classification
)

def test_input_contract_empty_id():
    """Verify that an empty video_id is rejected with 400."""
    try:
        asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id="")))
        assert False, "Expected HTTPException 400"
    except HTTPException as e:
        assert e.status_code == 400, f"Expected 400, got {e.status_code}"
        print("[PASS] Empty video_id returns 400")

def test_input_contract_full_url_rejected():
    """Verify that a full URL instead of video ID is rejected with 400."""
    try:
        asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id="https://www.youtube.com/watch?v=dMG_ROukJ0w")))
        assert False, "Expected HTTPException 400"
    except HTTPException as e:
        assert e.status_code == 400, f"Expected 400, got {e.status_code}"
        print("[PASS] Full URL instead of video_id is rejected with 400")

def test_category_mapping_educational():
    """Verify that YVF Educational output maps to EDUCATION_WORK."""
    video_id = "testEdu1111"
    _youtube_cache.pop(video_id, None)

    fake_yvf_output = f"The video {video_id} is an Educational content"
    with patch("working_main._yvf_classifier_fn", return_value=fake_yvf_output):
        with patch("working_main._yvf_working_dir", str(ai_backend_dir)):
            data = asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id=video_id)))
            assert data["classification"] == "EDUCATION_WORK", f"Expected EDUCATION_WORK, got {data['classification']}"
            assert data["video_id"] == video_id
            assert data["success"] is True
            assert data["cached"] is False
            print("[PASS] Educational content maps to EDUCATION_WORK")

def test_category_mapping_distraction():
    """Verify that YVF non-educational output maps to DISTRACTION."""
    video_id = "testDis2222"
    _youtube_cache.pop(video_id, None)

    fake_yvf_output = f"Video {video_id} does not seem to be an educational content."
    with patch("working_main._yvf_classifier_fn", return_value=fake_yvf_output):
        with patch("working_main._yvf_working_dir", str(ai_backend_dir)):
            data = asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id=video_id)))
            assert data["classification"] == "DISTRACTION", f"Expected DISTRACTION, got {data['classification']}"
            assert data["video_id"] == video_id
            assert data["success"] is True
            print("[PASS] Non-educational content maps to DISTRACTION")

def test_caching_behavior():
    """Verify that repeated requests for the same video ID use the cache."""
    video_id = "testCch3333"
    _youtube_cache.pop(video_id, None)

    fake_yvf_output = f"The video {video_id} is an Educational content"
    with patch("working_main._yvf_classifier_fn", return_value=fake_yvf_output):
        with patch("working_main._yvf_working_dir", str(ai_backend_dir)):
            # First request: cached=False
            r1 = asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id=video_id)))
            assert r1["cached"] is False

            # Second request: cached=True
            r2 = asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id=video_id)))
            assert r2["cached"] is True
            assert r2["classification"] == "EDUCATION_WORK"
            print("[PASS] Second request served from cache")

def test_failure_handling_fail_open():
    """Verify that when YVF returns None (API error), response is ERROR with success=False."""
    video_id = "testErr4444"
    _youtube_cache.pop(video_id, None)

    with patch("working_main._yvf_classifier_fn", return_value=None):
        with patch("working_main._yvf_working_dir", str(ai_backend_dir)):
            data = asyncio.run(analyze_youtube(_YoutubeClassifyRequest(video_id=video_id)))
            assert data["classification"] == "ERROR"
            assert data["success"] is False
            assert data["error"] is not None
            print("[PASS] Classifier failure returns classification=ERROR for client fail-open")

if __name__ == "__main__":
    print("\nRunning WorkSpace Layer 2 YouTube Backend Tests...\n")
    test_input_contract_empty_id()
    test_input_contract_full_url_rejected()
    test_category_mapping_educational()
    test_category_mapping_distraction()
    test_caching_behavior()
    test_failure_handling_fail_open()
    print("\nSUCCESS: All Layer 2 Backend tests passed successfully!")
