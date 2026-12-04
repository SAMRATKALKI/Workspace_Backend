/* ============================================================
   FOCUS MONITORING — Focus Monitoring Engine
   Browser-local. Real camera + MediaPipe Face Landmarker.

   - Requests camera via navigator.mediaDevices.getUserMedia()
   - Loads MediaPipe Face Landmarker (facial + iris landmarks; dynamic CDN,
     existing convention)
   - Processes camera frames LOCALLY; produces structured observations
   - NEVER uploads camera frames; NEVER stores frames; no per-frame API calls
   - Releases ALL camera tracks on stop
   - Handles camera failure, MediaPipe failure, tab suspension
   - Emits observations; classification via deterministic FocusAnalyzer
   ============================================================ */

import { createFocusConfig, FocusStates, FaceStates } from './focus-config.js';
import { FocusAnalyzer } from './focus-analyzer.js';

// Monitoring status (distinct from app-level consent + browser permission).
export const MonitoringStatus = Object.freeze({
    IDLE: 'idle',                       // no active session / not monitoring
    STARTING: 'starting',               // camera + engine initializing
    ACTIVE: 'active',                   // camera + MediaPipe confirmed running
    PAUSED: 'paused',                   // break / tab hidden / explicitly paused
    ERROR: 'error',                     // camera or MediaPipe failed; NOT claiming active
    CAMERA_UNAVAILABLE: 'camera_unavailable',
    ENGINE_UNAVAILABLE: 'engine_unavailable',
    STOPPED: 'stopped',
});

const VIDEO_ELEMENT_ID = 'ws-focus-monitor-video';

export class FocusMonitor {
    constructor(overrides = {}) {
        this.config = createFocusConfig(overrides);
        this.analyzer = new FocusAnalyzer(overrides);

        this.status = MonitoringStatus.IDLE;
        this.sessionId = null;
        this.lastObservation = null;
        this.lastAnalysis = null;
        this.lastError = null;

        this._stream = null;
        this._video = null;
        this._faceLandmarker = null;
        this._rafId = null;
        this._running = false;
        this._paused = false;
        this._lastObservationAt = 0;
        this._lastFrameTime = -1;
        this._canvas = null;
        this._ctx = null;
        this._listeners = new Set();
        this._onVisibility = null;
        this._onPageHide = null;
        this._cameraTrackEnded = false;
    }

    // ── public API ───────────────────────────────────────────────
    subscribe(fn) { this._listeners.add(fn); fn(this.getState()); return () => this._listeners.delete(fn); }
    getState() {
        return {
            status: this.status,
            sessionId: this.sessionId,
            faceState: this.lastAnalysis?.faceState || FaceStates.FACE_NOT_DETECTED,
            attentionState: this.lastAnalysis?.attentionState || FocusStates.UNKNOWN,
            headPose: this.lastAnalysis?.headPose || null,
            gaze: this.lastAnalysis?.gaze || null,
            blinkCount: this.analyzer.blinkCount,
            lastError: this.lastError,
            paused: this._paused,
            cameraActive: !!this._stream && !this._cameraTrackEnded,
            engineReady: !!this._faceLandmarker,
            landmarks: this.lastObservation?.landmarks || null,
            frameWidth: this.lastObservation?.frameWidth || 0,
            frameHeight: this.lastObservation?.frameHeight || 0,
            videoElement: this._video || null,
        };
    }

    get isRunning() { return this._running; }
    get isPaused() { return this._paused; }

    /** Set manual gaze calibration baseline. */
    setGazeBaseline(baseline) { this.analyzer.setGazeBaseline(baseline); }

