const { test, expect, ensureActiveSession, getBgState } = require('./fixtures/extension.fixture');

const EDU_VID = 'aaaaaaaaaaa';      // avoid warmup IDs dQw4w9WgXcQ, rfscVS0vtbw
const DISTRACT_VID = 'bbbbbbbbbbb';
const FAILOPEN_VID = 'ccccccccccc';

function youtubeWatchUrl(id) {
  return `https://www.youtube.com/watch?v=${id}`;
}

test.describe('Layer 2 browser enforcement (real extension + deterministic mock backend)', () => {
  test('distraction classification enforces redirect to educational restore target', async ({ context, extension, mockBackend }, testInfo) => {
    await ensureActiveSession(extension, mockBackend, testInfo);

    // Configure classifications for this scenario.
    mockBackend.setClassification(EDU_VID, 'EDUCATION_WORK');
    mockBackend.setClassification(DISTRACT_VID, 'DISTRACTION');
    mockBackend.clearRequests();

    const page = await context.newPage();

    // Step 1: educational video -> allowed and becomes restore target.
    await page.goto(youtubeWatchUrl(EDU_VID), { waitUntil: 'domcontentloaded' });
    await expect.poll(async () => page.url(), { timeout: 20000 }).toContain(`v=${EDU_VID}`);

    // Wait until backend received classification request for educational video.
    await expect.poll(() => mockBackend.getRequests({ method: 'POST', path: '/analyze/youtube' })
      .filter(r => r.body && r.body.video_id === EDU_VID).length, { timeout: 20000 }).toBeGreaterThanOrEqual(1);
    // Allow extension to process/store target.
    await page.waitForTimeout(800);

    // Step 2: distracting video in same tab -> should redirect back to educational target.
    await page.goto(youtubeWatchUrl(DISTRACT_VID), { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => page.url(), { timeout: 25000 }).toContain(`v=${EDU_VID}`);
    expect(page.isClosed()).toBeFalsy();

    const classifyRequests = mockBackend.getRequests({ method: 'POST', path: '/analyze/youtube' });
    const eduReqs = classifyRequests.filter(r => r.body && r.body.video_id === EDU_VID);
    const distractReqs = classifyRequests.filter(r => r.body && r.body.video_id === DISTRACT_VID);
    expect(eduReqs.length).toBeGreaterThanOrEqual(1);
    expect(distractReqs.length).toBeGreaterThanOrEqual(1);

    // Final state sanity: still on expected restore destination, worker active.
    const state = await getBgState(extension);
    expect(state && state.success).toBeTruthy();
    expect(state.state.lifecycleState).toBe('ACTIVE');
  });

  test('backend classification ERROR follows fail-open behavior', async ({ context, extension, mockBackend }, testInfo) => {
    await ensureActiveSession(extension, mockBackend, testInfo);

    mockBackend.setClassification(FAILOPEN_VID, 'ERROR');
    mockBackend.clearRequests();

    const page = await context.newPage();
    await page.goto(youtubeWatchUrl(FAILOPEN_VID), { waitUntil: 'domcontentloaded' });

    await expect.poll(() => mockBackend.getRequests({ method: 'POST', path: '/analyze/youtube' })
      .filter(r => r.body && r.body.video_id === FAILOPEN_VID).length, { timeout: 20000 }).toBeGreaterThanOrEqual(1);

    // Fail-open: tab must remain open on the same video (not redirected/removed due to error).
    await page.waitForTimeout(2500);
    expect(page.isClosed()).toBeFalsy();
    await expect(page).toHaveURL(new RegExp(`v=${FAILOPEN_VID}`));

    const state = await getBgState(extension);
    expect(state && state.success).toBeTruthy();
    expect(state.state.lifecycleState).toBe('ACTIVE');
  });
});
