try {
    importScripts('youtube_utils.js');
} catch (e) {
    console.warn('[WorkSpace] importScripts(youtube_utils.js) failed or not in worker context:', e);
}
try {
    importScripts('clerk-auth.bundle.js');
} catch (e) {
    console.warn('[WorkSpace] importScripts(clerk-auth.bundle.js) failed (auth bundle not built/available):', e);
}

// Layer 2: chrome.storage.session key holding the per-tab educational YouTube restore targets.
// Stored as { [tabId]: { videoId, url, updatedAt } }.
const EDUCATIONAL_TARGETS_KEY = 'layer2EducationalRestoreTargets';
// Layer 2: fallback destination when the current tab has no usable educational target.
const LAYER2_FALLBACK_URL = 'https://www.youtube.com/';

// Lifecycle & warm-readiness
const LIFECYCLE_STATE_KEY = 'workspaceLifecycleState';
const READINESS_CACHE_KEY = 'workspaceReadinessCache';
const ACTIVE_SESSION_RUNTIME_KEY = 'workspaceActiveSessionRuntime';
// chrome.storage.session survives MV3 service-worker restarts but is cleared on extension reload,
// allowing active sessions to be restored after worker suspension without auto-starting on reload.
const READINESS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const BACKEND_BASE_URL = 'http://localhost:8000';
const WARMUP_TEST_VIDEO_IDS = ['dQw4w9WgXcQ', 'rfscVS0vtbw']; // mixed/known IDs for connectivity+extraction readiness checks
// Automatic session completion: fires when the session countdown reaches zero
// (reuses the existing chrome.alarms system — durable across popup close and
// service-worker restarts).
const SESSION_COMPLETION_ALARM_NAME = 'ws-session-complete';
// Retry delay for session completion when the backend request fails but the
// session is still active on the backend.
const SESSION_COMPLETION_RETRY_DELAY_MS = 60 * 1000;

class WorkSpaceMonitor {
    constructor() {
        this.lifecycleState = 'PREPARING';
        this.lifecycleMessage = 'Initializing background systems.';
        this.lifecycleDetail = '';
        this.readiness = null;
        this.readinessPromise = null;
        this.lifecycleOperation = Promise.resolve();
        this.backendSessionId = null;
        this.sessionActivationId = 0;

        this.sessionActive = false;
        // Automatic session completion state (exactly-once guard + durable due time).
        // completionScheduledAt is persisted in the active-session runtime so a
        // service-worker restart can catch up on a missed completion alarm.
        this.sessionCompleteRequested = false;
        this.sessionCompleteScheduledAt = null;
        // Study metadata for the active session: { entryId, subject, durationMinutes }.
        // Derived from the backend session/timetable — used for the popup's
        // "Current Work" line and the remaining-time countdown.
        this.study = null;
        this.lastBlockAt = 0;
        this.currentTab = null;
        this.startTime = null;
        this.blockedCount = 0;
        this.blockingTimers = new Map(); // Track countdown timers
        this.monitoringTimers = new Map(); // Track monitoring timers
        this.processingTabs = new Set(); // Layer 1: prevent duplicate enforcement

        // Layer 2: per-tab YouTube analysis state, keyed by tabId.
        // Prevents duplicate analysis and stale results when a tab navigates (YouTube SPA).
        // Value: { videoId, url, analyzing, timestamp }
        this.layer2State = new Map();
        // Layer 2: in-memory cache for YouTube video classifications keyed by videoId
        this.youtubeClassificationCache = new Map();
        // Layer 2: last successfully classified educational YouTube video PER TAB.
        // The single authoritative restore source for Layer 2 distraction enforcement.
        // Map<tabId, { videoId, url, updatedAt }>
        // Persisted in chrome.storage.session so it survives service-worker suspension.
        this.educationalRestoreTargets = new Map();
        // Layer 2: resolves once the persisted restore targets have been loaded.
        // Enforcement awaits this first so a target is never read before it is restored
        // (see restoreEducationalTargets()).
        this.educationalRestoreTargetsReady = this.restoreEducationalTargets();
        // Layer 2: serialises chrome.storage.session writes so that concurrent updates
        // from different tabs can never persist an older snapshot over a newer one.
        this.educationalTargetsWriteChain = Promise.resolve();
        // Layer 2: true once a storage write has failed. The next successful write
        // re-syncs the full map to storage.
        this.educationalTargetsNeedsResync = false;
        // Layer 2: previous allowed/educational page URL per tab (keyed by tabId).
        // NOT used for Layer 2 restore decisions; retained for other existing features.
        this.previousAllowedPage = new Map();
        // Layer 2: previous user activity per tab (keyed by tabId).
        // NOT used for Layer 2 restore decisions; retained for other existing features.
        this.previousUserActivity = new Map();
        // Layer 2: did the user navigate to the YouTube HOMEPAGE in this tab, and has
        // not navigated to any other tracked page since? Map<tabId, { url, updatedAt }>
        // When set, a distraction restores to the YouTube homepage instead of the tab's
        // educational target (the user chose to browse from the homepage).
        // Session-lived, in memory only — no persistence.
        this.youtubeHomepageContext = new Map();
        // Layer 2 -> Layer 3 handoff queue (Layer 3 not implemented yet)
        this.layer3Queue = [];
        
        // Camera monitoring
        this.cameraMonitoring = false;
        this.cameraStream = null;
        this.focusScores = [];
        this.postureScores = [];
        this.lastCameraCheck = 0;
        this.cameraInterval = null;
        
        // Session tracking
        this.blockedSitesList = [];

        // Extension auth state (Synced from web app / Clerk extension client when available)
        this.extensionAuth = {
            status: 'unknown', // unknown | unauthenticated | authenticated
            onboardingComplete: false,
            user: null,
            sessionId: null,
            token: null,
            tokenUpdatedAt: 0,
            source: null,
        };
        try {
            if (globalThis.WorkSpaceClerkAuth && typeof globalThis.WorkSpaceClerkAuth.init === 'function') {
                globalThis.WorkSpaceClerkAuth.init().catch((e) => console.warn('[WorkSpace] Clerk auth init failed:', e && e.message));
            }
        } catch (e) {}

        // Layer 1: Deterministic domain classification (local, no AI, no backend)
        this.blockedDomains = new Set([
            // Social Media
            'instagram.com', 'facebook.com', 'x.com', 'twitter.com', 'threads.net',
            'snapchat.com', 'pinterest.com', 'tumblr.com', 'mastodon.social',
            'bsky.app', 'bluesky.social', 'truthsocial.com',
            // Short-form Video
            'tiktok.com', 'likee.com', 'likee.video', 'kwai.com', 'sharechat.com',
            'mojapp.in', 'chingari.io', 'roposo.com',
            // Social/Community (distraction-heavy)
            'reddit.com', '4chan.org', '9gag.com', 'memedroid.com', 'memecenter.com',
            'knowyourmeme.com', 'cheezburger.com', 'thechive.com', 'boredpanda.com',
            'failblog.org', 'imgur.com', 'giphy.com', 'tenor.com', 'ifunny.co',
            // Streaming/Video
            'netflix.com', 'primevideo.com', 'amazonprimevideo.com', 'hotstar.com',
            'disneyplus.com', 'disneyplus.in', 'hulu.com', 'max.com', 'hbomax.com',
            'peacocktv.com', 'paramountplus.com', 'sonyliv.com', 'zee5.com',
            'jiocinema.com', 'voot.com', 'altbalaji.com', 'mxplayer.in', 'erosnow.com',
            // Live Streaming
            'twitch.tv', 'vimeo.com', 'dailymotion.com', 'bilibili.com', 'rumble.com',
            'kick.com', 'odysee.com', 'metacafe.com', 'veoh.com',
            // Audio/Music
            'spotify.com', 'soundcloud.com', 'deezer.com', 'tidal.com', 'pandora.com',
            'gaana.com', 'jiosaavn.com', 'wynk.in', 'hungama.com',
            // Gaming
            'steampowered.com', 'epicgames.com', 'roblox.com', 'minecraft.net',
            'playstation.com', 'xbox.com', 'nintendo.com', 'ea.com', 'riotgames.com',
            'leagueoflegends.com', 'battle.net', 'itch.io', 'gog.com', 'miniclip.com',
            'kongregate.com', 'poki.com', 'crazygames.com',
            // Sports
            'espn.com', 'espncricinfo.com', 'cricbuzz.com', 'sportskeeda.com',
            'goal.com', 'skysports.com', 'bleacherreport.com', 'nba.com', 'nfl.com',
            // Shopping
            'amazon.in', 'amazon.com', 'flipkart.com', 'myntra.com', 'ajio.com',
            'meesho.com', 'nykaa.com', 'snapdeal.com', 'tatacliq.com', 'shopsy.in',
            // Entertainment/Media
            'imdb.com', 'rottentomatoes.com', 'bookmyshow.com', 'mydramalist.com',
            'letterboxd.com',
            // News (Indian)
            'indiatimes.com', 'timesofindia.indiatimes.com', 'ndtv.com',
            'hindustantimes.com', 'news18.com', 'oneindia.com', 'aajtak.in',
            'abplive.com', 'thequint.com', 'theprint.in',
            // Comics/Reading
            'webtoons.com', 'webtoon.com', 'mangadex.org', 'mangakakalot.com',
            'manganato.com', 'wattpad.com', 'archiveofourown.org',
            // Celebrity/Entertainment
            'tmz.com', 'eonline.com', 'people.com', 'cosmopolitan.com',
            'vogue.com', 'gq.com',
            // Creator sites (Indian YouTubers)
            'carryminati.com', 'bhuvanbam.com', 'ashishchanchlani.com',
            'round2hell.com', 'bbkivines.com', 'bbkivines.co',
            // Pre-existing Layer 1 entries retained to avoid losing existing coverage
            'discord.com', 'vine.co', 'funnyordie.com'
        ]);
        this.allowedDomains = new Set([
            'github.com', 'stackoverflow.com', 'wikipedia.org',
            'medium.com', 'substack.com', 'linkedin.com'
        ]);
        this.mixedContentDomains = new Set([
            'youtube.com', 'youtube-nocookie.com', 'whatsapp.com', 'telegram.org',
            'youtu.be'  // Pre-existing YouTube short-link host
        ]);

        // Educational sites (auto-allowed)
        this.educationalSites = new Set([
            'khanacademy.org', 'coursera.org', 'edx.org', 'udacity.com',
            'pluralsight.com', 'brilliant.org', 'w3schools.com',
            'stackoverflow.com', 'github.com', 'gitlab.com', 'codecademy.com',
            'freecodecamp.org', 'theodinproject.com', 'leetcode.com',
            'hackerrank.com', 'codewars.com', 'topcoder.com',
            'youtube.com', 'youtu.be'  // Added YouTube as educational
        ]);
        
        this.init();
    }

    init() {
        console.log('🚀 WorkSpace Monitor initializing (warm-ready architecture)');
        // Register listeners immediately so navigation events are never missed while
        // async restore/warmup work runs (fixes delayed Layer 2 activation).
        this.setupMessageListeners();
        this.setupTabListeners();
        this.setupSessionCompletionAlarmListener();

        this.readinessPromise = (async () => {
            try {
                await this.educationalRestoreTargetsReady;
            } catch (error) {
                console.log('[Layer2] Restore target restore failed, continuing without it:', error && error.message);
            }
            try {
                await this.restoreLifecycleState();
            } catch (e) {
                // ignore
            }
            try {
                // Reconcile with any existing active backend session so the
                // extension never claims Ready while the backend is Active.
                await this.reconcileExistingSession();
            } catch (e) {
                // ignore
            }
            try {
                await this.ensureWarmReady();
            } catch (e) {
                // ignore
            }
            console.log('🚀 WorkSpace monitor initialized');
            return this.readiness;
        })();
    }

    getPublicState() {
        return {
            lifecycleState: this.lifecycleState,
            message: this.lifecycleMessage,
            detail: this.lifecycleDetail,
            readiness: this.readiness,
            session: {
                active: this.sessionActive,
                backendSessionId: this.backendSessionId,
                startTime: this.startTime,
                blockedCount: this.blockedCount,
                study: this.study || null
            }
        };
    }

    async broadcastState() {
        try {
            await chrome.runtime.sendMessage({ type: 'lifecycle_state_changed', state: this.getPublicState() });
        } catch (e) {
            // Popup may not be open; ignore
        }
    }

    async setLifecycleState(state, message = '', detail = '', extra = {}) {
        this.lifecycleState = state;
        this.lifecycleMessage = message || this.lifecycleMessage || '';
        this.lifecycleDetail = detail || '';
        if (extra.readiness !== undefined) this.readiness = extra.readiness;
        await this.persistLifecycleState();
        this.updateActionBadge();
        await this.broadcastState();
    }

    async persistActiveSessionRuntime() {
        try {
            if (!chrome.storage || !chrome.storage.session) return;
            if (this.sessionActive && this.backendSessionId && this.lifecycleState === 'ACTIVE') {
                await chrome.storage.session.set({
                    [ACTIVE_SESSION_RUNTIME_KEY]: {
                        sessionActive: true,
                        backendSessionId: this.backendSessionId,
                        startTime: this.startTime,
                        blockedCount: this.blockedCount,
                        lifecycleState: 'ACTIVE',
                        lifecycleMessage: this.lifecycleMessage || 'Session active.',
                        lifecycleDetail: this.lifecycleDetail || '',
                        study: this.study || null,
                        completionScheduledAt: this.sessionCompleteScheduledAt,
                        persistedAt: Date.now()
                    }
                });
            } else {
                await chrome.storage.session.remove([ACTIVE_SESSION_RUNTIME_KEY]);
            }
        } catch (e) {
            console.log('[Lifecycle] Failed to persist active session runtime:', e && e.message);
        }
    }

    async clearActiveSessionRuntime() {
        try {
            if (!chrome.storage || !chrome.storage.session) return;
            await chrome.storage.session.remove([ACTIVE_SESSION_RUNTIME_KEY]);
        } catch (e) {
            console.log('[Lifecycle] Failed to clear active session runtime:', e && e.message);
        }
    }

    async persistLifecycleState() {
        try {
            const payload = {
                lifecycleState: this.lifecycleState,
                lifecycleMessage: this.lifecycleMessage,
                lifecycleDetail: this.lifecycleDetail,
                sessionActive: this.sessionActive,
                backendSessionId: this.backendSessionId,
                startTime: this.startTime,
                blockedCount: this.blockedCount,
                readiness: this.readiness
            };
            await chrome.storage.local.set({ [LIFECYCLE_STATE_KEY]: payload });
            await this.persistActiveSessionRuntime();
        } catch (e) {
            console.log('[Lifecycle] Failed to persist lifecycle state:', e && e.message);
        }
    }

