/* ============================================================
   WORKSPACE — Centralized HTTP Client (vanilla JS, fetch)
   - Base URL resolution (runtime config / dev defaults)
   - Explicit auth modes: public | authenticated | guest
   - Token provider integration (no Clerk SDK coupling)
   - Timeout/abort, JSON parsing, normalized errors
   - No automatic retries for mutations
   ============================================================ */

import { getRuntimeConfig } from '../../app/config/envRuntimeBridge.js';
import { getAccessToken } from '../../modules/authentication/services/tokenProvider.js';

export class ApiError extends Error {
    constructor(message, { status = null, category = 'UNKNOWN_ERROR', details = null, cause = null } = {}) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.category = category;
        this.details = details;
        this.cause = cause;
    }
}

function normalizeBaseUrl(url) {
    if (!url) return '';
    return String(url).trim().replace(/\/+$/, '');
}

export function resolveApiBaseUrl() {
    const { apiBaseUrl } = getRuntimeConfig();
    if (apiBaseUrl) return normalizeBaseUrl(apiBaseUrl);
    // Safe local-dev fallback only on localhost hosts; otherwise require explicit config
    if (typeof window !== 'undefined') {
        const host = window.location.hostname;
        if (host === 'localhost' || host === '127.0.0.1') {
            return 'http://localhost:8000';
        }
    }
    return '';
}

function buildUrl(path, query) {
    const base = resolveApiBaseUrl();
    if (!base) throw new ApiError('API base URL is not configured.', { category: 'CONFIG_ERROR' });
    const p = String(path || '');
    const full = /^https?:\/\//i.test(p) ? p : `${base}${p.startsWith('/') ? '' : '/'}${p}`;
    const url = new URL(full);
    if (query && typeof query === 'object') {
        Object.entries(query).forEach(([k, v]) => {
            if (v === undefined || v === null) return;
            url.searchParams.set(k, String(v));
        });
    }
    return url.toString();
}

async function parseResponse(response) {
    if (response.status === 204) return null;
    const ct = response.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
        try { return await response.json(); } catch { throw new ApiError('Invalid JSON response.', { status: response.status, category: 'PARSE_ERROR' }); }
    }
    const text = await response.text().catch(() => '');
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
}

function normalizeHttpError(response, body) {
    let message = `Request failed (${response.status})`;
    if (body && typeof body === 'object') {
        if (typeof body.detail === 'string') message = body.detail;
        else if (body.detail && typeof body.detail === 'object' && typeof body.detail.message === 'string') message = body.detail.message;
        else if (typeof body.error === 'string') message = body.error;
        else if (typeof body.message === 'string') message = body.message;
    }
    const category = response.status === 401 ? 'UNAUTHORIZED'
        : response.status === 403 ? 'FORBIDDEN'
        : response.status === 404 ? 'NOT_FOUND'
        : response.status === 409 ? 'CONFLICT'
        : response.status === 422 ? 'VALIDATION_ERROR'
        : response.status >= 500 ? 'SERVER_ERROR'
        : 'HTTP_ERROR';
    return new ApiError(message, { status: response.status, category, details: body });
}

async function resolveAuthHeaders(mode) {
    if (mode === 'public' || mode === 'guest') return {};
    if (mode !== 'authenticated') {
        throw new ApiError(`Unsupported auth mode: ${mode}`, { category: 'CONFIG_ERROR' });
    }
    const tokenResult = await getAccessToken();
    if (tokenResult.status === 'token' && tokenResult.token) {
        return { Authorization: `Bearer ${tokenResult.token}` };
    }
    if (tokenResult.status === 'initializing') {
        throw new ApiError('Authentication is still initializing.', { status: 401, category: 'AUTH_INITIALIZING', details: tokenResult });
    }
    if (tokenResult.status === 'none') {
        throw new ApiError('Authentication required.', { status: 401, category: 'UNAUTHENTICATED', details: tokenResult });
    }
    if (tokenResult.status === 'unavailable') {
        throw new ApiError('Authentication is not configured.', { status: 503, category: 'AUTH_UNAVAILABLE', details: tokenResult });
    }
    throw new ApiError('Failed to retrieve authentication token.', { status: 401, category: 'AUTH_TOKEN_ERROR', details: tokenResult, cause: tokenResult.error });
}

export async function request({
    path,
    method = 'GET',
    mode = 'public',
    query,
    body,
    headers = {},
    timeoutMs = 10000,
    signal,
} = {}) {
    const url = buildUrl(path, query);
    const authHeaders = await resolveAuthHeaders(mode);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new DOMException('Timeout', 'AbortError')), timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) {
        if (signal.aborted) controller.abort(signal.reason);
        else signal.addEventListener('abort', onAbort, { once: true });
    }

    const finalHeaders = { Accept: 'application/json', ...authHeaders, ...headers };
    const init = { method, headers: finalHeaders, signal: controller.signal };
    if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
        if (body instanceof FormData || body instanceof URLSearchParams || typeof body === 'string') {
            init.body = body;
            if (body instanceof FormData) delete finalHeaders['Content-Type'];
        } else {
            finalHeaders['Content-Type'] = finalHeaders['Content-Type'] || 'application/json';
            init.body = JSON.stringify(body);
        }
    }

    try {
        const response = await fetch(url, init);
        const parsed = await parseResponse(response);
        if (!response.ok) {
            throw normalizeHttpError(response, parsed);
        }
        return parsed;
    } catch (err) {
        if (err instanceof ApiError) throw err;
        if (err?.name === 'AbortError') {
            const isTimeout = String(err?.message || '').toLowerCase().includes('timeout');
            throw new ApiError(isTimeout ? 'Request timed out.' : 'Request aborted.', { category: isTimeout ? 'TIMEOUT' : 'ABORTED', cause: err });
        }
        throw new ApiError('Network request failed.', { category: 'NETWORK_ERROR', cause: err });
    } finally {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener('abort', onAbort);
    }
}

export const apiClient = { request, resolveApiBaseUrl };
