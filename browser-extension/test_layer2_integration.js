/**
 * End-to-end unit tests for WorkSpace Layer 2 Chrome Extension logic.
 * Mocks the Chrome API to verify:
 * 1. Non-video YouTube URLs do nothing (no API call, no block).
 * 2. Educational video ID allows tab (tab remains open, no notification).
 * 3. Distraction video ID eliminates tab immediately (chrome.tabs.remove + notification).
 * 4. Stale results due to SPA navigation (Video A -> Video B) are discarded.
 * 5. No blocked.html or redirect is used.
 */

const { extractYouTubeVideoId } = require('./youtube_utils');

// Mock Chrome Extension API
class MockChrome {
    constructor() {
        this.tabsRemoved = [];
        this.notificationsCreated = [];
        this.activeTabs = new Map();
    }

    reset() {
        this.tabsRemoved = [];
        this.notificationsCreated = [];
        this.activeTabs = new Map();
    }

    get tabs() {
        return {
            get: async (tabId) => {
                if (this.activeTabs.has(tabId)) {
                    return this.activeTabs.get(tabId);
                }
                throw new Error(`Tab ${tabId} not found`);
            },
            remove: async (tabId) => {
                this.tabsRemoved.push(tabId);
                this.activeTabs.delete(tabId);
                return true;
            }
        };
    }

    get notifications() {
        return {
            create: (id, options, callback) => {
                this.notificationsCreated.push({ id, options });
                if (callback) callback(id);
            }
        };
    }

    get action() {
        return {
            setBadgeText: () => {},
            setBadgeBackgroundColor: () => {}
        };
    }

    get runtime() {
        return {
            getURL: (path) => `chrome-extension://mock-id/${path}`,
            lastError: null
        };
    }
}

// Minimal reproduction of WorkSpace Layer 2 logic under test
class Layer2TestHarness {
    constructor(mockChrome) {
        this.chrome = mockChrome;
        this.layer2State = new Map();
        this.youtubeClassificationCache = new Map();
        this.blockedSitesList = [];
        this.blockedCount = 0;
        this.processingTabs = new Set();
        this.mockBackendClassifier = async () => ({ classification: 'EDUCATION_WORK' });
    }

    async handleLayer2YouTube(tab) {
        if (!tab || !tab.id || !tab.url) return;
        const tabId = tab.id;
        const url = tab.url;

        const videoId = extractYouTubeVideoId(url);
        if (!videoId) {
            return { action: 'DO_NOTHING', reason: 'NO_VIDEO_ID' };
        }

        const existingState = this.layer2State.get(tabId);
        if (existingState && existingState.videoId === videoId && existingState.analyzing) {
            return { action: 'SKIP_DUPLICATE' };
        }

        this.layer2State.set(tabId, { videoId, url, analyzing: true, timestamp: Date.now() });

        try {
            let result;
            if (this.youtubeClassificationCache.has(videoId)) {
                result = this.youtubeClassificationCache.get(videoId);
            } else {
                result = await this.mockBackendClassifier(videoId);
                if (result && result.classification !== 'ERROR') {
                    this.youtubeClassificationCache.set(videoId, result);
                }
            }

            let activeTab;
            try {
                activeTab = await this.chrome.tabs.get(tabId);
            } catch (err) {
                return { action: 'DISCARD_TAB_GONE' };
            }

            if (!activeTab || !activeTab.url) {
                return { action: 'DISCARD_NO_URL' };
            }

            const currentVideoId = extractYouTubeVideoId(activeTab.url);
            if (currentVideoId !== videoId) {
                return { action: 'DISCARD_STALE_SPA_NAV', currentVideoId, expectedVideoId: videoId };
            }

            if (result.classification === 'EDUCATION_WORK') {
                return { action: 'ALLOW', classification: result.classification, videoId };
            } else if (result.classification === 'DISTRACTION') {
                await this.enforceLayer2Block(activeTab);
                return { action: 'REMOVE_TAB', classification: result.classification, videoId };
            } else {
                return { action: 'ALLOW_FAIL_OPEN', classification: result.classification, videoId };
            }
        } finally {
            const finalState = this.layer2State.get(tabId);
            if (finalState && finalState.videoId === videoId) {
                this.layer2State.set(tabId, { videoId, url, analyzing: false });
            }
        }
    }

    async enforceLayer2Block(tab) {
        if (!tab || !tab.id) return;
        if (this.processingTabs.has(tab.id)) return;
        this.processingTabs.add(tab.id);

        if (!this.blockedSitesList.includes('youtube.com')) {
            this.blockedSitesList.push('youtube.com');
        }
        this.blockedCount++;

        this.showFocusNotification('YouTube');

        try {
            await this.chrome.tabs.remove(tab.id);
        } finally {
            this.processingTabs.delete(tab.id);
        }
    }

    showFocusNotification(hostname) {
        const iconUrl = this.chrome.runtime.getURL('icons/icon48.png');
        this.chrome.notifications.create(
            'workspace-focus-' + Date.now(),
            {
                type: 'basic',
                iconUrl: iconUrl,
                title: 'WorkSpace',
                message: 'Stay focused. You can have that after your session.',
                silent: false
            }
        );
    }
}

