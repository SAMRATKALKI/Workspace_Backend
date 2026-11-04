/**
 * Layer 2 per-tab educational restore-target tests.
 *
 * These exercise the REAL browser-extension/background_simple.js (loaded in a VM
 * with a mocked chrome API), not a reimplementation of its logic.
 *
 * Everything here is still a MOCK of the Chrome APIs. Real-browser verification
 * must be done manually by loading the unpacked extension.
 *
 * Run: node tests/layer2_restore_target.test.js
 */
const { bootWorker, createPersistentStore } = require('./layer2_harness');

const A = 'aaaaaaaaaaa'; // educational
const D = 'ddddddddddd'; // educational
const E = 'eeeeeeeeeee'; // educational
const B = 'bbbbbbbbbbb'; // distraction
const C = 'ccccccccccc'; // distraction
const F = 'fffffffffff'; // distraction
const watch = (id) => `https://www.youtube.com/watch?v=${id}`;
const HOMEPAGE = 'https://www.youtube.com/';
const STORE_KEY = 'layer2EducationalRestoreTargets';

let passed = 0;
let failed = 0;

function check(name, cond, extra) {
    if (cond) {
        console.log(`[PASS] ${name}`);
        passed++;
    } else {
        console.error(`[FAIL] ${name}`, extra !== undefined ? JSON.stringify(extra) : '');
        failed++;
    }
}

const enforceEvents = (w) =>
    w.reported.filter((e) =>
        ['ENFORCEMENT', 'ENFORCEMENT_SUCCESS', 'ENFORCEMENT_FAILED', 'ENFORCEMENT_SKIPPED'].includes(e.event)
    );

const targetFor = (w, tabId) => w.monitor.educationalRestoreTargets.get(tabId)?.videoId;
const stored = (store) => store.data[STORE_KEY] || {};
const lastUpdate = (w) => w.calls.update[w.calls.update.length - 1];

// 1. Tab 1 watches educational A -> distraction -> redirect to A
async function test_singleTabRedirect() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });

    await w.navigate(1, watch(A));
    check('1. target stored for tab 1 only', targetFor(w, 1) === A && w.monitor.educationalRestoreTargets.size === 1);
    check('1. EDUCATION_STORED carries tab_id 1', w.reported.find((e) => e.event === 'EDUCATION_STORED')?.tab_id === 1);

    await w.navigate(1, watch(B));
    check('1. redirected same tab to A', w.calls.update.length === 1 && w.calls.update[0].id === 1 && w.calls.update[0].url === watch(A), w.calls.update);
    check('1. no chrome:// destination', !w.calls.update.some((u) => u.url.startsWith('chrome://')), w.calls.update);
    check('1. ENFORCEMENT_SUCCESS reported', enforceEvents(w).some((e) => e.event === 'ENFORCEMENT_SUCCESS'));
}

// 2. Tab 2 watches educational B -> distraction -> redirect to B
async function test_secondTabOwnTarget() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [D]: 'EDUCATION_WORK', [C]: 'DISTRACTION' });
    await w.navigate(2, watch(D));
    await w.navigate(2, watch(C));
    check('2. tab 2 redirects to its own educational D', w.calls.update.length === 1 && w.calls.update[0].id === 2 && w.calls.update[0].url === watch(D), w.calls.update);
}

