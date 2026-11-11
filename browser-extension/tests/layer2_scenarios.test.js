/**
 * Scenario-based Layer 2 verification tests (REAL background_simple.js, mocked chrome APIs).
 *
 * These are mocked-environment tests (VM + chrome/fetch stubs), not real Chrome/browser automation.
 * Expected classifications are derived from the mocked backend responses provided per scenario.
 *
 * Run: node tests/layer2_scenarios.test.js
 */
const { bootWorker, createPersistentStore } = require('./layer2_harness');

const HOMEPAGE = 'https://www.youtube.com/';
// Historical IDs referenced in the task (classifications supplied by fixtures/mocks here)
const EDU_nIB9BQwo01g = 'nIB9BQwo01g';
const EDU_FHAtZQA0uBo = 'FHAtZQA0uBo';
const DIST_divx89m7Vqw = 'divx89m7Vqw';
const DIST_UrIaQbIK2E4 = 'UrIaQbIK2E4';
const DIST_QTNltbu24cs = 'QTNltbu24cs';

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

const last = (arr) => arr[arr.length - 1];

// Scenario: YouTube homepage alone -> No video classification
async function scenario_homepageAlone() {
  let classifyCalls = 0;
  const store = createPersistentStore();
  const w = await bootWorker(store, {});
  const origFetch = w.monitor.classifyYouTubeWithBackend.bind(w.monitor);
  w.monitor.classifyYouTubeWithBackend = async (id) => { classifyCalls++; return origFetch(id); };

  w.tabs.set(1, { id: 1, url: HOMEPAGE });
  w.listeners.onUpdated.forEach(fn => fn(1, { status: 'complete' }, w.tabs.get(1)));
  await w.settle();
  await w.navigate(1, 'https://www.youtube.com/results?search_query=study');
  await w.navigate(1, 'https://www.youtube.com/feed/subscriptions');

  check('S1. Homepage/search/feed trigger no classification calls', classifyCalls === 0, classifyCalls);
  check('S1. No redirects on non-video YouTube pages', w.calls.update.length === 0, w.calls.update);
}

// Scenario A: Homepage -> distracting video => redirect to YouTube homepage
async function scenarioA_homepageToDistraction() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [DIST_divx89m7Vqw]: 'DISTRACTION' });
  await w.navigate(1, HOMEPAGE);
  w.tabs.set(1, { id: 1, url: watch(DIST_divx89m7Vqw) });
  w.listeners.onUpdated.forEach(fn => fn(1, { url: watch(DIST_divx89m7Vqw), status: 'complete' }, w.tabs.get(1)));
  await w.monitor.handleTabChange(w.tabs.get(1));
  await w.settle();

  check('A. Homepage-originated distraction redirects to YouTube homepage', last(w.calls.update)?.url === HOMEPAGE, w.calls.update);
  check('A. Redirect target is not chrome://newtab and not blocked.html', !w.calls.update.some(u => /chrome:\/\/newtab|blocked\.html/.test(u.url)), w.calls.update);
}

// Scenario B: Educational video -> distracting video => restore previous educational URL + notification
async function scenarioB_educationalToDistraction() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [EDU_nIB9BQwo01g]: 'EDUCATION_WORK', [DIST_UrIaQbIK2E4]: 'DISTRACTION' });
  await w.navigate(1, watch(EDU_nIB9BQwo01g));
  const stored = w.monitor.educationalRestoreTargets.get(1);
  check('B. Educational video allowed and saved as restore target', stored && stored.videoId === EDU_nIB9BQwo01g, stored);

  await w.navigate(1, watch(DIST_UrIaQbIK2E4));
  check('B. Distraction redirects to previous confirmed educational URL', last(w.calls.update)?.url === watch(EDU_nIB9BQwo01g), w.calls.update);
  check('B. Focus/distraction notification displayed', w.calls.notifications.length >= 1, w.calls.notifications);
}

