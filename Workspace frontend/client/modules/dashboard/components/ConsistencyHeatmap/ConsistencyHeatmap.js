/* ============================================================
   CONSISTENCY HEATMAP — Parent Component
   Only displays the title and mounts the heatmap grid.
   No analytics, metrics, or streak stats inside this container.
   ============================================================ */

import { renderHeatmapGrid } from './HeatmapGrid.js';

/**
 * Renders the Consistency Heatmap parent wrapper.
 * @param {HTMLElement} container - The element to mount into.
 * @param {import('../../contracts/DashboardContracts.js').ConsistencyData} data - The yearly study data.
 */
export function renderConsistencyHeatmap(container, data) {
    if (!container) return;

    // Loading: no data yet / malformed payload.
    if (!data || !Array.isArray(data.heatmap)) {
        container.innerHTML = '<div class="ch-loading">Loading study consistency…</div>';
        return;
    }

    const heading = `
        <section class="ch-container" aria-label="Study Consistency Over Time">
            <h3 class="ch-title">Consistency Over Time</h3>
            <div class="ch-grid-mount" id="chGridMount"></div>
        </section>
    `;

    // API failure is NOT rendered as genuine zero-study data.
    if (data.error) {
        container.innerHTML = `
            <section class="ch-container" aria-label="Study Consistency Over Time">
                <h3 class="ch-title">Consistency Over Time</h3>
                <div class="ch-error" role="alert">Could not load study consistency data. ${_escapeHtml(data.error)}</div>
            </section>
        `;
        return;
    }

    // Empty: no days returned. Distinguish from API error above.
    if (data.heatmap.length === 0) {
        container.innerHTML = `
            <section class="ch-container" aria-label="Study Consistency Over Time">
                <h3 class="ch-title">Consistency Over Time</h3>
                <div class="ch-empty" role="status">No study consistency data available.</div>
            </section>
        `;
        return;
    }

    container.innerHTML = heading;

    const gridMount = container.querySelector('#chGridMount');
    if (gridMount) {
        renderHeatmapGrid(gridMount, data.heatmap);
    }
}

function _escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