// 3. Tab 1 and Tab 2 keep independent targets
async function test_independentTargets() {
    const store = createPersistentStore();
    const w = await bootWorker(store, {
        [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [C]: 'DISTRACTION',
    });
    await w.navigate(1, watch(A));
    await w.navigate(2, watch(D));
    check('3. two independent targets held', targetFor(w, 1) === A && targetFor(w, 2) === D, [...w.monitor.educationalRestoreTargets]);

    await w.navigate(1, watch(B));
    check('3. tab 1 -> A', lastUpdate(w).id === 1 && lastUpdate(w).url === watch(A), w.calls.update);
    await w.navigate(2, watch(C));
    check('3. tab 2 -> D', lastUpdate(w).id === 2 && lastUpdate(w).url === watch(D), w.calls.update);
    check('3. tab 2 target unaffected by tab 1 activity', targetFor(w, 2) === D);
    check('3. tab 1 target unaffected by tab 2 activity', targetFor(w, 1) === A);
}

// 4. Tab with no target -> distraction -> YouTube homepage
async function test_noTargetFallsBackToHomepage() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });
    await w.navigate(3, watch(B));

    check('4. redirected to YouTube homepage', w.calls.update.length === 1 && w.calls.update[0].url === HOMEPAGE, w.calls.update);
    check('4. not chrome://newtab/', !w.calls.update.some((u) => u.url.startsWith('chrome://')), w.calls.update);
    const skipped = w.reported.find((e) => e.event === 'ENFORCEMENT_SKIPPED');
    check('4. ENFORCEMENT_SKIPPED reason NO_EDUCATIONAL_YOUTUBE_TARGET', skipped?.reason === 'NO_EDUCATIONAL_YOUTUBE_TARGET', skipped);
    check('4. ENFORCEMENT_SUCCESS reported', enforceEvents(w).some((e) => e.event === 'ENFORCEMENT_SUCCESS'));
}

// 5. Invalid stored target -> homepage + target removed
async function test_invalidStoredTargetRemoved() {
    const store = createPersistentStore();
    store.data[STORE_KEY] = {
        1: { videoId: 'x', url: 'chrome://newtab/', updatedAt: Date.now() },
        2: { videoId: A, url: watch(A), updatedAt: Date.now() },
    };
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });

    check('5. invalid entry rejected on restore', targetFor(w, 1) === undefined, [...w.monitor.educationalRestoreTargets]);
    check('5. valid entry restored alongside it', targetFor(w, 2) === A);
    check('5. invalid entry removed from storage', !('1' in stored(store)) && '2' in stored(store), store.data[STORE_KEY]);

    await w.navigate(1, watch(B));
    check('5. tab 1 falls back to homepage', lastUpdate(w).url === HOMEPAGE, w.calls.update);
}

// 5b. Target becomes invalid at enforcement time -> cleared + homepage
async function test_invalidTargetAtEnforcementCleared() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });
    // Corrupt the in-memory target directly (simulates tampering after store).
    w.monitor.educationalRestoreTargets.set(1, { videoId: 'zzz', url: 'not-a-url', updatedAt: Date.now() });

    await w.navigate(1, watch(B));
    check('5b. invalid in-memory target -> homepage', lastUpdate(w).url === HOMEPAGE, w.calls.update);
    check('5b. invalid target cleared from tab', targetFor(w, 1) === undefined);
    check('5b. cleared map persisted', !('1' in stored(store)), store.data[STORE_KEY]);
}

// 6. Target equals distracting video -> homepage
async function test_targetIsCurrentVideo() {
    const store = createPersistentStore();
    // B is both the stored target and the distraction.
    store.data[STORE_KEY] = { 1: { videoId: B, url: watch(B), updatedAt: Date.now() } };
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });

    await w.navigate(1, watch(B));
    check('6. redirects to homepage when target == distraction', lastUpdate(w).url === HOMEPAGE, w.calls.update);
    check('6. reason TARGET_IS_CURRENT_VIDEO', w.reported.find((e) => e.event === 'ENFORCEMENT_SKIPPED')?.reason === 'TARGET_IS_CURRENT_VIDEO');
}

// 7. Distraction does not overwrite target
async function test_distractionDoesNotOverwrite() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [C]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    check('7. target still A after distraction B', targetFor(w, 1) === A);
    await w.navigate(1, watch(C));
    check('7. target still A after distraction C', targetFor(w, 1) === A);
    check('7. both distractions redirected to A', w.calls.update.map((u) => u.url).join(',') === `${watch(A)},${watch(A)}`, w.calls.update);
}

// 8. Classification error does not overwrite target
async function test_errorDoesNotOverwrite() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'ERROR' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    check('8. target unchanged after classification error', targetFor(w, 1) === A);
    check('8. no redirect on error (fail-open)', w.calls.update.length === 0, w.calls.update);
    check('8. CLASSIFICATION_ERROR reported', w.reported.some((e) => e.event === 'CLASSIFICATION_ERROR'));
}

