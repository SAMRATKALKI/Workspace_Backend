/* ============================================================
   TIMETABLE — Service Layer (Backend-authoritative, Phase 6)
   Uses existing /study-plans/* daily plan APIs with sentinel timetable plan.
   PostgreSQL/backend is the source of truth for persisted timetable data.
   ============================================================ */

import { timetableState } from '../state/timetableState.js';
import { request } from '../../../shared/api/httpClient.js';
import { authState } from '../../authentication/state/authState.js';
import { parseTimeToMinutes, validateTimeRange } from '../utils/timeHelper.js';

const SENTINEL_DATE = '1970-01-01'; // Reserved persistent timetable plan (Phase 6)
const LOCAL_TIMETABLE_KEY = 'ws_timetable'; // legacy/local cache (non-authoritative)
const LOCAL_TIMETABLE_OWNER_KEY = 'ws_timetable_owner'; // { clerkUserId, updatedAt }

// UI defaults (kept compatible with existing timetable UI)
export const DEFAULT_TEMPLATE_COLUMNS = [
    { id: 'session', label: 'Session / Break', width: 220 },
    { id: 'work',    label: 'Work',            width: 200 },
    { id: 'description', label: 'Description', width: 300 },
    { id: 'extraWork',   label: 'Extra Work',  width: 200 }
];

export const DEFAULT_TEMPLATE_SESSIONS = [
    { id: 'row_1', type: 'session', startTime: '09:00', endTime: '10:30', cells: { work: { value: 'Mathematics' }, description: { value: 'Practice Integration' }, extraWork: { value: '—' } } },
    { id: 'row_2', type: 'break',   startTime: '10:30', endTime: '10:45', cells: { work: { value: '' }, description: { value: '' }, extraWork: { value: '' } } },
    { id: 'row_3', type: 'session', startTime: '10:45', endTime: '12:15', cells: { work: { value: 'Physics' }, description: { value: 'Chapter 4' }, extraWork: { value: '—' } } },
    { id: 'row_4', type: 'break',   startTime: '12:15', endTime: '12:45', cells: { work: { value: 'Lunch' }, description: { value: '' }, extraWork: { value: '' } } },
    { id: 'row_5', type: 'session', startTime: '12:45', endTime: '14:15', cells: { work: { value: 'Chemistry' }, description: { value: 'Organic Revision' }, extraWork: { value: 'Buy Notebook' } } },
    { id: 'row_6', type: 'break',   startTime: '14:15', endTime: '14:30', cells: { work: { value: '' }, description: { value: '' }, extraWork: { value: '' } } },
    { id: 'row_7', type: 'session', startTime: '14:30', endTime: '16:00', cells: { work: { value: 'Mock Test' }, description: { value: 'JEE Mock' }, extraWork: { value: '—' } } }
];

export const DEFAULT_BLANK_COLUMNS = [
    { id: 'session', label: 'Session / Break', width: 220 },
    { id: 'work',    label: 'Work',            width: 300 }
];

export const DEFAULT_BLANK_SESSIONS = [
    { id: 'row_1', type: 'session', startTime: '09:00', endTime: '10:00', cells: { work: { value: '' } } }
];

function _unwrap(resp) {
    if (resp && typeof resp === 'object' && resp.data !== undefined) return resp.data;
    return resp;
}

function _safeJsonParse(raw) {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
}

function _safeGetLocal(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}
function _safeSetLocal(key, value) {
    try { localStorage.setItem(key, value); } catch {}
}
function _safeRemoveLocal(key) {
    try { localStorage.removeItem(key); } catch {}
}

function _clone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function _getCurrentClerkUserId() {
    try { return authState.getUser()?.id || null; } catch { return null; }
}
function _getCurrentAuthEmail() {
    try { return (authState.getUser()?.email || '').trim().toLowerCase(); } catch { return ''; }
}

