/* ============================================================
   FOCUS MONITORING — Focus Analyzer
   Deterministic, testable analysis of structured camera observations.
   No randomness, no network, no AI-generated scores. Given the same
   observation sequence + config, output is identical.

   Input:  structured observations (NOT raw pixels).
   Output: per-observation signals + stable attention classification
           with persistence hysteresis.

   Signals produced:
   - Face presence: FACE_PRESENT | FACE_NOT_DETECTED | CAMERA_UNAVAILABLE
   - Head pose:     yaw / pitch / roll (degrees, approximate)
   - Basic gaze:    CENTER | LEFT | RIGHT | UP | DOWN | UNKNOWN
   - Eye closure + blink events (Eye Aspect Ratio). Normal blinks are
     never classified as distraction and never penalized.
   - Confidence gating -> UNKNOWN (never treated as distraction).
   - Attention:     FOCUSED | AWAY | UNKNOWN (persistence applied)
   ============================================================ */

import { FocusStates, FaceStates, GazeDirections, createFocusConfig } from './focus-config.js';

// ── MediaPipe Face Landmarker canonical indices ──────────────
// 478 total: 468 face mesh + 10 iris. Iris requires "refineLandmarks"/facial+iris capability.
export const LM = Object.freeze({
    NOSE_TIP: 1,
    CHIN: 152,
    FOREHEAD: 10,
    LEFT_FACE_EDGE: 234,
    RIGHT_FACE_EDGE: 454,
    // Left eye (subject's left)
    LEFT_EYE_OUTER: 33,
    LEFT_EYE_INNER: 133,
    LEFT_EYE_TOP1: 160,
    LEFT_EYE_TOP2: 158,
    LEFT_EYE_BOTTOM1: 144,
    LEFT_EYE_BOTTOM2: 153,
    // Right eye (subject's right)
    RIGHT_EYE_OUTER: 263,
    RIGHT_EYE_INNER: 362,
    RIGHT_EYE_TOP1: 385,
    RIGHT_EYE_TOP2: 387,
    RIGHT_EYE_BOTTOM1: 373,
    RIGHT_EYE_BOTTOM2: 380,
    // Iris centers (468-472 left, 473-477 right); center index preferred
    LEFT_IRIS_CENTER: 468,
    RIGHT_IRIS_CENTER: 473,
    // Mouth corners (for yaw cross-check)
    MOUTH_LEFT: 61,
    MOUTH_RIGHT: 291,
});

const LEFT_EYE_EAR = [33, 160, 158, 133, 153, 144];
const RIGHT_EYE_EAR = [362, 385, 387, 263, 373, 380];

function _dist(a, b) {
    if (!a || !b) return 0;
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.hypot(dx, dy);
}