// 9. Stale educational classification cannot overwrite newer target
async function test_staleDoesNotOverwrite() {
    const store = createPersistentStore();
    let releaseD;
    const delayD = (videoId) => (videoId === D ? new Promise((r) => { releaseD = r; }) : Promise.resolve());
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK', [E]: 'EDUCATION_WORK' }, { classifierDelay: delayD });

    await w.navigate(1, watch(A));
    check('9. baseline target A', targetFor(w, 1) === A);

    // Start classifying D for tab 1 but do not await.
    w.tabs.set(1, { id: 1, url: watch(D) });
    const pendingD = w.monitor.handleLayer2YouTube(w.tabs.get(1));

    // User moves on to E, which completes first.
    w.tabs.set(1, { id: 1, url: watch(E) });
    await w.monitor.handleLayer2YouTube(w.tabs.get(1));
    check('9. newer educational E stored', targetFor(w, 1) === E);

    // Now the stale D result arrives.
    releaseD();
    await pendingD;

    check('9. stale D did not overwrite E', targetFor(w, 1) === E, w.monitor.educationalRestoreTargets.get(1));
    check('9. STALE_RESULT reported for D', w.reported.some((e) => e.event === 'STALE_RESULT' && e.video_id === D));
}

// 10. Closing Tab 1 removes only Tab 1's target
async function test_tabCloseRemovesOnlyItsTarget() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK' });
    await w.navigate(1, watch(A));
    await w.navigate(2, watch(D));
    await w.monitor.educationalTargetsWriteChain;

    w.listeners.onRemoved.forEach((fn) => fn(1, { isWindowClosing: false, windowId: 1 }));
    await w.monitor.educationalTargetsWriteChain;

    check('10. tab 1 target removed', targetFor(w, 1) === undefined);
    check('10. tab 2 target kept', targetFor(w, 2) === D);
    check('10. storage reflects removal', !('1' in stored(store)) && stored(store)['2']?.videoId === D, store.data[STORE_KEY]);
}

// 11. Restart restores targets for multiple tabs
async function test_restartRestoresMultiple() {
    const store = createPersistentStore();
    const w1 = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK' });
    await w1.navigate(1, watch(A));
    await w1.navigate(2, watch(D));
    await w1.monitor.educationalTargetsWriteChain;
    check('11. both persisted', stored(store)['1']?.videoId === A && stored(store)['2']?.videoId === D, store.data[STORE_KEY]);

    // Service-worker termination.
    const w2 = await bootWorker(store, { [B]: 'DISTRACTION', [C]: 'DISTRACTION' });
    check('11. after restart tab 1 -> A', targetFor(w2, 1) === A);
    check('11. after restart tab 2 -> D', targetFor(w2, 2) === D);

    await w2.navigate(2, watch(C));
    check('11. post-restart redirect uses tab 2 own target', lastUpdate(w2).url === watch(D), w2.calls.update);
    await w2.navigate(1, watch(B));
    check('11. post-restart redirect uses tab 1 own target', lastUpdate(w2).url === watch(A), w2.calls.update);
}

// 12. A new tab does not inherit another tab's target
async function test_newTabDoesNotInherit() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [F]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(5, watch(F));
    check('12. new tab does not inherit target', targetFor(w, 5) === undefined);
    check('12. new tab falls back to homepage', lastUpdate(w).url === HOMEPAGE && lastUpdate(w).id === 5, w.calls.update);
    check('12. original tab keeps its target', targetFor(w, 1) === A);
}

