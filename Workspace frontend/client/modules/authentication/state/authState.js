/* ============================================================
   AUTHENTICATION — State Store (Clerk-backed)
   Source of truth is Clerk session state (not persisted JWTs).

   States: initializing | authenticated | unauthenticated | error
   Guest mode is explicit/separate from Clerk auth (not auto-assigned).

   Compatibility: exposes isLoggedIn()/getUser()/getState() for existing consumers.
   Does NOT persist JWTs or mock tokens. Legacy ws_auth_state is not used as authority.
   ============================================================ */

const _subscribers = new Set();

let _state = {
    status: 'initializing', // initializing | authenticated | unauthenticated | error
    user: null,             // { id, name, email, photo }
    profileComplete: false, // derived/local until backend profile integration exists
    error: null,
};

function _readCachedBackendProfileComplete() {
    try {
        const raw = localStorage.getItem('ws_profile_status_cache');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.source === 'backend') {
            return !!(parsed.onboardingComplete ?? parsed.profileComplete);
        }
        return null;
    } catch { return null; }
}

function _deriveProfileComplete() {
    // Backend-authoritative when cached status is available; local flag/cache is non-authoritative fallback.
    const backend = _readCachedBackendProfileComplete();
    if (backend !== null) return backend;
    try {
        const flag = localStorage.getItem('ws_profile_complete');
        if (flag === '1') return true;
        if (flag === '0') return false;
    } catch {}
    try { return !!localStorage.getItem('ws_profile'); } catch { return false; }
}

function _notify() {
    const snapshot = getState();
    _subscribers.forEach((cb) => { try { cb(snapshot); } catch { /* noop */ } });
}

function _setState(partial) {
    _state = { ..._state, ...partial };
    if (_state.status === 'authenticated') {
        _state.profileComplete = _deriveProfileComplete();
        _state.error = null;
    } else if (_state.status === 'unauthenticated') {
        _state.user = null;
        _state.profileComplete = false;
    }
    _notify();
}

export function getState() {
    return Object.freeze({
        status: _state.status,
        user: _state.user ? { ..._state.user } : null,
        isLoggedIn: _state.status === 'authenticated',
        profileComplete: !!_state.profileComplete,
        error: _state.error || null,
    });
}

export function getUser() {
    return _state.user ? { ..._state.user } : null;
}

export function isLoggedIn() {
    return _state.status === 'authenticated';
}

export function getStatus() {
    return _state.status;
}

export function setInitializing() { _setState({ status: 'initializing', error: null }); }
export function setError(error) { _setState({ status: 'error', error: error || new Error('Authentication error') }); }
export function setUnauthenticated() { _setState({ status: 'unauthenticated', user: null, error: null }); }

export function setAuthenticatedFromClerkUser(clerkUser) {
    if (!clerkUser) return setUnauthenticated();
    const name = clerkUser.fullName || [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(' ') || clerkUser.username || clerkUser.primaryEmailAddress?.emailAddress || 'User';
    const email = clerkUser.primaryEmailAddress?.emailAddress || clerkUser.emailAddresses?.[0]?.emailAddress || '';
    const photo = clerkUser.imageUrl || null;
    _setState({
        status: 'authenticated',
        user: { id: clerkUser.id, name, email, photo },
        profileComplete: _deriveProfileComplete(),
        error: null,
    });
}

export function refreshProfileComplete() {
    if (_state.status === 'authenticated') {
        _state.profileComplete = _deriveProfileComplete();
        _notify();
    }
}

export function setProfileComplete(value = true) {
    _state.profileComplete = !!value;
    try { localStorage.setItem('ws_profile_complete', value ? '1' : '0'); } catch {}
    _notify();
}

export function subscribe(callback) {
    _subscribers.add(callback);
    return () => _subscribers.delete(callback);
}

export function clearLegacyAuthStorage() {
    try { sessionStorage.removeItem('ws_auth_state'); } catch { /* noop */ }
}

// Compatibility object for existing imports
export const authState = {
    getState,
    getUser,
    isLoggedIn,
    getStatus,
    setInitializing,
    setError,
    setUnauthenticated,
    setAuthenticatedFromClerkUser,
    refreshProfileComplete,
    setProfileComplete,
    subscribe,
    clearLegacyAuthStorage,
    clear() { setUnauthenticated(); },
    // Dev/local compatibility: sets UI auth state without Clerk session/JWT.
    // Not a real authentication authority and cannot authorize backend requests.
    setUser(user, _accessTokenIgnored = null, profileComplete = false) {
        if (!user) return setUnauthenticated();
        _state = {
            ..._state,
            status: 'authenticated',
            user: {
                id: user.id || user.email || 'dev-user',
                name: user.name || user.email || 'User',
                email: user.email || '',
                photo: user.photo || null,
            },
            profileComplete: !!profileComplete || _deriveProfileComplete(),
            error: null,
        };
        _notify();
    },
};