    /**
     * Start monitoring. Only call when a real active study session exists AND
     * app-level consent is recorded. Camera + engine failure -> ERROR/CAMERA_UNAVAILABLE,
     * never claims ACTIVE. `onObservation` receives structured analysis results.
     */
    async start({ sessionId = null, onObservation = null } = {}) {
        if (this._running) return; // one active monitoring instance
        this.sessionId = sessionId;
        this._onObservation = onObservation;
        this._running = true;
        this._paused = false;
        this._cameraTrackEnded = false;
        this.analyzer.reset();
        this.lastError = null;
        this._setStatus(MonitoringStatus.STARTING);

        // 2) video element (engine-owned; not part of rendered app DOM; no frames leave device)
        this._video = this._createVideo();

        // 1) camera
        let cameraFailed = false;
        try {
            this._stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    width: { ideal: this.config.cameraVideoWidth },
                    height: { ideal: this.config.cameraVideoHeight },
                    facingMode: this.config.cameraFacingMode,
                },
                audio: false,
            });
            // camera track ended (unplugged / revoked mid-session)
            for (const track of this._stream.getVideoTracks()) {
                track.addEventListener('ended', () => this._handleCameraEnded());
            }
            this._video.srcObject = this._stream;
            try { await this._video.play(); } catch { /* autoplay policy; rAF will still try */ }
        } catch (err) {
            cameraFailed = true;
            this._cameraTrackEnded = true;
            this.lastError = _cameraErrorMessage(err);
        }

        // 3) MediaPipe Face Landmarker
        let engineFailed = false;
        if (!cameraFailed) {
            try {
                await this._loadFaceLandmarker();
            } catch (err) {
                engineFailed = true;
                this.lastError = 'MediaPipe failed to load. Focus monitoring unavailable.';
            }
        }

        // 4) visibility + unload handling
        this._onVisibility = () => this._handleVisibility();
        this._onPageHide = () => { /* engine stops at session level; nothing to persist here */ };
        document.addEventListener('visibilitychange', this._onVisibility);
        window.addEventListener('pagehide', this._onPageHide);

        // Never claim active when camera or MediaPipe engine failed.
        const status = cameraFailed
            ? MonitoringStatus.CAMERA_UNAVAILABLE
            : engineFailed
                ? MonitoringStatus.ENGINE_UNAVAILABLE
                : (this._paused ? MonitoringStatus.PAUSED : MonitoringStatus.ACTIVE);
        this._setStatus(status);

        // Start loop ALWAYS; when not ready it emits UNKNOWN observations (never away).
        this._startLoop();

        if (cameraFailed) return { ok: false, reason: 'CAMERA_UNAVAILABLE', error: this.lastError };
        if (engineFailed) return { ok: false, reason: 'ENGINE_UNAVAILABLE', error: this.lastError };
        return { ok: true };
    }

    /** Pause monitoring (break / tab hidden / explicit). Not monitored; no accumulation upstream. */
    pause() {
        if (!this._running || this._paused) return;
        this._paused = true;
        this._setStatus(MonitoringStatus.PAUSED);
    }

    /** Resume from pause. */
    resume() {
        if (!this._running || !this._paused) return;
        this._paused = false;
        this._lastObservationAt = 0;
        this._setStatus(this._faceLandmarker ? MonitoringStatus.ACTIVE : MonitoringStatus.ENGINE_UNAVAILABLE);
    }

    /** Stop monitoring + release ALL camera tracks + free resources. */
    stop() {
        this._running = false;
        this._paused = false;
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }

        if (this._onVisibility) { document.removeEventListener('visibilitychange', this._onVisibility); this._onVisibility = null; }
        if (this._onPageHide) { window.removeEventListener('pagehide', this._onPageHide); this._onPageHide = null; }

        this._releaseCamera();
        this._detachVideo();

        this.sessionId = null;
        this._setStatus(MonitoringStatus.STOPPED);
    }

    /** Release camera immediately (e.g. user disables, logout, session end). */
    releaseCamera() { this._releaseCamera(); }

    // ── MediaPipe ────────────────────────────────────────────────
    async _loadFaceLandmarker() {
        const cfg = this.config;
        const { FaceLandmarker, FilesetResolver } = await import(/* @vite-ignore */ cfg.mediaPipeVisionBundleUrl);
        const vision = await FilesetResolver.forVisionTasks(cfg.mediaPipeWasmBaseUrl);
        this._faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: cfg.mediaPipeModelAssetUrl, delegate: cfg.mediaPipeDelegate },
            runningMode: 'VIDEO',
            numFaces: cfg.maxFaces, // detect multiplicity; we track ONLY when exactly one face
            minFaceDetectionConfidence: cfg.mediaPipeMinFaceDetectionConfidence,
            minFacePresenceConfidence: cfg.mediaPipeMinFacePresenceConfidence,
            minTrackingConfidence: cfg.mediaPipeMinTrackingConfidence,
            outputFaceBlendshapes: false,
            outputFacialTransformationMatrixes: false,
        });
    }

    // ── frame loop ───────────────────────────────────────────────
    _startLoop() {
        const loop = () => {
            if (!this._running) return;
            if (!this._paused && document.visibilityState !== 'hidden') {
                this._processFrame();
            }
            this._rafId = requestAnimationFrame(loop);
        };
        this._rafId = requestAnimationFrame(loop);
    }

    _processFrame() {
        const now = performance.now();
        if (now - this._lastObservationAt < this.config.observationIntervalMs) return;
        this._lastObservationAt = now;

        const video = this._video;
        const ready = !!video && video.readyState >= 2 && video.videoWidth > 0;
        const engineReady = !!this._faceLandmarker;
        const cameraAvailable = !!this._stream && !this._cameraTrackEnded;

        let faceCount = 0;
        let landmarks = null;
        let frameBrightness = null;

        if (ready && engineReady && cameraAvailable) {
            try {
                if (video.currentTime !== this._lastFrameTime) {
                    this._lastFrameTime = video.currentTime;
                    const result = this._faceLandmarker.detectForVideo(video, now);
                    const faces = result?.faceLandmarks || [];
                    faceCount = faces.length;
                    // never silently track wrong person: only use landmarks when EXACTLY one face
                    if (faces.length === 1) landmarks = faces[0];
                } else {
                    // duplicate frame; reuse last analysis timestamp only
                    return;
                }
            } catch (err) {
                // per-frame processing failure -> UNKNOWN observation
                faceCount = 0; landmarks = null;
            }
            frameBrightness = this._sampleBrightness(video);
        }

        const obs = {
            timestampMs: now,
            wallClockMs: Date.now(),
            cameraAvailable,
            engineReady,
            processingInterrupted: !ready || document.visibilityState === 'hidden',
            faceCount,
            landmarks,
            frameWidth: video?.videoWidth || 0,
            frameHeight: video?.videoHeight || 0,
            frameBrightness,
        };

        const analysis = this.analyzer.analyze(obs);
        this.lastObservation = obs;
        this.lastAnalysis = analysis;
        this._notify();
        if (typeof this._onObservation === 'function') {
            try { this._onObservation(analysis, obs); } catch { /* listener errors must not kill loop */ }
        }
    }

    _emitUnknownTick() {
        const now = performance.now();
        const obs = {
            timestampMs: now, wallClockMs: Date.now(),
            cameraAvailable: false, engineReady: false, processingInterrupted: true,
            faceCount: 0, landmarks: null, frameWidth: 0, frameHeight: 0, frameBrightness: null,
        };
        const analysis = this.analyzer.analyze(obs);
        this.lastObservation = obs; this.lastAnalysis = analysis;
        this._notify();
        if (typeof this._onObservation === 'function') { try { this._onObservation(analysis, obs); } catch {} }
    }

    // ── brightness sampling (local only; pixels never leave device) ─
    _sampleBrightness(video) {
        try {
            if (!this._canvas) {
                this._canvas = document.createElement('canvas');
                this._canvas.width = 16; this._canvas.height = 9;
                this._ctx = this._canvas.getContext('2d', { willReadFrequently: true });
            }
            if (!this._ctx) return null;
            this._ctx.drawImage(video, 0, 0, this._canvas.width, this._canvas.height);
            const { data } = this._ctx.getImageData(0, 0, this._canvas.width, this._canvas.height);
            let sum = 0; const n = data.length / 4;
            for (let i = 0; i < data.length; i += 4) {
                // perceived luma
                sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            }
            return n > 0 ? sum / n : null;
        } catch {
            return null; // tainted canvas / draw error -> brightness unknown (not a distraction)
        }
    }

    // ── camera / DOM ─────────────────────────────────────────────
    _createVideo() {
        // Engine-owned, body-level, hidden video. Survives dashboard re-render
        // (mainEl.innerHTML rebuild) which would otherwise remove a preview element.
        let v = document.getElementById(VIDEO_ELEMENT_ID);
        if (!v) {
            v = document.createElement('video');
            v.id = VIDEO_ELEMENT_ID;
            v.setAttribute('autoplay', '');
            v.setAttribute('playsinline', '');
            v.setAttribute('muted', '');
            v.muted = true;
            // visually hidden, but NOT display:none (some browsers stop rendering); offscreen 1px
            Object.assign(v.style, {
                position: 'fixed', left: '-9999px', top: '0', width: '1px', height: '1px',
                opacity: '0', pointerEvents: 'none', zIndex: '-1',
            });
            v.setAttribute('aria-hidden', 'true');
            document.body.appendChild(v);
        }
        return v;
    }

    _detachVideo() {
        try {
            if (this._video) { this._video.srcObject = null; }
            const el = document.getElementById(VIDEO_ELEMENT_ID);
            if (el && el.parentNode) el.parentNode.removeChild(el); // only removes engine-owned element
        } catch {}
        this._video = null;
    }

    _releaseCamera() {
        try {
            if (this._stream) { this._stream.getTracks().forEach((t) => { try { t.stop(); } catch {} }); }
        } catch {}
        this._stream = null;
        this._cameraTrackEnded = false;
    }

    _handleCameraEnded() {
        this._cameraTrackEnded = true;
        this.lastError = 'Camera became unavailable.';
        // camera unavailable -> UNKNOWN; never claim active; never count as away
        this._setStatus(MonitoringStatus.CAMERA_UNAVAILABLE);
        this._emitUnknownTick();
    }

    _handleVisibility() {
        if (!this._running) return;
        if (document.visibilityState === 'hidden') {
            // don't count hidden time as distraction; no observations while hidden;
            // upstream treats the resulting gap as UNKNOWN. Mark interrupted.
            this._setStatus(MonitoringStatus.PAUSED);
        } else if (!this._paused && this._faceLandmarker) {
            this._lastObservationAt = 0;
            this._setStatus(MonitoringStatus.ACTIVE);
        }
    }

    _setStatus(status) { this.status = status; this._notify(); }
    _notify() { const s = this.getState(); this._listeners.forEach((fn) => { try { fn(s); } catch {} }); }
}

function _cameraErrorMessage(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return 'Camera permission denied. Restore access in browser site settings; no frames are uploaded.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No camera device found.';
    if (name === 'NotReadableError' || name === 'TrackStartError') return 'Camera is in use by another application.';
    if (name === 'OverconstrainedError') return 'Camera constraints could not be satisfied.';
    if (name === 'SecurityError') return 'Camera access blocked by browser security policy.';
    return 'Camera unavailable.';
}
