/* ============================================================
   AUTHENTICATION — Token Provider (Clerk boundary)
   API client depends on this interface, not Clerk SDK internals.

   Returns discriminated results:
   - { status: 'token', token }
   - { status: 'none' }            // no authenticated session
   - { status: 'initializing' }
   - { status: 'unavailable', reason }
   - { status: 'error', reason, error }

   Never persists JWTs. Never returns mock/expired persisted tokens.
   ============================================================ */

import { initClerk, getClerk, getClerkInitState } from './clerkClient.js';
import { getRuntimeConfig } from '../../../app/config/envRuntimeBridge.js';

export async function getAccessToken({ template, skipCache = false } = {}) {
    const { clerkPublishableKey } = getRuntimeConfig();
    if (!clerkPublishableKey) {
        return { status: 'unavailable', reason: 'clerk_not_configured' };
    }

    const initState = getClerkInitState();
    if (initState.state === 'loading') {
        return { status: 'initializing' };
    }

    let clerk = getClerk();
    try {
        if (!clerk || !clerk.loaded) {
            clerk = await initClerk();
        }
    } catch (error) {
        const s = getClerkInitState();
        if (s.state === 'unconfigured') return { status: 'unavailable', reason: 'clerk_not_configured' };
        if (s.state === 'loading') return { status: 'initializing' };
        return { status: 'error', reason: 'clerk_init_failed', error };
    }

    // Clerk session may be null/undefined; isSignedIn/session are source of truth
    if (!clerk.isSignedIn || !clerk.session) {
        return { status: 'none' };
    }

    try {
        const opts = {};
        if (typeof template === 'string' && template) opts.template = template;
        if (skipCache) opts.skipCache = true;
        const token = await clerk.session.getToken(opts);
        if (!token) return { status: 'none' };
        return { status: 'token', token };
    } catch (error) {
        return { status: 'error', reason: 'token_retrieval_failed', error };
    }
}