    async restoreLifecycleState() {
        try {
            const stored = await chrome.storage.local.get([LIFECYCLE_STATE_KEY, READINESS_CACHE_KEY]);
            let runtime = null;
            try {
                if (chrome.storage && chrome.storage.session) {
                    const sessionStored = await chrome.storage.session.get([ACTIVE_SESSION_RUNTIME_KEY]);
                    runtime = sessionStored ? sessionStored[ACTIVE_SESSION_RUNTIME_KEY] : null;
                }
            } catch (e) {
                runtime = null;
            }

            const s = stored[LIFECYCLE_STATE_KEY];
            if (s && typeof s === 'object') {
                this.lifecycleMessage = s.lifecycleMessage || this.lifecycleMessage;
                this.lifecycleDetail = s.lifecycleDetail || '';
                this.readiness = s.readiness || this.readiness;
            }
            if (!this.readiness && stored[READINESS_CACHE_KEY]) {
                this.readiness = stored[READINESS_CACHE_KEY];
            }

            // Restore active session only from chrome.storage.session (survives MV3 service-worker
            // restart/suspension but is cleared on extension reload), so we never auto-activate a
            // new session on reload while still recovering correctly after worker restarts.
            if (runtime && runtime.sessionActive && runtime.backendSessionId) {
                this.sessionActive = true;
                this.backendSessionId = runtime.backendSessionId;
                this.startTime = runtime.startTime || null;
                this.blockedCount = typeof runtime.blockedCount === 'number' ? runtime.blockedCount : 0;
                this.study = runtime.study || null;
                // Restore a pending session completion due time so a
                // service-worker restart can catch up on a missed alarm.
                this.sessionCompleteScheduledAt = runtime.completionScheduledAt || null;
                // Verify the runtime against the backend: RECOVERING until
                // reconciliation confirms the session, then ACTIVE with
                // enforcement re-activated.
                this.lifecycleState = 'RECOVERING';
                this.lifecycleMessage = runtime.lifecycleMessage || 'Recovering session…';
                this.lifecycleDetail = runtime.lifecycleDetail || '';
                try {
                    await this.reconcileExistingSession();
                } catch (e) {
                    // Reconciliation handles failures internally; never
                    // abort worker startup here.
                }
                if (this.sessionActive && this.sessionCompleteScheduledAt && !this.sessionCompleteRequested) {
                    const dueAt = this.sessionCompleteScheduledAt;
                    if (Date.now() >= dueAt) {
                        // The completion was due while the worker was down —
                        // catch up immediately.
                        this.maybeTriggerScheduledSessionCompletion();
                    } else {
                        // Alarms survive service-worker restarts, but re-arm
                        // defensively in case it was lost.
                        try {
                            chrome.alarms.create(SESSION_COMPLETION_ALARM_NAME, { when: dueAt });
                        } catch (e) { /* alarms unavailable in this context */ }
                    }
                }
            } else {
                // Never auto-create or auto-reactivate a real session on extension load/reload.
                this.sessionActive = false;
                this.backendSessionId = null;
                this.startTime = null;
                this.blockedCount = 0;
                this.study = null;
                this.lifecycleState = this.readiness && this.readiness.ok ? 'READY' : 'PREPARING';
            }
            await this.persistLifecycleState();
        } catch (e) {
            console.log('[Lifecycle] Failed to restore lifecycle state:', e && e.message);
            this.sessionActive = false;
            this.backendSessionId = null;
            this.startTime = null;
            this.blockedCount = 0;
            this.lifecycleState = 'PREPARING';
        }
    }

    isReadinessCacheValid(cache) {
        if (!cache || !cache.ok || !cache.checkedAt) return false;
        return (Date.now() - cache.checkedAt) < READINESS_CACHE_TTL_MS;
    }

    async loadReadinessCache() {
        try {
            const stored = await chrome.storage.local.get([READINESS_CACHE_KEY]);
            return stored[READINESS_CACHE_KEY] || null;
        } catch (e) {
            return null;
        }
    }

    async saveReadinessCache(cache) {
        try {
            await chrome.storage.local.set({ [READINESS_CACHE_KEY]: cache });
        } catch (e) {
            console.log('[Lifecycle] Failed to save readiness cache:', e && e.message);
        }
    }

    async checkBackendConnectivity() {
        try {
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const timeoutId = controller ? setTimeout(() => controller.abort(), 4000) : null;
            const res = await fetch(`${BACKEND_BASE_URL}/health`, { signal: controller ? controller.signal : undefined });
            if (timeoutId) clearTimeout(timeoutId);
            if (!res.ok) return { ok: false, error: `Health check failed (HTTP ${res.status})` };
            return { ok: true };
        } catch (e) {
            return { ok: false, error: e && e.message ? e.message : String(e) };
        }
    }