function _finite(p) {
    return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function _clamp01(v) {
    if (!Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(1, v));
}

// ── Eye Aspect Ratio ─────────────────────────────────────────
/** EAR = (||p2-p6|| + ||p3-p5||) / (2 * ||p1-p4||). 6 canonical eye points. */
export function eyeAspectRatio(eyePoints) {
    if (!eyePoints || eyePoints.length < 6) return null;
    const [p1, p2, p3, p4, p5, p6] = eyePoints;
    if (![p1, p2, p3, p4, p5, p6].every(_finite)) return null;
    const horiz = _dist(p1, p4);
    if (horiz <= 1e-6) return null;
    return (_dist(p2, p6) + _dist(p3, p5)) / (2 * horiz);
}

function _eyePoints(landmarks, idx) {
    if (!landmarks || landmarks.length <= Math.max(...idx)) return null;
    return idx.map((i) => landmarks[i]);
}

// ── Head pose (approximate, deterministic) ───────────────────
/**
 * Estimate yaw/pitch/roll in degrees from facial landmarks.
 * MVP approximation, NOT precise pose. `valid=false` if required landmarks missing.
 */
export function estimateHeadPose(landmarks, config = createFocusConfig()) {
    const invalid = { yaw: 0, pitch: 0, roll: 0, valid: false };
    if (!Array.isArray(landmarks) || landmarks.length <= LM.CHIN) return invalid;

    const nose = landmarks[LM.NOSE_TIP];
    const chin = landmarks[LM.CHIN];
    const eyeA = landmarks[LM.LEFT_EYE_OUTER];   // subject's left eye
    const eyeB = landmarks[LM.RIGHT_EYE_OUTER];  // subject's right eye
    const mouthL = landmarks[LM.MOUTH_LEFT];
    const mouthR = landmarks[LM.MOUTH_RIGHT];

    if (![nose, chin, eyeA, eyeB].every(_finite)) return invalid;

    // eye line ordering in image space; roll magnitude is what matters
    const eyeLeftImg = eyeA.x <= eyeB.x ? eyeA : eyeB;
    const eyeRightImg = eyeA.x <= eyeB.x ? eyeB : eyeA;

    const eyeWidth = _dist(eyeLeftImg, eyeRightImg);
    if (eyeWidth <= 1e-6) return invalid;

    const midEyeX = (eyeLeftImg.x + eyeRightImg.x) / 2;
    const midEyeY = (eyeLeftImg.y + eyeRightImg.y) / 2;

    // Roll: angle of the eye line.
    const roll = Math.atan2(eyeRightImg.y - eyeLeftImg.y, eyeRightImg.x - eyeLeftImg.x) * (180 / Math.PI);

    // Yaw: horizontal nose offset relative to eye midline (normalized by eye width),
    // cross-checked against nose vs mouth midline. Scale to degrees.
    let noseOffsetX = (nose.x - midEyeX) / eyeWidth;
    if (_finite(mouthL) && _finite(mouthR)) {
        const mouthWidth = _dist(mouthL, mouthR);
        if (mouthWidth > 1e-6) {
            const mouthMidX = (mouthL.x + mouthR.x) / 2;
            const noseMouthOffsetX = (nose.x - mouthMidX) / mouthWidth;
            noseOffsetX = (noseOffsetX + noseMouthOffsetX) / 2;
        }
    }
    const yaw = noseOffsetX * config.yawScaleDeg;

    // Pitch: vertical nose position relative to eye->chin span.
    const spanY = chin.y - midEyeY;
    let pitch = 0;
    if (Math.abs(spanY) > 1e-6) {
        const noseRatio = (nose.y - midEyeY) / spanY;
        pitch = (noseRatio - config.pitchReferenceRatio) * config.pitchScaleDeg;
    }

    return { yaw, pitch, roll, valid: true };
}

// ── Gaze (approximate iris position) ─────────────────────────
function _irisCenter(landmarks, centerIdx, rangeStart) {
    if (!landmarks) return null;
    const center = landmarks[centerIdx];
    if (_finite(center)) return { x: center.x, y: center.y };
    // fallback: average the 4 ring points
    if (landmarks.length > rangeStart + 4) {
        const pts = [landmarks[rangeStart + 1], landmarks[rangeStart + 2], landmarks[rangeStart + 3], landmarks[rangeStart + 4]].filter(_finite);
        if (pts.length >= 2) {
            const sx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
            const sy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
            return { x: sx, y: sy };
        }
    }
    return null;
}

function _eyeGazeOffset(landmarks, { outer, inner, top1, top2, bottom1, bottom2, irisCenterIdx, irisRangeStart }) {
    const outerP = landmarks[outer];
    const innerP = landmarks[inner];
    const top1P = landmarks[top1];
    const top2P = landmarks[top2];
    const bottom1P = landmarks[bottom1];
    const bottom2P = landmarks[bottom2];
    if (![outerP, innerP, top1P, top2P, bottom1P, bottom2P].every(_finite)) return null;

    const iris = _irisCenter(landmarks, irisCenterIdx, irisRangeStart);
    if (!iris) return null;

    const eyeWidth = _dist(outerP, innerP);
    if (eyeWidth <= 1e-6) return null;

    const centerX = (outerP.x + innerP.x) / 2;
    const topY = (top1P.y + top2P.y) / 2;
    const bottomY = (bottom1P.y + bottom2P.y) / 2;
    const centerY = (topY + bottomY) / 2;
    const eyeHeight = Math.abs(bottomY - topY);

    const offsetX = (iris.x - centerX) / eyeWidth;
    // vertical normalized by eye width for stability when lids are nearly closed
    const offsetY = eyeHeight > 1e-6 ? (iris.y - centerY) / eyeHeight : (iris.y - centerY) / eyeWidth;

    return { offsetX, offsetY };
}

/**
 * Estimate gaze direction. Returns {direction, x, y, valid}.
 * `x`,`y` are normalized iris offsets (after calibration offsets). Approximate.
 */
export function estimateGaze(landmarks, config = createFocusConfig()) {
    const unknown = { direction: GazeDirections.UNKNOWN, x: 0, y: 0, valid: false };
    if (!Array.isArray(landmarks) || landmarks.length <= LM.RIGHT_IRIS_CENTER) return unknown;

    const left = _eyeGazeOffset(landmarks, {
        outer: LM.LEFT_EYE_OUTER, inner: LM.LEFT_EYE_INNER,
        top1: LM.LEFT_EYE_TOP1, top2: LM.LEFT_EYE_TOP2,
        bottom1: LM.LEFT_EYE_BOTTOM1, bottom2: LM.LEFT_EYE_BOTTOM2,
        irisCenterIdx: LM.LEFT_IRIS_CENTER, irisRangeStart: 468,
    });
    const right = _eyeGazeOffset(landmarks, {
        outer: LM.RIGHT_EYE_OUTER, inner: LM.RIGHT_EYE_INNER,
        top1: LM.RIGHT_EYE_TOP1, top2: LM.RIGHT_EYE_TOP2,
        bottom1: LM.RIGHT_EYE_BOTTOM1, bottom2: LM.RIGHT_EYE_BOTTOM2,
        irisCenterIdx: LM.RIGHT_IRIS_CENTER, irisRangeStart: 473,
    });

    const xs = [left, right].filter(Boolean).map((e) => e.offsetX);
    const ys = [left, right].filter(Boolean).map((e) => e.offsetY);
    if (xs.length === 0 || ys.length === 0) return unknown;

    let x = xs.reduce((a, b) => a + b, 0) / xs.length;
    let y = ys.reduce((a, b) => a + b, 0) / ys.length;

    // compensate webcam positioning + manual calibration baseline
    x = x - config.gazeCenterOffsetX - config.gazeBaselineX;
    y = y - config.gazeCenterOffsetY - config.gazeBaselineY;

    let direction = GazeDirections.CENTER;
    if (Math.abs(x) >= config.gazeHorizontalThreshold || Math.abs(y) >= config.gazeVerticalThreshold) {
        // pick dominant axis
        if (Math.abs(x) >= Math.abs(y)) {
            direction = x < 0 ? GazeDirections.LEFT : GazeDirections.RIGHT;
        } else {
            direction = y < 0 ? GazeDirections.UP : GazeDirections.DOWN;
        }
    }

    return { direction, x, y, valid: true };
}

// ── Landmark confidence (no explicit MediaPipe score available) ─
export function landmarkConfidence(landmarks, frameWidth, frameHeight, config = createFocusConfig()) {
    if (!Array.isArray(landmarks) || landmarks.length < config.minRequiredLandmarks) return 0;

    let finiteCount = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of landmarks) {
        if (_finite(p)) {
            finiteCount++;
            if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
        }
    }
    const required = Math.min(config.minRequiredLandmarks, landmarks.length);
    if (finiteCount < required) return 0;

    // face size ratio (normalized 0..1 coords vs pixel coords; MediaPipe normalized 0..1)
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const width = Number.isFinite(frameWidth) && frameWidth > 0 ? frameWidth : 1;
    const height = Number.isFinite(frameHeight) && frameHeight > 0 ? frameHeight : 1;
    // MediaPipe returns normalized coords; spanX/spanY already fractions if <=1
    const faceW = spanX <= 1.5 ? spanX : spanX / width;
    const faceH = spanY <= 1.5 ? spanY : spanY / height;
    const sizeRatio = Math.min(faceW, faceH);

    let confidence = 1;
    if (sizeRatio < config.minFaceSizeRatio) {
        confidence *= _clamp01(sizeRatio / config.minFaceSizeRatio);
    }
    return _clamp01(confidence);
}