// 13. Concurrent educational classifications in different tabs
async function test_concurrentDifferentTabs() {
    const store = createPersistentStore();
    let releaseSlow;
    const delay = (videoId) => (videoId === A ? new Promise((r) => { releaseSlow = r; }) : Promise.resolve());
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK' }, { classifierDelay: delay });

    w.tabs.set(1, { id: 1, url: watch(A) });
    const pendingA = w.monitor.handleLayer2YouTube(w.tabs.get(1)); // slow
    await w.navigate(2, watch(D));                                   // fast, completes first
    releaseSlow();
    await pendingA;
    await w.monitor.educationalTargetsWriteChain;

    check('13. both tabs have correct in-memory targets', targetFor(w, 1) === A && targetFor(w, 2) === D);
    check('13. storage has both, no lost update',
        stored(store)['1']?.videoId === A && stored(store)['2']?.videoId === D, store.data[STORE_KEY]);
}

// 14. Storage write failure is diagnosed and does not break in-memory enforcement
async function test_storageFailure() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    store.failWrites = true;

    await w.navigate(1, watch(A));
    const persistedOk = await w.monitor.persistEducationalTargets();
    check('14. persist reports failure (does not claim success)', persistedOk === false);
    check('14. failure reported via diagnostics', w.reported.some((e) => e.reason === 'RESTORE_TARGET_PERSIST_FAILED'), w.reported);
    check('14. in-memory target still set', targetFor(w, 1) === A);
    check('14. nothing written to storage', !(STORE_KEY in store.data), store.data);
    check('14. resync flag raised', w.monitor.educationalTargetsNeedsResync === true);

    // Enforcement must still work entirely from memory.
    await w.navigate(1, watch(B));
    check('14. enforcement still redirects to A despite storage failure', lastUpdate(w).url === watch(A), w.calls.update);

    // Recover: next successful write re-syncs the full map.
    store.failWrites = false;
    const recovered = await w.monitor.persistEducationalTargets();
    check('14. recovery write succeeds', recovered === true);
    check('14. recovered storage matches memory', stored(store)['1']?.videoId === A, store.data[STORE_KEY]);
    check('14. resync flag cleared', w.monitor.educationalTargetsNeedsResync === false);
}

// 15. Redirect-generated events do not create redirect loops
async function test_noRedirectLoop() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    const before = w.calls.update.length;

    // Chrome emits onUpdated for the redirect we performed.
    const redirected = { id: 1, url: watch(A) };
    w.tabs.set(1, redirected);
    await w.monitor.handleTabChange(redirected); // changeInfo.url
    await w.monitor.handleTabChange(redirected); // changeInfo.status === 'complete'

    check('15. no extra redirect from redirect-generated navigation', w.calls.update.length === before, w.calls.update);
    check('15. target still A', targetFor(w, 1) === A);
}

// Extra: the homepage fallback must never come from generic browsing state
async function test_noGenericFallbackSources() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });
    await w.navigate(1, 'https://www.youtube.com/');
    await w.navigate(1, 'https://www.youtube.com/results?search_query=cats');
    await w.navigate(1, 'https://github.com/some/repo');
    await w.navigate(1, watch(B));

    check('16. generic activity never used as target', w.calls.update.length === 1 && w.calls.update[0].url === HOMEPAGE, w.calls.update);
}

// Extra: homepage-context rules

// 17. Educational A -> YouTube homepage -> distracting B -> redirect to homepage (NOT A)
async function test_homepageContextPriority() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    check('17. educational target A stored', targetFor(w, 1) === A);

    await w.navigate(1, 'https://www.youtube.com/');
    check('17. homepage context recorded for tab 1', w.monitor.youtubeHomepageContext.has(1));

    await w.navigate(1, watch(B));
    check('17. redirects to homepage, not educational A', lastUpdate(w).url === HOMEPAGE, w.calls.update);
    check('17. educational target A is preserved (not cleared)', targetFor(w, 1) === A);
}

// 18. Educational A -> distracting B directly -> redirect to A
async function test_noHomepageUsesEducationalTarget() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    check('18. redirects to educational A', lastUpdate(w).url === watch(A), w.calls.update);
    check('18. homepage context not set', !w.monitor.youtubeHomepageContext.has(1));
}

