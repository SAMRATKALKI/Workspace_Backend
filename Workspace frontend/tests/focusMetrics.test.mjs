import assert from 'node:assert/strict';
import test from 'node:test';

import { FocusMetricsTracker, computeFocusScore } from '../client/modules/focus-monitor/focus-metrics.js';
import { FocusStates } from '../client/modules/focus-monitor/focus-config.js';

test('computeFocusScore: focused/(focused+away)*100; unknown excluded; NULL when no valid', () => {
    assert.equal(computeFocusScore(90, 10), 90);
    assert.equal(computeFocusScore(100, 0), 100);
    assert.equal(computeFocusScore(0, 100), 0);
    assert.equal(computeFocusScore(0, 0), null);   // no valid observations -> NULL not zero
    assert.equal(computeFocusScore(50, 50), 50);
});

test('non-overlapping intervals; no double counting; totals internally consistent', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.start(0);
    m.record(0, FocusStates.FOCUSED);
    m.record(1000, FocusStates.FOCUSED);
    m.record(2000, FocusStates.FOCUSED);
    m.record(2000, FocusStates.AWAY);
    m.record(3000, FocusStates.AWAY);
    m.record(4000, FocusStates.UNKNOWN);
    m.record(5000, FocusStates.UNKNOWN);
    const s = m.stop(6000);
    // 0-2000 focused (2000ms), 2000-4000 away (2000ms), 4000-6000 unknown (2000ms)
    assert.equal(s.focusedDurationSeconds, 2);
    assert.equal(s.awayDurationSeconds, 2);
    assert.equal(s.unknownDurationSeconds, 2);
    assert.equal(s.monitoringDurationSeconds, s.focusedDurationSeconds + s.awayDurationSeconds + s.unknownDurationSeconds);
    assert.equal(s.monitoringDurationSeconds, 6);
    assert.equal(s.focusScore, 50);
    assert.equal(s.validMonitoringDurationSeconds, 4);
});

test('out-of-order / zero-length intervals do not double count', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 5000 });
    m.start(0);
    m.record(100, FocusStates.FOCUSED);
    m.record(100, FocusStates.FOCUSED); // same timestamp
    m.record(100, FocusStates.AWAY);    // same timestamp
    m.record(50, FocusStates.AWAY);     // backwards in time -> ignored
    const s = m.snapshot();
    assert.equal(s.monitoringDurationSeconds, 0);
    assert.equal(s.focusedDurationSeconds, 0);
});

test('processing gap -> UNKNOWN, never away', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.start(0);
    m.record(0, FocusStates.FOCUSED);
    m.record(1000, FocusStates.FOCUSED);
    // gap of 5000ms (tab suspension / processing interruption)
    m.record(6000, FocusStates.FOCUSED);
    const s = m.stop(7000);
    // 0-1000 focused, 1000-6000 unknown gap (5000ms), 6000-7000 focused
    assert.equal(s.focusedDurationSeconds, 2);
    assert.equal(s.awayDurationSeconds, 0);
    assert.equal(s.unknownDurationSeconds, 5);
    assert.equal(s.monitoringDurationSeconds, 7);
    assert.equal(s.focusScore, 100); // unknown excluded from score
});

test('unknown duration excluded from score; unknown never distraction', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.start(0);
    m.record(0, FocusStates.UNKNOWN);
    m.record(1000, FocusStates.UNKNOWN);
    m.record(2000, FocusStates.UNKNOWN);
    const s = m.stop(3000);
    assert.equal(s.awayDurationSeconds, 0);
    assert.equal(s.focusScore, null);
    assert.equal(s.unknownDurationSeconds, 3);
});

test('normal blinks are not away time', () => {
    // analyzer would not emit AWAY for blinks; metrics only counts emitted states.
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.start(0);
    m.record(0, FocusStates.FOCUSED);
    m.record(1000, FocusStates.FOCUSED); // blink frame still FOCUSED from analyzer
    m.record(2000, FocusStates.FOCUSED);
    const s = m.stop(3000);
    assert.equal(s.awayDurationSeconds, 0);
    assert.equal(s.focusScore, 100);
});

test('camera failures are UNKNOWN not away', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.start(0);
    m.record(0, FocusStates.UNKNOWN);   // CAMERA_UNAVAILABLE
    m.record(1000, FocusStates.UNKNOWN);
    const s = m.stop(2000);
    assert.equal(s.awayDurationSeconds, 0);
    assert.equal(s.focusScore, null);
});

test('pause (break) is not monitored; paused span not counted', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.start(0);
    m.record(0, FocusStates.FOCUSED);
    m.record(1000, FocusStates.FOCUSED);
    m.pause(2000);          // focused 0-2000
    // ... break for 5000ms not monitored ...
    m.resume(7000);
    m.record(7000, FocusStates.FOCUSED);
    m.record(8000, FocusStates.FOCUSED);
    const s = m.stop(9000);
    assert.equal(s.focusedDurationSeconds, 4); // 0-2000 + 7000-9000
    assert.equal(s.monitoringDurationSeconds, 4);
    assert.equal(s.unknownDurationSeconds, 0);
});

test('restore persisted aggregate (dashboard refresh) adds on top; no reset', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 1500 });
    m.restore({ focusedDurationSeconds: 60, awayDurationSeconds: 10, unknownDurationSeconds: 5 });
    m.start(0);
    m.record(0, FocusStates.FOCUSED);
    const s = m.stop(1000);
    assert.equal(s.focusedDurationSeconds, 61); // 60 restored + 1 new
    assert.equal(s.awayDurationSeconds, 10);
    assert.equal(s.unknownDurationSeconds, 5);
    assert.equal(s.focusScore, computeFocusScore(61, 10));
});

test('uses monotonic ms; no negative durations', () => {
    const m = new FocusMetricsTracker({ maxObservationGapMs: 10000 });
    m.start(1000);
    m.record(1000, FocusStates.FOCUSED);
    m.record(999, FocusStates.FOCUSED); // backwards ignored
    const s = m.snapshot();
    assert.ok(s.monitoringDurationSeconds >= 0);
});