    async runWarmupChecks(force = false) {
        if (this.sessionActive) {
            return this.readiness || { ok: true, checkedAt: Date.now(), reused: true };
        }

        const cached = await this.loadReadinessCache();
        if (!force && this.isReadinessCacheValid(cached)) {
            this.readiness = { ...cached, reused: true };
            await this.setLifecycleState('READY', 'All systems ready.', 'Using cached warm-readiness checks.', { readiness: this.readiness });
            return this.readiness;
        }

        await this.setLifecycleState('PREPARING', 'Preparing background systems...', 'Checking dependencies and warming Layer 2 safely.');

        const details = {
            checkedAt: Date.now(),
            backend: { ok: false },
            layer1: { ok: true },
            layer2: { ok: false, results: {} },
            sessionApi: { ok: false }
        };

        try {
            const sampleBlocked = this.classifyDomain('https://www.instagram.com/');
            const sampleAllowed = this.classifyDomain('https://github.com/');
            const sampleYoutube = this.classifyDomain('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
            details.layer1.ok = !!(sampleBlocked && sampleBlocked.category === 'BLOCKED_DOMAIN'
                && sampleAllowed && sampleAllowed.category === 'ALLOWED_DOMAIN'
                && sampleYoutube && sampleYoutube.category === 'MIXED_CONTENT_DOMAIN');
            if (!details.layer1.ok) details.layer1.error = 'Layer 1 domain classification sanity check failed';
        } catch (e) {
            details.layer1.ok = false;
            details.layer1.error = e && e.message ? e.message : String(e);
        }

        details.backend = await this.checkBackendConnectivity();
        details.sessionApi.ok = !!details.backend.ok;

        if (details.backend.ok) {
            for (const videoId of WARMUP_TEST_VIDEO_IDS) {
                try {
                    const extracted = typeof extractYouTubeVideoId === 'function'
                        ? extractYouTubeVideoId(`https://www.youtube.com/watch?v=${videoId}`)
                        : null;
                    if (extracted !== videoId) {
                        throw new Error('Video ID extraction failed');
                    }
                    const result = await this.classifyYouTubeWithBackend(videoId);
                    const valid = result && ['EDUCATION_WORK', 'DISTRACTION', 'ERROR'].includes(result.classification);
                    details.layer2.results[videoId] = { ok: !!valid, classification: result && result.classification, error: result && result.error };
                    if (!valid) {
                        details.layer2.ok = false;
                        details.layer2.error = `Invalid classification response for ${videoId}`;
                    }
                } catch (e) {
                    details.layer2.results[videoId] = { ok: false, error: e && e.message ? e.message : String(e) };
                    details.layer2.ok = false;
                    details.layer2.error = details.layer2.results[videoId].error;
                }
            }
            if (!details.layer2.error) details.layer2.ok = true;
        } else {
            details.layer2.ok = false;
            details.layer2.error = 'Backend unavailable; Layer 2 readiness cannot be verified';
        }

        const ok = !!(details.layer1.ok && details.backend.ok && details.layer2.ok && details.sessionApi.ok);
        const readiness = { ok, ...details };
        this.readiness = readiness;
        await this.saveReadinessCache(readiness);

        if (ok) {
            await this.setLifecycleState('READY', 'All systems ready.', 'Background warm-up complete. Click Start Session to activate.', { readiness });
        } else {
            const problems = [];
            if (!details.backend.ok) problems.push(`Backend: ${details.backend.error || 'unavailable'}`);
            if (!details.layer1.ok) problems.push(`Layer 1: ${details.layer1.error || 'not ready'}`);
            if (!details.layer2.ok) problems.push(`Layer 2: ${details.layer2.error || 'not ready'}`);
            const detail = problems.join(' | ') || 'One or more critical dependencies are unavailable.';
            await this.setLifecycleState('DEGRADED', 'System not ready.', detail, { readiness });
        }

        return readiness;
    }

    async ensureWarmReady(options = {}) {
        const force = !!options.force;
        if (this.sessionActive) return this.readiness;
        if (this.lifecycleState === 'READY' && this.isReadinessCacheValid(this.readiness) && !force) return this.readiness;
        return this.runWarmupChecks(force);
    }

    enqueueLifecycleOperation(op) {
        const run = this.lifecycleOperation.then(op, op);
        this.lifecycleOperation = run.catch(() => {});
        return run;
    }

    // ---- Layer 2: educational YouTube restore target ----

    /**
     * Validate a restore-target URL: must be a real YouTube video URL and must not
     * be a non-video YouTube page (homepage, search results, channel, feed).
     * Returns { videoId, url } or null.
     */
    parseEducationalTargetUrl(url) {
        if (!url || typeof url !== 'string') return null;
        try {
            const parsed = new URL(url);
            const protocol = parsed.protocol.toLowerCase();
            // Only real web URLs — never internal pages such as chrome://newtab/
            if (protocol !== 'https:' && protocol !== 'http:') return null;
            const videoId = typeof extractYouTubeVideoId === 'function'
                ? extractYouTubeVideoId(url)
                : null;
            if (!videoId) return null;
            // Canonical form so the stored value is always a watch URL
            return { videoId, url: `https://www.youtube.com/watch?v=${videoId}` };
        } catch (error) {
            return null;
        }
    }

    /**
     * Load the persisted per-tab educational restore targets from chrome.storage.session.
     * Each entry is validated independently; malformed/invalid entries are discarded
     * (and removed from storage) rather than trusted.
     */
    async restoreEducationalTargets() {
        try {
            if (!chrome.storage || !chrome.storage.session) {
                console.log('[Layer2] chrome.storage.session unavailable — restore targets not persisted');
                return;
            }
            const stored = await chrome.storage.session.get([EDUCATIONAL_TARGETS_KEY]);
            const raw = stored ? stored[EDUCATIONAL_TARGETS_KEY] : null;
            if (!raw || typeof raw !== 'object') return;

            const invalidKeys = [];
            for (const [key, value] of Object.entries(raw)) {
                const tabId = Number(key);
                const validTabId = /^\d+$/.test(key) && Number.isSafeInteger(tabId) && tabId >= 0;
                const validated = validTabId && value ? this.parseEducationalTargetUrl(value.url) : null;

                if (!validated) {
                    invalidKeys.push(key);
                    console.log(`[Layer2] Discarding invalid persisted restore target for tab ${key}:`, value && value.url);
                    this.reportLayer2Event({
                        event: 'STALE_RESULT',
                        url: value && typeof value.url === 'string' ? value.url : undefined,
                        tab_id: validTabId ? tabId : undefined,
                        reason: 'INVALID_PERSISTED_TARGET'
                    });
                    continue;
                }

                this.educationalRestoreTargets.set(tabId, {
                    videoId: validated.videoId,
                    url: validated.url,
                    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : Date.now()
                });
                console.log(`[Layer2] Restore target restored for tab ${tabId}: ${validated.url}`);
            }

            const restored = this.educationalRestoreTargets.size;
            if (restored > 0) {
                this.reportLayer2Event({
                    event: 'EDUCATION_STORED',
                    reason: `RESTORED_FROM_SESSION:${restored}`
                });
            }

            if (invalidKeys.length > 0) {
                try {
                    const cleaned = this.serializeEducationalTargets();
                    await chrome.storage.session.set({ [EDUCATIONAL_TARGETS_KEY]: cleaned });
                } catch (cleanError) {
                    console.log('[Layer2] Failed to clear invalid restore targets:', cleanError && cleanError.message);
                }
            }
        } catch (error) {
            console.log('[Layer2] Failed to restore educational targets:', error && error.message);
        }
    }

    /**
     * Snapshot the in-memory map into a storage-compatible object.
     */
    serializeEducationalTargets() {
        const out = {};
        for (const [tabId, target] of this.educationalRestoreTargets) {
            out[String(tabId)] = { videoId: target.videoId, url: target.url, updatedAt: target.updatedAt };
        }
        return out;
    }

    /**
     * Persist the current in-memory map.
     *
     * Writes are serialised through a promise chain and each write snapshots the map
     * at execution time, so concurrent updates from different tabs cannot let an
     * older snapshot overwrite a newer one.
     *
     * Returns a promise that resolves true only once the storage write actually
     * succeeded. Failure is non-fatal: the in-memory target stays authoritative for
     * this worker's lifetime and the map is re-synced on the next successful write.
     */
    persistEducationalTargets() {
        this.educationalTargetsWriteChain = this.educationalTargetsWriteChain
            .catch(() => {})
            .then(async () => {
                try {
                    if (!chrome.storage || !chrome.storage.session) {
                        this.educationalTargetsNeedsResync = true;
                        return false;
                    }
                    // Snapshot inside the chain: always the freshest state.
                    const snapshot = this.serializeEducationalTargets();
                    await chrome.storage.session.set({ [EDUCATIONAL_TARGETS_KEY]: snapshot });
                    this.educationalTargetsNeedsResync = false;
                    return true;
                } catch (error) {
                    this.educationalTargetsNeedsResync = true;
                    console.log('[Layer2] Failed to persist restore targets:', error && error.message);
                    this.reportLayer2Event({
                        event: 'CLASSIFICATION_ERROR',
                        reason: 'RESTORE_TARGET_PERSIST_FAILED',
                        error: error && error.message ? error.message : String(error)
                    });
                    return false;
                }
            });
        return this.educationalTargetsWriteChain;
    }

    /**
     * Record a successfully classified educational YouTube video as the restore
     * target for ONE tab. Callers must already have validated the result is fresh.
     */
    storeEducationalTarget(tabId, videoId, url) {
        const validated = this.parseEducationalTargetUrl(url);
        if (!validated) {
            console.log(`[Layer2] Refusing to store invalid educational target: ${url}`);
            return false;
        }
        this.educationalRestoreTargets.set(tabId, {
            videoId: validated.videoId,
            url: validated.url,
            updatedAt: Date.now()
        });
        this.persistEducationalTargets();
        return true;
    }

    /**
     * Forget one tab's restore target (tab closed, or its target was found invalid).
     */
    clearEducationalTarget(tabId, reason) {
        if (!this.educationalRestoreTargets.has(tabId)) return;
        this.educationalRestoreTargets.delete(tabId);
        console.log(`[Layer2] Cleared restore target for tab ${tabId}${reason ? ` (${reason})` : ''}`);
        this.persistEducationalTargets();
    }

    /**
     * Is this URL the canonical YouTube homepage?
     * Accepts https://www.youtube.com/, http://youtube.com/, https://m.youtube.com/#/ etc.
     * Rejects every other YouTube page (search, channel, playlist, watch, shorts, feed).
     */
    isYouTubeHomepageUrl(url) {
        if (!url || typeof url !== 'string') return false;
        try {
            const parsed = new URL(url);
            const hostname = parsed.hostname.toLowerCase();
            const isYouTubeHost = hostname === 'youtube.com'
                || hostname.endsWith('.youtube.com')
                || hostname === 'youtu.be'
                || hostname.endsWith('.youtu.be');
            if (!isYouTubeHost) return false;
            // Normalise path: "//" and "/" are the same page
            const pathname = parsed.pathname.replace(/^\/+|\/+$/g, '');
            if (pathname !== '') return false;
            // A video id anywhere means this is not a bare homepage
            if (typeof extractYouTubeVideoId === 'function' && extractYouTubeVideoId(url)) return false;
            // youtube.com/?search_query=... style entry points are search, not homepage
            if (parsed.searchParams.has('search_query')) return false;
            return true;
        } catch (error) {
            return false;
        }
    }

    /**
     * Update this tab's Layer 2 navigation context from the URL it just navigated to.
     * - YouTube homepage            → homepage context SET
     * - any other YouTube page      → homepage context CLEARED
     * - non-YouTube page            → homepage context CLEARED
     * Unknown yet (onCreated fires before the URL is set) → unchanged.
     */
    updateYouTubeHomepageContext(tabId, url) {
        if (!tabId || !url || typeof url !== 'string') return;
        if (url.startsWith('chrome://') || url.startsWith('chrome-extension://')
            || url.startsWith('edge://') || url.startsWith('about:') || url.startsWith('moz-extension://')) {
            return;
        }
        if (this.isYouTubeHomepageUrl(url)) {
            if (!this.youtubeHomepageContext.has(tabId)) {
                console.log(`[Layer2] Homepage context set for tab ${tabId}: ${url}`);
            }
            this.youtubeHomepageContext.set(tabId, { url, updatedAt: Date.now() });
        } else if (this.youtubeHomepageContext.delete(tabId)) {
            console.log(`[Layer2] Homepage context cleared for tab ${tabId} → ${url}`);
        }
    }

    // ---- end educational YouTube restore targets ----


    // ---- Layer 1: Deterministic Domain Detection (local, no AI, no backend) ----

    /**
     * Safe hostname matching.
     * Returns true only when hostname equals domain or is a direct subdomain.
     * Prevents false positives like "instagram.com.evil.com" or "notinstagram.com".
     */
    hostnameMatches(hostname, domain) {
        if (!hostname || !domain) return false;
        const h = hostname.toLowerCase();
        const d = domain.toLowerCase();
        return h === d || h.endsWith('.' + d);
    }

    /**
     * Deterministic domain classifier.
     * Returns { category, hostname }.
     * Categories: BLOCKED_DOMAIN | ALLOWED_DOMAIN | MIXED_CONTENT_DOMAIN | UNKNOWN_DOMAIN
     */
    classifyDomain(url) {
        // Safe guard for browser-internal URLs
        if (!url) {
            console.log('[WorkSpace][L1] classifyDomain: no URL provided');
            return { category: 'UNKNOWN_DOMAIN', hostname: null };
        }
        const lowerUrl = url.toLowerCase();
        if (lowerUrl.startsWith('chrome://') || lowerUrl.startsWith('chrome-extension://')
            || lowerUrl.startsWith('edge://') || lowerUrl.startsWith('about:') || lowerUrl.startsWith('moz-extension://')) {
            console.log(`[WorkSpace][L1] classifyDomain: internal URL, treating as unknown:`, url);
            return { category: 'UNKNOWN_DOMAIN', hostname: null };
        }

        try {
            const parsed = new URL(url);
            const hostname = parsed.hostname.toLowerCase();
            if (!hostname) {
                console.log('[WorkSpace][L1] classifyDomain: empty hostname for', url);
                return { category: 'UNKNOWN_DOMAIN', hostname: null };
            }

            for (const domain of this.blockedDomains) {
                if (this.hostnameMatches(hostname, domain)) {
                    console.log(`[WorkSpace][L1] ${hostname} → BLOCKED_DOMAIN`);
                    return { category: 'BLOCKED_DOMAIN', hostname };
                }
            }
            for (const domain of this.mixedContentDomains) {
                if (this.hostnameMatches(hostname, domain)) {
                    console.log(`[WorkSpace][L1] ${hostname} → MIXED_CONTENT_DOMAIN`);
                    return { category: 'MIXED_CONTENT_DOMAIN', hostname };
                }
            }
            for (const domain of this.allowedDomains) {
                if (this.hostnameMatches(hostname, domain)) {
                    console.log(`[WorkSpace][L1] ${hostname} → ALLOWED_DOMAIN`);
                    return { category: 'ALLOWED_DOMAIN', hostname };
                }
            }

            console.log(`[WorkSpace][L1] ${hostname} → UNKNOWN_DOMAIN`);
            return { category: 'UNKNOWN_DOMAIN', hostname };
        } catch (error) {
            console.log('[WorkSpace][L1] classifyDomain: URL parse error for', url, error.message);
            return { category: 'UNKNOWN_DOMAIN', hostname: null };
        }
    }

    /**
     * Layer 1 enforcement for confirmed BLOCKED_DOMAIN.
     * Immediate tab removal + focus notification. No warning, no grace period,
     * no blocked.html, no AI, no backend.
     */
    async enforceLayer1Block(tab, hostname) {
        if (!this.sessionActive || this.lifecycleState !== 'ACTIVE') return;
        if (!tab || !tab.id) return;
        if (this.processingTabs.has(tab.id)) {
            console.log(`[WorkSpace][L1] Tab ${tab.id} already being processed, skipping`);
            return;
        }
        this.processingTabs.add(tab.id);

        // Track blocked site
        if (!this.blockedSitesList.includes(hostname)) {
            this.blockedSitesList.push(hostname);
        }
        this.blockedCount++;
        this.lastBlockAt = Date.now();
        this.persistActiveSessionRuntime();

        console.log(`[WorkSpace][L1] ${hostname} → BLOCKED_DOMAIN enforcement for tab ${tab.id}`);

        // Update action badge immediately (in-browser visible feedback)
        this.updateActionBadge();

        // Show the focus notification FIRST (before tab removal) to guarantee it fires.
        // In MV3, the service worker can be torn down immediately after
        // chrome.tabs.remove() resolves, which would prevent a subsequent
        // notification (Promise or callback) from executing. Scheduling the
        // notification while the worker is still alive makes it reliable.
        // The tab still gets removed; the notification simply gets queued
        // to display as soon as the user sees the tab vanish.
        this.showFocusNotification(hostname);

        // Remove ONLY the offending tab immediately (not the whole window)
        try {
            console.log(`[WorkSpace][L1] Removing tab ${tab.id}: ${tab.url}`);
            await chrome.tabs.remove(tab.id);
            console.log(`[WorkSpace][L1] Tab ${tab.id} removed`);
        } catch (removeError) {
            // Tab may already be gone (e.g. duplicate onUpdated/onActivated); that's fine.
            console.log(`[WorkSpace][L1] Tab ${tab.id} removal result: ${removeError.message}`);
        } finally {
            this.processingTabs.delete(tab.id);
        }
    }

    /**
     * Focus notification shown after a Layer 1 block.
     * Uses chrome.notifications (OS-level) so it does not depend on the removed tab.
     */
    showFocusNotification(hostname) {
        try {
            console.log('[WorkSpace][L1] Notification attempt for:', hostname);
            // iconUrl is REQUIRED for type:'basic' in Chrome; omit → notification silently fails
            const iconUrl = chrome.runtime.getURL('icons/icon48.png');
            const notificationId = 'workspace-focus-' + Date.now();

            chrome.notifications.create(
                notificationId,
                {
                    type: 'basic',
                    iconUrl: iconUrl,
                    title: 'WorkSpace',
                    message: 'Stay focused. You can have that after your session.',
                    silent: false
                },
                (id) => {
                    if (chrome.runtime.lastError) {
                        console.log('[WorkSpace][L1] Notification failed:', chrome.runtime.lastError.message);
                    } else {
                        console.log('[WorkSpace][L1] Focus notification shown:', id);
                    }
                }
            );
        } catch (notificationError) {
            console.log('[WorkSpace][L1] Notification exception:', notificationError.message);
        }
    }

    /**
     * In-browser badge feedback reflecting lifecycle/session state.
     */
    updateActionBadge() {
        try {
            if (this.sessionActive && this.lifecycleState === 'ACTIVE') {
                chrome.action.setBadgeText({ text: String(this.blockedCount || 0) });
                chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
            } else if (this.lifecycleState === 'READY') {
                chrome.action.setBadgeText({ text: '' });
            } else if (this.lifecycleState === 'PREPARING' || this.lifecycleState === 'STARTING') {
                chrome.action.setBadgeText({ text: '…' });
                chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
            } else {
                chrome.action.setBadgeText({ text: '!' });
                chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
            }
        } catch (error) {
            console.log('[WorkSpace][L1] Badge update failed:', error.message);
        }
    }

    // ---- end Layer 1 ----

    // ---- Layer 2: YouTube Video Classifier (Youtube-Video-Filter integration) ----

    /**
     * WorkSpace Layer 2: Dedicated YouTube Video Classifier
     * 
     * Architecture:
     *   YouTube URL
     *       ↓
     *   extractYouTubeVideoId (youtube_utils.js)
     *       ↓
     *   [No Video ID] → NOTHING (allow homepage, search, subscriptions, channel)
     *   [Has Video ID] → POST /analyze/youtube { video_id }
     *       ↓
     *   Youtube-Video-Filter (ANN classifier)
     *       ↓
     *   Education → ALLOW
     *   Everything else → DISTRACTION (remove tab + OS focus notification)
     */
    async handleLayer2YouTube(tab) {
        if (!tab || !tab.id || !tab.url) return;
        const tabId = tab.id;
        const url = tab.url;
        const navigationId = `${tabId}:${Date.now()}:${url}`;
        console.log(`[Layer2][YOUTUBE_NAVIGATION_DETECTED] tab=${tabId} url=${url} nav=${navigationId}`);
        this.reportLayer2Event({ event: 'YOUTUBE_NAVIGATION_DETECTED', url, tab_id: tabId, reason: navigationId });

        // 1. Extract video ID (Section 5, 6, 7)
        const videoId = typeof extractYouTubeVideoId === 'function'
            ? extractYouTubeVideoId(url)
            : null;

        if (!videoId) {
            console.log(`[Layer2] YouTube page detected tab=${tabId} url=${url}`);
            console.log(`[Layer2][VIDEO_ID_EXTRACTED] tab=${tabId} video_id=null nav=${navigationId}`);
            console.log(`[Layer2] No Layer 2 classification tab=${tabId}`);
            // Track YouTube homepage/search/channel as previous user activity
            this.previousUserActivity.set(tabId, { url: url, type: 'youtube_homepage', timestamp: Date.now() });
            console.log(`[Layer2] PREVIOUS_USER_ACTIVITY (homepage) updated for tab ${tabId}: ${url}`);
            // Refresh homepage context: only a real homepage sets it; search/channel/
            // playlist/feed pages clear it.
            this.updateYouTubeHomepageContext(tabId, url);
            return;
        }

        console.log(`[Layer2] YouTube video detected tab=${tabId} url=${url}`);
        console.log(`[Layer2][VIDEO_ID_EXTRACTED] tab=${tabId} video_id=${videoId} nav=${navigationId}`);
        this.reportLayer2Event({ event: 'VIDEO_ID_EXTRACTED', video_id: videoId, url, tab_id: tabId, reason: navigationId });

        // Prevent duplicate concurrent classification for same tab & video ID
        const existingState = this.layer2State.get(tabId);
        if (existingState && existingState.videoId === videoId && existingState.analyzing) {
            console.log(`[Layer2] Video ${videoId} already being classified for tab ${tabId}, skipping duplicate nav=${navigationId}`);
            return;
        }

        // Record analysis state for race condition handling (Section 22)
        this.layer2State.set(tabId, { videoId, url, analyzing: true, timestamp: Date.now(), navigationId });

        console.log(`[Layer2][CLASSIFICATION_STARTED] tab=${tabId} video_id=${videoId} nav=${navigationId}`);
        this.reportLayer2Event({ event: 'CLASSIFICATION_STARTED', video_id: videoId, url, tab_id: tabId, reason: navigationId });
        try {
            // A YouTube video page is never the homepage — clicking a video from the
            // homepage keeps the homepage context set (so the user is sent back there).
            // Carry the navigation context the user actually arrived with into this
            // classification, so a later result is judged against the latest navigation
            // even if more navigation happens while the backend is thinking.
            const arrivedWithHomepageContext = this.youtubeHomepageContext.has(tabId);

            this.updateYouTubeHomepageContext(tabId, url);

            // Check cache first (Section 23)
            let result;
            if (this.youtubeClassificationCache.has(videoId)) {
                result = this.youtubeClassificationCache.get(videoId);
                console.log(`[Layer2] Cache hit for video ${videoId}: ${result.classification} tab=${tabId} nav=${navigationId}`);
            } else {
                console.log(`[Layer2] Sending video ID to classifier tab=${tabId} video_id=${videoId} nav=${navigationId}`);
                result = await this.classifyYouTubeWithBackend(videoId);
                if (result && result.classification !== 'ERROR') {
                    this.youtubeClassificationCache.set(videoId, result);
                }
            }
            console.log(`[Layer2][CLASSIFICATION_RESPONSE_RECEIVED] tab=${tabId} video_id=${videoId} classification=${result && result.classification} nav=${navigationId}`);
            this.reportLayer2Event({ event: 'CLASSIFICATION_RESPONSE_RECEIVED', video_id: videoId, url, tab_id: tabId, reason: `${navigationId}:${result && result.classification}` });

            // CRITICAL SPA NAVIGATION / RACE CONDITION CHECK:
            // Ensure the tab still exists and is still on the same video ID.
            let activeTab;
            try {
                activeTab = await chrome.tabs.get(tabId);
            } catch (err) {
                console.log(`[Layer2][CLASSIFICATION_STALE_RESPONSE_IGNORED] tab=${tabId} video_id=${videoId} reason=TAB_UNAVAILABLE nav=${navigationId}`);
                this.reportLayer2Event({
                    event: 'CLASSIFICATION_STALE_RESPONSE_IGNORED',
                    video_id: videoId,
                    url,
                    tab_id: tabId,
                    reason: `TAB_UNAVAILABLE: ${err.message}`
                });
                this.reportLayer2Event({ event: 'STALE_RESULT', video_id: videoId, url, tab_id: tabId, reason: `TAB_UNAVAILABLE: ${err.message}` });
                return;
            }

            if (!activeTab || !activeTab.url) {
                console.log(`[Layer2][CLASSIFICATION_STALE_RESPONSE_IGNORED] tab=${tabId} video_id=${videoId} reason=TAB_URL_UNAVAILABLE nav=${navigationId}`);
                this.reportLayer2Event({ event: 'CLASSIFICATION_STALE_RESPONSE_IGNORED', video_id: videoId, url, tab_id: tabId, reason: 'TAB_URL_UNAVAILABLE' });
                this.reportLayer2Event({ event: 'STALE_RESULT', video_id: videoId, url, tab_id: tabId, reason: 'TAB_URL_UNAVAILABLE' });
                return;
            }

            const currentVideoId = typeof extractYouTubeVideoId === 'function'
                ? extractYouTubeVideoId(activeTab.url)
                : null;

            if (currentVideoId !== videoId) {
                console.log(`[Layer2][CLASSIFICATION_STALE_RESPONSE_IGNORED] tab=${tabId} video_id=${videoId} current=${currentVideoId} nav=${navigationId}`);
                this.reportLayer2Event({
                    event: 'CLASSIFICATION_STALE_RESPONSE_IGNORED',
                    video_id: videoId,
                    url,
                    tab_id: tabId,
                    reason: `NAVIGATED_TO:${activeTab.url}`
                });
                this.reportLayer2Event({ event: 'STALE_RESULT', video_id: videoId, url, tab_id: tabId, reason: `NAVIGATED_TO:${activeTab.url}` });
                return;
            }

            // Prevent stale/late enforcement after stop or deactivation
            if (!this.sessionActive || this.lifecycleState !== 'ACTIVE') {
                console.log('[Layer2] Session inactive/stopped, discarding classification result');
                return;
            }

            // Category Mapping & Enforcement (Section 12, 13, 14, 20)
            if (result.classification === 'EDUCATION_WORK') {
                console.log(`[Layer2] Classification result: EDUCATION_WORK tab=${tabId} video_id=${videoId} nav=${navigationId}`);
                console.log(`[Layer2] Enforcement action: ALLOW tab=${tabId}`);
                // Record this educational video as the restore target for THIS tab only.
                // Reached only after the freshness checks above (tab exists + same video).
                if (this.storeEducationalTarget(tabId, videoId, activeTab.url)) {
                    const storedTarget = this.educationalRestoreTargets.get(tabId);
                    console.log(`[Layer2][EDUCATIONAL_TARGET_UPDATED] tab=${tabId} video_id=${storedTarget.videoId} target=${storedTarget.url} nav=${navigationId}`);
                    this.reportLayer2Event({ event: 'EDUCATION_STORED', video_id: videoId, url: storedTarget.url, tab_id: tabId });
                    this.reportLayer2Event({ event: 'EDUCATIONAL_TARGET_UPDATED', video_id: storedTarget.videoId, url: storedTarget.url, tab_id: tabId });
                }
            } else if (result.classification === 'DISTRACTION') {
                if (!this.sessionActive || this.lifecycleState !== 'ACTIVE') {
                    console.log(`[Layer2][ENFORCEMENT_SKIPPED] tab=${tabId} reason=SESSION_INACTIVE nav=${navigationId}`);
                    return;
                }
                console.log(`[Layer2][DISTRACTION_DETECTED] tab=${tabId} video_id=${videoId} url=${activeTab.url} nav=${navigationId}`);
                const currentTarget = this.educationalRestoreTargets.get(tabId);
                console.log(`[Layer2] Educational restore target for tab ${tabId}: ${currentTarget ? currentTarget.url : 'none'}`);
                this.reportLayer2Event({ event: 'DISTRACTION_DETECTED', video_id: videoId, url: activeTab.url, tab_id: tabId });
                await this.enforceLayer2Block(activeTab, arrivedWithHomepageContext, { navigationId, sourceVideoId: videoId, sourceUrl: activeTab.url });
            } else {
                // Fail-open policy on technical/API error (Section 19)
                console.log(`[Layer2] Classification error: backend returned ${result.classification} (${result.error || 'unknown error'})`);
                console.log('[Layer2] Decision: ALLOW (fail-open error policy)');
                this.reportLayer2Event({
                    event: 'CLASSIFICATION_ERROR',
                    video_id: videoId,
                    url: activeTab.url,
                    tab_id: tabId,
                    error: result.error || `Backend returned ${result.classification}`
                });
            }
        } catch (error) {
            console.log(`[Layer2] Classification error: ${error.message}`);
            this.reportLayer2Event({
                event: 'CLASSIFICATION_ERROR',
                video_id: videoId,
                url,
                tab_id: tabId,
                error: error.message
            });
        } finally {
            const finalState = this.layer2State.get(tabId);
            if (finalState && finalState.videoId === videoId) {
                this.layer2State.set(tabId, { videoId, url, analyzing: false });
            }
        }
    }

    /**
     * Send video ID to WorkSpace AI Backend Layer 2 endpoint.
     */
    async classifyYouTubeWithBackend(videoId) {
        try {
            const response = await this.fetchBackend('http://localhost:8000/analyze/youtube', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ video_id: videoId })
            });