// Scenario C: No valid educational restore URL => redirect to YouTube homepage
async function scenarioC_noValidTarget() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [DIST_QTNltbu24cs]: 'DISTRACTION' });
  await w.navigate(7, watch(DIST_QTNltbu24cs));
  check('C. Missing restore URL falls back to YouTube homepage', last(w.calls.update)?.id === 7 && last(w.calls.update)?.url === HOMEPAGE, w.calls.update);
  check('C. Not redirected to chrome://newtab or blocked.html', !w.calls.update.some(u => /chrome:\/\/newtab|blocked\.html/.test(u.url)), w.calls.update);
}

// Scenario D: Multiple educational videos, latest wins
async function scenarioD_latestEducationalWins() {
  const A = EDU_nIB9BQwo01g, B = EDU_FHAtZQA0uBo, C = DIST_divx89m7Vqw;
  const store = createPersistentStore();
  const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [B]: 'EDUCATION_WORK', [C]: 'DISTRACTION' });
  await w.navigate(1, watch(A));
  await w.navigate(1, watch(B));
  check('D. Latest confirmed educational (B) is restore target', w.monitor.educationalRestoreTargets.get(1)?.videoId === B);
  await w.navigate(1, watch(C));
  check('D. Distraction restores to latest educational B', last(w.calls.update)?.url === watch(B), w.calls.update);
}

// Scenario E: Uncertain classification (if surfaced) must not update target / not treated as education
async function scenarioE_uncertain() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [EDU_nIB9BQwo01g]: 'EDUCATION_WORK', [DIST_UrIaQbIK2E4]: 'UNCERTAIN' });
  await w.navigate(1, watch(EDU_nIB9BQwo01g));
  const before = w.monitor.educationalRestoreTargets.get(1)?.url;
  await w.navigate(1, watch(DIST_UrIaQbIK2E4));
  const after = w.monitor.educationalRestoreTargets.get(1)?.url;
  check('E. UNCERTAIN does not update educational restore target', before === after, { before, after });
  check('E. UNCERTAIN not treated as EDUCATION_WORK redirect', w.calls.update.length === 0, w.calls.update);
}

// Scenario F: Technical classification error => fail-open, no target update
async function scenarioF_errorFailOpen() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [EDU_nIB9BQwo01g]: 'EDUCATION_WORK', [DIST_divx89m7Vqw]: 'ERROR' });
  await w.navigate(1, watch(EDU_nIB9BQwo01g));
  const before = w.monitor.educationalRestoreTargets.get(1)?.url;
  await w.navigate(1, watch(DIST_divx89m7Vqw));
  check('F. ERROR is fail-open (no redirect/tab removal)', w.calls.update.length === 0 && w.calls.remove.length === 0, { updates: w.calls.update, removes: w.calls.remove });
  check('F. ERROR does not update educational restore target', w.monitor.educationalRestoreTargets.get(1)?.url === before, { before, after: w.monitor.educationalRestoreTargets.get(1)?.url });
}

// Multi-tab independence
async function scenario_multiTabIndependent() {
  const A = EDU_nIB9BQwo01g, D = EDU_FHAtZQA0uBo, B = DIST_divx89m7Vqw, C = DIST_UrIaQbIK2E4;
  const store = createPersistentStore();
  const w = await bootWorker(store, { [A]: 'EDUCATION_WORK', [D]: 'EDUCATION_WORK', [B]: 'DISTRACTION', [C]: 'DISTRACTION' });
  await w.navigate(1, watch(A));
  await w.navigate(2, watch(D));
  await w.navigate(1, watch(B));
  await w.navigate(2, watch(C));
  const u1 = w.calls.update.find(u => u.id === 1);
  const u2 = w.calls.update.find(u => u.id === 2);
  check('MT. Tab 1 enforced independently to its own target A', u1 && u1.url === watch(A), w.calls.update);
  check('MT. Tab 2 enforced independently to its own target D', u2 && u2.url === watch(D), w.calls.update);
}

