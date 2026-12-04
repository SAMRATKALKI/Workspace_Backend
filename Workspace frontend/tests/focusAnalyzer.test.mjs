import assert from 'node:assert/strict';
import test from 'node:test';

import {
    FocusAnalyzer,
    estimateHeadPose,
    estimateGaze,
    eyeAspectRatio,
    landmarkConfidence,
} from '../client/modules/focus-monitor/focus-analyzer.js';
import { FocusStates, FaceStates, GazeDirections } from '../client/modules/focus-monitor/focus-config.js';

// Build a synthetic 478-landmark face. `pose` tweaks key points.
function makeFace(overrides = {}) {
    const lm = new Array(478).fill(0).map(() => ({ x: 0.5, y: 0.5, z: 0 }));
    const set = (i, x, y) => { lm[i] = { x, y, z: 0 }; };
    // eyes
    set(33, 0.42, 0.45); set(133, 0.48, 0.45);
    set(263, 0.58, 0.45); set(362, 0.52, 0.45);
    set(160, 0.43, 0.435); set(158, 0.47, 0.435); set(144, 0.43, 0.465); set(153, 0.47, 0.465);
    set(385, 0.53, 0.435); set(387, 0.57, 0.435); set(373, 0.53, 0.465); set(380, 0.57, 0.465);
    // iris centers
    set(468, 0.45, 0.45); set(473, 0.55, 0.45);
    // nose / chin / mouth
    set(1, 0.5, 0.55); set(152, 0.5, 0.75); set(61, 0.45, 0.62); set(291, 0.55, 0.62);
    // apply overrides {index:[x,y]}
    for (const [k, v] of Object.entries(overrides)) set(Number(k), v[0], v[1]);
    return lm;
}

function obs(landmarks, extra = {}) {
    return {
        timestampMs: 0, cameraAvailable: true, engineReady: true, processingInterrupted: false,
        faceCount: landmarks ? 1 : 0, landmarks, frameWidth: 640, frameHeight: 360, frameBrightness: 120,
        ...extra,
    };
}

test('eyeAspectRatio: open vs closed', () => {
    const open = eyeAspectRatio([{ x: 0, y: 0.5 }, { x: 0.1, y: 0.4 }, { x: 0.3, y: 0.4 }, { x: 0.4, y: 0.5 }, { x: 0.3, y: 0.6 }, { x: 0.1, y: 0.6 }]);
    const closed = eyeAspectRatio([{ x: 0, y: 0.5 }, { x: 0.1, y: 0.5 }, { x: 0.3, y: 0.5 }, { x: 0.4, y: 0.5 }, { x: 0.3, y: 0.5 }, { x: 0.1, y: 0.5 }]);
    assert.ok(open > 0.2, `open EAR ${open}`);
    assert.ok(closed < 0.05, `closed EAR ${closed}`);
});

test('estimateHeadPose: straight face low deviation; valid', () => {
    const p = estimateHeadPose(makeFace(), { yawScaleDeg: 90, pitchScaleDeg: 90, pitchReferenceRatio: 0.5 });
    assert.ok(p.valid);
    assert.ok(Math.abs(p.yaw) < 15, `yaw ${p.yaw}`);
    assert.ok(Math.abs(p.roll) < 5, `roll ${p.roll}`);
});

test('estimateHeadPose: missing landmarks -> invalid', () => {
    assert.equal(estimateHeadPose(null, {}).valid, false);
    assert.equal(estimateHeadPose(new Array(10).fill({ x: 0, y: 0 }), {}).valid, false);
});

test('estimateGaze: center iris -> CENTER', () => {
    const g = estimateGaze(makeFace(), { gazeHorizontalThreshold: 0.32, gazeVerticalThreshold: 0.3, gazeCenterOffsetX: 0, gazeCenterOffsetY: 0, gazeBaselineX: 0, gazeBaselineY: 0 });
    assert.equal(g.direction, GazeDirections.CENTER);
});

test('estimateGaze: iris shifted -> deviation (deterministic)', () => {
    // shift both irises left
    const face = makeFace({ 468: [0.40, 0.45], 473: [0.50, 0.45] });
    const cfg = { gazeHorizontalThreshold: 0.32, gazeVerticalThreshold: 0.3, gazeCenterOffsetX: 0, gazeCenterOffsetY: 0, gazeBaselineX: 0, gazeBaselineY: 0 };
    const g = estimateGaze(face, cfg);
    assert.ok(g.direction === GazeDirections.LEFT || g.direction === GazeDirections.RIGHT, `dir ${g.direction}`);
});

