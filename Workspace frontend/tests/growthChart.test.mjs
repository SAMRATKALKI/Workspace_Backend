import assert from 'node:assert/strict';
import test from 'node:test';

import { renderGrowthChart } from '../client/modules/dashboard/components/ProductivityGrowth/GrowthChart.js';
import { renderProductivityGrowth } from '../client/modules/dashboard/components/ProductivityGrowth/ProductivityGrowth.js';

function fakeMount() {
    return { innerHTML: '', querySelector() { return null; }, querySelectorAll() { return []; } };
}

// Backend sends NULL focusScore / productivityIndex / diff when there is no
// data. The chart must NOT throw (which previously aborted the whole
// dashboard render) and must NOT fabricate 0.0 for missing values.
const historyWithNulls = [
    { period: 'PART 1', studyTime: 0, focusScore: null, productivityIndex: null, diff: null },
    { period: 'PART 2', studyTime: 3.8, focusScore: null, productivityIndex: null, diff: null },
    { period: 'PART 3', studyTime: 5.0, focusScore: null, productivityIndex: null, diff: null },
    { period: 'PART 4', studyTime: 6.1, focusScore: null, productivityIndex: null, diff: null },
];

test('renderGrowthChart: null focusScore/productivityIndex/diff do not throw', () => {
    const mount = fakeMount();
    assert.doesNotThrow(() => renderGrowthChart(mount, historyWithNulls));
    assert.ok(mount.innerHTML.includes('<svg'), 'chart SVG still rendered');
});

test('renderGrowthChart: null focusScore is not fabricated as 0.0', () => {
    const mount = fakeMount();
    renderGrowthChart(mount, historyWithNulls);
    assert.ok(!/pg-val-lbl-gray">0\.0</.test(mount.innerHTML), 'no fabricated 0.0 focus label');
    assert.ok(mount.innerHTML.includes('>—</text>'), 'em-dash shown for missing data');
});

test('renderGrowthChart: mixed null + real values renders', () => {
    const mount = fakeMount();
    const history = [
        { period: 'PART 1', studyTime: 2.3, focusScore: null, productivityIndex: null, diff: null },
        { period: 'PART 2', studyTime: 3.8, focusScore: 70.5, productivityIndex: 65.0, diff: null },
    ];
    assert.doesNotThrow(() => renderGrowthChart(mount, history));
    assert.ok(mount.innerHTML.includes('70.5'), 'real focus score rendered');
});

test('renderProductivityGrowth: null weekTrend -> No trend data yet (not 0%)', () => {
    const chartMount = fakeMount();
    const container = { innerHTML: '', querySelector(s) { return s === '#pgChartMount' ? chartMount : null; } };
    renderProductivityGrowth(container, { weekTrend: null, history: [], loaded: true, error: null });
    assert.ok(container.innerHTML.includes('No trend data yet'));
    assert.ok(!container.innerHTML.includes('0% this week'));
});

test('renderProductivityGrowth: a broken chart does not throw out of the component', () => {
    const chartMount = fakeMount();
    const container = { innerHTML: '', querySelector(s) { return s === '#pgChartMount' ? chartMount : null; } };
    // history entries missing required numeric fields must not propagate
    assert.doesNotThrow(() => renderProductivityGrowth(container, { weekTrend: null, history: [{}], loaded: true, error: null }));
});