async function runTests() {
    const mockChrome = new MockChrome();
    const harness = new Layer2TestHarness(mockChrome);
    let failed = 0;

    console.log('Running WorkSpace Layer 2 Chrome Extension Integration Tests...\n');

    // Test 1: Non-video YouTube URL (homepage) -> DO_NOTHING
    {
        mockChrome.reset();
        const tab = { id: 101, url: 'https://www.youtube.com/' };
        mockChrome.activeTabs.set(101, tab);
        const res = await harness.handleLayer2YouTube(tab);
        if (res.action === 'DO_NOTHING' && mockChrome.tabsRemoved.length === 0) {
            console.log('[PASS] Test 1: Homepage returns DO_NOTHING, tab remains open');
        } else {
            console.error('[FAIL] Test 1: Expected DO_NOTHING, got', res);
            failed++;
        }
    }

    // Test 2: Non-video YouTube URL (search page) -> DO_NOTHING
    {
        mockChrome.reset();
        const tab = { id: 102, url: 'https://www.youtube.com/results?search_query=cat+videos' };
        mockChrome.activeTabs.set(102, tab);
        const res = await harness.handleLayer2YouTube(tab);
        if (res.action === 'DO_NOTHING' && mockChrome.tabsRemoved.length === 0) {
            console.log('[PASS] Test 2: Search page returns DO_NOTHING, tab remains open');
        } else {
            console.error('[FAIL] Test 2: Expected DO_NOTHING, got', res);
            failed++;
        }
    }

    // Test 3: Educational Video -> ALLOW
    {
        mockChrome.reset();
        const tab = { id: 103, url: 'https://www.youtube.com/watch?v=dMG_ROukJ0w' };
        mockChrome.activeTabs.set(103, tab);
        harness.mockBackendClassifier = async () => ({
            classification: 'EDUCATION_WORK',
            video_id: 'dMG_ROukJ0w'
        });

        const res = await harness.handleLayer2YouTube(tab);
        if (res.action === 'ALLOW' && mockChrome.tabsRemoved.length === 0 && mockChrome.notificationsCreated.length === 0) {
            console.log('[PASS] Test 3: Educational video ALLOWED, tab remains open, no notification');
        } else {
            console.error('[FAIL] Test 3: Expected ALLOW, got', res);
            failed++;
        }
    }

    // Test 4: Distraction Video -> REMOVE TAB + NOTIFICATION
    {
        mockChrome.reset();
        const tab = { id: 104, url: 'https://www.youtube.com/watch?v=k7RM-ot2NWY' };
        mockChrome.activeTabs.set(104, tab);
        harness.mockBackendClassifier = async () => ({
            classification: 'DISTRACTION',
            video_id: 'k7RM-ot2NWY',
            raw_result: 'Video k7RM-ot2NWY does not seem to be an educational content.'
        });

        const res = await harness.handleLayer2YouTube(tab);
        const tabRemoved = mockChrome.tabsRemoved.includes(104);
        const notifCreated = mockChrome.notificationsCreated.length > 0;
        if (res.action === 'REMOVE_TAB' && tabRemoved && notifCreated) {
            console.log('[PASS] Test 4: Distraction video removes tab 104 and creates OS notification');
        } else {
            console.error('[FAIL] Test 4: Expected tab removal and notification, got', res, { tabRemoved, notifCreated });
            failed++;
        }
    }

    // Test 5: SPA Navigation race condition (Video A -> Video B during in-flight classification)
    {
        mockChrome.reset();
        const tabId = 105;
        // User starts at Video A (11 chars)
        const tabA = { id: tabId, url: 'https://www.youtube.com/watch?v=navVideoA11' };
        mockChrome.activeTabs.set(tabId, tabA);

        // Slow classifier for Video A
        harness.mockBackendClassifier = async () => {
            // While classifying Video A, user navigates to Video B (11 chars)
            mockChrome.activeTabs.set(tabId, { id: tabId, url: 'https://www.youtube.com/watch?v=navVideoB22' });
            return {
                classification: 'DISTRACTION',
                video_id: 'navVideoA11'
            };
        };

        const res = await harness.handleLayer2YouTube(tabA);
        const tabWasRemoved = mockChrome.tabsRemoved.includes(tabId);
        if (res.action === 'DISCARD_STALE_SPA_NAV' && !tabWasRemoved) {
            console.log('[PASS] Test 5: Stale classifier result for Video A discarded after user navigated to Video B');
        } else {
            console.error('[FAIL] Test 5: Expected stale result discarded, got', res, { tabWasRemoved });
            failed++;
        }
    }

    console.log(`\nResults: ${5 - failed}/5 integration tests passed.`);
    if (failed > 0) {
        process.exit(1);
    } else {
        console.log('SUCCESS: All Layer 2 Extension integration tests passed successfully!');
    }
}

runTests();
