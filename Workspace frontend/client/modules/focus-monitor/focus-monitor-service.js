/* ============================================================
   FOCUS MONITORING — Session-Level Service
   Integrates the Focus Monitoring Engine with the EXISTING study-session
   lifecycle. Does NOT create/start/complete sessions. Reads snapshots
   from the dashboard's existing active-session retrieval.

   - Monitoring only during an actual active study session.
   - Break periods are not monitored (paused).
   - Exactly one active monitoring instance per session.
   - Uses the actual backend session ID.
   - Periodic aggregated checkpointing (~30s); restores persisted
     aggregate on dashboard refresh; retains pending aggregate and
     retries safely on network failure; no duplicate finalization.
   - On unexpected tab close, best-effort keepalive checkpoint.
   - Camera tracks released on stop/finalize/logout.
   ============================================================ */

import { FocusMonitor } from './focus-monitor.js';
import { FocusMetricsTracker } from './focus-metrics.js';
import { createFocusConfig } from './focus-config.js';
import { focusApi } from './focus-api.js';
import { appConsent } from './focus-consent.js';
import { resolveApiBaseUrl } from '../../shared/api/httpClient.js';
import { getAccessToken } from '../authentication/services/tokenProvider.js';

function monoNow() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

export class FocusMonitorService {
    constructor(overrides = {}) {
        this.config = createFocusConfig(overrides);
        this.monitor = new FocusMonitor(overrides);
        this.metrics = new FocusMetricsTracker({ maxObservationGapMs: this.config.maxObservationGapMs });

        this._activeSessionId = null;
        this._consent = false;
        this._breakPaused = false;
        this._finalizedSessions = new Set();
        this._finalizing = new Set();
        this._pendingFinalize = new Map(); // sessionId -> snapshot (network-failure retry)
        this._pendingCheckpoint = null;     // retained pending aggregate
        this._checkpointTimer = null;
        this._lastSnapshot = null;
        this._starting = false;
        this._listeners = new Set();
        this._lastSnapshot = { active: false, sessionId: null, isBreak: false };

        this._onPageHide = () => { this._sendCheckpointKeepalive(); };
        if (typeof window !== 'undefined') {
            window.addEventListener('pagehide', this._onPageHide);
            window.addEventListener('beforeunload', this._onPageHide);
        }
    }

    // ── subscriptions ──────────────────────────────────────────────
    subscribe(fn) { this._listeners.add(fn); fn(this.getState()); return () => this._listeners.delete(fn); }
    get lastSnapshot() { return { ...this._lastSnapshot }; }
    getState() {
        return {
            activeSessionId: this._activeSessionId,
            consent: this._consent,
            breakPaused: this._breakPaused,
            monitoring: this.monitor.getState(),
            metrics: this.metrics.snapshot(),
        };
    }
    _notify() { const s = this.getState(); this._listeners.forEach((fn) => { try { fn(s); } catch {} }); }

    // ── consent ────────────────────────────────────────────────────
    setConsent(consent) {
        const next = !!consent;
        const changed = next !== this._consent;
        this._consent = next;
        this._notify();
        if (changed) { void this.recheck(); }
    }
    async refreshConsent(userId) {
        try { const { consent } = await appConsent.isConfigured(userId); this.setConsent(consent); return consent; }
        catch { return this._consent; }
    }