test('estimateGaze: no iris landmarks -> UNKNOWN', () => {
    const face = makeFace(); for (let i = 468; i <= 477; i++) face[i] = { x: NaN, y: NaN, z: 0 };
    const g = estimateGaze(face, { gazeHorizontalThreshold: 0.32, gazeVerticalThreshold: 0.3, gazeCenterOffsetX: 0, gazeCenterOffsetY: 0, gazeBaselineX: 0, gazeBaselineY: 0 });
    assert.equal(g.direction, GazeDirections.UNKNOWN);
    assert.equal(g.valid, false);
});

test('landmarkConfidence: full finite face -> 1; too few -> 0', () => {
    assert.equal(landmarkConfidence(makeFace(), 640, 360, { minRequiredLandmarks: 468, minFaceSizeRatio: 0.06 }), 1);
    assert.equal(landmarkConfidence(new Array(100).fill({ x: 0.5, y: 0.5 }), 640, 360, { minRequiredLandmarks: 468, minFaceSizeRatio: 0.06 }), 0);
});

test('FACE_NOT_DETECTED: brief disappearance not immediately AWAY; sustained -> AWAY', () => {
    const a = new FocusAnalyzer({ awayPersistenceMs: 2000, faceMissingPersistenceMs: 1500, faceDisappearanceThresholdMs: 1500 });
    const face = makeFace();
    // focused for a while
    for (let t = 0; t <= 2000; t += 150) a.analyze(obs(face, { timestampMs: t }));
    assert.equal(a.attentionState, FocusStates.FOCUSED);
    // brief face loss 300ms -> not away
    a.analyze(obs(null, { timestampMs: 2150, faceCount: 0 }));
    a.analyze(obs(null, { timestampMs: 2300, faceCount: 0 }));
    let r = a.analyze(obs(face, { timestampMs: 2450 }));
    assert.notEqual(r.attentionState, FocusStates.AWAY);
    // sustained missing > persistence -> AWAY
    for (let t = 2500; t <= 6000; t += 150) r = a.analyze(obs(null, { timestampMs: t, faceCount: 0 }));
    assert.equal(r.attentionState, FocusStates.AWAY);
    assert.equal(r.awayReason, 'FACE_NOT_DETECTED');
    assert.equal(r.faceState, FaceStates.FACE_NOT_DETECTED);
});

test('CAMERA_UNAVAILABLE -> UNKNOWN, never AWAY', () => {
    const a = new FocusAnalyzer();
    const r = a.analyze(obs(null, { timestampMs: 0, cameraAvailable: false, faceCount: 0 }));
    assert.equal(r.attentionState, FocusStates.UNKNOWN);
    assert.equal(r.faceState, FaceStates.CAMERA_UNAVAILABLE);
    assert.equal(r.unknownReason, 'CAMERA_UNAVAILABLE');
});

test('multiple faces -> UNKNOWN, not silently tracking wrong person', () => {
    const a = new FocusAnalyzer();
    const r = a.analyze(obs(makeFace(), { timestampMs: 0, faceCount: 2, landmarks: makeFace() }));
    assert.equal(r.attentionState, FocusStates.UNKNOWN);
    assert.equal(r.unknownReason, 'MULTIPLE_FACES');
});

test('processing interruption -> UNKNOWN, never AWAY', () => {
    const a = new FocusAnalyzer();
    const r = a.analyze(obs(makeFace(), { timestampMs: 0, processingInterrupted: true }));
    assert.equal(r.attentionState, FocusStates.UNKNOWN);
    assert.equal(r.unknownReason, 'PROCESSING_INTERRUPTED');
});

test('poor lighting -> UNKNOWN', () => {
    const a = new FocusAnalyzer({ minFrameBrightness: 40, maxFrameBrightness: 250 });
    const r = a.analyze(obs(makeFace(), { timestampMs: 0, frameBrightness: 5 }));
    assert.equal(r.attentionState, FocusStates.UNKNOWN);
    assert.equal(r.unknownReason, 'POOR_LIGHTING');
});

test('UNKNOWN is never treated as distraction (not AWAY)', () => {
    const a = new FocusAnalyzer();
    const r = a.analyze(obs(null, { timestampMs: 0, cameraAvailable: false }));
    assert.notEqual(r.attentionState, FocusStates.AWAY);
});