function _buildUiSnapshot(mode, columns) {
    return {
        schema: 'workspace.timetable.ui.v1',
        mode: mode || 'custom',
        columns: _clone(Array.isArray(columns) ? columns : []),
    };
}

function _normalizeColumnsFromSnapshot(columnsSnapshot, fallbackMode = null) {
    if (Array.isArray(columnsSnapshot)) {
        // Could be template-style serialized columns or UI columns array; detect UI columns by id/width presence
        const looksUi = columnsSnapshot.some(c => c && (Object.prototype.hasOwnProperty.call(c, 'width') || c.id === 'session'));
        if (looksUi) return _clone(columnsSnapshot);
        // template-column serialization fallback
        return columnsSnapshot.map((c, idx) => ({
            id: c.column_key || c.id || `col_${idx}`,
            label: c.label || c.column_key || `Column ${idx + 1}`,
            width: (c.config && c.config.width) || 200,
        }));
    }
    if (columnsSnapshot && typeof columnsSnapshot === 'object' && Array.isArray(columnsSnapshot.columns)) {
        return _clone(columnsSnapshot.columns);
    }
    // fallback defaults
    return _clone(fallbackMode === 'template' ? DEFAULT_TEMPLATE_COLUMNS : DEFAULT_BLANK_COLUMNS);
}

function _normalizeModeFromSnapshot(columnsSnapshot, fallbackMode = null) {
    if (columnsSnapshot && typeof columnsSnapshot === 'object' && !Array.isArray(columnsSnapshot) && columnsSnapshot.mode) {
        return columnsSnapshot.mode === 'template' ? 'template' : 'custom';
    }
    return fallbackMode || 'custom';
}

function _entryToUiRow(entry, index) {
    const cells = (entry && entry.cells && typeof entry.cells === 'object') ? _clone(entry.cells) : {};
    return {
        id: `row_${index + 1}_${String(entry?.id || '').slice(0, 8) || Math.random().toString(36).slice(2, 7)}`,
        type: entry?.entry_type === 'break' ? 'break' : 'session',
        startTime: entry?.start_time || '09:00',
        endTime: entry?.end_time || '10:00',
        cells,
        // Phase G: authoritative backend completion flag (synced via refreshCompletedFromBackend).
        entryId: entry?.id || null,
        completed: entry?.completed === true
    };
}

function _uiRowToEntry(row, index) {
    return {
        entry_type: row?.type === 'break' ? 'break' : 'session',
        start_time: row?.startTime || null,
        end_time: row?.endTime || null,
        cells: _clone(row?.cells || {}),
        position: index,
        // Backend/database completion is authoritative; never reset it to pending.
        completed: row?.completed === true,
    };
}

function _dailyPlanToUiState(plan) {
    const snapshot = plan?.columns_snapshot;
    const mode = _normalizeModeFromSnapshot(snapshot, 'custom');
    const columns = _normalizeColumnsFromSnapshot(snapshot, mode);
    const entries = Array.isArray(plan?.entries) ? [...plan.entries].sort((a,b) => (a.position||0)-(b.position||0)) : [];
    const sessions = entries.map(_entryToUiRow);
    return {
        mode,
        columns,
        sessions,
        lastSaved: plan?.updated_at || plan?.created_at || null,
        backendPlanId: plan?.id || null,
        planDate: plan?.plan_date || SENTINEL_DATE,
    };
}

function _cacheLocalTimetableSnapshot(uiState) {
    const snapshot = {
        mode: uiState.mode,
        columns: _clone(uiState.columns || []),
        sessions: _clone(uiState.sessions || []),
        lastSaved: uiState.lastSaved || null,
        version: 1,
    };
    _safeSetLocal(LOCAL_TIMETABLE_KEY, JSON.stringify(snapshot));
    const clerkUserId = _getCurrentClerkUserId();
    if (clerkUserId) {
        _safeSetLocal(LOCAL_TIMETABLE_OWNER_KEY, JSON.stringify({ clerkUserId, updatedAt: Date.now() }));
    }
}