    // ── session lifecycle (driven by existing dashboard sync) ──────
    /**
     * @param {object} snapshot
     * @param {boolean} snapshot.active
     * @param {string|null} snapshot.sessionId
     * @param {boolean} [snapshot.isBreak=false]
     */
    async syncSession(snapshot = {}) {
        this._lastSnapshot = {
            active: !!snapshot.active,
            sessionId: snapshot.sessionId || null,
            isBreak: !!snapshot.isBreak,
        };
        const active = !!snapshot.active;
        const sessionId = snapshot.sessionId || null;
        const isBreak = !!snapshot.isBreak;

        // retry any previously failed finalization first (safe/idempotent)
        await this._flushPendingFinalize();

        // 1) session no longer active -> backend session ended; stop + (try) finalize
        if (!active || !sessionId) {
            const currentlyMonitoring = this._activeSessionId;
            if (currentlyMonitoring) {
                try { console.debug('[FocusMonitor] session inactive -> finalize', currentlyMonitoring); } catch {}
                await this._stopAndFinalize(currentlyMonitoring);
            }
            return;
        }

        // 2) app-level consent off -> stop monitoring; preserve partial checkpoint (NOT final)
        if (!this._consent) {
            if (this._activeSessionId) await this._stopPreserveCheckpoint();
            return;
        }

        // 3) already finalized (duplicate completion) -> no-op
        if (this._finalizedSessions.has(sessionId)) { return; }

        // 4) break periods are not monitored
        if (isBreak) { this._pauseForBreak(); return; }

        // 5) session changed -> stop old (finalize), start new
        if (this._activeSessionId && this._activeSessionId !== sessionId) {
            await this._stopAndFinalize(this._activeSessionId);
        }

        // start monitoring if not already
        if (this._activeSessionId !== sessionId) {
            await this._startSession(sessionId);
        } else if (this._breakPaused) {
            this._resumeFromBreak();
        }

        this._notify();
    }

    // ── internals ──────────────────────────────────────────────────
    async _startSession(sessionId) {
        if (this._starting) return;
        this._starting = true;
        try {
            this._activeSessionId = sessionId;
            this._breakPaused = false;
            this.metrics.reset(sessionId);

            // restore persisted aggregate (dashboard refresh during active session)
            try {
                const existing = await focusApi.getMetrics(sessionId);
                if (existing && !existing.is_finalized) {
                    this.metrics.restore({
                        focusedDurationSeconds: existing.focused_duration_seconds || 0,
                        awayDurationSeconds: existing.away_duration_seconds || 0,
                        unknownDurationSeconds: existing.unknown_duration_seconds || 0,
                    });
                }
            } catch { /* no existing checkpoint; start fresh */ }

            this.metrics.start(monoNow());
            await this.monitor.start({
                sessionId,
                onObservation: (analysis) => this._onObservation(analysis),
            });

            this._startCheckpointing();
        } finally {
            this._starting = false;
        }
        this._notify();
    }

    _onObservation(analysis) {
        if (!this._activeSessionId || this._breakPaused) return;
        const t = Number.isFinite(analysis.timestampMs) ? analysis.timestampMs : monoNow();
        this.metrics.record(t, analysis.attentionState);
        this._notify();
    }

    _pauseForBreak() {
        if (this._breakPaused) return;
        this._breakPaused = true;
        this.metrics.pause(monoNow());       // paused span not monitored
        this.monitor.pause();                // stop frame processing; nothing counted
        this._notify();
    }

    _resumeFromBreak() {
        if (!this._breakPaused) return;
        this._breakPaused = false;
        this.metrics.resume(monoNow());      // reset timeline; paused span not counted
        this.monitor.resume();
        this._notify();
    }

    async _stopAndFinalize(sessionId) {
        sessionId = sessionId || this._activeSessionId;
        if (!sessionId) return;
        // guard against duplicate completion notifications
        if (this._finalizing.has(sessionId) || this._finalizedSessions.has(sessionId)) {
            this._teardownMonitoring(sessionId);
            return;
        }
        this._finalizing.add(sessionId);

        // stop accumulation + release camera FIRST
        const snapshot = this.metrics.stop(monoNow());
        this._teardownMonitoring(sessionId);
        this._lastSnapshot = snapshot;

        // Only mark FINAL when backend confirms session completion.
        let sessionCompleted = true;
        try {
            const res = await focusApi.getSession(sessionId);
            const status = res?.data?.session?.status;
            if (status && status !== 'completed') sessionCompleted = false;
        } catch { sessionCompleted = true; /* can't verify; rely on no-active signal */ }

        try {
            if (sessionCompleted) {
                await focusApi.finalize(sessionId, snapshot);
                this._finalizedSessions.add(sessionId);
                this._pendingFinalize.delete(sessionId);
            } else {
                // not confirmed completed -> preserve partial checkpoint, NOT final
                await focusApi.saveCheckpoint(sessionId, snapshot);
            }
        } catch (err) {
            // network failure: retain pending aggregate; retry safely (server idempotent)
            try { console.warn('[FocusMonitor] persist failed; retained pending', err && err.message); } catch {}
            if (sessionCompleted) this._pendingFinalize.set(sessionId, snapshot);
        } finally {
            this._finalizing.delete(sessionId);
        }
        this._notify();
    }

