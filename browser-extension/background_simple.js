try {
    importScripts('youtube_utils.js');
} catch (e) {
    console.warn('[WorkSpace] importScripts(youtube_utils.js) failed or not in worker context:', e);
}

// Layer 2: chrome.storage.session key holding the per-tab educational YouTube restore targets.
// Stored as { [tabId]: { videoId, url, updatedAt } }.
const EDUCATIONAL_TARGETS_KEY = 'layer2EducationalRestoreTargets';
// Layer 2: fallback destination when the current tab has no usable educational target.
const LAYER2_FALLBACK_URL = 'https://www.youtube.com/';

class WorkSpaceMonitor {
    constructor() {
        this.sessionActive = false;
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
        console.log('🚀 Tab Monitor initialized');
        // Wire up listeners immediately so no Chrome event is missed, but only start
        // processing navigations once the persisted Layer 2 restore target is loaded.
        // This keeps the restore target from being read before it is restored.
        this.educationalRestoreTargetsReady
            .then(() => {
                this.setupMessageListeners();
                this.setupTabListeners();
                this.startSession(); // Auto-start session
                console.log('🚀 Tab monitor listening (Layer 2 restore target loaded)');
            })
            .catch((error) => {
                console.log('[Layer2] Restore target restore failed, continuing without it:', error && error.message);
                this.setupMessageListeners();
                this.setupTabListeners();
                this.startSession(); // Auto-start session
            });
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
     * In-browser badge feedback so a block is visible even if OS notifications
     * are suppressed (browser settings, focus mode, etc.).
     */
    updateActionBadge() {
        try {
            chrome.action.setBadgeText({
                text: String(this.blockedCount || 0)
            });
            chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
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
        console.log('[Layer2] Navigation detected');

        // 1. Extract video ID (Section 5, 6, 7)
        const videoId = typeof extractYouTubeVideoId === 'function'
            ? extractYouTubeVideoId(url)
            : null;

        if (!videoId) {
            console.log('[Layer2] YouTube page detected');
            console.log('[Layer2] No video ID');
            console.log('[Layer2] No Layer 2 classification');
            // Track YouTube homepage/search/channel as previous user activity
            this.previousUserActivity.set(tabId, { url: url, type: 'youtube_homepage', timestamp: Date.now() });
            console.log(`[Layer2] PREVIOUS_USER_ACTIVITY (homepage) updated for tab ${tabId}: ${url}`);
            // Refresh homepage context: only a real homepage sets it; search/channel/
            // playlist/feed pages clear it.
            this.updateYouTubeHomepageContext(tabId, url);
            return;
        }

        console.log('[Layer2] YouTube video detected');
        console.log(`[Layer2] Video ID: ${videoId}`);

        // Prevent duplicate concurrent classification for same tab & video ID
        const existingState = this.layer2State.get(tabId);
        if (existingState && existingState.videoId === videoId && existingState.analyzing) {
            console.log(`[Layer2] Video ${videoId} already being classified for tab ${tabId}, skipping duplicate`);
            return;
        }

        // Record analysis state for race condition handling (Section 22)
        this.layer2State.set(tabId, { videoId, url, analyzing: true, timestamp: Date.now() });

        console.log('[Layer2] Classification started');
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
                console.log(`[Layer2] Cache hit for video ${videoId}: ${result.classification}`);
            } else {
                console.log('[Layer2] Sending video ID to classifier');
                result = await this.classifyYouTubeWithBackend(videoId);
                if (result && result.classification !== 'ERROR') {
                    this.youtubeClassificationCache.set(videoId, result);
                }
            }

            // CRITICAL SPA NAVIGATION / RACE CONDITION CHECK:
            // Ensure the tab still exists and is still on the same video ID.
            let activeTab;
            try {
                activeTab = await chrome.tabs.get(tabId);
            } catch (err) {
                console.log('[Layer2] Stale classification ignored');
                this.reportLayer2Event({
                    event: 'STALE_RESULT',
                    video_id: videoId,
                    url,
                    tab_id: tabId,
                    reason: `TAB_UNAVAILABLE: ${err.message}`
                });
                return;
            }

            if (!activeTab || !activeTab.url) {
                console.log('[Layer2] Stale classification ignored');
                this.reportLayer2Event({
                    event: 'STALE_RESULT',
                    video_id: videoId,
                    url,
                    tab_id: tabId,
                    reason: 'TAB_URL_UNAVAILABLE'
                });
                return;
            }

            const currentVideoId = typeof extractYouTubeVideoId === 'function'
                ? extractYouTubeVideoId(activeTab.url)
                : null;

            if (currentVideoId !== videoId) {
                console.log('[Layer2] Stale classification ignored');
                this.reportLayer2Event({
                    event: 'STALE_RESULT',
                    video_id: videoId,
                    url,
                    tab_id: tabId,
                    reason: `NAVIGATED_TO:${activeTab.url}`
                });
                return;
            }

            // Category Mapping & Enforcement (Section 12, 13, 14, 20)
            if (result.classification === 'EDUCATION_WORK') {
                console.log('[Layer2] Classification result: EDUCATION_WORK');
                console.log('[Layer2] Enforcement action: ALLOW');
                // Record this educational video as the restore target for THIS tab only.
                // Reached only after the freshness checks above (tab exists + same video).
                if (this.storeEducationalTarget(tabId, videoId, activeTab.url)) {
                    const storedTarget = this.educationalRestoreTargets.get(tabId);
                    console.log(`[Layer2] Educational restore target updated for tab ${tabId}: ${storedTarget.url}`);
                    this.reportLayer2Event({
                        event: 'EDUCATION_STORED',
                        video_id: videoId,
                        url: storedTarget.url,
                        tab_id: tabId
                    });
                }
            } else if (result.classification === 'DISTRACTION') {
                console.log('[Layer2] Classification result: DISTRACTION');
                const currentTarget = this.educationalRestoreTargets.get(tabId);
                console.log(`[Layer2] Educational restore target for tab ${tabId}: ${currentTarget ? currentTarget.url : 'none'}`);
                console.log('[Layer2] Enforcement action: REDIRECT');
                this.reportLayer2Event({
                    event: 'DISTRACTION_DETECTED',
                    video_id: videoId,
                    url: activeTab.url,
                    tab_id: tabId
                });
                await this.enforceLayer2Block(activeTab, arrivedWithHomepageContext);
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
            const response = await fetch('http://localhost:8000/analyze/youtube', {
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
    async enforceLayer2Block(tab, arrivedWithHomepageContext) {
        if (!tab || !tab.id) return;
        if (this.processingTabs.has(tab.id)) {
            console.log('[Layer2] Redirect already in progress');
            return;
        }
        this.processingTabs.add(tab.id);

        try {
            // Never read restore targets before the persisted ones have been loaded.
            await this.educationalRestoreTargetsReady;

            if (!this.blockedSitesList.includes('youtube.com')) {
                this.blockedSitesList.push('youtube.com');
            }
            this.blockedCount++;
            this.lastBlockAt = Date.now();

            this.updateActionBadge();

            const distractionUrl = tab.url;
            const distractionVideoId = typeof extractYouTubeVideoId === 'function'
                ? extractYouTubeVideoId(distractionUrl)
                : undefined;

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
                console.log(`[Layer2] Homepage context active for tab ${tab.id} → restoring to ${redirectTarget} (educational target ignored)`);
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
                console.log(`[Layer2] No usable educational restore target for tab ${tab.id} (${fallbackReason}) → falling back to ${redirectTarget}`);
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
            console.log(`[Layer2] Redirect target: ${redirectTarget}`);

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
                console.log(`[Layer2] Redirecting tab ${tab.id} from ${tab.url} to ${redirectTarget}`);
                await chrome.tabs.update(tab.id, { url: redirectTarget });
                console.log('[Layer2] Redirect completed');
                // Report success ONLY after chrome.tabs.update() resolved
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

            fetch('http://localhost:8000/debug/layer2/event', {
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
            
            switch (message.type || message.action) {
                case 'start_session':
                case 'session_started':
                    this.startSession();
                    sendResponse({ success: true });
                    break;
                case 'session_stopped':
                    this.stopSession();
                    sendResponse({ success: true });
                    break;
                case 'start_camera':
                    // START CAMERA FROM WEBSITE BUTTON
                    this.startCameraMonitoring().then(() => {
                        sendResponse({ success: true });
                    }).catch(() => {
                        sendResponse({ success: false });
                    });
                    break;
                case 'stop_camera':
                    this.stopCameraMonitoring().then(() => {
                        sendResponse({ success: true });
                    }).catch(() => {
                        sendResponse({ success: false });
                    });
                    break;
                case 'start_session_with_camera':
                    // START SESSION + CAMERA FROM WEBSITE
                    this.startSession();
                    this.startCameraMonitoring().then(() => {
                        sendResponse({ success: true });
                    }).catch(() => {
                        sendResponse({ success: false });
                    });
                    break;
                case 'get_status':
                    return {
                        active: this.sessionActive,
                        startTime: this.startTime,
                        blockedCount: this.blockedCount,
                        currentTab: this.currentTab,
                        camera: this.getCameraStatus()
                    };    
                    break;
                case 'check_tab':
                    this.checkCurrentTab();
                    sendResponse({ success: true });
                    break;
                case 'to_background':
                    // Handle messages from dashboard
                    if (message.action === 'session_started') {
                        this.startSession();
                    } else if (message.action === 'session_stopped') {
                        this.stopSession();
                    }
                    sendResponse({ success: true });
                    break;
                case 'blocked_tab':
                    // Notify popup that a tab was blocked (for live UI feedback)
                    sendResponse({ success: true });
                    chrome.runtime.sendMessage({
                        type: 'tab_blocked',
                        hostname: message.hostname,
                        blockedCount: this.blockedCount
                    }).catch(() => {});
                    break;
                default:
                    console.log('🤷 Unknown message type:', message.type);
                    sendResponse({ success: false, error: 'Unknown message type' });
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
            if (tab.url && this.sessionActive) {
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
        if (!this.sessionActive) return;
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
            const response = await fetch('http://localhost:8000/analyze/tab', {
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

    async startSession() {
        try {
            this.sessionActive = true;
            this.startTime = Date.now();
            this.blockedCount = 0;
            
            // ONLY START SESSION - No auto-camera
            console.log('🚀 Session started - Tab monitoring active');
            console.log('📹 Camera will start only from website button');
            
        } catch (error) {
            console.log('❌ Failed to start session:', error);
        }
    }

    async stopSession() {
        try {
            this.sessionActive = false;
            
            // Save session data before stopping
            await this.saveSessionData();
            
            // Always stop camera when session ends
            await this.stopCameraMonitoring();
            
            // Clear all timers
            this.blockingTimers.forEach(timer => clearTimeout(timer));
            this.blockingTimers.clear();
            
            this.monitoringTimers.forEach(timer => clearTimeout(timer));
            this.monitoringTimers.clear();
            
            console.log('🛑 Session stopped');
            console.log('📹 Camera monitoring stopped');
            
        } catch (error) {
            console.log('❌ Failed to stop session:', error);
        }
    }

    async saveSessionData() {
        try {
            if (!this.startTime) return;
            
            const sessionData = {
                id: Date.now().toString(),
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
            
            // Get existing session data
            const existingData = await this.getStoredSessionData();
            existingData.push(sessionData);
            
            // Save to localStorage (accessible by analytics dashboard)
            await this.saveToLocalStorage('workspaceSessionData', existingData);
            
            console.log('💾 Session data saved:', sessionData);
            
        } catch (error) {
            console.log('❌ Failed to save session data:', error);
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