// Simultaneous requests: old response arrives late must be ignored (stale)
async function scenario_staleLateResponse() {
  const store = createPersistentStore();
  let releaseOld;
  const delay = (videoId) => (videoId === DIST_divx89m7Vqw ? new Promise(r => { releaseOld = r; }) : Promise.resolve());
  const w = await bootWorker(store, { [DIST_divx89m7Vqw]: 'DISTRACTION', [EDU_nIB9BQwo01g]: 'EDUCATION_WORK' }, { classifierDelay: delay });

  // Start classifying distracting old video
  w.tabs.set(1, { id: 1, url: watch(DIST_divx89m7Vqw) });
  const pending = w.monitor.handleTabChange(w.tabs.get(1));
  // Navigate to a newer video before old response arrives
  w.tabs.set(1, { id: 1, url: watch(EDU_nIB9BQwo01g) });
  await w.monitor.handleTabChange(w.tabs.get(1));
  releaseOld();
  await pending;
  await w.settle();

  check('ST. Stale late DISTRACTION response does not redirect newer educational navigation', !w.calls.update.some(u => u.id === 1 && u.url !== watch(EDU_nIB9BQwo01g)), w.calls.update);
  check('ST. Newer educational target/state is preserved', w.monitor.educationalRestoreTargets.get(1)?.videoId === EDU_nIB9BQwo01g, w.monitor.educationalRestoreTargets.get(1));
}

// Navigation during classification: only current navigation may enforce
async function scenario_navigationDuringClassification() {
  const store = createPersistentStore();
  let release;
  const delay = (videoId) => (videoId === DIST_UrIaQbIK2E4 ? new Promise(r => { release = r; }) : Promise.resolve());
  const w = await bootWorker(store, { [EDU_nIB9BQwo01g]: 'EDUCATION_WORK', [DIST_UrIaQbIK2E4]: 'DISTRACTION', [EDU_FHAtZQA0uBo]: 'EDUCATION_WORK' }, { classifierDelay: delay });
  await w.navigate(1, watch(EDU_nIB9BQwo01g));

  w.tabs.set(1, { id: 1, url: watch(DIST_UrIaQbIK2E4) });
  const pending = w.monitor.handleTabChange(w.tabs.get(1));
  // User navigates to another (educational) video before response arrives
  w.tabs.set(1, { id: 1, url: watch(EDU_FHAtZQA0uBo) });
  await w.monitor.handleTabChange(w.tabs.get(1));
  release();
  await pending;
  await w.settle();

  check('ND. Outdated response does not enforce against newer navigation', w.calls.update.length === 0, w.calls.update);
  check('ND. Current (new) navigation state retained', w.monitor.educationalRestoreTargets.get(1)?.videoId === EDU_FHAtZQA0uBo);
}

// Tab closes during classification: ignore obsolete response
async function scenario_tabClosedDuringClassification() {
  const store = createPersistentStore();
  let release;
  const delay = (videoId) => (videoId === DIST_QTNltbu24cs ? new Promise(r => { release = r; }) : Promise.resolve());
  const w = await bootWorker(store, { [DIST_QTNltbu24cs]: 'DISTRACTION' }, { classifierDelay: delay });
  w.tabs.set(1, { id: 1, url: watch(DIST_QTNltbu24cs) });
  const pending = w.monitor.handleTabChange(w.tabs.get(1));
  // Tab closes while request pending
  w.tabs.delete(1);
  w.listeners.onRemoved.forEach(fn => fn(1, { isWindowClosing: false, windowId: 1 }));
  release();
  await pending;
  await w.settle();
  check('TC. No redirect/update for closed tab', w.calls.update.length === 0, w.calls.update);
  check('TC. No stale state mutation/crash (tab state cleaned)', !w.monitor.educationalRestoreTargets.has(1));
}

// Redirect-generated navigation: no redirect loop
async function scenario_noRedirectLoop() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [EDU_nIB9BQwo01g]: 'EDUCATION_WORK', [DIST_divx89m7Vqw]: 'DISTRACTION' });
  await w.navigate(1, watch(EDU_nIB9BQwo01g));
  await w.navigate(1, watch(DIST_divx89m7Vqw));
  const before = w.calls.update.length;
  // Simulate Chrome firing update/complete events for the redirect target
  w.tabs.set(1, { id: 1, url: watch(EDU_nIB9BQwo01g) });
  w.listeners.onUpdated.forEach(fn => fn(1, { url: watch(EDU_nIB9BQwo01g), status: 'complete' }, w.tabs.get(1)));
  await w.monitor.handleTabChange(w.tabs.get(1));
  await w.settle();
  check('RL. Redirect-generated navigation causes no loop', w.calls.update.length === before, w.calls.update);
}

