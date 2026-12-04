/* ============================================================
   ONBOARDING ROUTING / STATUS SERVICE (Phase 5)
   Backend-authoritative profile/onboarding status + safe local sync.
   ============================================================ */

import { authState } from '../../authentication/state/authState.js';
import { profileService } from './profileService.js';
import { onboardingState } from '../state/onboardingState.js';

let _refreshPromise = null;

function _isSubfolderPath() {
    return window.location.pathname.includes('/pages/') || window.location.pathname.includes('/modules/');
}
function _prefix() {
    return _isSubfolderPath() ? '../../../' : '';
}

export function isProfilePayloadMeaningful(profile) {
    if (!profile || typeof profile !== 'object') return false;
    const keys = ['name','age','college','course','academicYear','examTarget','currentStudyHours','targetStudyHours','preferredStudyTime','primaryMotivation'];
    return keys.some(k => {
        const v = profile[k];
        if (v === null || v === undefined) return false;
        if (typeof v === 'string') return v.trim() !== '';
        return true;
    });
}

export function seedOnboardingDraftFromProfile(profile) {
    if (!isProfilePayloadMeaningful(profile)) return false;
    try {
        const updates = {};
        const map = ['name','email','photo','age','college','course','academicYear','examTarget','currentStudyHours','targetStudyHours','preferredStudyTime','primaryMotivation'];
        map.forEach((k) => {
            if (profile[k] !== undefined && profile[k] !== null) updates[k] = profile[k];
        });
        if (Object.keys(updates).length) onboardingState.updateFields(updates);
        return true;
    } catch {
        return false;
    }
}

export async function refreshBackendOnboardingStatus({ attemptLocalSync = true } = {}) {
    if (!authState.isLoggedIn()) {
        authState.setProfileComplete(false);
        return { onboardingComplete: false, profileComplete: false, missingFields: [], reason: 'unauthenticated' };
    }
    if (_refreshPromise) return _refreshPromise;

    _refreshPromise = (async () => {
        try {
            // 1) Read backend status (source of truth)
            let status = await profileService.getProfileStatus();

            // 2) Preserve existing local onboarding info: if backend incomplete and local profile exists, sync it.
            if (attemptLocalSync && !(status.onboardingComplete ?? status.profileComplete)) {
                const local = profileService.getCachedProfile();
                if (isProfilePayloadMeaningful(local)) {
                    try {
                        const syncResult = await profileService.syncLocalProfileIfNeeded();
                        if (syncResult && syncResult.data) {
                            status = {
                                onboardingComplete: !!(syncResult.data.onboardingComplete ?? syncResult.data.profileComplete),
                                profileComplete: !!(syncResult.data.profileComplete ?? syncResult.data.onboardingComplete),
                                missingFields: Array.isArray(syncResult.data.missingFields) ? syncResult.data.missingFields : [],
                                updatedAt: Date.now(),
                                source: 'backend',
                            };
                        } else {
                            status = await profileService.getProfileStatus();
                        }
                    } catch {
                        // Keep backend status as authority; sync is best-effort and safe.
                    }
                }
            }

            const complete = !!(status.onboardingComplete ?? status.profileComplete);
            authState.setProfileComplete(complete);
            try { localStorage.setItem('ws_profile_complete', complete ? '1' : '0'); } catch {}
            return status;
        } catch (err) {
            // Fail-safe: do not claim completion without backend confirmation.
            // Keep cached backend status if present, otherwise incomplete.
            const cached = profileService.getCachedStatus();
            const complete = !!(cached && (cached.onboardingComplete ?? cached.profileComplete) && cached.source === 'backend');
            authState.setProfileComplete(complete);
            return {
                onboardingComplete: complete,
                profileComplete: complete,
                missingFields: Array.isArray(cached?.missingFields) ? cached.missingFields : [],
                error: err?.message || String(err),
                source: 'cache-or-unknown',
            };
        } finally {
            _refreshPromise = null;
        }
    })();

    return _refreshPromise;
}

export async function routeAfterAuthentication({ fromAuthTransition = false } = {}) {
    const status = await refreshBackendOnboardingStatus({ attemptLocalSync: true });
    const complete = !!(status.onboardingComplete ?? status.profileComplete);
    const prefix = _prefix();

    if (!complete) {
        // Restore saved backend/local profile into draft for resuming onboarding
        try {
            const me = await profileService.getProfile().catch(() => profileService.getCachedProfile());
            seedOnboardingDraftFromProfile(me);
        } catch {}
        try {
            const { initOnboarding } = await import('../index.js');
            initOnboarding(authState.getUser() || {});
        } catch {
            // fallback: keep user on current page; onboarding can be launched from UI
        }
        return { routed: 'onboarding', complete: false, status };
    }

    // Completed users proceed to existing timetable experience (Phase 5 requirement)
    if (!window.location.pathname.includes('/modules/timetable/')) {
        window.location.href = `${prefix}modules/timetable/pages/timetable.html`;
        return { routed: 'timetable', complete: true, status };
    }
    return { routed: 'none', complete: true, status };
}
