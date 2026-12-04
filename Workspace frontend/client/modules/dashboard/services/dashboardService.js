/* ============================================================
   DASHBOARD — Service Layer
   All dashboard data must flow through here. UI never calls mock
   directly. Real backend data; no fabricated analytics/fallback.

   Session timing read-model: backend `GET /session/focus/current`
   is the SINGLE authority. `session_end` (effective deadline) +
   `session_start` + `goal_minutes` are persisted; we render every
   1s without per-second API calls; we resync periodically + on
   focus/visibility/online + on countdown-zero. `scheduled_end`
   (timetable) is NEVER used for actual session timing.

   Growth + monitoring remain mock (out of scope; no backend data).
   ============================================================ */

import { dashboardState } from '../state/dashboardState.js';
import { request } from '../../../shared/api/httpClient.js';
import { authState } from '../../authentication/state/authState.js';
import { renderCurrentSession } from '../components/CurrentSession.js';
import { focusMonitorService } from '../../focus-monitor/index.js';
import { renderSessionTimer, destroySessionTimer } from '../components/SessionTimer.js';
import { mockGetMonitoringStatus } from '../mock/dashboardMock.js';

const ACTIVE_SESSION_PATH = '/session/focus/current';
const TIMETABLE_PATH = '/study-plans/timetable';
const DAILY_STUDY_TIME_PATH = '/session/analytics/daily-study-time';
const STUDY_CAPACITY_GROWTH_PATH = '/session/analytics/study-capacity-growth';
const SYNC_MS = 15000; // periodic resync; NOT per-second polling

let _syncTimer = null;
let _onVisibility = null;
let _onFocus = null;
let _onOnline = null;
let _onSync = null;
let _renderTimerMount = null;
let _renderSessionMount = null;

// ── Helpers ──────────────────────────────────────────────────

