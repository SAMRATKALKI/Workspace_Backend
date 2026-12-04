/* ============================================================
   DASHBOARD — Session Timer Component (Live Session Countdown)

   Pure read-model. Backend-persisted timestamps are the SINGLE timer
   authority. We render `HH:MM:SS` remaining + circular blue progress
   every 1s WITHOUT per-second API requests. Never a second timer
   authority. Never uses `timetable.scheduled_end`; uses backend
   `session_end` (effective deadline) / `start_time` + `goal_minutes`.

   States: loading | active | completed | break | idle | error
   ============================================================ */

const RADIUS = 80;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS; // ~502.65

let _timerInterval = null;

/**
 * @param {HTMLElement} container
 * @param {import('../contracts/DashboardContracts.js').TimerState} timerState
 * @param {Function} [onTick]
 */
export function renderSessionTimer(container, timerState, onTick) {
    if (!container) return;

    destroySessionTimer();

    const state = _normalizeState(timerState);
    _renderSkeleton(container, state);
    _updateUI(container, state);

    // Only an active session ticks. 1s is RENDER-only; no API per second.
    if (state.status === 'active' && state.deadlineMs != null) {
        _timerInterval = setInterval(() => {
            const cur = _readLiveState(container, timerState);
            _updateUI(container, cur);
            if (onTick) onTick();
            // When countdown reaches zero we stop rendering; resync is owned by
            // dashboardService synchronization (not a second timer authority).
            if (cur.remainingSeconds <= 0) {
                clearInterval(_timerInterval);
                _timerInterval = null;
                _updateUI(container, _normalizeState(timerState));
            }
        }, 1000);
    }
}

/** Clears timer intervals to avoid leaks. */
export function destroySessionTimer() {
    if (_timerInterval !== null) {
        clearInterval(_timerInterval);
        _timerInterval = null;
    }
}

// ── Private ──────────────────────────────────────────────────

function _normalizeState(timerState) {
    const t = timerState || {};
    const deadlineMs = Number.isFinite(t.deadlineMs) ? t.deadlineMs
        : (t.sessionEndMs != null ? Number(t.sessionEndMs) : null);
    const startMs = Number.isFinite(t.startMs) ? t.startMs : null;
    const totalSeconds = Number.isFinite(t.totalSeconds) && t.totalSeconds > 0
        ? t.totalSeconds
        : (deadlineMs != null && startMs != null ? Math.max(0, (deadlineMs - startMs) / 1000) : 0);

    let status = t.status || (t.isRunning ? 'active' : 'idle');
    if (t.error) status = 'error';
    if (t.isLoading) status = 'loading';

    return {
        status,
        deadlineMs,
        startMs,
        totalSeconds,
        sessionId: t.sessionId || null,
        message: t.message || null,
        // serverTime offset (ms) applied to Date.now(); recompute remaining.
        serverOffsetMs: Number.isFinite(t.serverOffsetMs) ? t.serverOffsetMs : 0,
        // Actual session end (NOT scheduled timetable end). Displayed as chip.
        sessionEnd: t.sessionEnd || null,
        sessionEndMs: Number.isFinite(t.sessionEndMs)
            ? t.sessionEndMs
            : (Number.isFinite(deadlineMs) ? deadlineMs : null)
    };
}

function _readLiveState(container, original) {
    // Recompute from persisted snapshot every tick; never decrement stored remaining.
    const state = _normalizeState(original);
    return { ...state, remainingSeconds: _remainingSeconds(state, Date.now()) };
}

function _remainingSeconds(state, nowMs) {
    if (state.deadlineMs == null) return 0;
    const effectiveNow = nowMs + (state.serverOffsetMs || 0);
    return Math.max(0, Math.ceil((state.deadlineMs - effectiveNow) / 1000));
}

function _progress(state, nowMs) {
    if (state.deadlineMs == null || state.startMs == null) return 0;
    const planned = state.deadlineMs - state.startMs;
    if (planned <= 0) return 1;
    const effectiveNow = nowMs + (state.serverOffsetMs || 0);
    const elapsed = effectiveNow - state.startMs;
    const p = elapsed / planned;
    return Math.min(1, Math.max(0, p));
}