// 19. Homepage context in Tab 1 does not affect Tab 2
async function test_homepageContextPerTab() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [C]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(2, watch(D));

    await w.navigate(1, 'https://www.youtube.com/');
    check('19. tab 1 has homepage context', w.monitor.youtubeHomepageContext.has(1));
    check('19. tab 2 has no homepage context', !w.monitor.youtubeHomepageContext.has(2));

    await w.navigate(2, watch(C));
    check('19. tab 2 still restores to its educational D', lastUpdate(w).url === watch(D), w.calls.update);

    await w.navigate(1, watch(B));
    check('19. tab 1 restores to homepage', lastUpdate(w).url === HOMEPAGE, w.calls.update);
}

// 20. Homepage context takes priority over a stored educational target
async function test_homepagePriorityExplicit() {
    const store = createPersistentStore();
    store.data[STORE_KEY] = { 1: { videoId: A, url: watch(A), updatedAt: Date.now() } };
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });
    check('20. educational target restored from storage', targetFor(w, 1) === A);
    await w.navigate(1, 'https://www.youtube.com/');
    await w.navigate(1, watch(B));
    check('20. homepage wins over stored educational target', lastUpdate(w).url === HOMEPAGE, w.calls.update);
}

// 21-23. Non-homepage YouTube pages are not homepage context
async function test_nonHomepagePagesAreNotContext() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    const pages = {
        search: 'https://www.youtube.com/results?search_query=cats',
        channel: 'https://www.youtube.com/@fireship',
        playlist: 'https://www.youtube.com/playlist?list=PL123',
    };
    await w.navigate(1, watch(A));
    for (const [label, url] of Object.entries(pages)) {
        await w.navigate(1, url);
        check(`21-23. ${label} page is not homepage context`, !w.monitor.youtubeHomepageContext.has(1));
    }
    await w.navigate(1, watch(B));
    check('21-23. restores to educational A, not homepage', lastUpdate(w).url === watch(A), w.calls.update);
}

// 24. Stale homepage context is not used after navigating elsewhere
async function test_staleHomepageContextCleared() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, 'https://www.youtube.com/');
    check('24. homepage context set', w.monitor.youtubeHomepageContext.has(1));

    await w.navigate(1, 'https://www.youtube.com/results?search_query=cats');
    check('24. search page cleared homepage context', !w.monitor.youtubeHomepageContext.has(1));

    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    check('24. restores to educational A (stale homepage ignored)', lastUpdate(w).url === watch(A), w.calls.update);
}

// 24b. Leaving for a non-YouTube page also clears homepage context
async function test_homepageClearedByLeavingYouTube() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, 'https://www.youtube.com/');
    await w.navigate(1, 'https://github.com/some/repo');
    check('24b. leaving YouTube cleared homepage context', !w.monitor.youtubeHomepageContext.has(1));
    await w.navigate(1, watch(B));
    check('24b. restores to educational A', lastUpdate(w).url === watch(A), w.calls.update);
}

// 25. Rapid homepage -> video navigation
async function test_rapidHomepageToVideo() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    // onUpdated can fire several times per navigation (url, then complete).
    await w.navigate(1, 'https://www.youtube.com/');
    await w.navigate(1, 'https://www.youtube.com/');
    await w.navigate(1, watch(B));
    await w.navigate(1, watch(B));
    const before = w.calls.update.length;
    // First redirect goes to the homepage; a second observation of the same distracting
    // video during that redirect may follow, so assert on the destination that matters.
    check('25. rapid homepage->video restores to homepage', w.calls.update.some((u) => u.url === HOMEPAGE), w.calls.update);
    check('25. first redirect is the homepage', w.calls.update[0].url === HOMEPAGE, w.calls.update);
    check('25. at least one redirect occurred', before >= 1, w.calls.update);
}

