/* ============================================================
   DASHBOARD MODULE — Page Controller (Bootstrapper)
   Auth check → service load → render loop.
   Mirrors the timetable/index.js pattern exactly.
   ============================================================ */

import { initNavbar }         from '../../shared/components/navbar.js';
import { authState }          from '../authentication/state/authState.js';
import { authService }        from '../authentication/services/authService.js';
import { dashboardState }     from './state/dashboardState.js';
import { dashboardService }   from './services/dashboardService.js';

import { renderConsistencyHeatmap } from './components/ConsistencyHeatmap/ConsistencyHeatmap.js';
import { renderProductivityGrowth } from './components/ProductivityGrowth/ProductivityGrowth.js';
import { renderFocusMonitoring, destroyFocusMonitoring } from './components/FocusMonitoring/FocusMonitoring.js';
import { focusMonitorService, appConsent } from '../focus-monitor/index.js';
import { renderSessionTimer, destroySessionTimer }       from './components/SessionTimer.js';
import { renderCurrentSession }     from './components/CurrentSession.js';

const mainEl = document.getElementById('dashboardMain');

// ── Init ──────────────────────────────────────────────────────

async function initPage() {
    initNavbar();
    _wireLogout();

    // Wait for Clerk/auth initialization so refresh can restore session (Flow C)
    _renderLoading();
    await authService.waitForAuthReady?.();

    if (!authState.isLoggedIn()) {
        console.warn('[Dashboard] Not authenticated or auth unavailable. Redirecting.');
        window.location.href = '../../../index.html';
        return;
    }

    // Load all dashboard data in parallel via service layer
    await dashboardService.load();

    // Render the full dashboard
    render();

    // Single backend authority: periodic resync + focus/visibility/online.
    // NOT a second timer; countdown recomputed from persisted timestamps.
    dashboardService.startSync(render);
}

// ── Render ─────────────────────────────────────────────────────

function render() {
    if (!mainEl) return;

    // Clean up live timer before re-rendering. Focus monitoring is a persistent
    // isolated subsystem; it is NOT torn down on re-render (single monitoring
    // instance; refresh must not reset accumulated metrics).
    destroySessionTimer();

    const state = dashboardState.getState();

    if (state.isLoading) {
        _renderLoading();
        return;
    }

    if (state.error) {
        _renderError(state.error);
        return;
    }

    mainEl.innerHTML = `
        <!-- ── Row 1: Consistency Heatmap + Focus Monitoring ── -->
        <div class="db-row-top">
            <div class="db-col-heatmap">
                <div id="dbConsistencyMount"></div>
            </div>
            <div class="db-col-monitor">
                <div id="dbMonitoringMount"></div>
            </div>
        </div>

        <!-- ── Row 2: Productivity Growth + Timer/Session ── -->
        <div class="db-row-bottom">
            <div class="db-col-growth">
                <div id="dbGrowthMount"></div>
            </div>
            <div class="db-col-session">
                <div id="dbTimerMount"></div>
                <div id="dbSessionMount"></div>
            </div>
        </div>
    `;

    // Mount each section
    // Each section is rendered independently; one broken section must not
    // prevent the others (timer, current session, focus monitoring, growth)
    // from mounting. Errors are logged, not swallowed silently.
    _renderSection('ConsistencyHeatmap', () => renderConsistencyHeatmap(
        mainEl.querySelector('#dbConsistencyMount'),
        state.consistency
    ));

    _renderSection('ProductivityGrowth', () => renderProductivityGrowth(
        mainEl.querySelector('#dbGrowthMount'),
        state.growth
    ));

    _renderSection('FocusMonitoring', () => renderFocusMonitoring(
        mainEl.querySelector('#dbMonitoringMount'),
        state.monitoring
    ));

    _renderSection('SessionTimer', () => renderSessionTimer(
        mainEl.querySelector('#dbTimerMount'),
        state.timer,
        null // tick callback — no full re-render needed for timer
    ));

    _renderSection('CurrentSession', () => renderCurrentSession(
        mainEl.querySelector('#dbSessionMount'),
        state.currentSession
    ));

}

/** Render a single dashboard section; isolate failures from siblings. */
function _renderSection(name, fn) {
    try {
        fn();
    } catch (err) {
        console.error(`[Dashboard] Section render error (${name}):`, err);
    }
}

// ── Loading / Error States ────────────────────────────────────

function _renderLoading() {
    if (!mainEl) return;
    mainEl.innerHTML = `
        <div class="db-loading-state">
            <div class="db-loading-spinner"></div>
            <p class="db-loading-text">Loading your workspace…</p>
        </div>
    `;
}

function _renderError(message) {
    if (!mainEl) return;
    mainEl.innerHTML = `
        <div class="db-error-state">
            <p class="db-error-text">${message}</p>
            <button class="db-error-retry" id="dbRetryBtn">Retry</button>
        </div>
    `;
    mainEl.querySelector('#dbRetryBtn')?.addEventListener('click', async () => {
        _renderLoading();
        await dashboardService.load();
        render();
    });
}

// ── Logout ────────────────────────────────────────────────────

function _wireLogout() {
    const handleLogout = async (e) => {
        e.preventDefault();
        const _uid = authState.getUser()?.id || null;
        destroyFocusMonitoring();
        focusMonitorService.stopAll();   // stop camera + clear local user/session state
        appConsent.clearLocal(_uid);     // clear local mirror; server consent kept per user
        destroySessionTimer();
        dashboardService.stopSync();
        try {
            await authService.logout();
        } finally {
            window.location.href = '../../../index.html';
        }
    };

    document.getElementById('navLogoutBtn')
        ?.addEventListener('click', handleLogout);
    document.getElementById('mobileLogoutBtn')
        ?.addEventListener('click', handleLogout);
}

// ── Boot ─────────────────────────────────────────────────────

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage);
} else {
    initPage();
}