function _isMeaningfulLocalTimetable(data) {
    if (!data || typeof data !== 'object') return false;
    const cols = Array.isArray(data.columns) ? data.columns : [];
    const rows = Array.isArray(data.sessions) ? data.sessions : [];
    if (rows.length === 0) return false;
    // Consider meaningful if user has non-empty cell content or custom structure/mode
    if (data.mode === 'custom' || data.mode === 'template') {
        const hasContent = rows.some(r => {
            const cells = r && r.cells && typeof r.cells === 'object' ? r.cells : {};
            return Object.values(cells).some(c => (c && typeof c.value === 'string' && c.value.trim() !== ''));
        });
        // If it matches defaults exactly we can still sync safely (idempotent), but treat as meaningful enough to preserve.
        return hasContent || rows.length > 1 || cols.length > 2 || data.mode === 'template';
    }
    return true;
}

function _canSafelyAttributeLocalTimetableToCurrentUser(localData) {
    const clerkUserId = _getCurrentClerkUserId();
    if (!clerkUserId) return false;

    const ownerRaw = _safeGetLocal(LOCAL_TIMETABLE_OWNER_KEY);
    const owner = _safeJsonParse(ownerRaw);
    if (owner && owner.clerkUserId && owner.clerkUserId === clerkUserId) return true;

    // Legacy data without owner marker: allow only if local profile email matches authenticated user email.
    const authEmail = _getCurrentAuthEmail();
    if (!authEmail) return false;

    const localProfile = _safeJsonParse(_safeGetLocal('ws_profile')) || {};
    const localProfileEmail = String(localProfile.email || '').trim().toLowerCase();
    if (localProfileEmail && localProfileEmail === authEmail) return true;

    // If timetable payload itself carries no identity and no email match evidence, do not import cross-account risk.
    return false;
}

async function _fetchSentinelPlan() {
    try {
        const resp = await request({ path: '/study-plans/daily', method: 'GET', mode: 'authenticated', query: { date: SENTINEL_DATE } });
        const data = _unwrap(resp) || {};
        return data.daily_plan || null;
    } catch (err) {
        if (err && (err.status === 404 || err.category === 'NOT_FOUND')) return null;
        throw err;
    }
}

async function _createSentinelPlan({ mode, columns, sessions }) {
    const body = {
        plan_date: SENTINEL_DATE,
        columns_snapshot: _buildUiSnapshot(mode, columns),
        entries: (sessions || []).map(_uiRowToEntry),
    };
    try {
        const resp = await request({ path: '/study-plans/daily', method: 'POST', mode: 'authenticated', body });
        const data = _unwrap(resp) || {};
        return data.daily_plan || null;
    } catch (err) {
        // Concurrent creation: fetch existing plan instead of duplicating/failing.
        if (err && (err.status === 409 || err.category === 'CONFLICT')) {
            return await _fetchSentinelPlan();
        }
        throw err;
    }
}

async function _updateSentinelPlan(planId, { mode, columns, sessions }) {
    const body = {
        columns_snapshot: _buildUiSnapshot(mode, columns),
        entries: (sessions || []).map(_uiRowToEntry),
    };
    const resp = await request({ path: `/study-plans/daily/${encodeURIComponent(planId)}`, method: 'PATCH', mode: 'authenticated', body });
    const data = _unwrap(resp) || {};
    return data.daily_plan || null;
}

