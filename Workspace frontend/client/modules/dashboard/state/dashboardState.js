/* ============================================================
   DASHBOARD — State Store
   Singleton state. UI reads from here; services write to here.

   Timer is a READ-MODEL only. The backend persisted timestamps
   (`session_start` + `goal_minutes` => `session_end`, or backend
   `session_end`) are the single timer authority. `remainingSeconds`
   is always RE-DERIVED from `deadlineMs`; it is never locally
   decremented (`tickTimer` is a no-op kept for backward compat).
   ============================================================ */

/** @type {import('../contracts/DashboardContracts.js').DashboardState} */
const _defaults = {
    consistency:    null,
    growth:         null,
    monitoring:     null,
    currentSession: null,
    timer:          null,
    studyStats:     null,
    sessionList:    [],
    isLoading:      false,
    error:          null
};

let _state = { ..._defaults };
const _listeners = new Set();

function _emit() {
    const snapshot = dashboardState.getState();
    _listeners.forEach((cb) => { try { cb(snapshot); } catch { /* noop */ } });
}

export const dashboardState = {
    /** Returns a deep copy of the current state. */
    getState() {
        return JSON.parse(JSON.stringify(_state));
    },

    /** Subscribe to any state change. Returns an unsubscribe fn. */
    subscribe(listener) {
        _listeners.add(listener);
        return () => _listeners.delete(listener);
    },

    /** Sets loading indicator. */
    setLoading(loading) {
        _state.isLoading = loading;
        _emit();
    },

    /** Saves global error message. */
    setError(msg) {
        _state.error = msg;
        _state.isLoading = false;
        _emit();
    },

    /** Clears error state. */
    clearError() {
        _state.error = null;
        _emit();
    },

    /** Saves consistency data (heatmap + real daily target). */
    setConsistency(data) {
        _state.consistency = data;
        _emit();
    },

    /** Saves growth score and history. */
    setGrowth(data) {
        _state.growth = data;
        _emit();
    },

    /** Saves monitoring engine status. */
    setMonitoring(data) {
        _state.monitoring = data;
        _emit();
    },

    /** Saves current active session info. */
    setCurrentSession(data) {
        _state.currentSession = data;
        _emit();
    },

    /** Saves timer read-model (never a second timer authority). */
    setTimer(data) {
        _state.timer = data;
        _emit();
    },

    /** Saves aggregated study-lifecycle stats derived from real backend sessions. */
    setStudyStats(data) {
        _state.studyStats = data;
        _emit();
    },

    /** Saves the user's session history from the backend session list. */
    setSessionList(list) {
        _state.sessionList = list || [];
        _emit();
    },

    /**
     * Sets the running status without creating a second timer.
     * `isRunning` reflects backend `session_active`, not a local countdown.
     */
    setTimerRunning(running) {
        if (_state.timer) {
            _state.timer.isRunning = !!running;
            _emit();
        }
    },

    /**
     * Backward-compatible no-op. The countdown is recomputed from persisted
     * `deadlineMs` on each render tick; we NEVER decrement a local authority.
     */
    tickTimer() { /* no-op: not a second timer authority */ },

    /** Resets state to defaults. */
    reset() {
        _state = { ..._defaults };
        _emit();
    }
};
