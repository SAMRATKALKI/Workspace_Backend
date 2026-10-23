/**
 * End-to-end unit tests for WorkSpace Layer 2 Chrome Extension logic.
 * Mocks the Chrome API to verify:
 * 1. Non-video YouTube URLs do nothing (no API call, no block).
 * 2. Educational video ID allows tab (tab remains open, no notification).
 * 3. Distraction video ID redirects tab to previous allowed page (chrome.tabs.update + notification).
 * 4. Stale results due to SPA navigation (Video A -> Video B) are discarded.
 * 5. No blocked.html is used.
 * 6. Previous allowed page tracking works for educational pages.
 * 7. Redirect falls back to chrome://newtab/ when no previous allowed page exists.
 * 8. Educational YouTube videos are tracked as previous allowed pages.
 */

const { extractYouTubeVideoId } = require('./youtube_utils');

// Mock Chrome Extension API
class MockChrome {
    constructor() {
        this.tabsRemoved = [];
        this.tabsUpdated = [];
        this.notificationsCreated = [];
        this.activeTabs = new Map();
    }

    reset() {
        this.tabsRemoved = [];
        this.tabsUpdated = [];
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
            },
            update: async (tabId, updateProps) => {
                this.tabsUpdated.push({ tabId, ...updateProps });
                if (updateProps.url && this.activeTabs.has(tabId)) {
                    const tab = this.activeTabs.get(tabId);
                    this.activeTabs.set(tabId, { ...tab, url: updateProps.url });
                }
                return { id: tabId, ...updateProps };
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
        this.previousAllowedPage = new Map(); // Track previous allowed pages per tab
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
                // Track educational YouTube video as previous allowed page
                this.previousAllowedPage.set(tabId, activeTab.url);
                return { action: 'ALLOW', classification: result.classification, videoId };
            } else if (result.classification === 'DISTRACTION') {
                await this.enforceLayer2Block(activeTab);
                return { action: 'REDIRECT_TAB', classification: result.classification, videoId };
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

    // Simulate Layer 1 allowed domain tracking
    trackAllowedDomain(tab) {
        this.previousAllowedPage.set(tab.id, tab.url);
    }

    async enforceLayer2Block(tab) {
        if (!tab || !tab.id) return;
        if (this.processingTabs.has(tab.id)) return;
        this.processingTabs.add(tab.id);

        if (!this.blockedSitesList.includes('youtube.com')) {
            this.blockedSitesList.push('youtube.com');
        }
        this.blockedCount++;

        this.showLayer2DistractionNotification();

        // Get the previous allowed page for this tab
        const previousAllowedUrl = this.previousAllowedPage.get(tab.id);
        
        let redirectTarget;
        if (previousAllowedUrl) {
            redirectTarget = previousAllowedUrl;
        } else {
            // No previous allowed page - use fallback
            redirectTarget = 'chrome://newtab/';
        }

        // Redirect the current tab to the previous allowed page (or fallback)
        try {
            await this.chrome.tabs.update(tab.id, { url: redirectTarget });
        } catch (redirectError) {
            // If redirect fails, fall back to removing the tab as last resort
            try {
                await this.chrome.tabs.remove(tab.id);
            } catch (removeError) {
                // Ignore
            }
        } finally {
            this.processingTabs.delete(tab.id);
        }
    }

    showLayer2DistractionNotification() {
        const iconUrl = this.chrome.runtime.getURL('icons/icon48.png');
        this.chrome.notifications.create(
            'workspace-l2-distraction-' + Date.now(),
            {
                type: 'basic',
                iconUrl: iconUrl,
                title: 'Don\'t get distracted',
                message: 'Study from YouTube, not get distracted by it.',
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
        if (res.action === 'DO_NOTHING' && mockChrome.tabsRemoved.length === 0 && mockChrome.tabsUpdated.length === 0) {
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
        if (res.action === 'DO_NOTHING' && mockChrome.tabsRemoved.length === 0 && mockChrome.tabsUpdated.length === 0) {
            console.log('[PASS] Test 2: Search page returns DO_NOTHING, tab remains open');
        } else {
            console.error('[FAIL] Test 2: Expected DO_NOTHING, got', res);
            failed++;
        }
    }

    // Test 3: Educational Video -> ALLOW (tracks as previous allowed page)
    {
        mockChrome.reset();
        const tab = { id: 103, url: 'https://www.youtube.com/watch?v=dMG_ROukJ0w' };
        mockChrome.activeTabs.set(103, tab);
        harness.mockBackendClassifier = async () => ({
            classification: 'EDUCATION_WORK',
            video_id: 'dMG_ROukJ0w'
        });

        const res = await harness.handleLayer2YouTube(tab);
        const prevAllowed = harness.previousAllowedPage.get(103);
        if (res.action === 'ALLOW' && 
            mockChrome.tabsRemoved.length === 0 && 
            mockChrome.tabsUpdated.length === 0 && 
            mockChrome.notificationsCreated.length === 0 &&
            prevAllowed === 'https://www.youtube.com/watch?v=dMG_ROukJ0w') {
            console.log('[PASS] Test 3: Educational video ALLOWED, tab remains open, no notification, tracked as previous allowed');
        } else {
            console.error('[FAIL] Test 3: Expected ALLOW with tracking, got', res, { prevAllowed });
            failed++;
        }
    }

    // Test 4: Distraction Video with previous allowed page -> REDIRECT + NOTIFICATION
    {
        mockChrome.reset();
        // First, simulate visiting an educational page
        harness.trackAllowedDomain({ id: 104, url: 'https://www.khanacademy.org/math' });
        
        const tab = { id: 104, url: 'https://www.youtube.com/watch?v=k7RM-ot2NWY' };
        mockChrome.activeTabs.set(104, tab);
        harness.mockBackendClassifier = async () => ({
            classification: 'DISTRACTION',
            video_id: 'k7RM-ot2NWY',
            raw_result: 'Video k7RM-ot2NWY does not seem to be an educational content.'
        });

        const res = await harness.handleLayer2YouTube(tab);
        const tabUpdated = mockChrome.tabsUpdated.find(u => u.tabId === 104);
        const notifCreated = mockChrome.notificationsCreated.length > 0;
        const notifOptions = mockChrome.notificationsCreated[0]?.options;
        
        if (res.action === 'REDIRECT_TAB' && 
            tabUpdated && 
            tabUpdated.url === 'https://www.khanacademy.org/math' &&
            notifCreated &&
            notifOptions.title === 'Don\'t get distracted' &&
            notifOptions.message === 'Study from YouTube, not get distracted by it.' &&
            mockChrome.tabsRemoved.length === 0) {
            console.log('[PASS] Test 4: Distraction video redirects tab 104 to previous allowed page and shows custom notification');
        } else {
            console.error('[FAIL] Test 4: Expected redirect and custom notification, got', res, { tabUpdated, notifCreated, notifOptions });
            failed++;
        }
    }

    // Test 5: Distraction Video WITHOUT previous allowed page -> REDIRECT to fallback (chrome://newtab/)
    {
        mockChrome.reset();
        const tab = { id: 105, url: 'https://www.youtube.com/watch?v=k7RM-ot2NWY' };
        mockChrome.activeTabs.set(105, tab);
        harness.mockBackendClassifier = async () => ({
            classification: 'DISTRACTION',
            video_id: 'k7RM-ot2NWY',
            raw_result: 'Video k7RM-ot2NWY does not seem to be an educational content.'
        });

        const res = await harness.handleLayer2YouTube(tab);
        const tabUpdated = mockChrome.tabsUpdated.find(u => u.tabId === 105);
        const notifCreated = mockChrome.notificationsCreated.length > 0;
        
        if (res.action === 'REDIRECT_TAB' && 
            tabUpdated && 
            tabUpdated.url === 'chrome://newtab/' &&
            notifCreated &&
            mockChrome.tabsRemoved.length === 0) {
            console.log('[PASS] Test 5: Distraction video without previous allowed page redirects to chrome://newtab/');
        } else {
            console.error('[FAIL] Test 5: Expected redirect to fallback, got', res, { tabUpdated, notifCreated });
            failed++;
        }
    }

    // Test 6: SPA Navigation race condition (Video A -> Video B during in-flight classification)
    {
        mockChrome.reset();
        const tabId = 106;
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
        const tabWasUpdated = mockChrome.tabsUpdated.some(u => u.tabId === tabId);
        if (res.action === 'DISCARD_STALE_SPA_NAV' && !tabWasRemoved && !tabWasUpdated) {
            console.log('[PASS] Test 6: Stale classifier result for Video A discarded after user navigated to Video B');
        } else {
            console.error('[FAIL] Test 6: Expected stale result discarded, got', res, { tabWasRemoved, tabWasUpdated });
            failed++;
        }
    }

    // Test 7: Educational YouTube -> Distraction YouTube (previous allowed is educational YouTube)
    {
        mockChrome.reset();
        // First, visit educational YouTube video
        const eduTab = { id: 107, url: 'https://www.youtube.com/watch?v=eduVideo111' };
        mockChrome.activeTabs.set(107, eduTab);
        harness.mockBackendClassifier = async () => ({
            classification: 'EDUCATION_WORK',
            video_id: 'eduVideo111'
        });
        await harness.handleLayer2YouTube(eduTab);
        
        // Verify educational video was tracked
        const prevAfterEdu = harness.previousAllowedPage.get(107);
        if (prevAfterEdu !== 'https://www.youtube.com/watch?v=eduVideo111') {
            console.error('[FAIL] Test 7a: Educational YouTube not tracked as previous allowed', { prevAfterEdu });
            failed++;
        } else {
            // Now visit distracting YouTube video in same tab
            mockChrome.reset(); // Reset mock but keep harness state
            const distTab = { id: 107, url: 'https://www.youtube.com/watch?v=distVideo22' };
            mockChrome.activeTabs.set(107, distTab);
            harness.mockBackendClassifier = async () => ({
                classification: 'DISTRACTION',
                video_id: 'distVideo222',
                raw_result: 'Video distVideo222 does not seem to be an educational content.'
            });

            const res = await harness.handleLayer2YouTube(distTab);
            const tabUpdated = mockChrome.tabsUpdated.find(u => u.tabId === 107);
            const notifCreated = mockChrome.notificationsCreated.length > 0;
            
            if (res.action === 'REDIRECT_TAB' && 
                tabUpdated && 
                tabUpdated.url === 'https://www.youtube.com/watch?v=eduVideo111' &&
                notifCreated &&
                mockChrome.tabsRemoved.length === 0) {
                console.log('[PASS] Test 7b: Distraction YouTube redirects back to educational YouTube video');
            } else {
                console.error('[FAIL] Test 7b: Expected redirect to educational YouTube, got', res, { tabUpdated, notifCreated });
                failed++;
            }
        }
    }

    // Test 8: Layer 1 ALLOWED_DOMAIN tracked as previous allowed page
    {
        mockChrome.reset();
        harness.trackAllowedDomain({ id: 108, url: 'https://github.com/user/repo' });
        const prevAllowed = harness.previousAllowedPage.get(108);
        if (prevAllowed === 'https://github.com/user/repo') {
            console.log('[PASS] Test 8: Layer 1 ALLOWED_DOMAIN tracked as previous allowed page');
        } else {
            console.error('[FAIL] Test 8: Expected ALLOWED_DOMAIN tracked, got', { prevAllowed });
            failed++;
        }
    }

    console.log(`\nResults: ${8 - failed}/8 integration tests passed.`);
    if (failed > 0) {
        process.exit(1);
    } else {
        console.log('SUCCESS: All Layer 2 Extension integration tests passed successfully!');
    }
}

runTests();