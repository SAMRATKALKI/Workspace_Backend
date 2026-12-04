/* ============================================================
   DASHBOARD — Study Progress Component (Phase G)
   Real persisted study-lifecycle stats derived from backend data:
   completed sessions, completed study duration, timetable blocks
   (completed/total), and the next upcoming study block.
   ============================================================ */

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Renders the Study Progress panel.
 * @param {HTMLElement} container
 * @param {import('../contracts/DashboardContracts.js').StudyStats|null} stats
 */
export function renderStudyProgress(container, stats) {
    if (!container) return;
    const s = stats || {};
    const completed = Number(s.completedCount || 0);
    const blocksTotal = Number(s.studyBlocks || 0);
    const blocksDone = Number(s.completedStudyBlocks || 0);
    const durationMin = Number(s.completedDurationMinutes || 0);
    const durationText = durationMin >= 60
        ? `${(durationMin / 60).toFixed(1)}h`
        : `${durationMin}m`;
    const next = s.nextStudy;

    container.innerHTML = `
        <section class="db-section db-study" aria-label="Study Progress">
            <div class="db-section-label">STUDY PROGRESS</div>
            <div class="db-study-stats">
                <div class="db-study-stat">
                    <span class="db-study-stat-num">${completed}</span>
                    <span class="db-study-stat-label">Sessions Completed</span>
                </div>
                <div class="db-study-stat">
                    <span class="db-study-stat-num">${durationText}</span>
                    <span class="db-study-stat-label">Study Duration</span>
                </div>
                <div class="db-study-stat">
                    <span class="db-study-stat-num">${blocksTotal ? `${blocksDone}/${blocksTotal}` : '—'}</span>
                    <span class="db-study-stat-label">Timetable Blocks</span>
                </div>
            </div>
            ${next && next.subject
                ? `<div class="db-study-next">Next: ${escapeHtml(next.subject)}${next.scheduled_start ? ` · ${escapeHtml(next.scheduled_start)}–${escapeHtml(next.scheduled_end || '')}` : ''}</div>`
                : ''}
        </section>
    `;
}
