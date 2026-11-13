const { test, expect, ensureActiveSession } = require('./fixtures/extension.fixture');

const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

test.describe('Group D - Tab switching and per-tab restore targets', () => {
  test('each tab uses its own educational restore target independent of active-tab changes', async ({ context, extension, mockBackend }, testInfo) => {
    const A = 'aaaaaaaaaaa';
    const B = 'bbbbbbbbbbb';
    const C = 'ccccccccccc'; // distraction for tab A
    const D = 'ddddddddddd'; // distraction for tab B

    mockBackend.setClassification(A, 'EDUCATION_WORK');
    mockBackend.setClassification(B, 'EDUCATION_WORK');
    mockBackend.setClassification(C, 'DISTRACTION');
    mockBackend.setClassification(D, 'DISTRACTION');

    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const tabA = await context.newPage();
    await tabA.goto(watch(A), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(A, 1, 20000);
    await expect.poll(() => tabA.url(), { timeout: 10000 }).toContain(`v=${A}`);

    const tabB = await context.newPage();
    await tabB.goto(watch(B), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(B, 1, 20000);
    await expect.poll(() => tabB.url(), { timeout: 10000 }).toContain(`v=${B}`);

    // Switch to Tab A and navigate to distraction
    await tabA.bringToFront();
    await tabA.goto(watch(C), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(C, 1, 20000);

    // Switch to Tab B and navigate to distraction
    await tabB.bringToFront();
    await tabB.goto(watch(D), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(D, 1, 20000);

    // Switch back to Tab A and verify final states are per-tab
    await tabA.bringToFront();

    await expect.poll(() => tabA.url(), { timeout: 25000 }).toContain(`v=${A}`);
    await expect.poll(() => tabB.url(), { timeout: 25000 }).toContain(`v=${B}`);
    expect(tabA.url()).not.toContain(`v=${B}`);
    expect(tabB.url()).not.toContain(`v=${A}`);

    // Repeat a cycle to expose state leakage
    const C2 = 'cccccccccc2'.slice(0, 11);
    const D2 = 'dddddddddd2'.slice(0, 11);
    mockBackend.setClassification(C2, 'DISTRACTION');
    mockBackend.setClassification(D2, 'DISTRACTION');
    await tabA.bringToFront();
    await tabA.goto(watch(C2), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(C2, 1, 20000);
    await tabB.bringToFront();
    await tabB.goto(watch(D2), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(D2, 1, 20000);
    await expect.poll(() => tabA.url(), { timeout: 25000 }).toContain(`v=${A}`);
    await expect.poll(() => tabB.url(), { timeout: 25000 }).toContain(`v=${B}`);

    await testInfo.attach('group-d-final-urls.json', {
      body: Buffer.from(JSON.stringify({ tabA: tabA.url(), tabB: tabB.url() }, null, 2)),
      contentType: 'application/json',
    });
  });
});