// ── FocusAnalyzer (stateful persistence machine; deterministic) ──

export class FocusAnalyzer {
    constructor(overrides = {}) {
        this.config = createFocusConfig(overrides);
        this.reset();
    }

    reset() {
        this._stable = FocusStates.UNKNOWN;
        this._pendingCandidate = null;
        this._pendingSince = null;
        this._faceMissingSince = null;
        this._lastFacePresentAt = null;
        this._eyeClosedSince = null;
        this._eyesClosed = false;
        this._blinkCount = 0;
        this._lastBlinkAt = null;
        this._lastAttention = FocusStates.UNKNOWN;
        this._gazeBaselineX = this.config.gazeBaselineX;
        this._gazeBaselineY = this.config.gazeBaselineY;
    }

    get attentionState() { return this._stable; }
    get blinkCount() { return this._blinkCount; }

    /** Set manual gaze baseline (calibration). Deterministic. */
    setGazeBaseline({ x = 0, y = 0 } = {}) {
        this._gazeBaselineX = Number.isFinite(x) ? x : 0;
        this._gazeBaselineY = Number.isFinite(y) ? y : 0;
    }

    /**
     * Process one structured observation. Returns analysis. Deterministic.
     * @param {object} obs
     * @param {number} obs.timestampMs - monotonic ms (caller-supplied; NOT wall clock)
     * @param {boolean} obs.cameraAvailable
     * @param {boolean} [obs.engineReady=true]
     * @param {boolean} [obs.processingInterrupted=false]
     * @param {number} obs.faceCount
     * @param {Array|null} obs.landmarks - 478-point normalized array or null
     * @param {number|null} [obs.frameBrightness] - 0..255 mean luma or null
     * @param {number} [obs.frameWidth]
     * @param {number} [obs.frameHeight]
     */
    analyze(obs) {
        const cfg = { ...this.config, gazeBaselineX: this._gazeBaselineX, gazeBaselineY: this._gazeBaselineY };
        const cfgPoorMin = cfg.minFrameBrightness;
        const cfgPoorMax = cfg.maxFrameBrightness;
        const now = Number.isFinite(obs.timestampMs) ? obs.timestampMs : 0;
        const cameraAvailable = !!obs.cameraAvailable;
        const engineReady = obs.engineReady !== false;
        const processingInterrupted = !!obs.processingInterrupted;
        const faceCount = Number.isFinite(obs.faceCount) ? obs.faceCount : 0;
        const landmarks = Array.isArray(obs.landmarks) ? obs.landmarks : null;

        // ── Face state ──
        let faceState;
        if (!cameraAvailable || !engineReady) {
            faceState = FaceStates.CAMERA_UNAVAILABLE;
        } else if (faceCount === 1 && landmarks) {
            faceState = FaceStates.FACE_PRESENT;
        } else {
            faceState = FaceStates.FACE_NOT_DETECTED;
        }

        // ── Face-missing persistence tracking ──
        if (faceState === FaceStates.FACE_PRESENT) {
            this._faceMissingSince = null;
            this._lastFacePresentAt = now;
        } else if (faceState === FaceStates.FACE_NOT_DETECTED) {
            if (this._faceMissingSince === null) this._faceMissingSince = now;
        } else {
            // camera unavailable is its own UNKNOWN; don't treat as face-missing
        }

        const multipleFaces = faceCount > 1;
        const frameBrightness = Number.isFinite(obs.frameBrightness) ? obs.frameBrightness : null;
        const poorLighting = frameBrightness !== null &&
            (frameBrightness < cfgPoorMin || frameBrightness > cfgPoorMax);

        // ── Geometry (only when a single reliable face is present) ──
        let headPose = { yaw: 0, pitch: 0, roll: 0, valid: false };
        let gaze = { direction: GazeDirections.UNKNOWN, x: 0, y: 0, valid: false };
        let confidence = 0;
        let confidenceSufficient = false;
        let leftEAR = null, rightEAR = null;

        if (faceState === FaceStates.FACE_PRESENT) {
            headPose = estimateHeadPose(landmarks, cfg);
            gaze = estimateGaze(landmarks, cfg);
            confidence = landmarkConfidence(landmarks, obs.frameWidth, obs.frameHeight, cfg);
            confidenceSufficient = confidence >= cfg.minLandmarkConfidence;

            const leftPts = _eyePoints(landmarks, LEFT_EYE_EAR);
            const rightPts = _eyePoints(landmarks, RIGHT_EYE_EAR);
            leftEAR = eyeAspectRatio(leftPts);
            rightEAR = eyeAspectRatio(rightPts);
        }

        // ── Eye closure + blink tracking ──
        const ears = [leftEAR, rightEAR].filter((v) => v !== null && Number.isFinite(v));
        const eyeClosedNow = ears.length > 0 &&
            ears.every((e) => e < cfg.eyeClosedEarThreshold);
        // hysteresis: reopen only above eyeOpenEarThreshold
        let eyesClosed;
        if (this._eyesClosed) {
            eyesClosed = !(ears.length > 0 && ears.every((e) => e >= cfg.eyeOpenEarThreshold));
        } else {
            eyesClosed = eyeClosedNow;
        }

        let blink = false;
        if (eyesClosed && !this._eyesClosed) {
            this._eyeClosedSince = now;
        } else if (!eyesClosed && this._eyesClosed) {
            const closedDur = this._eyeClosedSince != null ? now - this._eyeClosedSince : 0;
            if (closedDur <= cfg.blinkMaxDurationMs) {
                blink = true;              // normal blink; NOT distraction; NOT penalized
                this._blinkCount += 1;
                this._lastBlinkAt = now;
            }
            this._eyeClosedSince = null;
        }
        this._eyesClosed = eyesClosed;

        const eyeClosedDurationMs = eyesClosed && this._eyeClosedSince != null ? now - this._eyeClosedSince : 0;
        const sustainedEyeClosure = eyesClosed && eyeClosedDurationMs > cfg.eyeClosureUnknownMs;
        const blinkActive = eyesClosed && eyeClosedDurationMs <= cfg.blinkMaxDurationMs;

        // ── Raw attention candidate (pre-persistence) ──
        let raw = FocusStates.UNKNOWN;
        let awayReason = null;
        let unknownReason = null;

        if (!cameraAvailable) {
            raw = FocusStates.UNKNOWN; unknownReason = 'CAMERA_UNAVAILABLE';
        } else if (poorLighting) {
            raw = FocusStates.UNKNOWN; unknownReason = 'POOR_LIGHTING';
        } else if (!engineReady) {
            raw = FocusStates.UNKNOWN; unknownReason = 'ENGINE_NOT_READY';
        } else if (processingInterrupted) {
            raw = FocusStates.UNKNOWN; unknownReason = 'PROCESSING_INTERRUPTED';
        } else if (multipleFaces) {
            raw = FocusStates.UNKNOWN; unknownReason = 'MULTIPLE_FACES';
        } else if (faceState === FaceStates.FACE_NOT_DETECTED) {
            // brief disappearance handled by persistence; raw candidate AWAY
            raw = FocusStates.AWAY; awayReason = 'FACE_NOT_DETECTED';
        } else if (!confidenceSufficient) {
            raw = FocusStates.UNKNOWN; unknownReason = 'LOW_CONFIDENCE';
        } else if (!headPose.valid) {
            raw = FocusStates.UNKNOWN; unknownReason = 'HEAD_POSE_UNAVAILABLE';
        } else if (sustainedEyeClosure) {
            raw = FocusStates.UNKNOWN; unknownReason = 'EYES_CLOSED';
        } else {
            // eyes fine (or normal blink/closed briefly) -> hold gaze from previous when blinking
            const headDeviated =
                Math.abs(headPose.yaw) > cfg.headYawThresholdDeg ||
                Math.abs(headPose.pitch) > cfg.headPitchThresholdDeg ||
                Math.abs(headPose.roll) > cfg.headRollThresholdDeg;

            let gazeDeviated = false;
            let gazeUnknown = false;
            if (!blinkActive && !eyesClosed) {
                if (!gaze.valid) { gazeUnknown = true; }
                else if (gaze.direction !== GazeDirections.CENTER) { gazeDeviated = true; }
            } else {
                // ordinary blink / brief closure: do not count as gaze deviation
            }

            if (headDeviated) {
                raw = FocusStates.AWAY; awayReason = 'HEAD_DEVIATION';
            } else if (gazeUnknown) {
                raw = FocusStates.UNKNOWN; unknownReason = 'GAZE_UNKNOWN';
            } else if (gazeDeviated) {
                raw = FocusStates.AWAY; awayReason = 'GAZE_DEVIATION';
            } else {
                raw = FocusStates.FOCUSED;
            }
        }

        // ── Persistence hysteresis ──
        this._applyPersistence(raw, awayReason, now);

        const attentionState = this._stable;
        this._lastAttention = attentionState;

        return {
            timestampMs: now,
            faceState,
            faceCount,
            multipleFaces,
            cameraAvailable,
            engineReady,
            processingInterrupted,
            headPose,
            gaze,
            leftEAR, rightEAR,
            eyesClosed,
            eyeClosedDurationMs,
            blink,
            blinkActive,
            sustainedEyeClosure,
            blinkCount: this._blinkCount,
            confidence,
            confidenceSufficient,
            rawAttention: raw,
            awayReason,
            unknownReason,
            attentionState,
        };
    }