async function _syncLegacyLocalTimetableIfSafe(backendPlan) {
    if (backendPlan) return { synced: false, reason: 'backend-exists' };
    const localRaw = _safeGetLocal(LOCAL_TIMETABLE_KEY);
    const localData = _safeJsonParse(localRaw);
    if (!_isMeaningfulLocalTimetable(localData)) return { synced: false, reason: 'no-meaningful-local' };

    if (!_canSafelyAttributeLocalTimetableToCurrentUser(localData)) {
        // Never import another account's data; never silently discard local data.
        console.warn('[Timetable] Skipping local timetable sync: ownership cannot be safely verified for current authenticated account. Local data preserved.');
        return { synced: false, reason: 'ownership-unverified' };
    }

    // Normalize local schema minimally
    const mode = localData.mode === 'template' ? 'template' : 'custom';
    const columns = Array.isArray(localData.columns) && localData.columns.length ? _clone(localData.columns) : _clone(mode === 'template' ? DEFAULT_TEMPLATE_COLUMNS : DEFAULT_BLANK_COLUMNS);
    const sessions = Array.isArray(localData.sessions) && localData.sessions.length ? _clone(localData.sessions) : _clone(mode === 'template' ? DEFAULT_TEMPLATE_SESSIONS : DEFAULT_BLANK_SESSIONS);
    try {
        const plan = await _createSentinelPlan({ mode, columns, sessions });
        return { synced: !!plan, plan, reason: plan ? 'synced' : 'sync-failed' };
    } catch (err) {
        if (err && (err.status === 409 || err.category === 'CONFLICT')) {
            const plan = await _fetchSentinelPlan();
            return { synced: false, plan, reason: 'backend-exists-race' };
        }
        throw err;
    }
}

function _applyPlanToState(plan) {
    const ui = _dailyPlanToUiState(plan);
    timetableState.setData(ui.mode, ui.columns, ui.sessions, ui.lastSaved);
    // Preserve backend plan id for updates (non-breaking extra field in state snapshot consumers can ignore)
    try {
        const raw = _safeGetLocal('ws_timetable_draft'); // state auto-saves draft; augment after setData
        const draft = _safeJsonParse(raw) || {};
        draft.backendPlanId = ui.backendPlanId;
        draft.planDate = ui.planDate;
        _safeSetLocal('ws_timetable_draft', JSON.stringify(draft));
    } catch {}
    _cacheLocalTimetableSnapshot(ui);
    return ui;
}

function _getBackendPlanIdFromState() {
    const s = timetableState.getState();
    if (s && s.backendPlanId) return s.backendPlanId;
    const draft = _safeJsonParse(_safeGetLocal('ws_timetable_draft'));
    return draft && draft.backendPlanId ? draft.backendPlanId : null;
}

let _lastLoadError = null;
let _completionPollTimer = null;

