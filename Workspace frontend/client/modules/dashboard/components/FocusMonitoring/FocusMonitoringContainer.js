/* ============================================================
   FOCUS MONITORING — Container Coordinator
   Restores the original Focus Monitoring frontend (webcam preview +
   landmark overlay + status) AND wires it to the session-level
   Focus Monitoring Engine. Camera + MediaPipe run LOCALLY; no camera
   frames are uploaded; camera is active ONLY during an actual session.

   Camera permission flow (three distinct states):
   - Application-level consent  (persisted; NOT browser permission)
   - Browser-level camera permission (browser-controlled, per origin)
   - Current camera stream availability (engine-owned)
   Permission requested once ("Enable Focus Monitoring"), not per session.
   ============================================================ */

import { focusMonitoringState } from '../../state/focusMonitoringState.js';
import {
    focusMonitorService,
    appConsent,
    browserCameraPermission,
    enableFocusMonitoring,
} from '../../../focus-monitor/index.js';
import { authState } from '../../../authentication/state/authState.js';
import { destroyWebcamPreview } from './WebcamPreview.js'; // original preview retained; we render #fmVideo directly
import { renderFaceLandmarkOverlay } from './FaceLandmarkOverlay.js';

let _container = null;
let _unsubscribe = null;
let _unsubscribeService = null;
let _consent = false;
let _browserPermission = 'unknown';
let _initializing = true;
let _consentChecked = false;
let _structureMode = null;

export async function renderFocusMonitoringContainer(container) {
    if (!container) return;
    _container = container;

    if (_unsubscribe) _unsubscribe();
    if (_unsubscribeService) _unsubscribeService();

    _unsubscribeService = focusMonitorService.subscribe(() => _render());
    _unsubscribe = focusMonitoringState.subscribe(() => _render());

    _render(); // paint immediately

    try {
        // App-level consent + browser permission WITHOUT requesting camera.
        if (!_consentChecked) {
            const userId = authState.getUser()?.id || null;
            try {
                const { consent } = await appConsent.isConfigured(userId);
                _consent = consent;
            } catch { _consent = false; }
            focusMonitorService.setConsent(_consent);
            _consentChecked = true;
        }
        try { _browserPermission = await browserCameraPermission.query(); }
        catch { _browserPermission = 'unknown'; }
    } finally {
        _initializing = false;   // never stuck on "Checking…"
        _render();
    }
}

export function destroyFocusMonitoringContainer() {
    if (_unsubscribe) { _unsubscribe(); _unsubscribe = null; }
    if (_unsubscribeService) { _unsubscribeService(); _unsubscribeService = null; }
    destroyWebcamPreview();
    _container = null;
    // NOT stopping monitoring on re-render; stop on session end / logout / disable.
}

// ── actions ──────────────────────────────────────────────────────

async function _enableFocusMonitoring() {
    const userId = authState.getUser()?.id || null;
    _container?.setAttribute('data-busy', '1');
    try {
        const activeSession = !!focusMonitorService.lastSnapshot?.active;
        // Explicit user gesture -> Chrome native camera prompt. Setup stream released;
        // single monitoring instance re-acquires camera if a session is active.
        const result = await enableFocusMonitoring(userId, { releaseStream: true, activeSession });
        if (!result.ok) {
            _consent = false;
            focusMonitoringState.setError(_consentMessage(result.reason));
        } else {
            _consent = true; _consentChecked = true;
            focusMonitorService.setConsent(true);   // triggers recheck -> starts if session active
            focusMonitoringState.clearError();
            // ensure a session snapshot exists
            await focusMonitorService.syncSession(focusMonitorService.lastSnapshot || { active: false, sessionId: null, isBreak: false });
        }
        _browserPermission = await browserCameraPermission.query();
    } catch { focusMonitoringState.setError('Could not enable Focus Monitoring.'); }
    finally { _container?.setAttribute('data-busy', '0'); _render(); }
}

async function _disableFocusMonitoring() {
    const userId = authState.getUser()?.id || null;
    _container?.setAttribute('data-busy', '1');
    try {
        await focusMonitorService.stopAll();        // releases camera
        await appConsent.disable(userId);           // app-level opt-out
        _consent = false;
        focusMonitorService.setConsent(false);
        focusMonitoringState.setPermission('prompt');
        focusMonitoringState.clearError();
    } catch { /* noop */ }
    finally { _container?.setAttribute('data-busy', '0'); _render(); }
}

function _consentMessage(reason) {
    switch (reason) {
        case 'CAMERA_DENIED':
            return 'Camera permission denied. Restore access in your browser site settings; no frames are uploaded.';
        case 'CAMERA_NOT_FOUND': return 'No camera device found.';
        case 'CAMERA_UNSUPPORTED': return 'Camera is not supported in this browser.';
        case 'CONSENT_PERSIST_FAILED': return 'Camera allowed, but saving consent failed. Please try again.';
        default: return 'Could not enable camera. Check browser permissions.';
    }
}

