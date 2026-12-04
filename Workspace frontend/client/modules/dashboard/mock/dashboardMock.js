/* ============================================================
   DASHBOARD — Mock Data Layer
   Simulates a backend/monitoring engine with realistic data.
   All methods return Promises to mirror real async API calls.
   ============================================================ */

// ── Utilities ─────────────────────────────────────────────────

function _delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Consistency Heatmap uses real `GET /session/analytics/daily-study-time`.
// No mock-data dependency for this feature.

export async function mockGetGrowth() {
    await _delay(250);

    const history = [
        { period: "DAY 1", studyTime: 2.3, focusScore: 1.6, productivityIndex: 1.5, diff: 1.5 },
        { period: "DAY 7", studyTime: 3.0, focusScore: 2.6, productivityIndex: 3.8, diff: 2.3 },
        { period: "DAY 14", studyTime: 4.2, focusScore: 3.2, productivityIndex: 5.0, diff: 1.2 },
        { period: "DAY 30", studyTime: 5.2, focusScore: 3.9, productivityIndex: 6.1, diff: 1.1 }
    ];

    const current = 82;
    const weekTrend = 8.0;

    return {
        currentScore: current,
        weekTrend,
        history
    };
}

// ── Monitoring Status Mock ────────────────────────────────────

/**
 * Returns the current monitoring engine status.
 * @returns {Promise<import('../contracts/DashboardContracts.js').MonitoringStatus>}
 */
export async function mockGetMonitoringStatus() {
    await _delay(100);
    return {
        faceDetected: true,
        monitoringActive: true,
        lastChecked: new Date().toISOString()
    };
}

// ── Current Session Mock ──────────────────────────────────────

/**
 * Returns the current active study session from the timetable.
 * @returns {Promise<import('../contracts/DashboardContracts.js').CurrentSession>}
 */
export async function mockGetCurrentSession() {
    await _delay(150);
    return {
        subject: 'Physics',
        topic: 'Electrostatics',
        goal: 'Complete Chapter 3 Notes',
        startTime: '09:00 AM',
        endTime: '10:30 AM'
    };
}

// ── Session Timer Mock ────────────────────────────────────────

/**
 * Returns mock timer state (remaining seconds in current session).
 * @returns {Promise<import('../contracts/DashboardContracts.js').TimerState>}
 */
export async function mockGetTimer() {
    await _delay(50);
    return {
        remainingSeconds: 45 * 60 + 23, // 45:23
        totalSeconds: 90 * 60, // 90 minutes
        isRunning: true
    };
}
