/* ============================================================
   FOCUS MONITORING — Focus Metrics
   Session-level duration accounting from a stream of attention states.

   Guarantees:
   - Non-overlapping time intervals; no second counted twice.
   - Monotonic clock for elapsed-time math (caller passes monotonic ms).
   - monitoring_duration = focused + away + unknown (internally consistent).
   - Focus score = focused / (focused + away) * 100; unknown EXCLUDED.
   - NULL score when no valid (focused + away) observations exist.
   - UNKNOWN is never treated as distraction.
   - Normal blinks are never away time (handled upstream; nothing added here).
   - Camera/processing failures are UNKNOWN, never away.
   - Processing gaps (tab suspension / interruption) are UNKNOWN.
   - Break periods are not monitored (pause() resets the timeline; no accumulation).
   ============================================================ */

import { FocusStates } from './focus-config.js';

export class FocusMetricsTracker {
    constructor({ sessionId = null, maxObservationGapMs = 1500 } = {}) {
        this.sessionId = sessionId;
        this.maxObservationGapMs = maxObservationGapMs;
        this.reset(sessionId);
    }

    reset(sessionId = null) {
        this.sessionId = sessionId;
        // monotonic accounting
        this._lastTimeMs = null;
        this._lastState = null;
        // accumulated durations (ms internally; seconds exposed)
        this._focusedMs = 0;
        this._awayMs = 0;
        this._unknownMs = 0;
        // restored-from-backend baseline (seconds), added to snapshot totals
        this._baselineFocusedSeconds = 0;
        this._baselineAwaySeconds = 0;
        this._baselineUnknownSeconds = 0;
        this._paused = false;
        this._startedAtMonoMs = null;
        this._wallClockStartMs = null;
    }

    /** Restore previously persisted aggregate (e.g. after dashboard refresh). Adds on top. */
    restore({ focusedDurationSeconds = 0, awayDurationSeconds = 0, unknownDurationSeconds = 0 } = {}) {
        this._baselineFocusedSeconds = _nonNeg(focusedDurationSeconds);
        this._baselineAwaySeconds = _nonNeg(awayDurationSeconds);
        this._baselineUnknownSeconds = _nonNeg(unknownDurationSeconds);
    }

    /** Begin monitoring. `monoMs` monotonic; `wallMs` wall-clock (for records only). */
    start(monoMs, wallMs = null) {
        this._paused = false;
        this._lastTimeMs = null; // no accumulation across start boundary
        this._lastState = null;
        this._startedAtMonoMs = monoMs;
        this._wallClockStartMs = wallMs;
    }

    /** Pause (e.g. break / tab hidden handled separately / not monitored). Flushes up to `monoMs`, then halts. */
    pause(monoMs) {
        if (this._paused) return;
        if (Number.isFinite(monoMs)) this._flushTo(monoMs);
        this._paused = true;
        this._lastTimeMs = null;
        this._lastState = null;
    }

    /** Resume after pause. Resets timeline so paused span is not counted. */
    resume(monoMs) {
        if (!this._paused) return;
        this._paused = false;
        this._lastTimeMs = null; // no accumulation across paused gap
        this._lastState = null;
        if (Number.isFinite(monoMs)) this._lastTimeMs = null;
    }

    /**
     * Record an attention observation at monotonic time `monoMs`.
     * Interval since previous observation attributed to the state that was active
     * during it (state at interval start). Oversized gaps -> UNKNOWN.
     */
    record(monoMs, attentionState) {
        if (this._paused) return;
        if (!Number.isFinite(monoMs)) return;
        const state = _normalize(attentionState);
        this._flushTo(monoMs); // attribute [lastTime, monoMs] to previous state
        this._lastState = state;
        this._lastTimeMs = monoMs;
    }

    /** Flush any pending interval to `monoMs`, then finalize snapshot. */
    stop(monoMs) {
        if (Number.isFinite(monoMs) && !this._paused) this._flushTo(monoMs);
        const snap = this.snapshot();
        this._lastTimeMs = null;
        this._lastState = null;
        this._paused = true;
        return snap;
    }

    /** Record an explicit UNKNOWN span (e.g. detected processing gap not via record()). */
    recordUnknownSpan(durationMs) {
        if (!Number.isFinite(durationMs) || durationMs <= 0) return;
        this._unknownMs += durationMs;
    }

    // ── snapshot ──────────────────────────────────────────────────
    snapshot() {
        const focusedMs = this._focusedMs;
        const awayMs = this._awayMs;
        const unknownMs = this._unknownMs;

        const focusedDurationSeconds = round3(this._baselineFocusedSeconds + focusedMs / 1000);
        const awayDurationSeconds = round3(this._baselineAwaySeconds + awayMs / 1000);
        const unknownDurationSeconds = round3(this._baselineUnknownSeconds + unknownMs / 1000);
        const monitoringDurationSeconds = round3(focusedDurationSeconds + awayDurationSeconds + unknownDurationSeconds);

        return {
            sessionId: this.sessionId,
            focusedDurationSeconds,
            awayDurationSeconds,
            unknownDurationSeconds,
            monitoringDurationSeconds,
            focusScore: computeFocusScore(focusedDurationSeconds, awayDurationSeconds),
            validMonitoringDurationSeconds: round3(focusedDurationSeconds + awayDurationSeconds),
            isPaused: this._paused,
        };
    }

    // ── internals ─────────────────────────────────────────────────
    _flushTo(monoMs) {
        if (this._lastTimeMs === null || this._lastState === null) return;
        let dt = monoMs - this._lastTimeMs;
        if (dt <= 0) { this._lastTimeMs = monoMs; return; }

        if (dt > this.maxObservationGapMs) {
            // Processing interruption / tab suspension / observation gap -> UNKNOWN for the gap.
            this._unknownMs += dt;
        } else {
            switch (this._lastState) {
                case FocusStates.FOCUSED: this._focusedMs += dt; break;
                case FocusStates.AWAY: this._awayMs += dt; break;
                case FocusStates.UNKNOWN: this._unknownMs += dt; break;
                default: this._unknownMs += dt; break;
            }
        }
        this._lastTimeMs = monoMs;
    }
}

/** focus_score = focused/(focused+away)*100; NULL when no valid observations. */
export function computeFocusScore(focusedDurationSeconds, awayDurationSeconds) {
    const focused = _nonNeg(focusedDurationSeconds);
    const away = _nonNeg(awayDurationSeconds);
    const valid = focused + away;
    if (valid <= 0) return null;
    let score = (focused / valid) * 100;
    if (score < 0) score = 0;
    if (score > 100) score = 100;
    return round3(score);
}

function _normalize(state) {
    if (state === FocusStates.FOCUSED) return FocusStates.FOCUSED;
    if (state === FocusStates.AWAY) return FocusStates.AWAY;
    return FocusStates.UNKNOWN;
}

function _nonNeg(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return 0;
    return n;
}

function round3(v) {
    return Math.round((v + Number.EPSILON) * 1000) / 1000;
}

export { round3 };
