"""
YouTube Video Classification Service for WorkSpace AI Backend.

This module manages in-process video classification using the
Youtube-Video-Filter (YVF) ANN classifier. It handles:
- Lazy-loading of the YVF model.py with UTF-8 source compilation
- CWD switching to Youtube-Video-Filter/ so joblib/keras relative paths resolve
- Stdout buffering to prevent Windows cp1252 UnicodeEncodeError on Hindi/emoji video titles
- In-process per-video-id caching
- Category mapping: "educational content" -> EDUCATION_WORK, else -> DISTRACTION
- Error -> ERROR (fail-open contract)
"""

import logging
import os
import sys
import io
from pathlib import Path
import importlib.util

logger = logging.getLogger(__name__)

# Module-level cache for per-video classification results.
_youtube_cache: dict = {}

_youtube_classifier_fn = None
_youtube_working_dir: str = None


def _get_classifier():
    """
    Lazy-import the YVF dataGatherer function.

    The YVF repo lives at ../Youtube-Video-Filter/ relative to the ai-backend
    directory. We use Path.resolve().parents[3] to navigate from
    app/services/youtube_service.py up to the workspace root, then into
    Youtube-Video-Filter/model.py.

    Returns the dataGatherer function or raises FileNotFoundError if the
    model.py is missing.
    """
    global _youtube_classifier_fn, _youtube_working_dir

    if _youtube_classifier_fn is not None:
        return _youtube_classifier_fn, _youtube_working_dir

    # Resolve path: from ai-backend/app/services/youtube_service.py
    # parents[0] = app/, parents[1] = ai-backend/, parents[2] = monorepo root,
    # parents[3] = workspace root parent.
    # The plan specifies parents[3] / "Youtube-Video-Filter" / "model.py"
    yvf_model_path = Path(__file__).resolve().parents[3] / "Youtube-Video-Filter" / "model.py"

    if not yvf_model_path.exists():
        raise FileNotFoundError(
            f"YVF model.py not found at {yvf_model_path}. "
            "Ensure the Youtube-Video-Filter directory is present."
        )

    # Change working directory temporarily so that relative paths used by
    # YVF (e.g. 'column_transformer.joblib', 'nltk_data/') resolve correctly.
    original_cwd = os.getcwd()
    yvf_dir = str(yvf_model_path.parent)
    os.chdir(yvf_dir)
    try:
        # Read and compile the model file explicitly as UTF-8 so Windows does
        # not try to parse it as cp1252.
        source = yvf_model_path.read_text(encoding="utf-8")
        code = compile(source, str(yvf_model_path), "exec")

        # Execute into a fresh module dict so YVF globals don't leak out.
        yvf_module = {}
        exec(code, yvf_module)  # noqa: S102

        # Cache the dataGatherer function and its working directory.
        _youtube_classifier_fn = yvf_module["dataGatherer"]
        _youtube_working_dir = str(yvf_model_path.parent)
        logger.info("[WorkSpace][L2] YVF classifier loaded successfully")
    finally:
        os.chdir(original_cwd)

    return _youtube_classifier_fn, _youtube_working_dir


def classify_video(video_id: str) -> dict:
    """
    Run YVF classification for a single video ID.

    Args:
        video_id: 11-character YouTube video ID (e.g. "dMG_ROukJ0w").

    Returns:
        dict with keys:
        - "classification": "EDUCATION_WORK" | "DISTRACTION" | "ERROR"
        - "raw_result": str | None   (original YVF output string)
        - "error": str | None        (description if classification failed)
        - "cached": bool             (True if result served from cache)
    """
    global _youtube_cache

    # Check in-process cache first.
    if video_id in _youtube_cache:
        cached = _youtube_cache[video_id]
        logger.info(f"[WorkSpace][L2] Cache hit for video_id={video_id}: {cached['classification']}")
        return {
            "classification": cached["classification"],
            "raw_result": cached.get("raw_result"),
            "error": None,
            "cached": True
        }

    # Load classifier lazily.
    try:
        classifier_fn, working_dir = _get_classifier()
    except (FileNotFoundError, ImportError) as exc:
        logger.error(f"[WorkSpace][L2] YVF classifier load failed: {exc}")
        return {
            "classification": "ERROR",
            "raw_result": None,
            "error": f"Classifier load failed: {exc}",
            "cached": False
        }

    # Execute classifier inside a CWD context and capture stdout so that
    # YVF's print() calls with non-ASCII video titles (Hindi, emojis) do
    # not raise cp1252 UnicodeEncodeError on Windows.
    original_cwd = os.getcwd()
    _buf = io.StringIO()
    _old_stdout = sys.stdout
    try:
        os.chdir(working_dir)
        sys.stdout = _buf
        raw_result = classifier_fn(video_id)
    finally:
        sys.stdout = _old_stdout
        os.chdir(original_cwd)
    _yvf_print_output = _buf.getvalue().strip()
    if _yvf_print_output:
        logger.debug(f"[WorkSpace][L2] YVF stdout: {_yvf_print_output}")

    # If YVF returned None (YouTube API failure or transcript unavailable).
    if raw_result is None:
        logger.warning(f"[WorkSpace][L2] YVF returned None for video_id={video_id}")
        return {
            "classification": "ERROR",
            "raw_result": None,
            "error": "YVF returned None (YouTube API error or transcript unavailable)",
            "cached": False
        }

    # Map YVF string output to WorkSpace classification.
    # Verified from model.py L355-359:
    #   Educational: "The video {id} is an Educational content"
    #   Not educational: "Video {id} does not seem to be an educational content."
    raw_lower = str(raw_result).lower()
    if "educational content" in raw_lower and "does not seem" not in raw_lower:
        classification = "EDUCATION_WORK"
    else:
        classification = "DISTRACTION"

    # Cache successful (non-error) results only, so errors can be retried.
    if classification != "ERROR":
        _youtube_cache[video_id] = {
            "classification": classification,
            "video_id": video_id,
            "raw_result": str(raw_result),
            "error": None
        }

    logger.info(
        f"[WorkSpace][L2] Classification complete: video_id={video_id} "
        f"→ {classification}"
    )

    return {
        "classification": classification,
        "raw_result": str(raw_result),
        "error": None,
        "cached": False
    }