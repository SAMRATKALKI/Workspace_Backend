const { test, expect, ensureActiveSession } = require('./fixtures/extension.fixture');

const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

test.describe('Group E - Layer 2 enforcement and fallback scenarios (key cases)', () => {
  test('E1: Education -> Distraction restores to previous educational video', async ({ context, extension, mockBackend }, testInfo) => {
    const EDU = 'eeeeeeeeeee';
    const DIS = 'fffffffffff';
    mockBackend.setClassification(EDU, 'EDUCATION_WORK');
    mockBackend.setClassification(DIS, 'DISTRACTION');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    await page.goto(watch(EDU), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(EDU, 1, 20000);
    await expect.poll(() => page.url(), { timeout: 10000 }).toContain(`v=${EDU}`);

    await page.goto(watch(DIS), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(DIS, 1, 20000);
    await expect.poll(() => page.url(), { timeout: 25000 }).toContain(`v=${EDU}`);
    expect(page.isClosed()).toBeFalsy();
  });

  test('E2: YouTube homepage -> Distraction returns to YouTube homepage (not other tab target)', async ({ context, extension, mockBackend }, testInfo) => {
    const EDU_OTHER = 'aaaaaaaaaaa';
    const DIS = 'ddddddddddd';
    mockBackend.setClassification(EDU_OTHER, 'EDUCATION_WORK');
    mockBackend.setClassification(DIS, 'DISTRACTION');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    // Another tab has an educational target - must not be used
    const other = await context.newPage();
    await other.goto(watch(EDU_OTHER), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(EDU_OTHER, 1, 20000);

    const page = await context.newPage();
    await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.url(), { timeout: 10000 }).toContain('youtube.com');

    await page.goto(watch(DIS), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(DIS, 1, 20000);

    await expect.poll(() => {
      try {
        const u = new URL(page.url());
        return u.hostname === 'www.youtube.com' && (u.pathname === '/' || u.pathname === '');
      } catch { return false; }
    }, { timeout: 25000 }).toBe(true);
    expect(page.url()).not.toContain(`v=${EDU_OTHER}`);
  });

  test('E7: Backend ERROR classification is fail-open (video remains accessible)', async ({ context, extension, mockBackend }, testInfo) => {
    const ERR = 'eeeeeeeeee5'.slice(0, 11);
    mockBackend.setClassification(ERR, 'ERROR');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    await page.goto(watch(ERR), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(ERR, 1, 20000);
    await new Promise((r) => setTimeout(r, 2500));
    expect(page.isClosed()).toBeFalsy();
    await expect(page).toHaveURL(new RegExp(`v=${ERR}`));
  });

  test('E8: Backend network failure follows fail-open policy (video remains accessible)', async ({ context, extension, mockBackend }, testInfo) => {
    const VID = 'eeeeeeeeee6'.slice(0, 11);
    mockBackend.setClassification(VID, 'DISTRACTION'); // would be distracting if returned
    mockBackend.setClassifyNetworkFailureForVideo(VID, true);
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    await page.goto(watch(VID), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(VID, 1, 20000);
    await new Promise((r) => setTimeout(r, 3000));
    expect(page.isClosed()).toBeFalsy();
    // Fail-open: remain on original video unless production defines different safe behavior (it does not)
    await expect(page).toHaveURL(new RegExp(`v=${VID}`));
  });

  test('E9: Stale classification response must not enforce against new URL', async ({ context, extension, mockBackend }, testInfo) => {
    const OLD = 'dddddddddd1'.slice(0, 11);
    const NEW = 'aaaaaaaaaa1'.slice(0, 11);
    mockBackend.setClassification(OLD, 'DISTRACTION');
    mockBackend.setClassification(NEW, 'EDUCATION_WORK');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    // Navigate to OLD and hold its response
    mockBackend.holdClassificationForVideo(OLD, 1);
    await page.goto(watch(OLD), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(OLD, 1, 20000);

    // Before OLD response returns, navigate to NEW
    await page.goto(watch(NEW), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(NEW, 1, 20000);

    // Release stale OLD response after navigation changed
    mockBackend.releaseClassificationForVideo(OLD, 1);

    // NEW should be allowed as educational and remain
    await expect.poll(() => page.url(), { timeout: 25000 }).toContain(`v=${NEW}`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(page.url()).toContain(`v=${NEW}`);
    expect(page.isClosed()).toBeFalsy();
  });
});
