/* ============================================================
   ONBOARDING — Profile Service Layer (Backend-authoritative, Phase 5)
   UI components import from here. Uses authenticated HTTP client.
   PostgreSQL/backend determines onboarding completion.
   ============================================================ */

import { request } from '../../../shared/api/httpClient.js';

const LOCAL_PROFILE_KEY = 'ws_profile';
const LOCAL_PROFILE_STATUS_KEY = 'ws_profile_status_cache';

function _safeGetLocal(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}
function _safeSetLocal(key, value) {
    try { localStorage.setItem(key, value); } catch {}
}

function _unwrap(resp) {
    if (resp && typeof resp === 'object' && resp.data !== undefined) return resp.data;
    return resp;
}

function _cacheProfileAndStatus(data) {
    if (!data || typeof data !== 'object') return;
    const profile = data.profile || null;
    const status = {
        onboardingComplete: !!(data.onboardingComplete ?? data.profileComplete),
        profileComplete: !!(data.profileComplete ?? data.onboardingComplete),
        missingFields: Array.isArray(data.missingFields) ? data.missingFields : [],
        updatedAt: Date.now(),
        source: 'backend',
    };
    if (profile && typeof profile === 'object') {
        _safeSetLocal(LOCAL_PROFILE_KEY, JSON.stringify(profile));
    }
    _safeSetLocal(LOCAL_PROFILE_STATUS_KEY, JSON.stringify(status));
    return status;
}

export const profileService = {
    /**
     * Backend-derived onboarding/profile status for authenticated user.
     * @returns {Promise<{onboardingComplete:boolean, profileComplete:boolean, missingFields:string[]}>}
     */
    async getProfileStatus() {
        const resp = await request({ path: '/profile/status', method: 'GET', mode: 'authenticated' });
        const data = _unwrap(resp) || {};
        const status = _cacheProfileAndStatus({ ...data, profile: null });
        return status || {
            onboardingComplete: !!(data.onboardingComplete ?? data.profileComplete),
            profileComplete: !!(data.profileComplete ?? data.onboardingComplete),
            missingFields: Array.isArray(data.missingFields) ? data.missingFields : [],
            updatedAt: Date.now(),
            source: 'backend',
        };
    },

    /**
     * Fetch persisted profile for authenticated user.
     * @returns {Promise<Object|null>}
     */
    async getProfile() {
        try {
            const resp = await request({ path: '/profile/me', method: 'GET', mode: 'authenticated' });
            const data = _unwrap(resp) || {};
            _cacheProfileAndStatus(data);
            return data.profile || null;
        } catch (err) {
            // Preserve local cache only as fallback for UI resilience; not authority.
            const raw = _safeGetLocal(LOCAL_PROFILE_KEY);
            if (raw) {
                try { return JSON.parse(raw); } catch { return null; }
            }
            throw err;
        }
    },

    /**
     * Creates/saves onboarding profile (backend-authoritative).
     * Keeps staged callback compatibility for existing loading UI.
     * @param {Object} data
     * @param {Function} [onStage]
     * @returns {Promise<Object>} persisted profile
     */
    async createProfile(data, onStage) {
        // UI staging compatibility (backend save is one request)
        if (onStage) try { onStage(0); } catch {}
        if (onStage) try { onStage(1); } catch {}

        const resp = await request({
            path: '/profile/me',
            method: 'PUT',
            mode: 'authenticated',
            body: data || {},
        });
        const result = _unwrap(resp) || {};
        _cacheProfileAndStatus(result);

        if (onStage) try { onStage(2); } catch {}
        if (onStage) try { onStage(3); } catch {}
        return result.profile || data || null;
    },

    /**
     * Partially updates profile data (best-effort; backend validates completeness for save endpoint).
     * Falls back to merge+save semantics.
     */
    async updateProfile(updates) {
        const current = await this.getProfile().catch(() => null);
        const merged = { ...(current || {}), ...(updates || {}) };
        const resp = await request({
            path: '/profile/me',
            method: 'PUT',
            mode: 'authenticated',
            body: merged,
        });
        const result = _unwrap(resp) || {};
        _cacheProfileAndStatus(result);
        return result.profile || merged;
    },

    /**
     * Idempotent sync of existing local `ws_profile` to backend for authenticated user.
     * Backend will not overwrite a complete profile and will not wipe data with empty values.
     */
    async syncLocalProfileIfNeeded() {
        const raw = _safeGetLocal(LOCAL_PROFILE_KEY);
        if (!raw) return { synced: false, reason: 'no-local-profile' };
        let localProfile = null;
        try { localProfile = JSON.parse(raw); } catch { return { synced: false, reason: 'invalid-local-profile' }; }
        if (!localProfile || typeof localProfile !== 'object') return { synced: false, reason: 'invalid-local-profile' };

        const resp = await request({
            path: '/profile/sync-local',
            method: 'POST',
            mode: 'authenticated',
            body: localProfile,
        });
        const result = _unwrap(resp) || {};
        _cacheProfileAndStatus(result);
        return { synced: true, data: result };
    },

    getCachedStatus() {
        const raw = _safeGetLocal(LOCAL_PROFILE_STATUS_KEY);
        if (!raw) return null;
        try { return JSON.parse(raw); } catch { return null; }
    },

    getCachedProfile() {
        const raw = _safeGetLocal(LOCAL_PROFILE_KEY);
        if (!raw) return null;
        try { return JSON.parse(raw); } catch { return null; }
    },
};
