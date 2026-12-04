/* ============================================================
   FOCUS MONITORING — Backend API
   Uses the existing authenticated httpClient. Camera frames NEVER sent.
   Only aggregated durations. Server derives identity + ownership.
   No per-frame API calls; checkpoints ~every 30s + finalize once.
   ============================================================ */

import { request } from '../../shared/api/httpClient.js';

function durationsPayload(snapshot) {
    return {
        focused_duration_seconds: snapshot.focusedDurationSeconds,
        away_duration_seconds: snapshot.awayDurationSeconds,
        unknown_duration_seconds: snapshot.unknownDurationSeconds,
        monitoring_duration_seconds: snapshot.monitoringDurationSeconds,
        // focus_score NOT sent; backend recomputes combined authoritative score (cap 95 + browser penalty).
    };
}

export const focusApi = {
    // ── app-level consent ──
    async getConsent() {
        const res = await request({ path: '/profile/focus-monitoring', method: 'GET', mode: 'authenticated' });
        return { consent: !!res?.consent, consentAt: res?.consent_at || null };
    },
    async setConsent(consent) {
        const res = await request({
            path: '/profile/focus-monitoring', method: 'PUT', mode: 'authenticated',
            body: { consent: !!consent },
        });
        return { consent: !!res?.consent, consentAt: res?.consent_at || null };
    },

    // ── metrics ──
    async getSession(sessionId) {
        return request({ path: `/session/${encodeURIComponent(sessionId)}`, method: 'GET', mode: 'authenticated' });
    },
    async getMetrics(sessionId) {
        return request({ path: `/session/${encodeURIComponent(sessionId)}/focus-metrics`, method: 'GET', mode: 'authenticated' });
    },
    async saveCheckpoint(sessionId, snapshot) {
        return request({
            path: `/session/${encodeURIComponent(sessionId)}/focus-metrics`, method: 'PUT', mode: 'authenticated',
            body: durationsPayload(snapshot),
        });
    },
    async finalize(sessionId, snapshot) {
        return request({
            path: `/session/${encodeURIComponent(sessionId)}/focus-metrics/finalize`, method: 'POST', mode: 'authenticated',
            body: durationsPayload(snapshot),
        });
    },
};