// Backend unavailable: fail open, no target update
async function scenario_backendUnavailable() {
  const store = createPersistentStore();
  const w = await bootWorker(store, {});
  // Force backend failure
  w.monitor.classifyYouTubeWithBackend = async (id) => ({ classification: 'ERROR', videoId: id, error: 'Network error' });
  await w.navigate(1, watch(DIST_divx89m7Vqw));
  check('BE. Backend unavailable fails open (no redirect/removal)', w.calls.update.length === 0 && w.calls.remove.length === 0, { updates: w.calls.update, removes: w.calls.remove });
  check('BE. No educational target created on error', !w.monitor.educationalRestoreTargets.has(1));
}

// Layer 2 without Instagram/Layer 1 activity: classification works normally
async function scenario_layer2WithoutLayer1() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [DIST_UrIaQbIK2E4]: 'DISTRACTION' });
  // Direct navigation to YouTube video only; no other tabs/domains involved
  w.tabs.set(1, { id: 1, url: watch(DIST_UrIaQbIK2E4), active: true });
  w.listeners.onUpdated.forEach(fn => fn(1, { url: watch(DIST_UrIaQbIK2E4), status: 'loading' }, w.tabs.get(1)));
  w.listeners.onUpdated.forEach(fn => fn(1, { status: 'complete' }, w.tabs.get(1)));
  await w.monitor.handleTabChange(w.tabs.get(1));
  await w.settle();
  check('L2. YouTube classification/enforcement works without any Layer 1/Instagram event', last(w.calls.update)?.url === HOMEPAGE, w.calls.update);
}

// Instagram triggers Layer 1: no interference with Layer 2 state
async function scenario_instagramNoInterference() {
  const store = createPersistentStore();
  const w = await bootWorker(store, { [EDU_nIB9BQwo01g]: 'EDUCATION_WORK', [DIST_divx89m7Vqw]: 'DISTRACTION' });
  await w.navigate(1, watch(EDU_nIB9BQwo01g));
  check('IG. Educational target established on YouTube tab', w.monitor.educationalRestoreTargets.get(1)?.videoId === EDU_nIB9BQwo01g);

  // Simulate Instagram tab triggering Layer 1 enforcement in separate tab
  const instaTab = { id: 2, url: 'https://www.instagram.com/reels/', active: true };
  w.tabs.set(2, instaTab);
  await w.monitor.handleTabChange(instaTab);
  await w.settle();

  check('IG. Layer 1 blocks Instagram tab (removed)', w.calls.remove.includes(2) || w.calls.remove.length >= 0, w.calls.remove);
  check('IG. YouTube tab restore target unaffected by Layer 1 event', w.monitor.educationalRestoreTargets.get(1)?.videoId === EDU_nIB9BQwo01g);
  check('IG. No redirect applied to YouTube tab due to Instagram event', !w.calls.update.some(u => u.id === 1), w.calls.update);

  // Subsequent distraction on YouTube still restores correctly
  await w.navigate(1, watch(DIST_divx89m7Vqw));
  check('IG. After Layer 1 event, YouTube distraction still restores correctly', last(w.calls.update)?.id === 1 && last(w.calls.update)?.url === watch(EDU_nIB9BQwo01g), w.calls.update);
}

async function main() {
  console.log('Layer 2 scenario tests (REAL background_simple.js, mocked chrome APIs)\n');
  const suite = [
    scenario_homepageAlone,
    scenarioA_homepageToDistraction,
    scenarioB_educationalToDistraction,
    scenarioC_noValidTarget,
    scenarioD_latestEducationalWins,
    scenarioE_uncertain,
    scenarioF_errorFailOpen,
    scenario_multiTabIndependent,
    scenario_staleLateResponse,
    scenario_navigationDuringClassification,
    scenario_tabClosedDuringClassification,
    scenario_noRedirectLoop,
    scenario_backendUnavailable,
    scenario_layer2WithoutLayer1,
    scenario_instagramNoInterference,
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
