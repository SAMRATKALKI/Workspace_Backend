/* ============================================================
   FOCUS MONITORING — Camera Permission & App-Level Consent
   THREE DISTINCT THINGS (never conflated):

   1. Application-level consent  -> persisted per verified user
      (server `user_profiles.focus_monitoring_consent`, mirrored in
      localStorage for offline read; NOT browser camera permission).
   2. Browser-level camera permission -> controlled by the BROWSER,
      scoped to this website origin; checked via
      navigator.permissions.query({name:'camera'}); cannot be silently
      granted; revocation => ask user to restore via browser controls.
   3. Current camera stream availability -> whether getUserMedia
      currently yields a live track (a camera may exist but be in use).

   Camera frames are never uploaded. Camera is active only during an
   actual study session. Disable Focus Monitoring => app-level opt-out.
   ============================================================ */

import { focusApi } from './focus-api.js';

const LOCAL_KEY_PREFIX = 'ws_focus_monitoring_consent';

function _userKey(userId) { return `${LOCAL_KEY_PREFIX}:${userId || 'anon'}`; }

// ── Application-level consent ──────────────────────────────────────

export const appConsent = {
    /** Read mirrored local flag (non-authoritative fallback). */
    _readLocal(userId) {
        try {
            const raw = localStorage.getItem(_userKey(userId));
            if (raw === null) return null;
            return raw === '1';
        } catch { return null; }
    },
    _writeLocal(userId, value) {
        try { localStorage.setItem(_userKey(userId), value ? '1' : '0'); } catch {}
    },
    _clearLocal(userId) { try { localStorage.removeItem(_userKey(userId)); } catch {} },

    /**
     * Server-authoritative check; falls back to local mirror on network error.
     * Returns { consent, source }.
     */
    async isConfigured(userId) {
        try {
            const res = await focusApi.getConsent();
            this._writeLocal(userId, res.consent);
            return { consent: res.consent, source: 'server' };
        } catch (err) {
            const local = this._readLocal(userId);
            if (local !== null) return { consent: local, source: 'local-cache' };
            return { consent: false, source: 'unavailable' };
        }
    },

    /** Mark app-level consent. (Camera permission itself is separate.) */
    async enable(userId) {
        const res = await focusApi.setConsent(true);
        this._writeLocal(userId, true);
        return res;
    },

    /** Disable Focus Monitoring (app-level opt-out). */
    async disable(userId) {
        const res = await focusApi.setConsent(false);
        this._writeLocal(userId, false);
        return res;
    },

    /** Clear local mirror (e.g. logout). Server consent is NOT removed. */
    clearLocal(userId) { this._clearLocal(userId); },
};

// ── Browser-level camera permission ────────────────────────────────

export const browserCameraPermission = {
    /**
     * Returns 'granted' | 'denied' | 'prompt' | 'unknown'.
     * Uses the Permissions API when available; does NOT request permission.
     */
    async query() {
        try {
            if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') return 'unknown';
            if (navigator.permissions && typeof navigator.permissions.query === 'function') {
                const status = await navigator.permissions.query({ name: 'camera' });
                if (status && (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt')) {
                    return status.state;
                }
            }
            return 'unknown';
        } catch { return 'unknown'; }
    },

    /** Whether getUserMedia is callable at all (secure context). */
    isSupported() {
        return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    },
};

// ── Current camera stream availability ─────────────────────────────

export async function cameraStreamAvailable() {
    // A camera may exist but permission may be denied; this is distinct from permission.
    // We don't keep a persistent stream; availability is established when monitoring starts.
    return browserCameraPermission.isSupported();
}

// ── Initial setup flow ─────────────────────────────────────────────

/**
 * Explicit `Enable Focus Monitoring` action (user gesture).
 * 1. Request camera via getUserMedia (Chrome native prompt).
 * 2. On success, persist app-level consent.
 * 3. Release the stream immediately if no study session is active.
 * Returns { ok, reason }.
 */
export async function enableFocusMonitoring(userId, { releaseStream = true, activeSession = false } = {}) {
    if (!browserCameraPermission.isSupported()) return { ok: false, reason: 'CAMERA_UNSUPPORTED' };

    let stream = null;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: 'user' },
            audio: false,
        });
    } catch (err) {
        const name = err?.name || '';
        const reason = (name === 'NotAllowedError' || name === 'PermissionDeniedError') ? 'CAMERA_DENIED'
            : (name === 'NotFoundError' || name === 'DevicesNotFoundError') ? 'CAMERA_NOT_FOUND'
            : 'CAMERA_UNAVAILABLE';
        return { ok: false, reason, error: err };
    }

    // Permission granted. Persist application-level consent.
    try {
        await appConsent.enable(userId);
    } catch (err) {
        // Browser permission granted, but could not persist app consent.
        releaseStreamTracks(stream);
        return { ok: false, reason: 'CONSENT_PERSIST_FAILED', streamReleased: true, error: err };
    }

    // Release the one-time setup stream. The single monitoring instance
    // re-acquires the camera itself when a study session is active; permission
    // is already granted so no second prompt occurs. Released if no session too.
    releaseStreamTracks(stream);
    return { ok: true, streamReleased: true, streamReleasedForSetup: true, releaseStream, activeSession, stream: null };
}

/** Release all tracks on a MediaStream. */
export function releaseStreamTracks(stream) {
    try { stream?.getTracks?.().forEach((t) => { try { t.stop(); } catch {} }); } catch {}
}
