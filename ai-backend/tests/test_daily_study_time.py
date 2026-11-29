"""Feature 3: daily study-time analytics (Consistency Over Time heatmap)."""

from __future__ import annotations

import sys
from pathlib import Path

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

from app.services.session_service import (  # noqa: E402
    SessionService,
    _completion_level,
    _quartile_thresholds,
    _quantile,
)


def test_completion_level_zero_is_zero():
    assert _completion_level(0, None, {"q1": 1, "q2": 2, "q3": 3}) == 0
    assert _completion_level(0, 60, {"q1": 1, "q2": 2, "q3": 3}) == 0


def test_target_based_levels():
    T = 60
    q = {"q1": 0.0, "q2": 0.0, "q3": 0.0}
    assert _completion_level(1, T, q) == 1          # 0 < m < 0.5T
    assert _completion_level(29, T, q) == 1
    assert _completion_level(30, T, q) == 2         # 0.5T <= m < T
    assert _completion_level(59, T, q) == 2
    assert _completion_level(60, T, q) == 3         # m == T
    assert _completion_level(61, T, q) == 4         # m > T


def test_quartile_levels():
    q = _quartile_thresholds([1.0, 2.0, 3.0, 4.0])
    assert q["q1"] == 1.75
    assert q["q2"] == 2.5
    assert q["q3"] == 3.25
    assert _completion_level(1, None, q) == 1
    assert _completion_level(2, None, q) == 2
    assert _completion_level(3, None, q) == 3
    assert _completion_level(4, None, q) == 4
    assert _completion_level(99, None, q) == 4


def test_quantile_single_value():
    assert _quantile([5.0], 0.25) == 5.0
    assert _quantile([], 0.5) == 0.0


def test_no_target_no_nonzero_all_zero():
    # no target, no nonzero days -> all level 0 handled by caller; here m=0
    assert _completion_level(0, None, {"q1": 0.0, "q2": 0.0, "q3": 0.0}) == 0


def test_session_service_exposes_methods():
    assert hasattr(SessionService, "get_daily_study_time")
    assert hasattr(SessionService, "_completion_level")
    assert hasattr(SessionService, "_quartile_thresholds")
