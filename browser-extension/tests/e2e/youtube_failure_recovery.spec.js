const { test, expect, ensureActiveSession } = require('./fixtures/extension.fixture');

const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

test.describe('Group H - Layer 2 failure recovery (feasible browser-level scenarios)', () => {
  test('Backend HTTP error on classification: no incorrect distraction enforcement (fail-open path)', async ({ context, extension, mockBackend }, testInfo) => {
    const VID = 'hhhhhhhhhh1'.slice(0, 11);
    mockBackend.setClassification(VID, 'DISTRACTION'); // irrelevant if HTTP error returned
    mockBackend.setClassifyHttpStatusForVideo(VID, 500);
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    await page.goto(watch(VID), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(VID, 1, 20000);
    await new Promise((r) => setTimeout(r, 3000));
    expect(page.isClosed()).toBeFalsy();
    // Production maps HTTP error to thrown error -> ERROR result -> fail-open allow
    await expect(page).toHaveURL(new RegExp(`v=${VID}`));
  });

  test('Tab closed while classification is pending: no crash/state corruption affecting other tabs', async ({ context, extension, mockBackend }, testInfo) => {
    const PENDING = 'pppppppppp1'.slice(0, 11);
    const OTHER_EDU = 'aaaaaaaaaa2'.slice(0, 11);
    const OTHER_DIS = 'dddddddddd3'.slice(0, 11);
    mockBackend.setClassification(PENDING, 'DISTRACTION');
    mockBackend.setClassification(OTHER_EDU, 'EDUCATION_WORK');
    mockBackend.setClassification(OTHER_DIS, 'DISTRACTION');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const other = await context.newPage();
    await other.goto(watch(OTHER_EDU), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(OTHER_EDU, 1, 20000);

    const pendingPage = await context.newPage();
    mockBackend.holdClassificationForVideo(PENDING, 1);
    await pendingPage.goto(watch(PENDING), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(PENDING, 1, 20000);

    // Close tab while classification pending, then release response
    await pendingPage.close();
    mockBackend.releaseClassificationForVideo(PENDING, 1);
    await new Promise((r) => setTimeout(r, 1500));

    // Other tab must remain functional and enforce correctly
    await other.goto(watch(OTHER_DIS), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(OTHER_DIS, 1, 20000);
    await expect.poll(() => other.url(), { timeout: 25000 }).toContain(`v=${OTHER_EDU}`);
    expect(other.isClosed()).toBeFalsy();
  });

  test('Navigation changes while classification pending (stale): no incorrect enforcement on current tab state', async ({ context, extension, mockBackend }, testInfo) => {
    const OLD = 'oooooooooo1'.slice(0, 11);
    const CUR = 'aaaaaaaaaa3'.slice(0, 11);
    mockBackend.setClassification(OLD, 'DISTRACTION');
    mockBackend.setClassification(CUR, 'EDUCATION_WORK');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    mockBackend.holdClassificationForVideo(OLD, 1);
    await page.goto(watch(OLD), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(OLD, 1, 20000);
    await page.goto(watch(CUR), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(CUR, 1, 20000);
    mockBackend.releaseClassificationForVideo(OLD, 1);
    await expect.poll(() => page.url(), { timeout: 25000 }).toContain(`v=${CUR}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(page.url()).toContain(`v=${CUR}`);
  });
});
