/* ============================================================
   AUTHENTICATION — Service Layer (Clerk-backed)
   Clerk owns authentication/session. FastAPI owns verification/authorization.
   No mock tokens, no JWT persistence, no fallback auth.

   Exposes a stable interface for UI and app modules.
   ============================================================ */

import { initClerk, getClerk, getClerkInitState } from './clerkClient.js';
import { getAccessToken } from './tokenProvider.js';
import { authState } from '../state/authState.js';

let _listenerUnsub = null;
let _initPromise = null;

function _syncFromClerk(clerk) {
    if (!clerk) return;
    if (clerk.isSignedIn && clerk.user) {
        authState.setAuthenticatedFromClerkUser(clerk.user);
    } else {
        authState.setUnauthenticated();
    }
}

function _attachListener(clerk) {
    if (_listenerUnsub || !clerk || typeof clerk.addListener !== 'function') return;
    _listenerUnsub = clerk.addListener(() => {
        _syncFromClerk(clerk);
    });
}

export async function initializeAuth() {
    if (_initPromise) return _initPromise;

    _initPromise = (async () => {
        authState.clearLegacyAuthStorage();
        authState.setInitializing();
        try {
            const clerk = await initClerk();
            _attachListener(clerk);
            _syncFromClerk(clerk);
            if (typeof window !== 'undefined') window.__WS_CLERK__ = clerk;
            return clerk;
        } catch (error) {
            authState.setError(error);
            throw error;
        } finally {
            // Allow retry if initialization failed or remained unconfigured
            const s = getClerkInitState();
            if (s.state === 'error' || s.state === 'unconfigured') {
                _initPromise = null;
            }
        }
    })();

    return _initPromise;
}

export async function waitForAuthReady(timeoutMs = 15000) {
    try {
        await Promise.race([
            initializeAuth(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Auth initialization timeout')), timeoutMs)),
        ]);
    } catch {
        // state already reflects error/unconfigured; callers should branch on authState
    }
    // If init resolved but state still initializing (unlikely), wait briefly for listener sync
    const start = Date.now();
    while (authState.getStatus() === 'initializing' && Date.now() - start < 1000) {
        await new Promise(r => setTimeout(r, 25));
    }
    return authState.getState();
}

export async function openSignIn(options = {}) {
    const clerk = getClerk() || await initializeAuth();
    if (clerk && typeof clerk.openSignIn === 'function') {
        return clerk.openSignIn(options);
    }
    throw new Error('Clerk SignIn is unavailable.');
}

export async function openSignUp(options = {}) {
    const clerk = getClerk() || await initializeAuth();
    if (clerk && typeof clerk.openSignUp === 'function') {
        return clerk.openSignUp(options);
    }
    throw new Error('Clerk SignUp is unavailable.');
}

export async function mountSignIn(node, props = {}) {
    const clerk = getClerk() || await initializeAuth();
    if (!node) throw new Error('SignIn mount node is required.');
    if (clerk && typeof clerk.mountSignIn === 'function') {
        return clerk.mountSignIn(node, props);
    }
    throw new Error('Clerk SignIn component is unavailable.');
}

export async function mountSignUp(node, props = {}) {
    const clerk = getClerk() || await initializeAuth();
    if (!node) throw new Error('SignUp mount node is required.');
    if (clerk && typeof clerk.mountSignUp === 'function') {
        return clerk.mountSignUp(node, props);
    }
    throw new Error('Clerk SignUp component is unavailable.');
}

export async function signOut(options = {}) {
    const clerk = getClerk();
    if (clerk && typeof clerk.signOut === 'function') {
        await clerk.signOut(options);
    }
    authState.setUnauthenticated();
}

export async function getSessionToken(options = {}) {
    return getAccessToken(options);
}

export function getAuthState() {
    return authState.getState();
}

export function checkProfile() {
    // Compatibility helper; prefers backend-cached status but is non-authoritative.
    try {
        const raw = localStorage.getItem('ws_profile_status_cache');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.source === 'backend') return !!(parsed.onboardingComplete ?? parsed.profileComplete);
        }
        const flag = localStorage.getItem('ws_profile_complete');
        if (flag === '1') return true;
        if (flag === '0') return false;
        return !!localStorage.getItem('ws_profile');
    } catch { return false; }
}

export async function checkProfileAsync() {
    try {
        const mod = await import('../../onboarding/services/onboardingRoutingService.js');
        if (mod && typeof mod.refreshBackendOnboardingStatus === 'function') {
            const status = await mod.refreshBackendOnboardingStatus({ attemptLocalSync: true });
            return !!(status && (status.onboardingComplete ?? status.profileComplete));
        }
    } catch {}
    return checkProfile();
}

export function getClerkStatus() {
    return getClerkInitState();
}

// Compatibility exports (mock methods removed; callers must use Clerk flows)
export const authService = {
    initializeAuth,
    waitForAuthReady,
    openSignIn,
    openSignUp,
    mountSignIn,
    mountSignUp,
    signOut,
    logout: () => signOut().catch(() => { authState.setUnauthenticated(); }),
    getSessionToken,
    getToken: (opts) => getAccessToken(opts),
    getAuthState,
    checkProfile,
    checkProfileAsync,
    getClerkStatus,
};
