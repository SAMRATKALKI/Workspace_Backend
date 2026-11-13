'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker } = require('./layer1_harness');

test('Layer 1 backend and Layer 2 independence (production contract)', async (t) => {
  await t.test('blocked non-YouTube domain classified locally and enforced when fetch rejects', async () => {
    const fetchCalls = [];
    const w = await bootLayer1Worker({
      fetchImpl: async (url, init) => {
        fetchCalls.push({ url: String(url), init });
        throw new Error('network down');
      },
    });
    const classification = w.monitor.classifyDomain('https://www.instagram.com/');
    assert.equal(classification.category, 'BLOCKED_DOMAIN');

    await w.navigate(1, 'https://www.instagram.com/');
    assert.deepEqual(w.calls.tabs.remove, [1]);
    assert.equal(w.monitor.blockedCount, 1);
    assert.equal(fetchCalls.some(c => c.url.includes('/analyze/youtube')), false, 'must not call YouTube classifier');
  });

  await t.test('Layer 1 does not require successful backend/DB/auth/session APIs for non-YouTube blocking (session gate preserved)', async () => {
    const fetchCalls = [];
    const w = await bootLayer1Worker({
      activateSession: false,
      fetchImpl: async (url) => { fetchCalls.push(String(url)); throw new Error('unavailable'); },
    });
    // Preserve intentional active-session gate: no enforcement when inactive
    w.monitor.sessionActive = false;
    w.monitor.lifecycleState = 'READY';
    await w.navigate(2, 'https://www.instagram.com/');
    assert.deepEqual(w.calls.tabs.remove, []);
    assert.equal(fetchCalls.some(u => u.includes('/analyze/youtube')), false);

    // When session is active (local gate satisfied), enforcement remains local and backend-independent
    w.monitor.sessionActive = true;
    w.monitor.lifecycleState = 'ACTIVE';
    fetchCalls.length = 0;
    await w.navigate(3, 'https://www.facebook.com/');
    assert.deepEqual(w.calls.tabs.remove, [3]);
    assert.equal(fetchCalls.some(u => u.includes('/analyze/youtube')), false);
    assert.equal(fetchCalls.some(u => u.includes('/session/')), false);
  });

  await t.test('YouTube mixed-content path is separate: non-YouTube blocked domains never go to YouTube classification', async () => {
    const fetchCalls = [];
    const w = await bootLayer1Worker({
      fetchImpl: async (url, init) => {
        fetchCalls.push({ url: String(url), init });
        return { ok: true, status: 200, json: async () => ({ classification: 'ERROR' }), text: async () => '{}' };
      },
    });
    // Ignore fetches performed during init/warmup (Layer 2 readiness), assert on post-boot L1 behavior only.
    fetchCalls.length = 0;
    await w.navigate(4, 'https://www.instagram.com/');
    await w.navigate(5, 'https://www.reddit.com/');
    await w.navigate(6, 'https://github.com/');
    const ytCalls = fetchCalls.filter(c => c.url.includes('/analyze/youtube'));
    assert.equal(ytCalls.length, 0, `unexpected YouTube classifier calls: ${JSON.stringify(ytCalls)}`);
    assert.deepEqual(w.calls.tabs.remove, [4, 5]);
  });

  await t.test('Layer 1 classification results are independent of YouTube backend responses', async () => {
    const w = await bootLayer1Worker({
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ classification: 'DISTRACTION' }), text: async () => 'err' }),
    });
    assert.equal(w.monitor.classifyDomain('https://www.netflix.com/').category, 'BLOCKED_DOMAIN');
    assert.equal(w.monitor.classifyDomain('https://stackoverflow.com/').category, 'ALLOWED_DOMAIN');
    assert.equal(w.monitor.classifyDomain('https://youtube.com/watch?v=dQw4w9WgXcQ').category, 'MIXED_CONTENT_DOMAIN');
    await w.navigate(7, 'https://www.netflix.com/');
    assert.deepEqual(w.calls.tabs.remove, [7]);
  });
});
