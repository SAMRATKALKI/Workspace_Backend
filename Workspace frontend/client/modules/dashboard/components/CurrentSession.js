/* DASHBOARD — Current Session Component */
function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function renderCurrentSession(container, session) {
    if (!container) return;

    // Idle: same card structure/hierarchy; no collapse, no fabricated data.
    if (!session) {
        container.innerHTML = `
            <section class="db-section db-session db-session--idle" aria-label="Current Session">
                <div class="db-section-label">NOW STUDYING</div>
                <div class="db-session-subject">No current active session</div>
                <div class="db-session-topic">No description</div>
                <div class="db-session-rows">
                    <div class="db-session-row">
                        <span class="db-session-row-label">GOAL / DESCRIPTION</span>
                        <span class="db-session-row-value">No description</span>
                    </div>
                    <div class="db-session-row">
                        <span class="db-session-row-label">ENDS</span>
                        <span class="db-session-row-value db-session-end">Start the session to see</span>
                    </div>
                </div>
            </section>
        `;
        return;
    }

    const subject = session.subject || session.workName || '';
    const topic = session.topic || session.description || '';
    const description = session.description || session.topic || 'No description given';
    const goal = session.goal || session.goalText || '';
    const endTime = session.endTime || session.sessionEnd || session.actualEndTime || '';

    container.innerHTML = `
        <section class="db-section db-session" aria-label="Current Session">
            <div class="db-section-label">NOW STUDYING</div>
            <div class="db-session-subject">${escapeHtml(subject)}</div>
            <div class="db-session-topic">${escapeHtml(topic)}</div>
            <div class="db-session-rows">
                <div class="db-session-row">
                    <span class="db-session-row-label">DESCRIPTION</span>
                    <span class="db-session-row-value">${escapeHtml(description)}</span>
                </div>
                <div class="db-session-row">
                    <span class="db-session-row-label">GOAL</span>
                    <span class="db-session-row-value">${escapeHtml(goal)}</span>
                </div>
                <div class="db-session-row">
                    <span class="db-session-row-label">ENDS</span>
                    <span class="db-session-row-value db-session-end">${escapeHtml(endTime)}</span>
                </div>
            </div>
        </section>
    `;
}
