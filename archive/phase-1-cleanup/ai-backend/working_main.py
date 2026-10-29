"""
Deprecated: WorkSpace AI Backend (working_main.py).

This module is kept for backward compatibility only. It forwards to the
modular application in app/main.py. New code should import from
app.main or app.api.routes directly.

The Layer 2 YouTube classification logic has been migrated to:
  - app/services/youtube_service.py  (service layer)
  - app/api/routes/analyze_youtube.py (route layer)
  - app/models/requests.py           (YoutubeClassifyRequest)
  - app/models/responses.py          (YoutubeClassifyResponse)
"""

import os
import sys
import logging

# ── Unicode fix (Windows) ────────────────────────────────────────────────────
# Ensure UTF-8 encoding is used at every level BEFORE any imports that might
# trigger encoding issues (e.g., YVF model.py contains Hindi Unicode text).
os.environ["PYTHONUTF8"] = "1"
os.environ["PYTHONIOENCODING"] = "utf-8:replace"
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
# ─────────────────────────────────────────────────────────────────────────────

# Add ai-backend directory to sys.path for module imports
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

logger.warning(
    "⚠️  working_main.py is DEPRECATED. Use app.main instead. "
    "Layer 2 YouTube classification has been migrated to "
    "app/services/youtube_service.py and app/api/routes/analyze_youtube.py."
)

# Forward to the modular application
from app.main import app  # noqa: E402,F401

# Expose the same objects that old code might import from working_main
from app.main import get_settings  # noqa: E402,F401
from app.models.requests import YoutubeClassifyRequest  # noqa: E402,F401
from app.models.responses import YoutubeClassifyResponse  # noqa: E402,F401

# Keep the old _YoutubeClassifyRequest alias for backward compatibility
_YoutubeClassifyRequest = YoutubeClassifyRequest

# Expose the old _youtube_cache for backward compatibility
from app.services.youtube_service import _youtube_cache  # noqa: E402,F401

# Expose the old _run_yvf_classification for backward compatibility
from app.services.youtube_service import classify_video as _run_yvf_classification  # noqa: E402,F401

if __name__ == "__main__":
    import uvicorn

    settings = get_settings()

    logger.info(f"🚀 Starting WorkSpace AI Backend on port {settings.python_port}")
    logger.info("🔌 AI detection endpoints enabled")
    logger.info("📊 Session management enabled")

    uvicorn.run(
        "working_main:app",
        host="0.0.0.0",
        port=settings.python_port,
        reload=settings.debug,
        log_level=settings.log_level.lower()
    )