function formatTtTime(hhmm) {
    if (!hhmm) return '';
    const [h24, m] = String(hhmm).split(':').map(Number);
    const hh = Number.isFinite(h24) ? h24 : 0;
    const mm = Number.isFinite(m) ? m : 0;
    const hour12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${String(hour12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${hh >= 12 ? 'PM' : 'AM'}`;
}

function formatEndTime(iso) {
    if (!iso) return '';
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    return new Date(t).toLocaleTimeString('default', { hour: 'numeric', minute: '2-digit' });
}

function parseMs(iso) {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? t : null;
}

function _localDateISO(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function _userTimezone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

function _minutesOfDay(hhmm) {
    if (!hhmm) return null;
    const parts = String(hhmm).split(':').map(Number);
    const h = Number.isFinite(parts[0]) ? parts[0] : 0;
    const m = Number.isFinite(parts[1]) ? parts[1] : 0;
    return h * 60 + m;
}

/** Deterministic completion level 0..4; invalid -> 0. */
function _clampCompletionLevel(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(4, Math.trunc(n)));
}

function _combineTodayMinutes(minutes, baseDate) {
    const d = new Date(baseDate);
    d.setHours(0, 0, 0, 0);
    return d.getTime() + minutes * 60000;
}

/** Extract optional topic/description from a matched timetable entry; never invented. */
function extractDescription(entry) {
    if (!entry) return '';
    if (typeof entry.description === 'string' && entry.description.trim()) return entry.description.trim();
    const cells = entry.cells && typeof entry.cells === 'object' ? entry.cells : null;
    if (!cells) return '';
    const v = cells.description;
    const val = v && typeof v === 'object' ? v.value : v;
    return typeof val === 'string' && val.trim() ? val.trim() : '';
}

function extractTopic(entry) {
    if (!entry) return '';
    if (typeof entry.topic === 'string' && entry.topic.trim()) return entry.topic.trim();
    if (typeof entry.description === 'string' && entry.description.trim()) return entry.description.trim();
    const cells = entry.cells && typeof entry.cells === 'object' ? entry.cells : null;
    if (cells) {
        const keys = ['topic', 'description', 'note', 'notes', 'detail', 'goal'];
        for (const k of keys) {
            const v = cells[k];
            const val = v && typeof v === 'object' ? v.value : v;
            if (typeof val === 'string' && val.trim()) return val.trim();
        }
    }
    return '';
}

/**
 * Best-effort break detection. NOT a session; never fabricated.
 * No backend break session exists. We only flag `break` when NO active
 * session AND a timetable `break`/`break_after_id` window contains now.
 */
function isOnBreak(studyBlocks, breaks, nowMs) {
    const blocks = Array.isArray(studyBlocks) ? studyBlocks : [];
    const br = Array.isArray(breaks) ? breaks : [];
    if (blocks.length === 0 && br.length === 0) return false;
    const today = new Date(nowMs);

    // Explicit break entries with start/end (defensive; /timetable may not include times).
    for (const b of br) {
        const s = b && (b.scheduled_start || b.start_time);
        const e = b && (b.scheduled_end || b.end_time);
        if (s && e) {
            const startMs = _combineTodayMinutes(_minutesOfDay(s) ?? 0, today);
            const endMs = _combineTodayMinutes(_minutesOfDay(e) ?? 0, today);
            if (nowMs >= startMs && nowMs < endMs) return true;
        }
    }

    // Break after a study block (`break_after_id`) with known duration.
    const sorted = [...blocks].sort((a, b) =>
        (_minutesOfDay(a.scheduled_start) ?? 0) - (_minutesOfDay(b.scheduled_start) ?? 0));
    for (let i = 0; i < sorted.length; i++) {
        const block = sorted[i];
        if (!block.break_after_id) continue;
        const blockEnd = _minutesOfDay(block.scheduled_end);
        if (blockEnd == null) continue;
        const breakStartMs = _combineTodayMinutes(blockEnd, today);
        const breakInfo = br.find(x => x && x.id === block.break_after_id);
        let breakEndMs;
        const next = sorted[i + 1];
        if (next && _minutesOfDay(next.scheduled_start) != null) {
            breakEndMs = _combineTodayMinutes(_minutesOfDay(next.scheduled_start), today);
        } else if (breakInfo && Number.isFinite(breakInfo.duration_minutes)) {
            breakEndMs = breakStartMs + breakInfo.duration_minutes * 60000;
        } else {
            continue;
        }
        if (nowMs >= breakStartMs && nowMs < breakEndMs) return true;
    }
    return false;
}

// ── Service ──────────────────────────────────────────────────

export const dashboardService = {
    SYNC_MS,

    async load() {
        dashboardState.setLoading(true);
        dashboardState.clearError();
        // Focus monitoring: refresh app-level consent (not browser permission).
        try {
            const _clerkUserId = authState.getUser()?.id || null;
            void focusMonitorService.refreshConsent(_clerkUserId);
        } catch {}

        try {
            const clerkUserId = authState.getUser()?.id || null;
            const [focusRes, sessionsRes, timetableRes] = await Promise.allSettled([
                request({ path: ACTIVE_SESSION_PATH, method: 'GET', mode: 'authenticated' }),
                clerkUserId
                    ? request({ path: `/session/user/${encodeURIComponent(clerkUserId)}`, method: 'GET', mode: 'authenticated' })
                    : Promise.resolve(null),
                request({ path: TIMETABLE_PATH, method: 'GET', mode: 'authenticated' }),
            ]);

            const monitoring = await mockGetMonitoringStatus(); // OUT OF SCOPE: no backend monitoring data; unchanged
            dashboardState.setMonitoring(monitoring);

            const focus = focusRes.status === 'fulfilled' ? (focusRes.value || {}) : {};
            const sessions = sessionsRes.status === 'fulfilled' && sessionsRes.value
                ? (sessionsRes.value.data && sessionsRes.value.data.sessions) || []
                : [];
            const tt = timetableRes.status === 'fulfilled' && timetableRes.value
                ? (timetableRes.value.data || {})
                : {};

            const studyBlocks = Array.isArray(tt.study_blocks) ? tt.study_blocks : [];
            const breaks = Array.isArray(tt.breaks) ? tt.breaks : [];

            // ── Feature 1 + 2: active session + matched timetable entry ──
            this._applyActiveSession(focus, studyBlocks, breaks, !!focus.session_active);

            // ── Existing real stats (unchanged semantics) ──
            const completedSessions = (sessions || []).filter((s) => s && s.status === 'completed');
            const completedDurationMinutes = completedSessions.reduce((acc, s) => {
                const startMs = Date.parse(s.start_time || '');
                const endMs = Date.parse(s.end_time || '');
                if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
                    return acc + Math.round((endMs - startMs) / 60000);
                }
                return acc; // no fabricated fallback
            }, 0);
            const studyStats = {
                completedCount: completedSessions.length,
                completedDurationMinutes,
                activeCount: (sessions || []).filter((s) => s && s.status === 'active').length,
                studyBlocks: studyBlocks.length,
                completedStudyBlocks: studyBlocks.filter((b) => b && b.completed).length,
                nextStudy: tt.next_study_block || null
            };
            dashboardState.setStudyStats(studyStats);
            dashboardState.setSessionList((sessions || []).slice());

            // ── Feature 3: real PostgreSQL daily study-duration analytics ──
            await this._loadConsistency();

            // ── Study Capacity Growth: real PostgreSQL analytics (no mock) ──
            await this._loadGrowth();

        } catch (err) {
            dashboardState.setError('Failed to load dashboard data. Please refresh.');
            console.error('[Dashboard] Load error:', err);
        } finally {
            dashboardState.setLoading(false);
        }
    },

    /**
     * Re-fetch active session + timetable and update current-session + timer.
     * No session creation, no `/end`, no lifecycle rewrite. Backend wins.
     */
    async syncActiveSession() {
        try {
            const [focusRes, timetableRes] = await Promise.allSettled([
                request({ path: ACTIVE_SESSION_PATH, method: 'GET', mode: 'authenticated' }),
                request({ path: TIMETABLE_PATH, method: 'GET', mode: 'authenticated' }),
            ]);
            const focus = focusRes.status === 'fulfilled' ? (focusRes.value || {}) : {};
            const tt = timetableRes.status === 'fulfilled' && timetableRes.value ? (timetableRes.value.data || {}) : {};
            const studyBlocks = Array.isArray(tt.study_blocks) ? tt.study_blocks : [];
            const breaks = Array.isArray(tt.breaks) ? tt.breaks : [];
            this._applyActiveSession(focus, studyBlocks, breaks, !!focus.session_active);
        } catch (err) {
            // keep last snapshot; do not fabricate; surface error state
            const cur = dashboardState.getState().timer;
            dashboardState.setTimer({ ...(cur || {}), status: 'error', message: 'Sync failed' });
        }
    },

    _applyActiveSession(focus, studyBlocks, breaks, isActive) {
        const serverTimeMs = parseMs(focus.server_time);
        const serverOffsetMs = serverTimeMs != null ? serverTimeMs - Date.now() : 0;

        if (!isActive) {
            // No active session: CLEAR STALE info. Determine break honestly.
            const breakActive = isOnBreak(studyBlocks, breaks, Date.now());
            dashboardState.setCurrentSession(null);
            dashboardState.setTimer({
                status: breakActive ? 'break' : 'idle',
                isRunning: false,
                deadlineMs: null,
                startMs: null,
                totalSeconds: 0,
                sessionId: null,
                serverOffsetMs
            });
            // Focus monitoring: stop + finalize; break periods are not monitored.
            void focusMonitorService.syncSession({ active: false, sessionId: null, isBreak: breakActive });
            return;
        }

        const activeBlock = (studyBlocks || []).find(
            (b) => b && focus.timetable_entry_id && String(b.id) === String(focus.timetable_entry_id)
        ) || null;

        const startMs = parseMs(focus.session_start);
        const targetMinutes = Number.isFinite(Number(focus.target_minutes)) ? Number(focus.target_minutes) : null;

        // Effective deadline: backend `session_end`, else derive from persisted
        // `start_time` + `target_minutes` (COALESCE goal/default). NOT scheduled_end.
        let deadlineMs = parseMs(focus.session_end);
        if (deadlineMs == null && startMs != null && targetMinutes != null) {
            deadlineMs = startMs + targetMinutes * 60000;
        }
        const totalSeconds = (deadlineMs != null && startMs != null)
            ? Math.max(0, (deadlineMs - startMs) / 1000)
            : (targetMinutes != null ? targetMinutes * 60 : 0);

        const goalMinutes = focus.duration_minutes != null
            ? Number(focus.duration_minutes)
            : (activeBlock && Number.isFinite(Number(activeBlock.duration_minutes)) ? Number(activeBlock.duration_minutes) : null);

        // Actual session end time (NOT scheduled timetable end). `session_end`
        // is the effective deadline for an active session.
        const actualEnd = focus.session_end || focus.end_time || '';

        dashboardState.setCurrentSession({
            subject: focus.subject || (activeBlock && activeBlock.subject) || '',
            workName: focus.subject || (activeBlock && activeBlock.subject) || '',
            topic: extractTopic(activeBlock),
            description: extractDescription(activeBlock),
            goal: goalMinutes != null && goalMinutes > 0 ? `${goalMinutes} minutes` : '',
            goalMinutes: goalMinutes != null && goalMinutes > 0 ? goalMinutes : null,
            goalText: goalMinutes != null && goalMinutes > 0 ? `${goalMinutes} minutes` : '',
            endTime: formatEndTime(actualEnd),
            sessionEnd: actualEnd,
            actualEndTime: actualEnd,
            scheduledEnd: activeBlock && activeBlock.scheduled_end ? formatTtTime(activeBlock.scheduled_end) : '',
            startTime: focus.session_start || '',
            sessionId: focus.session_id || null,
            timetableEntryId: focus.timetable_entry_id || null,
            status: 'active'
        });

        dashboardState.setTimer({
            status: 'active',
            isRunning: true,
            deadlineMs,
            startMs,
            totalSeconds,
            sessionId: focus.session_id || null,
            serverOffsetMs,
            // Actual session end (NOT scheduled_end); rendered as chip.
            sessionEnd: actualEnd,
            sessionEndMs: deadlineMs
        });

        // Focus monitoring: actual active session + not break -> monitor (single instance).
        void focusMonitorService.syncSession({
            active: true,
            sessionId: focus.session_id || null,
            isBreak: false
        });
    },

    async _loadGrowth() {
        try {
            const tz = _userTimezone();
            const res = await request({ path: STUDY_CAPACITY_GROWTH_PATH, method: 'GET', mode: 'authenticated', query: { timezone: tz } });
            const data = (res && res.data) || {};
            dashboardState.setGrowth({
                currentScore: data.currentScore ?? null,
                weekTrend: data.weekTrend ?? null,
                history: Array.isArray(data.history) ? data.history : [],
                dailyTargetMinutes: data.daily_target_minutes ?? null,
                timezone: data.timezone || tz,
                startDate: data.start_date ?? null,
                from: data.from ?? null,
                to: data.to ?? null,
                nParts: data.n_parts ?? 4,
                loaded: true,
                error: null,
            });
        } catch (err) {
            // API failure is NOT rendered as fabricated data
            console.error('[Dashboard] Growth load error:', err);
            dashboardState.setGrowth({
                currentScore: null, weekTrend: null, history: [], dailyTargetMinutes: null,
                loaded: false, error: err && err.message ? String(err.message) : 'Failed to load growth data',
            });
        }
    },

    async _loadConsistency() {
        const tz = _userTimezone();
        const today = new Date();
        const to = _localDateISO(today);
        const fromD = new Date(today);
        fromD.setDate(fromD.getDate() - 364); // inclusive from..to = 365 days
        const from = _localDateISO(fromD);

        try {
            const res = await request({
                path: DAILY_STUDY_TIME_PATH,
                method: 'GET',
                mode: 'authenticated',
                query: { from, to, timezone: tz }
            });

            // `request` rejects non-2xx; still reject explicit success=false.
            if (!res || res.success === false) {
                throw new Error(res && res.error ? String(res.error) : 'Consistency analytics request failed');
            }

            const data = (res && res.data) || {};
            const days = Array.isArray(data.days) ? data.days : [];
            const dailyTargetMinutes = Number.isFinite(Number(data.daily_target_minutes))
                ? Number(data.daily_target_minutes) : null;
            const targetHours = dailyTargetMinutes != null ? dailyTargetMinutes / 60 : null;

            const heatmap = days.map((d) => ({
                date: d.date,
                studyHours: (Number(d.duration_minutes) || 0) / 60,
                targetHours,
                completionLevel: _clampCompletionLevel(d.completion_level),
                durationMinutes: Number(d.duration_minutes) || 0,
                durationSeconds: Number(d.duration_seconds) || 0,
                sessionsCount: Number(d.sessions_count) || 0
            }));

            // Real derived stats (not fabricated).
            const todayKey = to;
            const todayDay = heatmap.find(d => d.date === todayKey);
            const todayHours = todayDay ? todayDay.studyHours : 0;
            const dailyTarget = targetHours != null ? targetHours : null;

            let streakDays = 0;
            for (let i = heatmap.length - 1; i >= 0; i--) {
                if (heatmap[i].durationMinutes > 0) streakDays++;
                else break;
            }

            dashboardState.setConsistency({
                heatmap,
                todayHours,
                dailyTarget,
                streakDays,
                dailyTargetMinutes,
                timezone: data.timezone || tz,
                from: data.from || from,
                to: data.to || to,
                error: null,
                loaded: true
            });
        } catch (err) {
            console.error('[Dashboard] Consistency load error:', err);
            // API failure is NOT rendered as genuine zero-study data.
            dashboardState.setConsistency({
                heatmap: [],
                todayHours: 0,
                dailyTarget: null,
                streakDays: 0,
                dailyTargetMinutes: null,
                timezone: tz,
                from,
                to,
                error: err && err.message ? String(err.message) : 'Failed to load consistency data',
                loaded: false
            });
        }
    },

    /** Refresh consistency only (real analytics). */
    async refreshConsistency() {
        await this._loadConsistency();
    },

    // ── Synchronization (single authority; NOT a second timer) ──
    startSync(onSync, mounts = {}) {
        this.stopSync();
        _onSync = onSync || null;
        _renderTimerMount = mounts.timerMount || null;
        _renderSessionMount = mounts.sessionMount || null;

        const run = async () => {
            const wasActive = !!dashboardState.getState().timer?.isRunning;
            await this.syncActiveSession();
            const isActive = !!dashboardState.getState().timer?.isRunning;

            // Session completion changes study duration; refresh heatmap once
            // on active -> inactive transition. No extra periodic API calls.
            if (wasActive && !isActive) {
                await this.refreshConsistency();
            }

            _applyLiveMounts();
            if (_onSync) _onSync();
        };

        _syncTimer = setInterval(run, SYNC_MS);

        _onVisibility = () => { if (document.visibilityState === 'visible') run(); };
        _onFocus = () => run();
        _onOnline = () => run();

        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', _onVisibility);
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', _onFocus);
            window.addEventListener('online', _onOnline);
        }
    },

    stopSync() {
        if (_syncTimer) { clearInterval(_syncTimer); _syncTimer = null; }
        if (typeof document !== 'undefined' && _onVisibility) document.removeEventListener('visibilitychange', _onVisibility);
        if (typeof window !== 'undefined') {
            if (_onFocus) window.removeEventListener('focus', _onFocus);
            if (_onOnline) window.removeEventListener('online', _onOnline);
        }
        _onVisibility = _onFocus = _onOnline = _onSync = null;
        _renderTimerMount = _renderSessionMount = null;
        destroySessionTimer();
    },

    // ── Passthroughs (kept) ──
    async refreshMonitoring() {
        try { dashboardState.setMonitoring(await mockGetMonitoringStatus()); } catch (err) { console.error('[Dashboard] Monitoring refresh error:', err); }
    },
    getConsistency() { return dashboardState.getState().consistency; },
    getGrowth() { return dashboardState.getState().growth; },
    getMonitoringStatus() { return dashboardState.getState().monitoring; },
    getCurrentSession() { return dashboardState.getState().currentSession; },
    getTimer() { return dashboardState.getState().timer; },

    /** @deprecated No longer a second timer authority. */
    setTimerRunning(running) { dashboardState.setTimerRunning(running); },

    /** @deprecated No-op. Countdown recomputed from persisted `deadlineMs`. */
    tickTimer() { /* no-op */ }
};

function _applyLiveMounts() {
    const state = dashboardState.getState();
    if (_renderTimerMount) renderSessionTimer(_renderTimerMount, state.timer, null);
    if (_renderSessionMount) renderCurrentSession(_renderSessionMount, state.currentSession);
}