// ── rendering (restored original structure) ──────────────────────

function _render() {
    if (!_container) return;
    try { _renderInner(); } catch (err) { console.error('[FocusMonitoring] render error', err); }
}

function _renderInner() {
    const svc = focusMonitorService.getState();
    const mon = svc.monitoring;
    const fm = focusMonitoringState.getState();
    const revoked = _browserPermission === 'denied' || fm.cameraPermission === 'denied';

    const camActive = mon.status === 'active';
    const faceDetected = mon.faceState === 'FACE_PRESENT';

    const cameraStatus = !_consent ? 'off'
        : mon.status === 'starting' ? 'loading'
        : (mon.status === 'camera_unavailable' || mon.status === 'engine_unavailable' || mon.status === 'error') ? 'error'
        : camActive ? 'active' : 'off';

    const mode = _initializing ? 'initializing' : (!_consent ? 'consent' : 'monitoring');

    // ── build STRUCTURE only when mode changes; never rebuild live #fmVideo on observation ──
    if (_structureMode !== mode || !_container.querySelector('.fm-container')) {
        let body;
        if (mode === 'initializing') {
            body = `<p class="fm-overlay-text" id="fmInitText">Checking Focus Monitoring…</p>`;
        } else if (mode === 'consent') {
            body = `
                <div class="fm-consent">
                    <p class="fm-consent-explain">
                        <strong>Focus Monitoring</strong> uses your webcam <em>locally</em> during a study session
                        to estimate whether you're facing the screen and staying engaged.
                        <strong>Camera frames are never uploaded</strong> and never stored. Permission is granted
                        once in your browser; you can disable anytime. Monitoring runs only during an active session.
                    </p>
                    <button type="button" class="fm-btn-amber" id="fmEnableBtn">Enable Focus Monitoring</button>
                </div>`;
        } else {
            body = `
                <div class="fm-preview-wrapper">
                    <div id="fmWebcamMount">
                        <video id="fmVideo" class="fm-video" autoplay playsinline muted></video>
                        <div class="fm-cam-overlay" id="fmStartOverlay" style="display:none">
                            <p class="fm-overlay-text">Start the Session</p>
                        </div>
                    </div>
                    <div id="fmOverlayMount"></div>
                </div>
                <p class="fm-overlay-text" id="fmErrorText" style="display:none"></p>`;
        }
        _container.innerHTML = `<section class="fm-container" aria-label="Focus Monitoring Center"><h3 class="fm-title">Focus Monitoring</h3>${body}</section>`;
        _structureMode = mode;
        _container.querySelector('#fmEnableBtn')?.addEventListener('click', (e) => { e.preventDefault(); _enableFocusMonitoring(); });
    }

    if (mode !== 'monitoring') return;

    // ── update ONLY dynamic state (don't rebuild #fmVideo) ──
    // No active session -> show "Start the Session" on the camera screen.
    const startOverlay = _container.querySelector('#fmStartOverlay');
    const hasActiveSession = !!svc.activeSessionId;
    if (startOverlay) startOverlay.style.display = hasActiveSession ? 'none' : '';
    const errEl = _container.querySelector('#fmErrorText');
    if (errEl) {
        const msg = revoked ? 'Camera permission was revoked. Restore it in browser site settings; no frames are uploaded.'
            : (mon.lastError || '');
        errEl.textContent = msg;
        errEl.style.display = msg ? '' : 'none';
    }

    const webcamMount = _container.querySelector('#fmWebcamMount');
    const overlayMount = _container.querySelector('#fmOverlayMount');
    const video = webcamMount ? webcamMount.querySelector('#fmVideo') : null;
    // original live preview: attach engine stream to #fmVideo (engine processes its own body video)
    const stream = focusMonitorService.monitor && focusMonitorService.monitor._stream;
    if (video) {
        if (stream && video.srcObject !== stream) { video.srcObject = stream; try { const pr = video.play(); if (pr && pr.catch) pr.catch(() => {}); } catch {} }
        else if (!stream && video.srcObject) { video.srcObject = null; }
    }
    renderFaceLandmarkOverlay(overlayMount, mon.landmarks || [], faceDetected, video || null);

}

function _statusText(mon, svc) {
    if (svc.breakPaused) return 'Paused (break)';
    switch (mon.status) {
        case 'active': return 'Monitoring active';
        case 'starting': return 'Starting…';
        case 'paused': return 'Paused';
        case 'camera_unavailable': return 'Camera unavailable';
        case 'engine_unavailable': return 'Focus engine unavailable';
        case 'error': return 'Monitoring error';
        case 'idle': return svc.activeSessionId ? 'Preparing…' : 'Ready — start a study session';
        case 'stopped': return svc.activeSessionId ? 'Starting…' : 'Not monitoring';
        default: return 'Not monitoring';
    }
}

function _escape(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