    /** Stop monitoring; preserve last aggregate as checkpoint (NOT final); release camera. */
    async _stopPreserveCheckpoint() {
        const sessionId = this._activeSessionId;
        if (!sessionId) return;
        const snapshot = this.metrics.stop(monoNow());
        this._teardownMonitoring(sessionId);
        this._lastSnapshot = snapshot;
        try { await focusApi.saveCheckpoint(sessionId, snapshot); }
        catch { /* last periodic checkpoint already persisted; retained locally */ }
        this._notify();
    }

    _teardownMonitoring(sessionId) {
        this._stopCheckpointing();
        this.monitor.stop();              // releases all camera tracks
        this._activeSessionId = null;
        this._breakPaused = false;
        this._pendingCheckpoint = null;
    }

    // ── checkpointing ──────────────────────────────────────────────
    _startCheckpointing() {
        this._stopCheckpointing();
        const interval = this.config.checkpointIntervalMs;
        this._checkpointTimer = setInterval(() => { this._sendCheckpoint(); }, interval);
    }
    _stopCheckpointing() { if (this._checkpointTimer) { clearInterval(this._checkpointTimer); this._checkpointTimer = null; } }

    async _sendCheckpoint() {
        if (!this._activeSessionId) return;
        const snapshot = this.metrics.snapshot();
        this._pendingCheckpoint = snapshot;
        try {
            await focusApi.saveCheckpoint(this._activeSessionId, snapshot);
            if (this._pendingCheckpoint === snapshot) this._pendingCheckpoint = null;
        } catch {
            // retain pending aggregate; next checkpoint retries safely (full aggregate, not delta)
        }
    }

    /** Best-effort checkpoint on tab close; Clerk-authenticated; keepalive; NOT finalization. */
    async _sendCheckpointKeepalive() {
        if (!this._activeSessionId) return;
        try {
            const snapshot = this.metrics.snapshot();
            const tokenResult = await getAccessToken();
            const token = tokenResult?.status === 'token' ? tokenResult.token : null;
            const base = resolveApiBaseUrl();
            if (!base) return;
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers.Authorization = `Bearer ${token}`;
            const body = JSON.stringify({
                focused_duration_seconds: snapshot.focusedDurationSeconds,
                away_duration_seconds: snapshot.awayDurationSeconds,
                unknown_duration_seconds: snapshot.unknownDurationSeconds,
                monitoring_duration_seconds: snapshot.monitoringDurationSeconds,
            });
            await fetch(`${base}/session/${encodeURIComponent(this._activeSessionId)}/focus-metrics`, {
                method: 'PUT', headers, body, keepalive: true,
            });
        } catch { /* last periodic checkpoint already persisted; nothing else to do */ }
    }

    async _flushPendingFinalize() {
        if (this._pendingFinalize.size === 0) return;
        for (const [sessionId, snapshot] of [...this._pendingFinalize.entries()]) {
            try {
                await focusApi.finalize(sessionId, snapshot);
                this._pendingFinalize.delete(sessionId);
                this._finalizedSessions.add(sessionId);
            } catch { /* keep for later retry */ }
        }
    }

    /** Re-evaluate monitoring from the last known snapshot (e.g. after consent changes). */
    async recheck() { return this.syncSession(this._lastSnapshot); }

    /** Stop everything + clear local user/session state (logout). */
    stopAll() {
        this._stopCheckpointing();
        this.monitor.stop();
        this.metrics.reset(null);
        this._activeSessionId = null;
        this._breakPaused = false;
        this._consent = false;
        this._lastSnapshot = { active: false, sessionId: null, isBreak: false };
        this._finalizing.clear();
        this._pendingFinalize.clear();
        this._pendingCheckpoint = null;
        this._notify();
    }

    destroy() {
        this.stopAll();
        if (typeof window !== 'undefined') {
            window.removeEventListener('pagehide', this._onPageHide);
            window.removeEventListener('beforeunload', this._onPageHide);
        }
    }
}
export const focusMonitorService = new FocusMonitorService();