    _applyPersistence(raw, awayReason, now) {
        const cfg = this.config;

        if (raw === FocusStates.UNKNOWN) {
            this._pendingCandidate = null; this._pendingSince = null;
            this._stable = FocusStates.UNKNOWN;
            return;
        }

        if (raw === FocusStates.FOCUSED) {
            if (this._stable === FocusStates.AWAY) {
                // recovery persistence
                if (this._pendingCandidate !== FocusStates.FOCUSED) {
                    this._pendingCandidate = FocusStates.FOCUSED; this._pendingSince = now;
                }
                if (now - this._pendingSince >= cfg.focusRecoveryMs) {
                    this._stable = FocusStates.FOCUSED; this._pendingCandidate = null; this._pendingSince = null;
                }
                // stay AWAY until recovery satisfied
            } else {
                this._stable = FocusStates.FOCUSED; this._pendingCandidate = null; this._pendingSince = null;
            }
            return;
        }

        // raw === AWAY
        if (this._stable === FocusStates.AWAY) { this._pendingCandidate = null; this._pendingSince = null; return; }
        if (this._pendingCandidate !== FocusStates.AWAY) { this._pendingCandidate = FocusStates.AWAY; this._pendingSince = now; }
        const required = Math.max(
            cfg.awayPersistenceMs,
            awayReason === 'FACE_NOT_DETECTED' ? Math.max(cfg.faceMissingPersistenceMs, cfg.faceDisappearanceThresholdMs) : 0
        );
        if (now - this._pendingSince >= required) {
            this._stable = FocusStates.AWAY; this._pendingCandidate = null; this._pendingSince = null;
        }
    }
}