export const timetableService = {
    getLastLoadError() { return _lastLoadError; },

    async loadTimetable() {
        _lastLoadError = null;
        timetableState.clearErrors?.();
        try {
            let plan = await _fetchSentinelPlan();
            if (!plan) {
                const syncResult = await _syncLegacyLocalTimetableIfSafe(null);
                if (syncResult && syncResult.plan) {
                    plan = syncResult.plan;
                } else if (syncResult && syncResult.synced === false && syncResult.reason === 'ownership-unverified') {
                    // Leave local data intact; do not treat it as this user's backend timetable.
                    console.warn('[Timetable] Local timetable preserved but not imported due to unverified ownership for current account.');
                    timetableState.reset();
                    timetableState.clearDraft();
                    return timetableState.getState();
                } else {
                    plan = await _fetchSentinelPlan();
                }
            }

            if (plan) {
                _applyPlanToState(plan);
                return timetableState.getState();
            }

            // No backend timetable and no safe local import -> show mode selection
            timetableState.reset();
            timetableState.clearDraft();
            return timetableState.getState();
        } catch (err) {
            const msg = err?.message || 'Failed to load timetable from backend.';
            _lastLoadError = msg;
            timetableState.setErrors?.([msg]);
            // Do not render other user's cached data or mock fallback.
            timetableState.reset();
            timetableState.clearDraft();
            return timetableState.getState();
        }
    },

    async saveTimetable() {
        const state = timetableState.getState();

        const errors = this.validateTimetable(state);
        if (errors.length > 0) {
            timetableState.setErrors(errors);
            return { success: false, error: errors[0] };
        }

        timetableState.clearErrors();
        timetableState.setSaving(true);

        try {
            let planId = _getBackendPlanIdFromState();
            let plan = null;

            if (!planId) {
                // Ensure sentinel exists (create or fetch on conflict)
                const existing = await _fetchSentinelPlan();
                if (existing) {
                    planId = existing.id;
                } else {
                    const created = await _createSentinelPlan({
                        mode: state.mode || 'custom',
                        columns: state.columns || [],
                        sessions: state.sessions || [],
                    });
                    plan = created;
                    planId = created?.id || null;
                }
            }

            if (!plan && planId) {
                plan = await _updateSentinelPlan(planId, {
                    mode: state.mode || 'custom',
                    columns: state.columns || [],
                    sessions: state.sessions || [],
                });
            }

            if (plan) {
                _applyPlanToState(plan); // updates lastSaved, draft/cache, backendPlanId
                timetableState.clearDraft();
                return { success: true };
            }

            throw new Error('Timetable save did not return persisted data.');
        } catch (err) {
            const msg = err?.message || 'Failed to save timetable.';
            timetableState.setErrors([msg]);
            return { success: false, error: msg };
        } finally {
            timetableState.setSaving(false);
        }
    },

    async resetToTemplate() {
        timetableState.setData('template', DEFAULT_TEMPLATE_COLUMNS, DEFAULT_TEMPLATE_SESSIONS);
        timetableState.clearDraft();
        return await this.saveTimetable();
    },

    async createBlankSheet() {
        timetableState.setData('custom', DEFAULT_BLANK_COLUMNS, DEFAULT_BLANK_SESSIONS);
        timetableState.clearDraft();
        return await this.saveTimetable();
    },

    async resetDatabase() {
        // No backend delete endpoint for sentinel daily plan; reset to blank and persist.
        timetableState.setData('custom', DEFAULT_BLANK_COLUMNS, DEFAULT_BLANK_SESSIONS);
        timetableState.clearDraft();
        await this.saveTimetable();
        return true;
    },

    /**
     * Phase G: pull backend completion flags for study blocks and apply them to
     * the UI state (rows are marked completed; never overwrites unsaved user edits).
     * The backend (POST /session/{id}/end via the extension lifecycle) is the
     * authoritative source of completion.
     */
    async refreshCompletedFromBackend(onUpdate = null) {
        try {
            const resp = await request({ path: '/study-plans/timetable', method: 'GET', mode: 'authenticated' });
            const data = _unwrap(resp) || {};
            const blocks = Array.isArray(data.study_blocks) ? data.study_blocks : [];
            const completedIds = new Set(
                blocks.filter((b) => b && b.completed).map((b) => b.id)
            );
            if (completedIds.size === 0) return;
            const state = timetableState.getState();
            let changed = false;
            (state.sessions || []).forEach((row) => {
                if (row && !row.completed && row.entryId && completedIds.has(row.entryId)) {
                    row.completed = true;
                    changed = true;
                }
            });
            if (changed && !state.hasUnsavedChanges) {
                timetableState.setData(state.mode, state.columns, state.sessions, state.lastSaved);
                timetableState.clearErrors?.();
                // No full page reload; re-render the sheet from backend truth.
                if (typeof onUpdate === 'function') onUpdate();
            }
        } catch (err) {
            // Backend unavailable/offline — non-fatal; user's local state is preserved.
        }
    },

    /** Start periodic polling of authoritative completion flags (Phase G). */
    startCompletionPoller(intervalMs = 15000, onUpdate = null) {
        if (_completionPollTimer) clearInterval(_completionPollTimer);
        _completionPollTimer = setInterval(() => {
            this.refreshCompletedFromBackend(onUpdate);
        }, intervalMs);
        return () => {
            if (_completionPollTimer) {
                clearInterval(_completionPollTimer);
                _completionPollTimer = null;
            }
        };
    },

    insertRow(index = null) {
        const state = timetableState.getState();
        let startTime = '09:00';
        let endTime   = '10:00';

        if (state.sessions.length > 0) {
            const prevRowIndex = index === null ? state.sessions.length - 1 : Math.max(0, index - 1);
            const prevRow = state.sessions[prevRowIndex];
            if (prevRow) {
                const prevEnd = parseTimeToMinutes(prevRow.endTime);
                if (prevEnd !== null) {
                    startTime = this._minutesToTimeString(prevEnd);
                    endTime   = this._minutesToTimeString(prevEnd + 60);
                }
            }
        }

        timetableState.addRow(index, {
            id: `row_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            type: 'session',
            startTime,
            endTime,
            cells: {}
        });
    },

    deleteRow(rowIndex) { timetableState.deleteRow(rowIndex); },

    insertColumn(label) {
        const cleanLabel = String(label || '').trim();
        if (!cleanLabel) return { error: 'Column header cannot be empty' };

        const id = cleanLabel.toLowerCase().replace(/[^a-z0-9]/g, '_') || `col_${Date.now()}`;
        const state = timetableState.getState();
        const exists = state.columns.some(col => col.id === id);
        if (exists) return { error: `Column "${cleanLabel}" already exists` };

        timetableState.addColumn(cleanLabel, id);
        return { success: true };
    },

    deleteColumn(colId) {
        if (colId === 'session') return { error: 'Session column cannot be removed' };
        timetableState.deleteColumn(colId);
        return { success: true };
    },

    moveRow(fromIndex, toIndex) { timetableState.moveRow(fromIndex, toIndex); },
    moveRowUp(index) { if (index > 0) this.moveRow(index, index - 1); },
    moveRowDown(index) {
        const state = timetableState.getState();
        if (index < state.sessions.length - 1) this.moveRow(index, index + 1);
    },

    duplicateRow(index) {
        const state = timetableState.getState();
        const sourceRow = state.sessions[index];
        if (!sourceRow) return;

        const duplicated = _clone(sourceRow);
        duplicated.id = `row_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;

        const srcStart = parseTimeToMinutes(sourceRow.startTime);
        const srcEnd   = parseTimeToMinutes(sourceRow.endTime);
        if (srcStart !== null && srcEnd !== null) {
            const duration = srcEnd - srcStart;
            duplicated.startTime = this._minutesToTimeString(srcEnd);
            duplicated.endTime   = this._minutesToTimeString(srcEnd + duration);
        }

        timetableState.addRow(index + 1, duplicated);
    },

    validateTimetable(state) {
        const errors = [];

        const sessionCol = state.columns.find(c => c.id === 'session');
        if (!sessionCol) errors.push('CRITICAL: Session/Break column is missing.');

        const columnIds = state.columns.map(c => c.id);
        if (columnIds.length !== new Set(columnIds).size) {
            errors.push('Column headers must have unique identifiers.');
        }

        if (!Array.isArray(state.sessions) || state.sessions.length === 0) {
            errors.push('A study sheet must contain at least one row.');
        }

        (state.sessions || []).forEach((row, i) => {
            const label = `Row ${i + 1}`;
            if (!row.startTime || !row.endTime) {
                errors.push(`${label}: Start and end times are required.`);
                return;
            }
            const rangeCheck = validateTimeRange(row.startTime, row.endTime);
            if (!rangeCheck.valid) errors.push(`${label}: ${rangeCheck.error}.`);
            if (row.type && !['session', 'break'].includes(row.type)) {
                errors.push(`${label}: Unknown row type "${row.type}".`);
            }
        });

        return errors;
    },

    _minutesToTimeString(totalMinutes) {
        const normalized = ((totalMinutes % 1440) + 1440) % 1440;
        const hours   = Math.floor(normalized / 60);
        const minutes = normalized % 60;
        return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    }
};
