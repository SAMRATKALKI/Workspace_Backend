const { test, expect, ensureActiveSession } = require('./fixtures/extension.fixture');

const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

test.describe('Group C - Multiple YouTube tabs with different classifications', () => {
  test('classification and enforcement are independent per tab', async ({ context, extension, mockBackend }, testInfo) => {
    const A = 'aaaaaaaaaaa'; // EDUCATION_WORK
    const B = 'bbbbbbbbbbb'; // EDUCATION_WORK
    const C = 'ccccccccccc'; // DISTRACTION
    const D = 'ddddddddddd'; // DISTRACTION

    mockBackend.setClassification(A, 'EDUCATION_WORK');
    mockBackend.setClassification(B, 'EDUCATION_WORK');
    mockBackend.setClassification(C, 'DISTRACTION');
    mockBackend.setClassification(D, 'DISTRACTION');

    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    // Tab A: educational A
    const tabA = await context.newPage();
    await tabA.goto(watch(A), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(A, 1, 20000);
    await expect.poll(() => tabA.url(), { timeout: 10000 }).toContain(`v=${A}`);

    // Tab B: educational B
    const tabB = await context.newPage();
    await tabB.goto(watch(B), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(B, 1, 20000);
    await expect.poll(() => tabB.url(), { timeout: 10000 }).toContain(`v=${B}`);

    // Tab C: YouTube homepage (independent context)
    const tabC = await context.newPage();
    await tabC.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => tabC.url(), { timeout: 10000 }).toContain('youtube.com');

    // Navigate Tab A to distracting C
    await tabA.bringToFront();
    await tabA.goto(watch(C), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(C, 1, 20000);

    // Navigate Tab B to distracting D
    await tabB.bringToFront();
    await tabB.goto(watch(D), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(D, 1, 20000);

    // Observe final states
    await expect.poll(() => tabA.url(), { timeout: 25000 }).toContain(`v=${A}`);
    await expect.poll(() => tabB.url(), { timeout: 25000 }).toContain(`v=${B}`);
    expect(tabC.isClosed()).toBeFalsy();

    // Tab A must not restore to B, Tab B must not restore to A
    expect(tabA.url()).not.toContain(`v=${B}`);
    expect(tabB.url()).not.toContain(`v=${A}`);

    // Tab C remains independent (homepage or non-distracting state) - not forced to A/B educational targets
    const tabCUrl = tabC.url();
    expect(tabCUrl).not.toContain(`v=${A}`);
    expect(tabCUrl).not.toContain(`v=${B}`);

    await testInfo.attach('group-c-final-urls.json', {
      body: Buffer.from(JSON.stringify({ tabA: tabA.url(), tabB: tabB.url(), tabC: tabC.url() }, null, 2)),
      contentType: 'application/json',
    });
  });
});