// 26. Stale classification does not overwrite newer homepage navigation context
async function test_staleClassificationKeepsLatestContext() {
    const store = createPersistentStore();
    let releaseB;
    const delayB = (videoId) => (videoId === B ? new Promise((r) => { releaseB = r; }) : Promise.resolve());
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' }, { classifierDelay: delayB });

    await w.navigate(1, watch(A));
    // Start classifying B from a direct navigation (no homepage context).
    w.tabs.set(1, { id: 1, url: watch(B) });
    const pendingB = w.monitor.handleLayer2YouTube(w.tabs.get(1));

    // While B classifies, the user goes to the homepage, then back to B.
    await w.navigate(1, 'https://www.youtube.com/');
    check('26. homepage context current while classification in flight', w.monitor.youtubeHomepageContext.has(1));

    releaseB();
    await pendingB;

    // Classification is stale (video id no longer matches B if tab moved) OR matches;
    // either way nothing may clobber the current context.
    check('26. latest context preserved', w.monitor.youtubeHomepageContext.has(1));
}

// 27. Redirect-generated events do not loop or flip the destination
async function test_homepageRedirectNoLoop() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, 'https://www.youtube.com/');
    await w.navigate(1, watch(B));
    const before = w.calls.update.length;
    check('27. redirected to homepage once', lastUpdate(w).url === HOMEPAGE, w.calls.update);

    // Chrome emits onUpdated for the redirect we just performed.
    const redirected = { id: 1, url: HOMEPAGE };
    w.tabs.set(1, redirected);
    await w.monitor.handleTabChange(redirected);
    await w.monitor.handleTabChange(redirected);
    check('27. no extra redirect after landing on homepage', w.calls.update.length === before, w.calls.update);
    check('27. homepage context still set after landing', w.monitor.youtubeHomepageContext.has(1));
}

// 28. Homepage URL equivalence
async function test_homepageUrlVariants() {
    const store = createPersistentStore();
    const w = await bootWorker(store, {});
    const m = w.monitor;
    const positives = ['https://www.youtube.com/', 'https://www.youtube.com', 'http://youtube.com/', 'https://m.youtube.com/'];
    const negatives = [
        'https://www.youtube.com/results?search_query=cats',
        'https://www.youtube.com/@fireship',
        'https://www.youtube.com/playlist?list=PL123',
        'https://www.youtube.com/watch?v=aaaaaaaaaaa',
        'https://www.youtube.com/feed/subscriptions',
        'https://www.youtube.com/shorts/aaaaaaaaaaa',
        'https://www.youtube.com/?search_query=cats',
        'https://example.com/',
        '',
    ];
    check('28. homepage variants recognised', positives.every((u) => m.isYouTubeHomepageUrl(u) === true), positives.filter((u) => !m.isYouTubeHomepageUrl(u)));
    check('28. non-homepage URLs rejected', negatives.every((u) => m.isYouTubeHomepageUrl(u) === false), negatives.filter((u) => m.isYouTubeHomepageUrl(u)));
}

async function main() {
    console.log('Layer 2 per-tab restore target + homepage context tests (REAL background_simple.js, mocked chrome API)\n');
    const suite = [
        test_singleTabRedirect,
        test_secondTabOwnTarget,
        test_independentTargets,
        test_noTargetFallsBackToHomepage,
        test_invalidStoredTargetRemoved,
        test_invalidTargetAtEnforcementCleared,
        test_targetIsCurrentVideo,
        test_distractionDoesNotOverwrite,
        test_errorDoesNotOverwrite,
        test_staleDoesNotOverwrite,
        test_tabCloseRemovesOnlyItsTarget,
        test_restartRestoresMultiple,
        test_newTabDoesNotInherit,
        test_concurrentDifferentTabs,
        test_storageFailure,
        test_noRedirectLoop,
        test_noGenericFallbackSources,
        test_homepageContextPriority,
        test_noHomepageUsesEducationalTarget,
        test_homepageContextPerTab,
        test_homepagePriorityExplicit,
        test_nonHomepagePagesAreNotContext,
        test_staleHomepageContextCleared,
        test_homepageClearedByLeavingYouTube,
        test_rapidHomepageToVideo,
        test_staleClassificationKeepsLatestContext,
        test_homepageRedirectNoLoop,
        test_homepageUrlVariants,
    ];
    for (const t of suite) {
        try {
            await t();
        } catch (error) {
            console.error(`[FAIL] ${t.name} threw:`, error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : error);
            failed++;
        }
    }
    console.log(`\nResults: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
}

main();