            if (!response.ok) {
                throw new Error(`Backend HTTP error: ${response.status}`);
            }

            const data = await response.json();
            return {
                classification: data.classification || 'ERROR',
                videoId: data.video_id || videoId,
                raw_result: data.raw_result || null,
                error: data.error || null
            };
        } catch (err) {
            console.log('[Layer2] Backend classification call failed:', err.message);
            return {
                classification: 'ERROR',
                videoId: videoId,
                raw_result: null,
                error: err.message
            };
        }
    }

    /**
     * Layer 2 enforcement for DISTRACTION YouTube video.
     * Redirects the current tab to the last successfully classified educational
     * YouTube video. That video is the ONLY restore source for Layer 2.
     * Shows a WorkSpace distraction notification.
     * Does NOT remove the tab.
     */
    async enforceLayer2Block(tab, arrivedWithHomepageContext, context = {}) {
        if (!this.sessionActive || this.lifecycleState !== 'ACTIVE') return;
        if (!tab || !tab.id) return;
        if (this.processingTabs.has(tab.id)) {
            console.log(`[Layer2][ENFORCEMENT_SKIPPED] tab=${tab.id} reason=REDIRECT_IN_PROGRESS`);
            return;
        }
        this.processingTabs.add(tab.id);

        const navigationId = context.navigationId || `${tab.id}:${Date.now()}`;
        try {
            // Never read restore targets before the persisted ones have been loaded.
            await this.educationalRestoreTargetsReady;

            if (!this.blockedSitesList.includes('youtube.com')) {
                this.blockedSitesList.push('youtube.com');
            }
            this.blockedCount++;
            this.lastBlockAt = Date.now();
            this.persistActiveSessionRuntime();

            this.updateActionBadge();

            const distractionUrl = (tab && tab.url) || context.sourceUrl;
            const distractionVideoId = context.sourceVideoId || (typeof extractYouTubeVideoId === 'function'
                ? extractYouTubeVideoId(distractionUrl)
                : undefined);

            // The only restore source for Layer 2: this tab's own educational target.
            const restoreTarget = this.educationalRestoreTargets.get(tab.id);
            const validated = restoreTarget ? this.parseEducationalTargetUrl(restoreTarget.url) : null;

            // Destination priority:
            //   1. Recognised YouTube homepage context — the context the user arrived
            //      with for this navigation, falling back to the tab's current context
            //   2. This tab's valid educational target
            //   3. YouTube homepage (no valid target / invalid / target == distraction)
            const homepageContext = arrivedWithHomepageContext || this.youtubeHomepageContext.has(tab.id);

            let redirectTarget;
            let fallbackReason = null;
            if (homepageContext) {
                redirectTarget = LAYER2_FALLBACK_URL;
                console.log(`[Layer2] Homepage context active for tab ${tab.id} → restoring to ${redirectTarget} (educational target ignored) nav=${navigationId}`);
            } else if (!restoreTarget) {
                fallbackReason = 'NO_EDUCATIONAL_YOUTUBE_TARGET';
            } else if (!validated) {
                fallbackReason = 'INVALID_EDUCATIONAL_TARGET';
                this.clearEducationalTarget(tab.id, 'INVALID_EDUCATIONAL_TARGET');
            } else if (validated.videoId === distractionVideoId) {
                fallbackReason = 'TARGET_IS_CURRENT_VIDEO';
            } else {
                redirectTarget = validated.url;
            }

            if (fallbackReason) {
                redirectTarget = LAYER2_FALLBACK_URL;
                console.log(`[Layer2] No usable educational restore target for tab ${tab.id} (${fallbackReason}) → falling back to ${redirectTarget} nav=${navigationId}`);
                this.reportLayer2Event({
                    event: 'ENFORCEMENT_SKIPPED',
                    video_id: distractionVideoId,
                    url: distractionUrl,
                    tab_id: tab.id,
                    reason: fallbackReason,
                    target_url: redirectTarget
                });
            }

            // Canonical educational watch URL, or the YouTube homepage fallback.
            console.log(`[Layer2][RESTORE_TARGET_SELECTED] tab=${tab.id} video_id=${distractionVideoId} selected=${redirectTarget} reason=${fallbackReason || (homepageContext ? 'HOMEPAGE_CONTEXT' : 'EDUCATIONAL_TARGET')} nav=${navigationId}`);
            this.reportLayer2Event({
                event: 'RESTORE_TARGET_SELECTED',
                video_id: distractionVideoId,
                url: distractionUrl,
                tab_id: tab.id,
                target_url: redirectTarget,
                reason: fallbackReason || (homepageContext ? 'HOMEPAGE_CONTEXT' : 'EDUCATIONAL_TARGET')
            });

            console.log(`[Layer2][ENFORCEMENT_STARTED] tab=${tab.id} video_id=${distractionVideoId} from=${distractionUrl} to=${redirectTarget} nav=${navigationId}`);
            this.reportLayer2Event({ event: 'ENFORCEMENT_STARTED', action: 'REDIRECT', video_id: distractionVideoId, from_url: distractionUrl, target_url: redirectTarget, tab_id: tab.id });

            // Show Layer 2 distraction notification (custom message)
            this.showLayer2DistractionNotification();

            this.reportLayer2Event({
                event: 'ENFORCEMENT',
                action: 'REDIRECT',
                video_id: distractionVideoId,
                from_url: distractionUrl,
                target_url: redirectTarget,
                tab_id: tab.id
            });

            try {
                console.log(`[Layer2] Redirecting tab ${tab.id} from ${distractionUrl} to ${redirectTarget} nav=${navigationId}`);
                await chrome.tabs.update(tab.id, { url: redirectTarget });
                let resultingTab = null;
                try {
                    resultingTab = await chrome.tabs.get(tab.id);
                } catch (verifyErr) {
                    resultingTab = null;
                }
                const resultingUrl = resultingTab && resultingTab.url ? resultingTab.url : null;
                const resultingVideoId = resultingUrl && typeof extractYouTubeVideoId === 'function'
                    ? extractYouTubeVideoId(resultingUrl)
                    : null;
                const targetVideoId = typeof extractYouTubeVideoId === 'function'
                    ? extractYouTubeVideoId(redirectTarget)
                    : null;
                const verified = resultingUrl && (
                    resultingUrl === redirectTarget ||
                    resultingUrl.startsWith(redirectTarget) ||
                    (targetVideoId && resultingVideoId && targetVideoId === resultingVideoId) ||
                    (redirectTarget === LAYER2_FALLBACK_URL && this.isYouTubeHomepageUrl(resultingUrl))
                );
                if (!verified) {
                    const reason = `REDIRECT_VERIFY_FAILED:${resultingUrl || 'unknown'}`;
                    console.log(`[Layer2][ENFORCEMENT_FAILED] tab=${tab.id} expected=${redirectTarget} actual=${resultingUrl} nav=${navigationId}`);
                    this.reportLayer2Event({ event: 'ENFORCEMENT_FAILED', action: 'REDIRECT', video_id: distractionVideoId, from_url: distractionUrl, target_url: redirectTarget, tab_id: tab.id, reason, error: reason });
                    return;
                }
                console.log(`[Layer2][ENFORCEMENT_SUCCESS] tab=${tab.id} video_id=${distractionVideoId} actual=${resultingUrl} nav=${navigationId}`);
                // Report success ONLY after actual redirect destination is verified
                this.reportLayer2Event({
                    event: 'ENFORCEMENT_SUCCESS',
                    action: 'REDIRECT',
                    video_id: distractionVideoId,
                    from_url: distractionUrl,
                    target_url: redirectTarget,
                    tab_id: tab.id
                });
            } catch (redirectError) {
                console.log(`[Layer2] Redirect failed: ${redirectError.message}`);
                this.reportLayer2Event({
                    event: 'ENFORCEMENT_FAILED',
                    action: 'REDIRECT',
                    video_id: distractionVideoId,
                    from_url: distractionUrl,
                    target_url: redirectTarget,
                    tab_id: tab.id,
                    reason: redirectError.message
                });
                // If redirect fails, fall back to removing the tab as last resort
                try {
                    await chrome.tabs.remove(tab.id);
                    console.log('[Layer2] Tab removed as fallback');
                } catch (removeError) {
                    console.log(`[Layer2] Tab removal also failed: ${removeError.message}`);
                }
            }
        } finally {
            this.processingTabs.delete(tab.id);
        }
    }

    /**
     * Layer 2 YouTube distraction notification.
     * Custom message focused on WorkSpace purpose.
     */
    showLayer2DistractionNotification() {
        try {
            console.log('[Layer2] Showing distraction notification');
            const iconUrl = chrome.runtime.getURL('icons/icon48.png');
            const notificationId = 'workspace-l2-distraction-' + Date.now();

            chrome.notifications.create(
                notificationId,
                {
                    type: 'basic',
                    iconUrl: iconUrl,
                    title: 'Don\'t get distracted',
                    message: 'Study from YouTube, not get distracted by it.',
                    silent: false
                },
                (id) => {
                    if (chrome.runtime.lastError) {
                        console.log('[Layer2] Notification failed:', chrome.runtime.lastError.message);
                    } else {
                        console.log('[Layer2] Distraction notification shown:', id);
                    }
                }
            );
        } catch (notificationError) {
            console.log('[Layer2] Notification exception:', notificationError.message);
        }
    }

    // ---- end Layer 2 ----

    async refreshAuthFromWebTabs() {
        try {
            const tabs = await chrome.tabs.query({ url: ['http://localhost:3000/*', 'http://127.0.0.1:3000/*'] });
            for (const tab of (tabs || [])) {
                if (!tab || !tab.id) continue;
                try {
                    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'ws_get_web_auth_snapshot' });
                    if (resp && resp.ok && resp.snapshot && resp.snapshot.available) {
                        const snap = resp.snapshot;
                        await this.updateExtensionAuthState({
                            status: snap.authenticated ? 'authenticated' : 'unauthenticated',
                            onboardingComplete: !!snap.onboardingComplete,
                            user: snap.user || null,
                            sessionId: snap.sessionId || null,
                            token: snap.token || null,
                            source: 'web-bridge-pull',
                        }, true);
                        return this.getPublicAuthState();
                    }
                } catch (e) {}
            }
        } catch (e) {}
        return this.getPublicAuthState();
    }

    async getExtensionAuthToken(forceRefresh = false) {
        try {
            if (!forceRefresh && this.extensionAuth && this.extensionAuth.token && (Date.now() - (this.extensionAuth.tokenUpdatedAt || 0)) < 30000) {
                return this.extensionAuth.token;
            }

            if (globalThis.WorkSpaceClerkAuth && typeof globalThis.WorkSpaceClerkAuth.getToken === 'function') {
                try {
                    if (typeof globalThis.WorkSpaceClerkAuth.init === 'function') {
                        await globalThis.WorkSpaceClerkAuth.init();
                    }
                    const token = await globalThis.WorkSpaceClerkAuth.getToken();
                    if (token) {
                        this.extensionAuth.token = token;
                        this.extensionAuth.tokenUpdatedAt = Date.now();
                        this.extensionAuth.status = 'authenticated';
                        return token;
                    }
                } catch (e) {
                    // fall through to bridge/cache
                }
            }

            const queryBridgeToken = async () => {
                const tabs = await chrome.tabs.query({ url: ['http://localhost:3000/*', 'http://127.0.0.1:3000/*'] });
                for (const tab of (tabs || [])) {
                    if (!tab || !tab.id) continue;
                    try {
                        const resp = await chrome.tabs.sendMessage(tab.id, { type: 'ws_get_web_auth_token' });
                        if (resp && resp.ok && resp.token) {
                            this.extensionAuth.token = resp.token;
                            this.extensionAuth.tokenUpdatedAt = Date.now();
                            if (resp.authenticated) this.extensionAuth.status = 'authenticated';
                            return resp.token;
                        }
                    } catch (e) {}
                }
                return null;
            };

            const token = await queryBridgeToken();
            if (token) return token;

            // The page world may not have posted a fresh snapshot yet — retry
            // once so a genuinely signed-in user gets their token on the second pass.
            if (!forceRefresh) {
                const retried = await queryBridgeToken();
                if (retried) return retried;
            }

            return this.extensionAuth && this.extensionAuth.token ? this.extensionAuth.token : null;
        } catch (e) {
            return null;
        }
    }

    async fetchBackend(input, init = {}, options = {}) {
        const attachAuth = options.attachAuth !== false;
        const headers = new Headers((init && init.headers) || undefined);
        if (attachAuth && !headers.has('Authorization')) {
            const token = await this.getExtensionAuthToken(false);
            if (token) headers.set('Authorization', `Bearer ${token}`);
        }
        return fetch(input, { ...init, headers });
    }

    /**
     * Fetch the authenticated user's timetable for the popup session
     * selector: GET /study-plans/timetable (today's plan, then the persistent
     * sentinel plan written by the web app).
     *
     * Returns a normalized payload:
     *   { success: true, hasTimetable, hasPlan, blocks, breaks, nextStudy }
     * or:
     *   { success: false, error: 'auth'|'backend'|'network'|'invalid', message }
     * Auth/backend/network/envelope-invalid failures are distinguished so the
     * popup shows the correct state instead of an empty timetable.
     */
    async openSessionSelector() {
        let response;
        try {
            response = await this.fetchBackend('http://localhost:8000/study-plans/timetable', { method: 'GET' });
            if (response && (response.status === 401 || response.status === 403) &&
                this.extensionAuth && this.extensionAuth.status === 'authenticated') {
                // The attached token may be missing or stale — force a token
                // refresh and retry once before reporting an auth error.
                await this.getExtensionAuthToken(true).catch(() => null);
                response = await this.fetchBackend('http://localhost:8000/study-plans/timetable', { method: 'GET' });
            }
        } catch (err) {
            return { success: false, error: 'network', message: err && err.message ? err.message : 'Could not reach the WorkSpace backend.' };
        }
        if (!response) {
            return { success: false, error: 'network', message: 'Could not reach the WorkSpace backend.' };
        }
        if (response.status === 401 || response.status === 403) {
            return { success: false, error: 'auth', message: 'Sign in to WorkSpace to view your schedule.' };
        }
        if (!response.ok) {
            return { success: false, error: 'backend', message: `Backend error (HTTP ${response.status}).` };
        }
        let data;
        try {
            data = await response.json();
        } catch (err) {
            return { success: false, error: 'invalid', message: 'Invalid JSON response from the WorkSpace backend.' };
        }
        const inner = (data && data.data) || {};
        if (!data || data.success === false || !Array.isArray(inner.study_blocks)) {
            return { success: false, error: 'invalid', message: 'Unexpected response from the WorkSpace backend.' };
        }
        const nextStudy = (inner.next_study_block && inner.next_study_block.id) ? inner.next_study_block : null;
        return {
            success: true,
            hasTimetable: inner.has_timetable === true,
            hasPlan: inner.has_plan === true,
            blocks: inner.study_blocks,
            breaks: Array.isArray(inner.breaks) ? inner.breaks : [],
            nextStudy
        };
    }

    async updateExtensionAuthState(auth, persist = true) {
        const normalized = auth && auth.status === 'authenticated'
            ? {
                status: 'authenticated',
                onboardingComplete: !!auth.onboardingComplete,
                user: auth.user || null,
                sessionId: auth.sessionId || null,
                token: auth.token || this.extensionAuth.token || null,
                tokenUpdatedAt: auth.token ? Date.now() : (this.extensionAuth.tokenUpdatedAt || 0),
                source: auth.source || 'web-bridge',
            }
            : {
                status: auth && auth.status === 'unknown' ? 'unknown' : 'unauthenticated',
                onboardingComplete: false,
                user: null,
                sessionId: null,
                token: null,
                tokenUpdatedAt: 0,
                source: auth && auth.source || null,
            };
        this.extensionAuth = { ...this.extensionAuth, ...normalized };

        if (persist) {
            try {
                await chrome.storage.local.set({
                    wsExtensionAuthState: {
                        status: this.extensionAuth.status === 'authenticated' ? 'authenticated' : 'unauthenticated',
                        onboardingComplete: !!this.extensionAuth.onboardingComplete,
                        user: this.extensionAuth.user || null,
                        sessionId: this.extensionAuth.sessionId || null,
                        updatedAt: Date.now(),
                        source: this.extensionAuth.source || null,
                    }
                });
            } catch (e) {}
        }

        try {
            chrome.runtime.sendMessage({
                type: 'auth_state_update',
                auth: {
                    status: this.extensionAuth.status === 'authenticated' ? 'authenticated' : 'unauthenticated',
                    onboardingComplete: !!this.extensionAuth.onboardingComplete,
                    user: this.extensionAuth.user || null,
                    sessionId: this.extensionAuth.sessionId || null,
                    updatedAt: Date.now(),
                }
            }).catch(() => {});
        } catch (e) {}
    }

    getPublicAuthState() {
        return {
            status: this.extensionAuth && this.extensionAuth.status === 'authenticated' ? 'authenticated' : (this.extensionAuth && this.extensionAuth.status === 'unknown' ? 'loading' : 'unauthenticated'),
            onboardingComplete: !!(this.extensionAuth && this.extensionAuth.onboardingComplete),
            user: this.extensionAuth && this.extensionAuth.user ? this.extensionAuth.user : null,
            sessionId: this.extensionAuth && this.extensionAuth.sessionId ? this.extensionAuth.sessionId : null,
            updatedAt: Date.now(),
        };
    }

    // ---- Layer 2 diagnostic event reporting (terminal visibility only) ----

    /**
     * Report a Layer 2 diagnostic event to the backend terminal.
     *
     * Fire-and-forget by design:
     *   - Never awaited by enforcement paths (chrome.tabs.update() is never blocked)
     *   - Short timeout so a hung backend cannot accumulate requests
     *   - Never throws: all failures are swallowed after a local console note
     *   - Backend is NEVER the source of truth and NEVER decides anything
     *
     * @param {Object} event - e.g. { event: 'ENFORCEMENT_SUCCESS', video_id, from_url, target_url, tab_id }
     */
    reportLayer2Event(event) {
        try {
            if (!event || !event.event) return;
            const payload = {};
            // Only forward fields that actually exist in the runtime
            for (const key of ['event', 'video_id', 'url', 'from_url', 'target_url', 'tab_id', 'action', 'reason', 'error']) {
                if (event[key] !== undefined && event[key] !== null && event[key] !== '') {
                    payload[key] = event[key];
                }
            }
            payload.timestamp = event.timestamp || Date.now();


            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const timeoutId = controller ? setTimeout(() => controller.abort(), 1500) : null;

            this.fetchBackend('http://localhost:8000/debug/layer2/event', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                keepalive: true,
                signal: controller ? controller.signal : undefined
            }).then((response) => {
                if (!response.ok) {
                    console.log(`[Layer2] Event report rejected (${payload.event}): HTTP ${response.status}`);
                }
            }).catch((err) => {
                console.log(`[Layer2] Event report failed (${payload.event}, non-blocking): ${err && err.message ? err.message : err}`);
            }).finally(() => {
                if (timeoutId) clearTimeout(timeoutId);
            });
        } catch (err) {
            console.log(`[Layer2] Event report skipped (non-blocking): ${err && err.message ? err.message : err}`);
        }
    }

    setupMessageListeners() {
        chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
            console.log('📨 Message received:', message);
            const action = (message && (message.action || message.type)) || '';

            const respond = (promise) => {
                promise.then((result) => {
                    try { sendResponse(result); } catch (e) {}
                }).catch((error) => {
                    try {
                        sendResponse({
                            success: false,
                            error: error && error.message ? error.message : String(error),
                            state: this.getPublicState()
                        });
                    } catch (e) {}
                });
                return true; // keep message channel open for async response
            };

            switch (action) {
                case 'start_session':
                case 'session_started':
                    return respond(this.enqueueLifecycleOperation(() => this.startSession(message)));
                case 'stop_session':
                case 'session_stopped':
                    return respond(this.enqueueLifecycleOperation(() => this.stopSession()));
                case 'get_status':
                    return respond((async () => {
                        await this.readinessPromise;
                        // Reconcile on popup open: adopt a valid backend
                        // session (never create during reconciliation).
                        try { await this.reconcileExistingSession(); } catch (e) { /* handled internally */ }
                        return { success: true, state: this.getPublicState(), auth: this.getPublicAuthState() };
                    })());
                case 'get_auth_status':
                    return respond((async () => {
                        // Best-effort pull from open web app tabs to reflect latest login/logout state.
                        try { await this.refreshAuthFromWebTabs(); } catch (e) {}
                        return { success: true, auth: this.getPublicAuthState() };
                    })());
                case 'open_session_selector':
                    return respond((async () => this.openSessionSelector())());
                case 'ws_web_auth_state':
                    return respond((async () => {
                        if (message.auth) {
                            console.log('[Auth] Received web auth state update:', message.auth.status, 'onboarding=', !!message.auth.onboardingComplete);
                            await this.updateExtensionAuthState(message.auth, true);
                        }
                        return { success: true, auth: this.getPublicAuthState() };
                    })());
                case 'ws_set_extension_auth_state':
                    return respond((async () => {
                        if (message.auth) {
                            await this.updateExtensionAuthState(message.auth, true);
                        }
                        return { success: true, auth: this.getPublicAuthState() };
                    })());
                case 'ws_extension_sign_out':
                    return respond((async () => {
                        console.log('[Auth] Extension sign-out requested');
                        await this.updateExtensionAuthState({ status: 'unauthenticated', source: 'sign-out' }, true);
                        try {
                            if (globalThis.WorkSpaceClerkAuth && typeof globalThis.WorkSpaceClerkAuth.signOut === 'function') {
                                await globalThis.WorkSpaceClerkAuth.signOut();
                            }
                        } catch (e) {}
                        return { success: true, auth: this.getPublicAuthState() };
                    })());
                case 'start_camera':
                    return respond((async () => {
                        await this.startCameraMonitoring();
                        return { success: true, state: this.getPublicState() };
                    })());
                case 'stop_camera':
                    return respond((async () => {
                        await this.stopCameraMonitoring();
                        return { success: true, state: this.getPublicState() };
                    })());
                case 'start_session_with_camera':
                    return respond(this.enqueueLifecycleOperation(async () => {
                        const start = await this.startSession();
                        if (start && start.success) {
                            try { await this.startCameraMonitoring(); } catch (e) {}
                        }
                        return { ...(start || {}), state: this.getPublicState() };
                    }));
                case 'check_tab':
                    this.checkCurrentTab();
                    sendResponse({ success: true, state: this.getPublicState() });
                    return false;
                case 'to_background':
                    if (message.action === 'session_started') {
                        return respond(this.enqueueLifecycleOperation(() => this.startSession()));
                    } else if (message.action === 'session_stopped') {
                        return respond(this.enqueueLifecycleOperation(() => this.stopSession()));
                    }
                    sendResponse({ success: true, state: this.getPublicState() });
                    return false;
                case 'blocked_tab':
                    sendResponse({ success: true });
                    chrome.runtime.sendMessage({
                        type: 'tab_blocked',
                        hostname: message.hostname,
                        blockedCount: this.blockedCount
                    }).catch(() => {});
                    return false;
                default:
                    console.log('🤷 Unknown message type:', action);
                    sendResponse({ success: false, error: 'Unknown message type', state: this.getPublicState() });
                    return false;
            }
        });
    }

    setupTabListeners() {
        // Listen for tab updates.
        // Fire on full page load (status complete) AND on SPA URL changes.
        // YouTube SPA navigation updates changeInfo.url without re-triggering
        // status 'complete', so observing URL changes is required so that
        // Video A -> Video B (same tab) is re-analyzed.
        chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
            if (!tab || !tab.url) return;
            const urlChanged = !!changeInfo.url;
            const fullyLoaded = changeInfo.status === 'complete';
            if (urlChanged || fullyLoaded) {
                console.log('🔄 Tab updated:', tab.url, urlChanged ? '(spa-nav)' : '(complete)');
                this.handleTabChange(tab);
            }
        });

        // Listen for tab activation
        chrome.tabs.onActivated.addListener(async (activeInfo) => {
            try {
                const tab = await chrome.tabs.get(activeInfo.tabId);
                console.log('🔄 Tab activated:', tab.url);
                this.handleTabChange(tab);
            } catch (error) {
                console.log('❌ Failed to get activated tab:', error);
            }
        });

        // Listen for new tab creation
        chrome.tabs.onCreated.addListener(async (tab) => {
            console.log('🔄 New tab created:', tab.url);
            if (tab.url && this.sessionActive && this.lifecycleState === 'ACTIVE') {
                this.handleTabChange(tab);
            }
        });

        // Listen for tab closure — clean up per-tab Layer 2 state to prevent
        // stale entries from accumulating and to keep memory bounded.
        chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
            this.layer2State.delete(tabId);
            this.previousAllowedPage.delete(tabId);
            this.previousUserActivity.delete(tabId);
            this.youtubeHomepageContext.delete(tabId);
            this.clearEducationalTarget(tabId, 'TAB_CLOSED');
            this.processingTabs.delete(tabId);
            console.log(`🗑️ Tab ${tabId} removed — Layer 2 state cleaned up`);
        });
    }

    async handleTabChange(tab) {
        if (!this.sessionActive || this.lifecycleState !== 'ACTIVE') return;
        if (!tab || !tab.url) return;

        this.currentTab = tab;
        console.log('🔍 Analyzing tab:', tab.url);

        // Skip internal pages
        if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) {
            console.log('⏭️ Skipping internal page:', tab.url);
            return;
        }

        // ---- Layer 1: Deterministic Domain Detection ----
        const classification = this.classifyDomain(tab.url);
        console.log(`[WorkSpace][L1] ${classification.hostname || tab.url} → ${classification.category} (tab ${tab.id})`);

        if (classification.category === 'BLOCKED_DOMAIN') {
            console.log(`[WorkSpace][L1] BLOCKED_DOMAIN detected: ${classification.hostname}`);
            await this.enforceLayer1Block(tab, classification.hostname);
            return;
        }

        if (classification.category === 'ALLOWED_DOMAIN') {
            console.log(`[WorkSpace][L1] ALLOWED_DOMAIN - allowing: ${classification.hostname}`);
            // Leaving YouTube for another page means the user is no longer browsing
            // from the YouTube homepage.
            this.updateYouTubeHomepageContext(tab.id, tab.url);
            // Track this as a valid previous allowed page for this tab
            this.previousAllowedPage.set(tab.id, tab.url);
            // Track previous user activity for Layer 2 fallback redirect
            this.previousUserActivity.set(tab.id, { url: tab.url, type: 'allowed_domain', timestamp: Date.now() });
            console.log(`[WorkSpace][L1] PREVIOUS_ALLOWED_PAGE updated for tab ${tab.id}: ${tab.url}`);
            return;
        }

        // ---- YouTube is a special Layer 2 path ----
        if (this.isYouTubeHost(classification.hostname)) {
            await this.handleLayer2YouTube(tab);
            return;
        }

        // Everything else (MIXED_CONTENT_DOMAIN or UNKNOWN_DOMAIN not handled by YouTube)
        // Layer 2 is ONLY for YouTube! Non-YouTube content goes to future Layer 3 (Screen Analysis).
        console.log(`[WorkSpace][L1] ${classification.category} (${classification.hostname}) - non-YouTube, awaiting Layer 3 (allowing for now)`);
        // Non-YouTube page: no longer browsing from the YouTube homepage.
        this.updateYouTubeHomepageContext(tab.id, tab.url);
        // Track non-YouTube allowed pages as previous allowed pages
        this.previousAllowedPage.set(tab.id, tab.url);
        this.previousUserActivity.set(tab.id, { url: tab.url, type: 'non_youtube', timestamp: Date.now() });
        console.log(`[WorkSpace][L1] PREVIOUS_ALLOWED_PAGE updated for tab ${tab.id}: ${tab.url}`);
        return;

        // Camera only starts from website button - no auto-start
        console.log('⚪ Tab monitoring active - camera from website only');
    }

    /**
     * True for YouTube-family hosts (watch pages are content-analysed, not blocked at Layer 1).
     */
    isYouTubeHost(hostname) {
        if (!hostname) return false;
        return ['youtube.com', 'youtube-nocookie.com', 'youtu.be']
            .some(d => this.hostnameMatches(hostname, d));
    }

    isRegularWebsite(url) {
        // Check if it's a regular website (not internal page)
        return !url.startsWith('chrome://') && 
               !url.startsWith('chrome-extension://') && 
               !url.startsWith('edge://') && 
               !url.startsWith('about:') &&
               !url.startsWith('moz-extension://') &&
               !url.startsWith('chrome://extensions/');
    }

    isDistractingSite(url) {
        const distractingDomains = [
            // Social Media
            'instagram.com', 'facebook.com', 'x.com', 'twitter.com', 'threads.net',
            'snapchat.com', 'pinterest.com', 'tumblr.com', 'mastodon.social',
            'bsky.app', 'bluesky.social', 'truthsocial.com',
            // Short-form Video
            'tiktok.com', 'likee.com', 'likee.video', 'kwai.com', 'sharechat.com',
            'mojapp.in', 'chingari.io', 'roposo.com',
            // Social/Community (distraction-heavy)
            'reddit.com', '4chan.org', '9gag.com', 'memedroid.com', 'memecenter.com',
            'knowyourmeme.com', 'cheezburger.com', 'thechive.com', 'boredpanda.com',
            'failblog.org', 'imgur.com', 'giphy.com', 'tenor.com', 'ifunny.co',
            // Streaming/Video
            'netflix.com', 'primevideo.com', 'amazonprimevideo.com', 'hotstar.com',
            'disneyplus.com', 'disneyplus.in', 'hulu.com', 'max.com', 'hbomax.com',
            'peacocktv.com', 'paramountplus.com', 'sonyliv.com', 'zee5.com',
            'jiocinema.com', 'voot.com', 'altbalaji.com', 'mxplayer.in', 'erosnow.com',
            // Live Streaming
            'twitch.tv', 'vimeo.com', 'dailymotion.com', 'bilibili.com', 'rumble.com',
            'kick.com', 'odysee.com', 'metacafe.com', 'veoh.com',
            // Audio/Music
            'spotify.com', 'soundcloud.com', 'deezer.com', 'tidal.com', 'pandora.com',
            'gaana.com', 'jiosaavn.com', 'wynk.in', 'hungama.com',
            // Gaming
            'steampowered.com', 'epicgames.com', 'roblox.com', 'minecraft.net',
            'playstation.com', 'xbox.com', 'nintendo.com', 'ea.com', 'riotgames.com',
            'leagueoflegends.com', 'battle.net', 'itch.io', 'gog.com', 'miniclip.com',
            'kongregate.com', 'poki.com', 'crazygames.com',
            // Sports
            'espn.com', 'espncricinfo.com', 'cricbuzz.com', 'sportskeeda.com',
            'goal.com', 'skysports.com', 'bleacherreport.com', 'nba.com', 'nfl.com',
            // Shopping
            'amazon.in', 'amazon.com', 'flipkart.com', 'myntra.com', 'ajio.com',
            'meesho.com', 'nykaa.com', 'snapdeal.com', 'tatacliq.com', 'shopsy.in',
            // Entertainment/Media
            'imdb.com', 'rottentomatoes.com', 'bookmyshow.com', 'mydramalist.com',
            'letterboxd.com',
            // News (Indian)
            'indiatimes.com', 'timesofindia.indiatimes.com', 'ndtv.com',
            'hindustantimes.com', 'news18.com', 'oneindia.com', 'aajtak.in',
            'abplive.com', 'thequint.com', 'theprint.in',
            // Comics/Reading
            'webtoons.com', 'webtoon.com', 'mangadex.org', 'mangakakalot.com',
            'manganato.com', 'wattpad.com', 'archiveofourown.org',
            // Celebrity/Entertainment
            'tmz.com', 'eonline.com', 'people.com', 'cosmopolitan.com',
            'vogue.com', 'gq.com',
            // Creator sites (Indian YouTubers)
            'carryminati.com', 'bhuvanbam.com', 'ashishchanchlani.com',
            'round2hell.com', 'bbkivines.com', 'bbkivines.co'
        ];
        
        try {
            const domain = new URL(url).hostname.toLowerCase();
            return distractingDomains.some(d => this.hostnameMatches(domain, d));
        } catch (error) {
            return false;
        }
    }

    async getTabContent(tab) {
        try {
            const results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: () => {
                    return {
                        title: document.title,
                        text: document.body.innerText.substring(0, 2000),
                        url: window.location.href
                    };
                }
            });
            return results[0]?.result || {};
        } catch (error) {
            console.log('❌ Failed to get tab content:', error);
            return { title: tab.title, text: '', url: tab.url };
        }
    }

    async analyzeWithBackend(tab, content) {
        // Try backend analysis first, fall back to local
        console.log('📊 Attempting backend analysis...');
        try {
            const response = await this.fetchBackend('http://localhost:8000/analyze/tab', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    url: tab.url,
                    title: content.title,
                    timestamp: Date.now()
                })
            });

            if (!response.ok) {
                throw new Error(`Backend error: ${response.status}`);
            }

            const analysis = await response.json();
            console.log('🧠 AI Analysis (from backend):', analysis);
            // Map backend response to match expected format
            const result = analysis.result || analysis;
            return {
                content_type: result.content_type || 'neutral',
                distraction_score: result.distraction_score || 50,
                is_distraction: result.is_distraction || false,
                recommended_action: result.recommended_action || 'none',
                is_educational: result.content_type === 'educational',
                is_distracting: result.content_type === 'high_distraction'
            };

        } catch (error) {
            console.log('❌ Backend analysis failed:', error.message);
            return {
                content_type: 'neutral',
                distraction_score: 50,
                is_distraction: false,
                recommended_action: 'none',
                is_educational: false,
                is_distracting: false
            };
        }
    }


    async showBlockingWarning(tab) {
        try {
            console.log('⚠️ Showing 5-second warning for:', tab.url);
            
            // Set timer to block after 5 seconds
            const timer = setTimeout(async () => {
                await this.blockTab(tab);
                this.blockingTimers.delete(tab.id);
            }, 5000);
            
            // Store timer for cleanup
            this.blockingTimers.set(tab.id, timer);

        } catch (error) {
            console.log('❌ Failed to show warning:', error);
        }
    }

    async showCountdownOverlay(tab) {
        // DISABLED: Use simple redirect instead of overlay to avoid CSP violations
        console.log('⚠️ Using simple redirect instead of overlay to avoid CSP issues');
        await this.blockTab(tab);
        return;
    }

    async blockTab(tab) {
        try {
            console.log(`🚫 Blocking tab: ${tab.url}`);
            
            // Track blocked site
            const url = new URL(tab.url);
            const domain = url.hostname;
            
            if (!this.blockedSitesList.includes(domain)) {
                this.blockedSitesList.push(domain);
            }
            
            // Update blocked count
            this.blockedCount++;
            this.lastBlockAt = Date.now();
            this.persistActiveSessionRuntime();
            
            // METHOD 1: Redirect to the previous allowed/educational page.
            // NOTE: this older blockTab() path is not used by Layer 2 enforcement
            // (see enforceLayer2Block), which restores only the educational target.
            try {
                const previousAllowedUrl = this.previousAllowedPage.get(tab.id);
                
                let redirectTarget;
                if (previousAllowedUrl) {
                    redirectTarget = previousAllowedUrl;
                } else {
                    // No previous allowed page — fall back to previous user activity (e.g. YouTube homepage/search)
                    const previousActivity = this.previousUserActivity.get(tab.id);
                    if (previousActivity && previousActivity.url) {
                        redirectTarget = previousActivity.url;
                    } else {
                        // No previous activity at all - use fallback
                        redirectTarget = 'chrome://newtab/';
                    }
                }
                
                console.log(`[WorkSpace] blockTab redirect target: ${redirectTarget}`);
                await chrome.tabs.update(tab.id, { url: redirectTarget });
                console.log(`✅ Successfully redirected: ${domain}`);
            } catch (redirectError) {
                console.log(`⚠️ Redirect failed, trying direct close: ${redirectError.message}`);

                // METHOD 2: Direct tab close
                try {
                    await chrome.tabs.remove(tab.id);
                    console.log(`✅ Successfully closed tab: ${domain}`);

                } catch (closeError) {
                    console.log(`⚠️ Tab close failed, trying content script: ${closeError.message}`);

                    // METHOD 3: Force close via content script
                    try {
                        await chrome.scripting.executeScript({
                            target: { tabId: tab.id },
                            func: () => {
                                window.close();
                                window.location.href = 'about:blank';
                            }
                        });
                        console.log(`✅ Force closed tab via content script: ${domain}`);

                    } catch (scriptError) {
                        console.log(`❌ All blocking methods failed: ${scriptError.message}`);
                    }
                }
            }
            
            console.log(`✅ Blocking action completed for: ${domain}`);
            
        } catch (error) {
            console.log(`❌ Failed to block tab: ${error.message}`);
        }
    }

    notifyEducational(tab) {
        console.log('✅ Educational content allowed:', tab.url);
        // Skip notifications to avoid icon errors
        console.log('📢 Educational content allowed - notifications disabled');
    }

    async getEducationalAlternative() {
        // Return a default educational URL or fetch from API
        const alternatives = [
            'https://www.khanacademy.org',
            'https://www.coursera.org',
            'https://www.edx.org',
            'https://github.com',
            'https://stackoverflow.com'
        ];
        
        return alternatives[Math.floor(Math.random() * alternatives.length)];
    }

    async checkCurrentTab() {
        try {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tabs && tabs.length > 0) {
                await this.handleTabChange(tabs[0]);
            }
        } catch (error) {
            console.log('❌ Failed to check current tab:', error);
        }
    }

    async evaluateExistingTabsAfterActivation(activationId) {
        if (activationId !== this.sessionActivationId || !this.sessionActive || this.lifecycleState !== 'ACTIVE') {
            return;
        }

        let tabs = [];
        try {
            tabs = await chrome.tabs.query({});
        } catch (error) {
            console.log('[WorkSpace] Failed to query existing tabs after activation:', error && error.message ? error.message : error);
            return;
        }

        const evaluations = (tabs || []).map(async (tab) => {
            try {
                if (activationId !== this.sessionActivationId || !this.sessionActive || this.lifecycleState !== 'ACTIVE') {
                    return;
                }
                if (!tab || !tab.id || !tab.url) {
                    return;
                }
                // Reuse the existing production enforcement/classification path.
                await this.handleTabChange(tab);
            } catch (error) {
                console.log(`[WorkSpace] Existing tab evaluation failed for tab ${tab && tab.id}:`, error && error.message ? error.message : error);
            }
        });

        await Promise.allSettled(evaluations);
    }

    async createBackendSession(timetableEntryId = null) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;
        // Study sessions send only the timetable entry ID — the backend derives
        // subject, duration and other trusted session info from the database.
        const body = timetableEntryId
            ? { timetable_entry_id: timetableEntryId, subject: 'WorkSpace Focus Session' }
            : { subject: 'WorkSpace Focus Session', goal_minutes: 60 };
        try {
            const response = await this.fetchBackend(`${BACKEND_BASE_URL}/session/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: controller ? controller.signal : undefined
            });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
            if (!response.ok) {
                const detail = data && (data.detail || data.message) ? (data.detail || data.message) : `HTTP ${response.status}`;
                throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
            }
            const session = data && data.data && data.data.session ? data.data.session : null;
            if (!session || !session.id) {
                throw new Error('Backend did not return a session ID');
            }
            return session;
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
        }
    }

    async endBackendSession(sessionId, snapshot) {
        if (!sessionId) return { ok: true, skipped: true };
        const scores = Array.isArray(snapshot.focusScores) && snapshot.focusScores.length > 0
            ? snapshot.focusScores.map((n) => Math.max(0, Math.min(100, Number(n) || 0)))
            : [0];
        const average = snapshot.avgFocus != null
            ? Math.max(0, Math.min(100, Number(snapshot.avgFocus) || 0))
            : (scores.reduce((a, b) => a + b, 0) / scores.length);
        const payload = {
            session_id: sessionId,
            average_focus: average,
            scores,
            timeline: Array.isArray(snapshot.timeline) ? snapshot.timeline : [],
            sites: Array.isArray(snapshot.sites) ? snapshot.sites : []
        };
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;
        try {
            const response = await this.fetchBackend(`${BACKEND_BASE_URL}/session/${encodeURIComponent(sessionId)}/end`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: controller ? controller.signal : undefined
            });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
            if (!response.ok) {
                const detail = data && (data.detail || data.message) ? (data.detail || data.message) : `HTTP ${response.status}`;
                throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
            }
            return { ok: true, data };
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
        }
    }

    /**
     * Whether browser enforcement is active for a confirmed session:
     * sessionActive plus lifecycle ACTIVE.
     */
    enforcementActive() {
        return !!(this.sessionActive && this.lifecycleState === 'ACTIVE');
    }

    /**
     * Reconcile with the backend over GET /session/focus/current:
     *
     *  - Backend reports an active session:
     *      same session ID as local runtime → verify runtime + enforcement
     *        (idempotent no-op when already ACTIVE);
     *      missing/different runtime or unenforced → RECOVERING → restore
     *        metadata + deadline → persist runtime → evaluate existing tabs
     *        → activate enforcement → ACTIVE.
     *      never creates a new session.
     *  - Backend reports no active session → clears a stale local adoption
     *    (READY/DEGRADED).
     *  - Backend error while a session is believed active → explicit ERROR.
     *
     * Returns true when the extension now believes a session is active.
     */
    async reconcileExistingSession() {
        try {
            const response = await this.fetchBackend(`${BACKEND_BASE_URL}/session/focus/current`);
            if (!response || !response.ok) {
                if (this.sessionActive) {
                    // Explicit recovery failure — never show READY while a
                    // valid backend session remains unverified.
                    const detail = (response && response.status) ? `HTTP ${response.status}` : 'backend unreachable';
                    await this.setLifecycleState('ERROR', 'Session recovery failed.', `Could not verify the backend session: ${detail}`);
                }
                return this.sessionActive;
            }
            const data = await response.json();
            if (!data || data.session_active !== true) {
                if (this.sessionActive && this.backendSessionId) {
                    // Backend has no active session — clear stale adoption.
                    this.sessionActive = false;
                    this.backendSessionId = null;
                    this.startTime = null;
                    this.study = null;
                    await this.clearActiveSessionRuntime();
                    const readinessOk = this.readiness && this.readiness.ok;
                    await this.setLifecycleState(
                        readinessOk ? 'READY' : 'DEGRADED',
                        readinessOk ? 'Ready to start' : 'System not ready.',
                        'No active session on the backend — cleared local adoption.'
                    );
                }
                return false;
            }

            const backendId = data.session_id || null;
            const sameSession = !!(
                this.sessionActive &&
                backendId &&
                this.backendSessionId === backendId
            );
            if (sameSession && this.enforcementActive()) {
                if (this.lifecycleState === 'RECOVERING') {
                    await this.setLifecycleState('ACTIVE', 'Session active.', 'Verified existing active session.');
                    await this.persistActiveSessionRuntime();
                }
                // Catch-up: a completion was due while unverified (e.g. popup
                // opened late) — trigger it now if past its due time.
                this.maybeTriggerScheduledSessionCompletion();
                return true;
            }

            // Missing/different runtime or unenforced → RECOVERING.
            await this.setLifecycleState('RECOVERING', 'Recovering session…', 'Restoring session state.');

            // Restore metadata + deadline from the backend session.
            this.sessionActive = true;
            this.backendSessionId = backendId || this.backendSessionId || null;
            const startedAt = data.session_start ? Date.parse(data.session_start) : null;
            this.startTime = Number.isFinite(startedAt) ? startedAt : Date.now();
            this.blockedCount = 0;
            this.study = {
                entryId: data.timetable_entry_id || null,
                subject: typeof data.subject === 'string' && data.subject ? data.subject : null,
                durationMinutes: Number.isFinite(data.duration_minutes) && data.duration_minutes > 0 ? Number(data.duration_minutes) : null,
                // Restored deadline: restored start time + planned duration.
                deadlineMs: (
                    Number.isFinite(data.duration_minutes) &&
                    data.duration_minutes > 0 &&
                    Number.isFinite(this.startTime)
                )
                    ? this.startTime + Number(data.duration_minutes) * 60000
                    : null
            };

            // Persist the runtime, activate enforcement, then evaluate
            // already-open tabs via the production activation path.
            this.sessionActivationId += 1;
            await this.setLifecycleState('ACTIVE', 'Session active.', 'Reconciled with an existing active session.');
            await this.persistActiveSessionRuntime();
            await this.evaluateExistingTabsAfterActivation(this.sessionActivationId);
            // A restored/adopted session still needs completion scheduled.
            await this.scheduleSessionCompletion();
            this.maybeTriggerScheduledSessionCompletion();
            console.log(`🔄 Reconciled existing active session: ${this.backendSessionId}`);
            return true;
        } catch (err) {
            console.log('❌ Reconciliation check failed:', err && err.message);
            if (this.sessionActive) {
                const detail = err && err.message ? err.message : String(err);
                await this.setLifecycleState('ERROR', 'Session recovery failed.', `Could not verify the backend session: ${detail}`);
            }
            return this.sessionActive;
        }
    }

    async startSession(message = {}) {
        try {
            if (this.sessionActive || this.lifecycleState === 'ACTIVE') {
                return { success: true, alreadyActive: true, state: this.getPublicState() };
            }
            if (this.lifecycleState === 'STARTING') {
                return { success: false, error: 'Session start already in progress', state: this.getPublicState() };
            }
            if (this.lifecycleState !== 'READY') {
                await this.ensureWarmReady(false);
                if (this.lifecycleState !== 'READY') {
                    return { success: false, error: 'System is not ready to start', state: this.getPublicState() };
                }
            }

            // Adopt an existing active backend session instead of conflicting with it.
            if (await this.reconcileExistingSession()) {
                return { success: true, alreadyActive: true, state: this.getPublicState() };
            }

            await this.setLifecycleState('STARTING', 'Starting session...', 'Creating backend session. Monitoring will activate after confirmation.');

            const timetableEntryId = typeof message.timetable_entry_id === 'string' && message.timetable_entry_id.trim()
                ? message.timetable_entry_id.trim()
                : null;
            const created = await this.createBackendSession(timetableEntryId);

            // Activate prepared monitoring (lightweight; no warm-up rerun)
            this.sessionActivationId += 1;
            this.backendSessionId = created.id;
            this.sessionActive = true;
            this.startTime = Date.now();
            // Study metadata from the backend session (subject/duration derived
            // from the timetable entry by the backend).
            this.study = {
                entryId: (created && created.timetable_entry_id) || timetableEntryId || null,
                subject: created && typeof created.subject === 'string' && created.subject ? created.subject : null,
                durationMinutes: created && Number.isFinite(created.goal_minutes) && created.goal_minutes > 0 ? Number(created.goal_minutes) : null
            };
            this.blockedCount = 0;
            this.lastBlockAt = 0;
            this.blockedSitesList = [];
            this.focusScores = [];
            this.postureScores = [];
            this.processingTabs.clear();

            await this.setLifecycleState('ACTIVE', 'Session active.', `Backend session ${created.id} created and monitoring activated.`);
            await this.persistActiveSessionRuntime();
            console.log(`🚀 Session activated with backend ID: ${created.id}`);

            // Evaluate tabs that were already open before activation using existing production handlers.
            // This runs only after backend session creation succeeded and lifecycle is ACTIVE.
            await this.evaluateExistingTabsAfterActivation(this.sessionActivationId);

            // Schedule automatic session completion: when the countdown
            // reaches zero, complete the backend session and notify the user
            // of their upcoming break.
            this.sessionCompleteRequested = false;
            await this.scheduleSessionCompletion();

            return { success: true, session: created, state: this.getPublicState() };
        } catch (error) {
            console.log('❌ Failed to start session:', error && error.message);
            // A timeout does not prove the backend failed to create the
            // session — reconcile with the backend before failing or retrying.
            try {
                const adopted = await this.reconcileExistingSession();
                if (adopted && this.sessionActive) {
                    return { success: true, alreadyActive: true, state: this.getPublicState() };
                }
            } catch (e) { /* reconcile handles failures internally */ }
            this.sessionActive = false;
            this.backendSessionId = null;
            this.startTime = null;
            this.study = null;
            const detail = error && error.message ? error.message : String(error);
            const readinessOk = this.readiness && this.readiness.ok;
            await this.setLifecycleState(
                readinessOk ? 'READY' : 'DEGRADED',
                readinessOk ? 'Ready to Start' : 'System not ready.',
                `Failed to start session: ${detail}`
            );
            return { success: false, error: detail, state: this.getPublicState() };
        }
    }

    async stopSession() {
        try {
            if (!this.sessionActive && this.lifecycleState !== 'ACTIVE') {
                if (this.lifecycleState !== 'READY' && this.lifecycleState !== 'PREPARING' && this.lifecycleState !== 'DEGRADED' && this.lifecycleState !== 'ERROR') {
                    const readinessOk = this.readiness && this.readiness.ok;
                    await this.setLifecycleState(readinessOk ? 'READY' : 'DEGRADED', readinessOk ? 'Ready to Start' : 'System not ready.', '');
                }
                return { success: true, alreadyStopped: true, state: this.getPublicState() };
            }

            const sessionIdToEnd = this.backendSessionId;
            const snapshot = {
                focusScores: [...this.focusScores],
                avgFocus: this.getAverageScore(this.focusScores),
                timeline: [],
                sites: (this.blockedSitesList || []).map((site) => ({ site }))
            };

            // Disable enforcement first and prevent new session events/enforcement.
            this.sessionActivationId += 1;
            this.sessionActive = false;
            this.processingTabs.clear();
            this.blockingTimers.forEach(timer => clearTimeout(timer));
            this.blockingTimers.clear();
            this.monitoringTimers.forEach(timer => clearTimeout(timer));
            this.monitoringTimers.clear();

            try { await this.stopCameraMonitoring(); } catch (e) {}

            // User-initiated stop: the session must not be auto-completed
            // afterwards — mark completion requested and drop the alarm.
            await this.cancelSessionCompletion();

            // Save local session summary for analytics (legacy local behavior)
            await this.saveSessionDataLocal(sessionIdToEnd);

            // End backend session using existing contract. Do not falsely mark ended on failure.
            if (sessionIdToEnd) {
                try {
                    await this.endBackendSession(sessionIdToEnd, snapshot);
                } catch (e) {
                    const detail = e && e.message ? e.message : String(e);
                    this.backendSessionId = sessionIdToEnd;
                    await this.setLifecycleState('ERROR', 'Stop failed.', `Monitoring disabled, but backend session ${sessionIdToEnd} could not be ended: ${detail}`);
                    return { success: false, error: detail, state: this.getPublicState() };
                }
            }

            this.backendSessionId = null;
            this.startTime = null;
            this.blockedCount = 0;
            this.study = null;
            this.focusScores = [];
            this.postureScores = [];
            this.blockedSitesList = [];

            await this.clearActiveSessionRuntime();
            const readinessOk = this.readiness && this.readiness.ok;
            if (readinessOk) {
                await this.setLifecycleState('READY', 'All systems ready.', 'Session ended. Ready to start a new session.');
            } else {
                await this.setLifecycleState('DEGRADED', 'System not ready.', this.lifecycleDetail || 'Dependencies are unavailable.');
            }

            console.log('🛑 Session stopped');
            return { success: true, state: this.getPublicState() };
        } catch (error) {
            console.log('❌ Failed to stop session:', error && error.message);
            await this.setLifecycleState('ERROR', 'Stop failed.', error && error.message ? error.message : String(error));
            return { success: false, error: error && error.message ? error.message : String(error), state: this.getPublicState() };
        }
    }

    // ---- Automatic session completion (countdown-zero completion + break notification) ----

    /**
     * Register the service-worker alarm listener for session completion.
     * chrome.alarms are durable across popup close and SW restarts; the
     * shared alarm name means re-scheduling replaces the pending alarm.
     */
    setupSessionCompletionAlarmListener() {
        try {
            if (chrome.alarms && chrome.alarms.onAlarm && typeof chrome.alarms.onAlarm.addListener === 'function') {
                chrome.alarms.onAlarm.addListener((alarm) => {
                    if (alarm && alarm.name === SESSION_COMPLETION_ALARM_NAME) {
                        void this.triggerSessionCompletion('alarm');
                    }
                });
            }
        } catch (e) {
            console.log('[Lifecycle] Failed to register session-completion alarm listener:', e && e.message);
        }
    }

    /**
     * Schedule automatic session completion: when the session countdown
     * reaches zero, complete the backend session and notify the user of
     * their upcoming break. Reuses chrome.alarms (durable across popup close
     * and SW restarts) and persists the due time in the active-session
     * runtime so a restart can catch up on a missed alarm.
     */
    async scheduleSessionCompletion() {
        const durationMs = (this.study && typeof this.study.durationMinutes === 'number' && this.study.durationMinutes > 0)
            ? this.study.durationMinutes * 60000
            : 0;
        if (!this.sessionActive || !this.backendSessionId || durationMs <= 0) {
            // No completable session — mark the completion slot used so the
            // catch-up path doesn't schedule a stale alarm later.
            this.sessionCompleteRequested = true;
            this.sessionCompleteScheduledAt = null;
            return;
        }
        if (typeof this.sessionCompleteScheduledAt !== 'number' || this.sessionCompleteScheduledAt < Date.now()) {
            // No future schedule is pending — arm a fresh one. A restored
            // (runtime-persisted) future schedule is kept; the catch-up path
            // (maybeTriggerScheduledSessionCompletion) fires it if it is past.
            const startMs = (typeof this.startTime === 'number' && this.startTime > 0) ? this.startTime : Date.now();
            this.sessionCompleteScheduledAt = startMs + durationMs;
            try {
                if (chrome.alarms && typeof chrome.alarms.create === 'function') {
                    chrome.alarms.create(SESSION_COMPLETION_ALARM_NAME, { when: this.sessionCompleteScheduledAt });
                }
            } catch (e) { /* alarms unavailable in this context */ }
        }
        // Note: sessionCompleteRequested is intentionally not reset here — a
        // completion attempt (or retry) may already be in flight for this
        // session, and the catch-up path must not double-trigger it.
        await this.persistActiveSessionRuntime();
        console.log(`⏰ Session completion scheduled: ${new Date(this.sessionCompleteScheduledAt).toISOString()}`);
    }

    async scheduleSessionCompletionRetry() {
        const dueAt = Date.now() + SESSION_COMPLETION_RETRY_DELAY_MS;
        this.sessionCompleteScheduledAt = dueAt;
        try {
            if (chrome.alarms && typeof chrome.alarms.create === 'function') {
                chrome.alarms.create(SESSION_COMPLETION_ALARM_NAME, { when: dueAt });
            }
            await this.persistActiveSessionRuntime();
        } catch (e) {
            console.log('[Lifecycle] Failed to schedule session completion retry:', e && e.message);
        }
    }

    async cancelSessionCompletion() {
        this.sessionCompleteRequested = true;
        this.sessionCompleteScheduledAt = null;
        try {
            if (chrome.alarms && typeof chrome.alarms.clear === 'function') {
                chrome.alarms.clear(SESSION_COMPLETION_ALARM_NAME);
            }
        } catch (e) { /* alarms unavailable in this context */ }
    }

    /**
     * If a session completion is due and pending (restore/catch-up paths),
     * trigger it now. Guarded by sessionCompleteRequested so duplicate
     * triggers cannot double-complete a session.
     */
    maybeTriggerScheduledSessionCompletion() {
        if (
            !this.sessionCompleteRequested &&
            this.sessionActive &&
            this.lifecycleState === 'ACTIVE' &&
            this.sessionCompleteScheduledAt &&
            Date.now() >= this.sessionCompleteScheduledAt
        ) {
            void this.triggerSessionCompletion('catchup');
        }
    }

    /**
     * Trigger automatic session completion when the countdown reaches zero.
     * Completes the backend session exactly once per session; on failure it
     * reconciles with the backend and safely retries (the backend completion
     * is idempotent, so a late retry cannot create duplicates).
     */
    async triggerSessionCompletion(reason = 'countdown') {
        if (this.sessionCompleteRequested) return;
        if (!this.sessionActive || this.lifecycleState !== 'ACTIVE') return;
        const sessionId = this.backendSessionId;
        if (!sessionId) return;

        // Mark requested up front so timer duplicates, popup re-triggers and
        // service-worker restarts cannot double-complete the same session.
        this.sessionCompleteRequested = true;
        console.log(`⏰ Triggering session completion (${reason}): ${sessionId}`);

        const snapshot = {
            focusScores: [...this.focusScores],
            avgFocus: this.getAverageScore(this.focusScores),
            timeline: [],
            sites: (this.blockedSitesList || []).map((site) => ({ site }))
        };
        try {
            await this.endBackendSession(sessionId, snapshot);
            await this.completeSessionAfterCompletion(sessionId);
        } catch (err) {
            // Reconcile with the backend before retrying: if the session is
            // still active there (e.g. the request timed out after commit),
            // retry; if the backend already completed it, clear locally.
            const stillActive = await this.reconcileExistingSession();
            if (stillActive && this.sessionActive && this.lifecycleState === 'ACTIVE') {
                this.sessionCompleteRequested = false;
                await this.scheduleSessionCompletionRetry();
            } else {
                await this.completeSessionAfterCompletion(sessionId);
            }
        }
    }

    /**
     * After a successful backend completion: clear the runtime, deactivate
     * enforcement and transition to READY, then show the completion
     * notification (actual timetable break duration when available).
     */
    async completeSessionAfterCompletion(sessionId) {
        const subject = (this.study && typeof this.study.subject === 'string' && this.study.subject) || '';
        const entryId = this.study && this.study.entryId ? this.study.entryId : null;
        const subjectText = subject || 'Your session';

        // Deactivate enforcement first and prevent new session events/enforcement.
        await this.cancelSessionCompletion();
        this.sessionActivationId += 1;
        this.sessionActive = false;
        this.backendSessionId = null;
        this.startTime = null;
        this.study = null;
        this.blockedCount = 0;
        this.processingTabs.clear();
        this.blockingTimers.forEach(timer => clearTimeout(timer));
        this.blockingTimers.clear();
        this.monitoringTimers.forEach(timer => clearTimeout(timer));
        this.monitoringTimers.clear();

        await this.clearActiveSessionRuntime();
        await this.setLifecycleState('READY', 'All systems ready.', 'Study session completed.');

        await this.showCompletionNotification(sessionId, subjectText, entryId);
        console.log(`✅ Session completed: ${sessionId}`);
    }

    /**
     * Show the completion notification. The break duration comes from the
     * user's timetable when available (see fetchCompletedSessionBreakMinutes);
     * when no valid break exists a generic message is shown without inventing
     * a duration. Never blocks on timetable retrieval: a timetable failure
     * only means the generic message.
     */
    async showCompletionNotification(sessionId, subjectText, entryId) {
        let breakMinutes = null;
        try {
            breakMinutes = await this.fetchCompletedSessionBreakMinutes(entryId);
        } catch (e) {
            console.log('[Lifecycle] Timetable break lookup failed; using generic completion message:', e && e.message);
        }
        const message = breakMinutes
            ? `Great job! Your ${subjectText} session is complete. Enjoy your ${breakMinutes}-minute break!`
            : `Great job! Your ${subjectText} session is complete. Enjoy your break!`;
        try {
            // iconUrl is REQUIRED for type:'basic' in Chrome; omit → notification silently fails
            chrome.notifications.create(
                `ws-session-complete-${sessionId}`,
                {
                    type: 'basic',
                    iconUrl: chrome.runtime.getURL('icons/icon48.png'),
                    title: 'Study session complete',
                    message,
                    silent: false
                },
                (id) => {
                    if (chrome.runtime.lastError) {
                        console.log('[Lifecycle] Completion notification failed:', chrome.runtime.lastError.message);
                    } else {
                        console.log('[Lifecycle] Completion notification shown:', id);
                    }
                }
            );
        } catch (e) {
            console.log('[Lifecycle] Completion notification exception:', e && e.message);
        }
    }

    /**
     * Retrieve the actual break duration for a completed study session from
     * the user's timetable (GET /study-plans/timetable). Returns null when
     * the timetable or break data is unavailable — never a fabricated value.
     */
    async fetchCompletedSessionBreakMinutes(entryId) {
        try {
            const result = await this.openSessionSelector();
            if (!result || result.success !== true) return null;
            return this.findBreakDurationForCompletedSession(result.blocks, result.breaks, entryId);
        } catch (e) {
            console.log('[Lifecycle] Failed to fetch timetable break for completed session:', e && e.message);
            return null;
        }
    }

    /**
     * Pick the break duration associated with the completed study block:
     * prefers the break that follows it (break_after_id), falling back to the
     * first (next scheduled) break in the timetable. Returns 0 when no valid
     * break exists. Pure function over timetable data (entries are ordered
     * by sequence, so "next scheduled" = first break in the ordered list).
     */
    findBreakDurationForCompletedSession(blocks, breaks, entryId) {
        const list = Array.isArray(breaks) ? breaks : [];
        const blockList = Array.isArray(blocks) ? blocks : [];
        const validDuration = (d) => typeof d === 'number' && Number.isFinite(d) && d > 0;

        if (entryId) {
            const block = blockList.find((b) => b && b.id === entryId);
            if (block && block.break_after_id) {
                const entry = list.find((b) => b && b.id === block.break_after_id);
                if (entry && validDuration(entry.duration_minutes)) {
                    return Math.floor(entry.duration_minutes);
                }
            }
        }
        // Fallback: the next scheduled break in the timetable sequence.
        const first = list.find((b) => b && validDuration(b.duration_minutes));
        return first ? Math.floor(first.duration_minutes) : 0;
    }

    async saveSessionDataLocal(backendSessionId = null) {
        try {
            if (!this.startTime) return;

            const sessionData = {
                id: backendSessionId || Date.now().toString(),
                backendSessionId: backendSessionId || this.backendSessionId || null,
                date: new Date().toISOString(),
                duration: Date.now() - this.startTime,
                avgFocus: this.getAverageScore(this.focusScores),
                avgPosture: this.getAverageScore(this.postureScores),
                avgFatigue: this.calculateFatigueScore(),
                blockedSites: this.blockedCount,
                focusScores: [...this.focusScores],
                postureScores: [...this.postureScores],
                blockedSitesList: this.blockedSitesList || []
            };

            const existingData = await this.getStoredSessionData();
            existingData.push(sessionData);
            await this.saveToLocalStorage('workspaceSessionData', existingData);

            console.log('💾 Local session data saved:', sessionData);
        } catch (error) {
            console.log('❌ Failed to save local session data:', error);
        }
    }

    async getStoredSessionData() {
        try {
            const result = await chrome.storage.local.get(['workspaceSessionData']);
            return result.workspaceSessionData || [];
        } catch (error) {
            console.log('❌ Failed to get stored session data:', error);
            return [];
        }
    }

    async saveToLocalStorage(key, data) {
        try {
            await chrome.storage.local.set({ [key]: data });
        } catch (error) {
            console.log('❌ Failed to save to local storage:', error);
        }
    }

    calculateFatigueScore() {
        const avgFocus = this.getAverageScore(this.focusScores);
        const avgPosture = this.getAverageScore(this.postureScores);
        
        if (!avgFocus || !avgPosture) return 0;
        
        // Fatigue is inverse of average focus and posture
        const avgScore = (avgFocus + avgPosture) / 2;
        return Math.max(0, Math.min(100, 100 - avgScore));
    }

    // Camera monitoring methods (FULL FUNCTIONALITY)
    async startCameraMonitoring() {
        try {
            console.log('📹 Requesting camera permission...');
            
            // Get current tab and validate it's suitable for camera
            const currentTab = await this.getCurrentTab();
            if (!currentTab) {
                console.log('❌ No active tab for camera request');
                this.cameraMonitoring = false;
                return;
            }
            
            // Check if tab is suitable for camera access
            if (currentTab.url.startsWith('chrome://') || 
                currentTab.url.startsWith('chrome-extension://') ||
                currentTab.url.startsWith('edge://') ||
                currentTab.url.startsWith('about:')) {
                console.log('❌ Cannot access camera on internal page:', currentTab.url);
                this.cameraMonitoring = false;
                return;
            }
            
            console.log('📹 Using tab for camera:', currentTab.url);
            
            // Inject script to request camera and keep stream open
            const result = await chrome.scripting.executeScript({
                target: { tabId: currentTab.id },
                func: async () => {
                    try {
                        console.log('📹 Requesting camera in content script...');
                        
                        // Request camera access and keep stream open
                        const stream = await navigator.mediaDevices.getUserMedia({
                            video: {
                                width: { ideal: 1280 },
                                height: { ideal: 720 }
                            },
                            audio: false
                        });
                        
                        console.log('✅ Camera access granted in content script');
                        
                        // Store stream globally
                        window.workspaceCameraStream = stream;
                        
                        // Create video element to keep stream active
                        const video = document.createElement('video');
                        video.srcObject = stream;
                        video.play();
                        
                        // Store video element globally
                        window.workspaceVideo = video;
                        
                        // Wait for video to be ready
                        await new Promise(resolve => {
                            video.onloadedmetadata = resolve;
                        });
                        
                        console.log('📹 Camera stream active - no analysis running');
                        
                        return {
                            success: true,
                            message: 'Camera stream established - monitoring only'
                        };
                        
                    } catch (error) {
                        console.log('❌ Camera access denied in content script:', error);
                        return {
                            success: false,
                            error: error.message
                        };
                    }
                }
            });
            
            if (result && result[0] && result[0].result) {
                const cameraResult = result[0].result;
                if (cameraResult.success) {
                    this.cameraMonitoring = true;
                    this.cameraTabId = currentTab.id;
                    console.log('✅ Camera access granted - monitoring only');
                    
                    // NO ANALYSIS - Just keep camera on
                    console.log('📹 Camera is ON - no analysis running');
                } else {
                    console.log('❌ Camera access denied:', cameraResult.error);
                    this.cameraMonitoring = false;
                }
            } else {
                console.log('❌ Failed to get camera response');
                this.cameraMonitoring = false;
            }
            
        } catch (error) {
            console.log('❌ Camera monitoring setup failed:', error);
            this.cameraMonitoring = false;
        }
    }

    async startContinuousFrameCapture() {
        if (!this.cameraMonitoring) return;
        
        // Capture frames every 10 seconds using existing stream
        this.cameraInterval = setInterval(async () => {
            if (this.cameraMonitoring && this.sessionActive) {
                try {
                    const result = await chrome.scripting.executeScript({
                        target: { tabId: this.cameraTabId },
                        func: async () => {
                            try {
                                // Use existing video stream
                                const video = window.workspaceVideo;
                                const stream = window.workspaceCameraStream;
                                
                                if (!video || !stream) {
                                    return {
                                        success: false,
                                        error: 'Camera stream not available'
                                    };
                                }
                                
                                // Create canvas for frame capture
                                const canvas = document.createElement('canvas');
                                canvas.width = video.videoWidth || 1280;
                                canvas.height = video.videoHeight || 720;
                                const ctx = canvas.getContext('2d');
                                
                                // Draw current video frame
                                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                                
                                // Convert to base64
                                const imageData = canvas.toDataURL('image/jpeg', 0.8);
                                
                                return {
                                    success: true,
                                    imageData: imageData,
                                    timestamp: Date.now()
                                };
                                
                            } catch (error) {
                                return {
                                    success: false,
                                    error: error.message
                                };
                            }
                        }
                    });
                    
                    if (result && result[0] && result[0].result) {
                        const frameResult = result[0].result;
                        if (frameResult.success) {
                            // Analyze the frame
                            await this.analyzeCameraFrame(frameResult.imageData);
                        } else {
                            console.log('❌ Frame capture failed:', frameResult.error);
                        }
                    }
                } catch (error) {
                    console.log('❌ Frame capture failed:', error);
                }
            }
        }, 10000);
        
        console.log('📹 Continuous frame capture started - every 10 seconds');
    }

    async analyzeCameraFrame(imageData) {
        try {
            // Mock OpenCV analysis (in real implementation, this would send to backend)
            const timestamp = Date.now();
            
            // Simulate focus score based on time of day and random factors
            const hour = new Date().getHours();
            let focusScore = 70; // Base focus score
            
            // Lower focus during typical distraction times
            if (hour >= 13 && hour <= 15) focusScore -= 15; // Afternoon slump
            if (hour >= 20 && hour <= 22) focusScore -= 20; // Evening entertainment
            if (hour >= 0 && hour <= 6) focusScore -= 10; // Late night
            
            // Add some randomness
            focusScore += Math.random() * 20 - 10;
            focusScore = Math.max(0, Math.min(100, focusScore));
            
            // Simulate posture score
            let postureScore = 75; // Base posture score
            
            // Random posture variations
            const postureFactors = ['slouching', 'leaning', 'good posture', 'hunching'];
            const randomPosture = postureFactors[Math.floor(Math.random() * postureFactors.length)];
            
            switch (randomPosture) {
                case 'good posture':
                    postureScore = 85 + Math.random() * 10;
                    break;
                case 'slouching':
                    postureScore = 45 + Math.random() * 15;
                    break;
                case 'leaning':
                    postureScore = 60 + Math.random() * 10;
                    break;
                case 'hunching':
                    postureScore = 35 + Math.random() * 15;
                    break;
            }
            
            postureScore = Math.max(0, Math.min(100, postureScore));
            
            // Store scores
            this.focusScores.push(Math.round(focusScore));
            this.postureScores.push(Math.round(postureScore));
            
            // Keep only last 30 scores
            if (this.focusScores.length > 30) {
                this.focusScores = this.focusScores.slice(-30);
                this.postureScores = this.postureScores.slice(-30);
            }
            
            console.log('📊 Analysis results:', {
                focus: Math.round(focusScore),
                posture: Math.round(postureScore),
                avgFocus: this.getAverageScore(this.focusScores),
                avgPosture: this.getAverageScore(this.postureScores)
            });
            
        } catch (error) {
            console.log('❌ Camera frame analysis failed:', error);
        }
    }

    async stopCameraMonitoring() {
        try {
            console.log('📹 Attempting to stop camera monitoring...');
            
            // Stop frame capture interval first
            if (this.cameraInterval) {
                clearInterval(this.cameraInterval);
                this.cameraInterval = null;
                console.log('📹 Camera interval stopped');
            }
            
            // Force stop camera stream in content script
            if (this.cameraTabId) {
                console.log('📹 Stopping camera stream in tab:', this.cameraTabId);
                
                const result = await chrome.scripting.executeScript({
                    target: { tabId: this.cameraTabId },
                    func: () => {
                        try {
                            console.log('📹 Stopping camera stream in content script...');
                            
                            let stopped = false;
                            
                            // Stop the camera stream with multiple methods
                            if (window.workspaceCameraStream) {
                                console.log('📹 Found camera stream, stopping tracks...');
                                const tracks = window.workspaceCameraStream.getTracks();
                                tracks.forEach(track => {
                                    try {
                                        track.stop();
                                        console.log('📹 Track stopped:', track.kind, track.label, track.readyState);
                                    } catch (e) {
                                        console.log('📹 Error stopping track:', e.message);
                                    }
                                });
                                
                                // Force close the stream
                                try {
                                    window.workspaceCameraStream.getVideoTracks().forEach(track => track.stop());
                                } catch (e) {
                                    console.log('📹 Error force stopping video tracks:', e.message);
                                }
                                
                                window.workspaceCameraStream = null;
                                stopped = true;
                            } else {
                                console.log('📹 No camera stream found');
                            }
                            
                            // Clean up video element
                            if (window.workspaceVideo) {
                                console.log('📹 Cleaning up video element...');
                                try {
                                    window.workspaceVideo.pause();
                                    window.workspaceVideo.srcObject = null;
                                    window.workspaceVideo.remove();
                                } catch (e) {
                                    console.log('📹 Error cleaning up video:', e.message);
                                }
                                window.workspaceVideo = null;
                            }
                            
                            // Clean up any remaining objects
                            delete window.workspaceCameraStream;
                            delete window.workspaceVideo;
                            
                            console.log('📹 Camera cleanup completed. Stopped:', stopped);
                            
                            return {
                                success: true,
                                stopped: stopped,
                                message: stopped ? 'Camera stream stopped successfully' : 'No camera stream was active'
                            };
                            
                        } catch (error) {
                            console.log('❌ Failed to stop camera stream:', error);
                            return {
                                success: false,
                                error: error.message
                            };
                        }
                    }
                });
                
                if (result && result[0] && result[0].result) {
                    const stopResult = result[0].result;
                    console.log('📹 Camera stop result:', stopResult);
                }
            }
            
            // Always set monitoring to false
            this.cameraMonitoring = false;
            this.cameraTabId = null;
            
            console.log('📹 Camera monitoring stopped');
            
            // Clear camera scores
            this.focusScores = [];
            this.postureScores = [];
            
        } catch (error) {
            console.log('❌ Failed to stop camera monitoring:', error);
            // Still set monitoring to false even if cleanup fails
            this.cameraMonitoring = false;
            this.cameraTabId = null;
            this.focusScores = [];
            this.postureScores = [];
        }
    }

    async getCurrentTab() {
        try {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            return tabs[0] || null;
        } catch (error) {
            console.log('❌ Failed to get current tab:', error);
            return null;
        }
    }

    getAverageScore(scores) {
        if (scores.length === 0) return 0;
        const sum = scores.reduce((a, b) => a + b, 0);
        return Math.round(sum / scores.length);
    }

    getCameraStatus() {
        return {
            monitoring: this.cameraMonitoring,
            focusScores: this.focusScores.slice(-10), // Last 10 scores
            postureScores: this.postureScores.slice(-10), // Last 10 scores
            avgFocus: this.getAverageScore(this.focusScores),
            avgPosture: this.getAverageScore(this.postureScores),
            lastCheck: this.lastCameraCheck
        };
    }
}

// Initialize the monitor
new WorkSpaceMonitor();
