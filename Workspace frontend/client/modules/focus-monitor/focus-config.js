/* ============================================================
   FOCUS MONITORING — Centralized Configuration
   Every tunable threshold lives here. Nothing arbitrary is scattered
   through the implementation. Values are conservative MVP defaults;
   accuracy is intentionally approximate (not production-grade eye tracking).
   ============================================================ */

export const FocusStates = Object.freeze({
    FOCUSED: 'FOCUSED',
    AWAY: 'AWAY',
    UNKNOWN: 'UNKNOWN',
});

export const FaceStates = Object.freeze({
    FACE_PRESENT: 'FACE_PRESENT',
    FACE_NOT_DETECTED: 'FACE_NOT_DETECTED',
    CAMERA_UNAVAILABLE: 'CAMERA_UNAVAILABLE',
});

export const GazeDirections = Object.freeze({
    CENTER: 'CENTER',
    LEFT: 'LEFT',
    RIGHT: 'RIGHT',
    UP: 'UP',
    DOWN: 'DOWN',
    UNKNOWN: 'UNKNOWN',
});

export const DEFAULT_FOCUS_CONFIG = Object.freeze({
    // ── Sampling ─────────────────────────────────────────────────
    /** Minimum interval between emitted observations (ms). Frames processed via rAF; observations throttled. */
    observationIntervalMs: 150,
    /** If the gap between consecutive observations exceeds this, the whole gap is UNKNOWN (processing interruption). */
    maxObservationGapMs: 1500,

    // ── Head pose (approximately oriented toward screen) ─────────
    /** |yaw| beyond this (deg) counts as head deviation. */
    headYawThresholdDeg: 30,
    /** |pitch| beyond this (deg) counts as head deviation. */
    headPitchThresholdDeg: 25,
    /** |roll| beyond this (deg) counts as head deviation. */
    headRollThresholdDeg: 30,
    /** Linear scale converting normalized nose offset to degrees (MVP approximation). */
    yawScaleDeg: 90,
    pitchScaleDeg: 90,
    /** Reference ratio for nose vertical position when looking straight. */
    pitchReferenceRatio: 0.5,

    // ── Gaze (approximate; accounts for webcam positioning) ──────
    /** Normalized horizontal iris offset (0..1) beyond which gaze is LEFT/RIGHT. */
    gazeHorizontalThreshold: 0.32,
    /** Normalized vertical iris offset (0..1) beyond which gaze is UP/DOWN. */
    gazeVerticalThreshold: 0.30,
    /** Constant center offset to compensate webcam placement (subtracted). */
    gazeCenterOffsetX: 0.0,
    /** Constant center offset to compensate webcam below-screen bias (subtracted). */
    gazeCenterOffsetY: 0.0,
    /** Manual gaze baseline set via calibration; added to offsets above. */
    gazeBaselineX: 0.0,
    gazeBaselineY: 0.0,

    // ── Eye closure / blinks ─────────────────────────────────────
    /** Eye Aspect Ratio below this = eye closed. */
    eyeClosedEarThreshold: 0.19,
    /** Eye Aspect Ratio above this = eye open. */
    eyeOpenEarThreshold: 0.23,
    /** A closed-then-open event shorter than this (ms) = normal blink; NEVER counted as distraction. */
    blinkMaxDurationMs: 400,
    /** Sustained eye closure longer than this (ms) -> gaze unverifiable -> UNKNOWN. */
    eyeClosureUnknownMs: 600,
    /** When eyes are blinking/closed briefly, hold previous stable state instead of flagging gaze. */

    // ── Face presence persistence ────────────────────────────────
    /** Face missing must persist this long before counting as FACE_NOT_DETECTED/AWAY. Brief loss is not distraction. */
    faceMissingPersistenceMs: 1500,
    /** Face disappearance threshold (alias concept); sustained absence before AWAY. */
    faceDisappearanceThresholdMs: 1500,

    // ── Away persistence ─────────────────────────────────────────
    /** Sustained head/gaze deviation (or face missing) must persist this long before stable AWAY. Short glances are not AWAY. */
    awayPersistenceMs: 2000,
    /** Recovery: deviation must clear this long before returning to FOCUSED. */
    focusRecoveryMs: 500,

    // ── Confidence ───────────────────────────────────────────────
    /** Minimum derived landmark confidence (0..1); below -> UNKNOWN. */
    minLandmarkConfidence: 0.5,
    /** Minimum number of required landmarks present; below -> UNKNOWN. */
    minRequiredLandmarks: 468,
    /** Face must occupy at least this fraction of frame width/height; smaller -> UNKNOWN. */
    minFaceSizeRatio: 0.06,
    /** Poor lighting (mean frame luma 0..255): outside range -> UNKNOWN if detection unreliable. */
    minFrameBrightness: 40,
    maxFrameBrightness: 250,
    /** MediaPipe internal thresholds (createFromOptions). */
    mediaPipeMinFaceDetectionConfidence: 0.5,
    mediaPipeMinFacePresenceConfidence: 0.5,
    mediaPipeMinTrackingConfidence: 0.5,

    // ── Multiple faces ───────────────────────────────────────────
    /** If more than one face is detected, classify UNKNOWN (do not silently track wrong person). */
    maxFaces: 2, // request 2 from MediaPipe to *detect* multiplicity; tracking uses only when exactly 1
    multipleFacesUnknown: true,

    // ── Persistence / checkpointing ──────────────────────────────
    /** Send aggregated checkpoint to backend approximately this often (ms). */
    checkpointIntervalMs: 30000,

    // ── Camera ───────────────────────────────────────────────────
    cameraVideoWidth: 640,
    cameraVideoHeight: 360,
    cameraFacingMode: 'user',

    // ── MediaPipe assets (existing convention: dynamic CDN import) ─
    mediaPipeVisionBundleUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/vision_bundle.mjs',
    mediaPipeWasmBaseUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm',
    mediaPipeModelAssetUrl: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    mediaPipeDelegate: 'GPU',
});

/** Merge user overrides over defaults (no mutation of the frozen defaults). */
export function createFocusConfig(overrides = {}) {
    return { ...DEFAULT_FOCUS_CONFIG, ...(overrides || {}) };
}