function _renderSkeleton(container, state) {
    container.innerHTML = `
        <section class="db-section db-timer" aria-label="Session Timer" data-status="${state.status}">
            <div class="db-timer-header">
                <span class="db-timer-title">SESSION TIMER</span>
                <svg class="db-timer-expand-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                </svg>
            </div>

            <div class="db-timer-circle-wrapper">
                <svg class="db-timer-svg" width="200" height="200" viewBox="0 0 200 200" role="timer" aria-live="off">
                    <circle cx="100" cy="100" r="${RADIUS}" class="db-timer-track" stroke-width="8" />
                    <circle
                        cx="100" cy="100" r="${RADIUS}"
                        class="db-timer-progress"
                        stroke-width="8"
                        stroke-linecap="round"
                        stroke-dasharray="${CIRCUMFERENCE}"
                        stroke-dashoffset="${CIRCUMFERENCE}"
                        transform="rotate(-90 100 100)"
                        id="dbTimerProgressCircle"
                    />
                </svg>
                <div class="db-timer-content">
                    <span class="db-timer-digits" id="dbTimerDigits">00:00:00</span>
                    <span class="db-timer-sub" id="dbTimerSub">REMAINING</span>
                </div>
            </div>

            <div class="db-timer-chip-container" id="dbTimerStatus" data-status="${state.status}">
                <div class="db-timer-chip">
                    <span class="db-timer-chip-bell" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                        </svg>
                    </span>
                    <span id="dbTimerEnd" class="db-timer-end"></span>
                </div>
            </div>
        </section>
    `;
}

function _updateUI(container, state) {
    const digits = container.querySelector('#dbTimerDigits');
    const sub = container.querySelector('#dbTimerSub');
    const circle = container.querySelector('#dbTimerProgressCircle');
    const statusEl = container.querySelector('#dbTimerStatus');
    const endEl = container.querySelector('#dbTimerEnd');
    const section = container.querySelector('.db-timer');

    const nowMs = Date.now();
    const remaining = _remainingSeconds(state, nowMs);
    const progress = _progress(state, nowMs);

    let status = state.status;
    let digitsText = _formatTime(remaining);
    let subText = 'REMAINING';
    let statusLabel = '';

    switch (status) {
        case 'loading':
            digitsText = '00:00:00'; subText = 'LOADING'; statusLabel = 'Loading session…';
            break;
        case 'error':
            digitsText = '00:00:00'; subText = 'ERROR'; statusLabel = state.message || 'Could not load session';
            break;
        case 'completed':
            digitsText = '00:00:00'; subText = 'FINISHED'; statusLabel = 'Session complete';
            break;
        case 'break':
            digitsText = '00:00:00'; subText = 'BREAK'; statusLabel = 'On break — not an active session';
            break;
        case 'idle':
            digitsText = '00:00:00'; subText = 'NO SESSION'; statusLabel = 'No active session';
            break;
        case 'active':
        default:
            if (remaining <= 0) {
                // Countdown reached zero locally; backend reconciliation will
                // flip to completed on resync. We do not fabricate a session.
                digitsText = '00:00:00';
            }
            break;
    }

    if (digits) digits.textContent = digitsText;
    if (sub) sub.textContent = subText;
    if (endEl) endEl.textContent = _endChipText(status, state);
    if (statusEl) statusEl.dataset.status = status;
    if (section) section.dataset.status = status;

    if (circle) {
        const strokeOffset = CIRCUMFERENCE * (1 - (status === 'active' ? progress : (status === 'completed' ? 1 : 0)));
        circle.style.strokeDashoffset = strokeOffset;
    }
}

function _endChipText(status, state) {
    // No active session: NO SESSION, not a fake end time.
    if (status !== 'active' && status !== 'completed') {
        return status === 'idle' ? 'NO SESSION' : '';
    }
    const raw = state.sessionEnd || null;
    if (raw) {
        const t = Date.parse(raw);
        if (Number.isFinite(t)) {
            return `ENDS ${new Date(t).toLocaleTimeString('default', { hour: 'numeric', minute: '2-digit' })}`;
        }
    }
    if (Number.isFinite(state.sessionEndMs)) {
        return `ENDS ${new Date(state.sessionEndMs).toLocaleTimeString('default', { hour: 'numeric', minute: '2-digit' })}`;
    }
    return status === 'completed' ? 'FINISHED' : '';
}

function _formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
