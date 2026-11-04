/**
 * Layer 2 educational restore-target tests.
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
const B = 'bbbbbbbbbbb'; // distraction
const C = 'ccccccccccc'; // distraction
const D = 'ddddddddddd'; // educational
const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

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

function enforceEvents(w) {
    return w.reported.filter((e) =>
        ['ENFORCEMENT', 'ENFORCEMENT_SUCCESS', 'ENFORCEMENT_FAILED', 'ENFORCEMENT_SKIPPED'].includes(e.event)
    );
}

async function test_educationThenDistraction_sameTab() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });

    await w.navigate(1, watch(A));
    const stored = w.reported.find((e) => e.event === 'EDUCATION_STORED');
    check('1. EDUCATION_STORED emitted with video A', stored && stored.video_id === A && stored.url === watch(A), stored);
    check('1. redirect target held in memory', w.monitor.educationalRestoreTarget?.videoId === A);

    await w.navigate(1, watch(B));
    check('1. redirected to educational A', w.calls.update.length === 1 && w.calls.update[0].url === watch(A), w.calls.update);
    check('1. redirected the SAME tab', w.calls.update[0]?.id === 1, w.calls.update);
    check('1. never redirected to chrome://newtab/', !w.calls.update.some((u) => u.url.startsWith('chrome://')), w.calls.update);
    check('1. ENFORCEMENT_SUCCESS reported', enforceEvents(w).some((e) => e.event === 'ENFORCEMENT_SUCCESS'), enforceEvents(w));
}

async function test_restartBetweenEducationAndDistraction() {
    const store = createPersistentStore();
    const w1 = await bootWorker(store, { [A]: 'EDUCATION_WORK' });
    await w1.navigate(1, watch(A));
    check('2. target persisted to chrome.storage.session', store.data.layer2EducationalRestoreTarget?.videoId === A, store.data);

    // Service-worker termination: discard worker 1 entirely, keep the session store.
    const w2 = await bootWorker(store, { [B]: 'DISTRACTION' });
    check('2. restored target after restart', w2.monitor.educationalRestoreTarget?.videoId === A, w2.monitor.educationalRestoreTarget);

    await w2.navigate(1, watch(B));
    check('2. after restart, distraction redirects to A', w2.calls.update.length === 1 && w2.calls.update[0].url === watch(A), w2.calls.update);
}

async function test_newerEducationWins() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(D));
    check('3. target updated to newest educational video D', w.monitor.educationalRestoreTarget?.videoId === D);
    await w.navigate(1, watch(B));
    check('3. redirects to D (not A)', w.calls.update.length === 1 && w.calls.update[0].url === watch(D), w.calls.update);
}

async function test_distractionDoesNotOverwriteTarget() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [C]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    check('4. target still A after first distraction', w.monitor.educationalRestoreTarget?.videoId === A);
    await w.navigate(1, watch(C));
    check('4. target still A after second distraction', w.monitor.educationalRestoreTarget?.videoId === A);
    check('4. both distractions redirected to A', w.calls.update.length === 2 && w.calls.update.every((u) => u.url === watch(A)), w.calls.update);
}

async function test_freshTabNoTarget() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });
    await w.navigate(7, watch(B));
    const skipped = w.reported.find((e) => e.event === 'ENFORCEMENT_SKIPPED');
    check('5. ENFORCEMENT_SKIPPED with NO_EDUCATIONAL_YOUTUBE_TARGET', skipped?.reason === 'NO_EDUCATIONAL_YOUTUBE_TARGET', skipped);
    check('5. no chrome.tabs.update call at all', w.calls.update.length === 0, w.calls.update);
    check('5. no tab removed', w.calls.remove.length === 0);
    check('5. no ENFORCEMENT_SUCCESS', !w.reported.some((e) => e.event === 'ENFORCEMENT_SUCCESS'));
}

async function test_classificationErrorKeepsTarget() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'ERROR' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    check('6. target unchanged after classification error', w.monitor.educationalRestoreTarget?.videoId === A);
    check('6. no redirect on classification error (fail-open)', w.calls.update.length === 0, w.calls.update);
    check('6. CLASSIFICATION_ERROR emitted', w.reported.some((e) => e.event === 'CLASSIFICATION_ERROR'));
}

async function test_staleEducationalResultDoesNotOverwrite() {
    const store = createPersistentStore();
    // Video D classification is slow: the user navigates away to B before it returns.
    let releaseD;
    const delayD = (videoId) =>
        videoId === D ? new Promise((r) => { releaseD = r; }) : Promise.resolve();

    const w = await bootWorker(
        store,
        { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK', [B]: 'DISTRACTION' },
        { classifierDelay: delayD }
    );

    await w.navigate(1, watch(A));
    check('7. baseline target is A', w.monitor.educationalRestoreTarget?.videoId === A);

    // Kick off education D but do not await it.
    w.tabs.set(1, { id: 1, url: watch(D) });
    const pendingD = w.monitor.handleLayer2YouTube(w.tabs.get(1));

    // User navigates to distraction B while D is still classifying.
    w.tabs.set(1, { id: 1, url: watch(B) });
    const pendingB = w.monitor.handleLayer2YouTube(w.tabs.get(1));
    await pendingB;

    // Now let the stale D result arrive.
    releaseD();
    await pendingD;

    check('7. stale education D did NOT overwrite target', w.monitor.educationalRestoreTarget?.videoId === A, w.monitor.educationalRestoreTarget);
    check('7. STALE_RESULT reported for D', w.reported.some((e) => e.event === 'STALE_RESULT' && e.video_id === D), w.reported);
    check('7. distraction B redirected to A', w.calls.update.length >= 1 && w.calls.update[0].url === watch(A), w.calls.update);
    check('7. never redirected to stale D', !w.calls.update.some((u) => u.url === watch(D)), w.calls.update);
}

async function test_rapidAlternation() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [D]: 'EDUCATION_WORK' });
    // Educational A -> distraction B -> educational D -> distraction B again
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    await w.navigate(1, watch(D));
    await w.navigate(1, watch(B));
    check('8. final target is D', w.monitor.educationalRestoreTarget?.videoId === D);
    check('8. redirects were A then D', w.calls.update.map((u) => u.url).join(',') === `${watch(A)},${watch(D)}`, w.calls.update);
    check('8. every redirect went to an educational video', w.calls.update.every((u) => [watch(A), watch(D)].includes(u.url)), w.calls.update);
}

async function test_multiTabScope() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    // Distraction opened in a DIFFERENT tab still restores to the global educational target.
    await w.navigate(2, watch(B));
    check('9. distraction in other tab redirects to global educational A', w.calls.update.length === 1 &&
        w.calls.update[0].id === 2 && w.calls.update[0].url === watch(A), w.calls.update);
}

async function test_tabClosedDuringClassification() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [C]: 'DISTRACTION' });
    await w.navigate(1, watch(A));

    // Tab 1 closes while B is being classified for it.
    w.tabs.set(1, { id: 1, url: watch(B) });
    const pending = w.monitor.handleLayer2YouTube(w.tabs.get(1));
    w.tabs.delete(1);
    w.listeners.onRemoved.forEach((fn) => fn(1, { isWindowClosing: false, windowId: 1 }));
    await pending;

    check('10. no redirect attempted for closed tab', w.calls.update.length === 0, w.calls.update);
    check('10. tab close handled safely (no throw)', true);
    check('10. processingTabs not stuck for closed tab', !w.monitor.processingTabs.has(1));

    // Distraction in a live tab still works afterwards.
    await w.navigate(2, watch(C));
    check('10. later distraction in live tab still redirects to A', w.calls.update.length === 1 && w.calls.update[0].url === watch(A), w.calls.update);
}

async function test_redirectGeneratedNavigationIsSafe() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'DISTRACTION' });
    await w.navigate(1, watch(A));
    await w.navigate(1, watch(B));
    const updatesAfterFirst = w.calls.update.length;

    // Simulate the onUpdated events Chrome emits for the redirect we just performed.
    const redirectedTab = { id: 1, url: watch(A) };
    w.tabs.set(1, redirectedTab);
    await w.monitor.handleTabChange(redirectedTab); // changeInfo.url
    await w.monitor.handleTabChange(redirectedTab); // changeInfo.status === 'complete'

    check('9b. redirect-generated navigation did not cause another redirect', w.calls.update.length === updatesAfterFirst, w.calls.update);
    check('9b. target still A after redirect navigation', w.monitor.educationalRestoreTarget?.videoId === A);
}

async function test_noTargetNeverSelectsOtherSources() {
    const store = createPersistentStore();
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });

    // Populate the legacy fallback state that must NOT drive Layer 2 anymore.
    await w.navigate(1, 'https://www.youtube.com/');                         // previousUserActivity (homepage)
    await w.navigate(1, 'https://www.youtube.com/results?search_query=cats'); // search page
    await w.navigate(1, 'https://github.com/some/repo');                     // previousAllowedPage (allowed domain)
    await w.navigate(1, 'https://www.youtube.com/watch?v=' + B);             // distraction

    check('11. no redirect to homepage/search/github/newtab',
        w.calls.update.length === 0, w.calls.update);
    check('11. skipped with NO_EDUCATIONAL_YOUTUBE_TARGET',
        w.reported.find((e) => e.event === 'ENFORCEMENT_SKIPPED')?.reason === 'NO_EDUCATIONAL_YOUTUBE_TARGET');
}

async function test_tamperedStorageRejected() {
    const store = createPersistentStore();
    store.data.layer2EducationalRestoreTarget = { videoId: 'x', url: 'chrome://newtab/', updatedAt: Date.now() };
    const w = await bootWorker(store, { [B]: 'DISTRACTION' });
    check('12. invalid persisted target discarded', w.monitor.educationalRestoreTarget === null, w.monitor.educationalRestoreTarget);
    check('12. invalid persisted target removed from storage', !('layer2EducationalRestoreTarget' in store.data), store.data);

    await w.navigate(1, watch(B));
    check('12. no redirect when stored target is invalid', w.calls.update.length === 0, w.calls.update);
}

async function main() {
    console.log('Layer 2 educational restore target tests (REAL background_simple.js, mocked chrome API)\n');
    const suite = [
        test_educationThenDistraction_sameTab,
        test_restartBetweenEducationAndDistraction,
        test_newerEducationWins,
        test_distractionDoesNotOverwriteTarget,
        test_freshTabNoTarget,
        test_classificationErrorKeepsTarget,
        test_staleEducationalResultDoesNotOverwrite,
        test_rapidAlternation,
        test_multiTabScope,
        test_tabClosedDuringClassification,
        test_redirectGeneratedNavigationIsSafe,
        test_noTargetNeverSelectsOtherSources,
        test_tamperedStorageRejected,
    ];
    for (const t of suite) {
        try {
            await t();
        } catch (error) {
            console.error(`[FAIL] ${t.name} threw:`, error && error.stack ? error.stack.split('\n')[0] : error);
            failed++;
        }
    }
    console.log(`\nResults: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
}

main();