test('ordinary blink is not classified as distraction; blink counted; not penalized', () => {
    const a = new FocusAnalyzer({ blinkMaxDurationMs: 400, eyeClosedEarThreshold: 0.19, eyeOpenEarThreshold: 0.23 });
    const open = makeFace();
    // closed eyes: collapse lids
    // closed eyes: collapse lids to same-x at eye center y
    const closed = makeFace({
        160: [0.45, 0.45], 158: [0.45, 0.45], 144: [0.45, 0.45], 153: [0.45, 0.45],
        385: [0.55, 0.45], 387: [0.55, 0.45], 373: [0.55, 0.45], 380: [0.55, 0.45],
    });
    for (let t = 0; t <= 1500; t += 150) a.analyze(obs(open, { timestampMs: t }));
    assert.equal(a.attentionState, FocusStates.FOCUSED);
    // blink: closed 150ms then open
    a.analyze(obs(closed, { timestampMs: 1600 }));
    const r = a.analyze(obs(open, { timestampMs: 1750 }));
    assert.equal(r.blinkCount, 1);
    assert.equal(r.attentionState, FocusStates.FOCUSED); // not distraction
});

test('sustained eye closure -> UNKNOWN (not away, not focused)', () => {
    const a = new FocusAnalyzer({ eyeClosureUnknownMs: 600, eyeClosedEarThreshold: 0.19, eyeOpenEarThreshold: 0.23 });
    // closed eyes: collapse lids to same-x at eye center y
    const closed = makeFace({
        160: [0.45, 0.45], 158: [0.45, 0.45], 144: [0.45, 0.45], 153: [0.45, 0.45],
        385: [0.55, 0.45], 387: [0.55, 0.45], 373: [0.55, 0.45], 380: [0.55, 0.45],
    });
    for (let t = 0; t <= 2000; t += 150) a.analyze(obs(closed, { timestampMs: t }));
    const r = a.analyze(obs(closed, { timestampMs: 2000 }));
    assert.equal(r.attentionState, FocusStates.UNKNOWN);
    assert.notEqual(r.attentionState, FocusStates.AWAY);
});

test('sustained head deviation -> AWAY only after persistence', () => {
    const a = new FocusAnalyzer({ awayPersistenceMs: 2000, headYawThresholdDeg: 30 });
    const face = makeFace();
    for (let t = 0; t <= 1000; t += 150) a.analyze(obs(face, { timestampMs: t }));
    // turn head: shift nose + mouth strongly to one side -> yaw deviation
    const turned = makeFace({ 1: [0.72, 0.55], 61: [0.62, 0.62], 291: [0.78, 0.62], 468: [0.52, 0.45], 473: [0.62, 0.45] });
    let r;
    for (let t = 1150; t <= 1400; t += 150) r = a.analyze(obs(turned, { timestampMs: t })); // < 2000ms
    assert.notEqual(r.attentionState, FocusStates.AWAY);
    for (let t = 1500; t <= 4000; t += 150) r = a.analyze(obs(turned, { timestampMs: t }));
    assert.equal(r.attentionState, FocusStates.AWAY);
    assert.ok(r.awayReason === 'HEAD_DEVIATION' || r.awayReason === 'GAZE_DEVIATION', `reason ${r.awayReason}`);
});

test('short glance (brief gaze deviation) is not AWAY', () => {
    const a = new FocusAnalyzer({ awayPersistenceMs: 2000 });
    const face = makeFace();
    for (let t = 0; t <= 1000; t += 150) a.analyze(obs(face, { timestampMs: t }));
    const glance = makeFace({ 468: [0.40, 0.45], 473: [0.50, 0.45] });
    a.analyze(obs(glance, { timestampMs: 1150 })); // brief
    const r = a.analyze(obs(face, { timestampMs: 1300 })); // back
    assert.notEqual(r.attentionState, FocusStates.AWAY);
});

test('classification is deterministic: identical input sequence -> identical output', () => {
    const seq = [];
    const face = makeFace();
    for (let t = 0; t <= 3000; t += 150) seq.push(obs(face, { timestampMs: t }));
    const run = () => { const a = new FocusAnalyzer(); return seq.map((o) => a.analyze(o).attentionState); };
    assert.deepEqual(run(), run());
});
