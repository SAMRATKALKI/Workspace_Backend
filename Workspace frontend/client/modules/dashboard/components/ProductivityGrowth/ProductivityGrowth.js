/* ============================================================
   PRODUCTIVITY GROWTH — Parent Component
   Presents the Study Capacity headers, weekly trend pill, legend and mounts chart.
   ============================================================ */

import { renderGrowthChart } from './GrowthChart.js';

/**
 * Renders the Study Capacity Growth card module.
 * @param {HTMLElement} container - The container element to mount into.
 * @param {import('../../contracts/DashboardContracts.js').GrowthData} data - The trajectory metrics.
 */
export function renderProductivityGrowth(container, data) {
    if (!container) return;

    if (!data) {
        container.innerHTML = '<div class="pg-loading">Loading growth trajectory…</div>';
        return;
    }

    const hasTrend = data.weekTrend != null && Number.isFinite(Number(data.weekTrend));
    const trendUp = hasTrend ? data.weekTrend >= 0 : true;
    const trendIcon = trendUp ? '↑' : '↓';
    const trendClass = trendUp ? 'pg-trend--up' : 'pg-trend--down';
    const trendText = hasTrend ? `${trendIcon} ${Math.abs(Number(data.weekTrend))}% this week` : 'No trend data yet';

    container.innerHTML = `
        <section class="pg-container" aria-label="Study Capacity Growth Tracking">
            <div class="pg-header-row">
                <div class="pg-header-left">
                    <span class="pg-subtitle">06 / PERFORMANCE DATA</span>
                    <h3 class="pg-title">Study Capacity Growth</h3>
                </div>
                <div class="pg-header-right">
                    <span class="pg-trend-pill ${trendClass}">
                        ${trendText}
                    </span>
                </div>
            </div>

            <!-- Custom Legend Block -->
            <div class="pg-legend">
                <div class="pg-legend-item">
                    <span class="pg-legend-color pg-color-orange"></span>
                    <span class="pg-legend-text">Study Time (hrs)</span>
                </div>
                <div class="pg-legend-item">
                    <span class="pg-legend-color pg-color-gray"></span>
                    <span class="pg-legend-text">Focus Score</span>
                </div>
                <div class="pg-legend-item">
                    <span class="pg-legend-symbol pg-symbol-line-dot"></span>
                    <span class="pg-legend-text">Productivity Index</span>
                </div>
            </div>

            <div id="pgChartMount"></div>
        </section>
    `;

    const chartMount = container.querySelector('#pgChartMount');
    if (chartMount) {
        const history = Array.isArray(data.history) ? data.history : [];
        if (data.error && history.length === 0) {
            chartMount.innerHTML = '<div class="pg-empty">Focus/growth data unavailable</div>';
        } else if (history.length === 0) {
            chartMount.innerHTML = '<div class="pg-empty">No data yet. Complete a study session.</div>';
        } else {
            try {
                renderGrowthChart(chartMount, history);
            } catch (err) {
                console.error('[ProductivityGrowth] Chart render error:', err);
                chartMount.innerHTML = '<div class="pg-empty">Could not render growth chart.</div>';
            }
        }
    }
}
