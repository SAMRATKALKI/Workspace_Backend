'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker } = require('./layer1_harness');

test('Layer 1 enforcement via actual production handlers', async (t) => {
  await t.test('blocked non-YouTube domain triggers enforcement and removes correct tab', async () => {
    const w = await bootLayer1Worker();
    const tab = { id: 101, url: 'https://www.instagram.com/reels/' };
    w.tabs.set(101, tab);
    await w.monitor.handleTabChange(tab);
    assert.deepEqual(w.calls.tabs.remove, [101]);
    assert.equal(w.monitor.blockedCount, 1);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com']);
    assert.equal(w.calls.notifications.create.length, 1);
  });

  await t.test('allowed domain does not trigger tab removal or block count', async () => {
    const w = await bootLayer1Worker();
    const tab = { id: 102, url: 'https://github.com/workspace' };
    w.tabs.set(102, tab);
    await w.monitor.handleTabChange(tab);
    assert.deepEqual(w.calls.tabs.remove, []);
    assert.equal(w.calls.notifications.create.length, 0);
    assert.equal(w.monitor.blockedCount, 0);
    assert.equal(w.monitor.previousAllowedPage.get(102), 'https://github.com/workspace');
    assert.equal(w.monitor.previousUserActivity.get(102).type, 'allowed_domain');
  });

  await t.test('unknown domain follows production behavior (allowed, tracked, no enforcement)', async () => {
    const w = await bootLayer1Worker();
    const tab = { id: 103, url: 'https://example.org/article' };
    w.tabs.set(103, tab);
    await w.monitor.handleTabChange(tab);
    assert.deepEqual(w.calls.tabs.remove, []);
    assert.equal(w.calls.notifications.create.length, 0);
    assert.equal(w.monitor.blockedCount, 0);
    assert.equal(w.monitor.previousAllowedPage.get(103), 'https://example.org/article');
    assert.equal(w.monitor.previousUserActivity.get(103).type, 'non_youtube');
  });

  await t.test('mixed-content non-YouTube domain follows production behavior (allowed for now, no L1 removal)', async () => {
    const w = await bootLayer1Worker();
    const tab = { id: 104, url: 'https://web.whatsapp.com/' };
    w.tabs.set(104, tab);
    await w.monitor.handleTabChange(tab);
    assert.deepEqual(w.calls.tabs.remove, []);
    assert.equal(w.calls.notifications.create.length, 0);
    assert.equal(w.monitor.blockedCount, 0);
    assert.equal(w.monitor.previousAllowedPage.get(104), 'https://web.whatsapp.com/');
    assert.equal(w.monitor.previousUserActivity.get(104).type, 'non_youtube');
  });

  await t.test('browser-internal pages do not cause incorrect enforcement', async () => {
    const w = await bootLayer1Worker();
    const internalTabs = [
      { id: 201, url: 'chrome://extensions/' },
      { id: 202, url: 'chrome-extension://abcdef/popup.html' },
      { id: 203, url: 'edge://settings' },
      { id: 204, url: 'about:blank' },
    ];
    for (const tab of internalTabs) {
      w.tabs.set(tab.id, tab);
      await w.monitor.handleTabChange(tab);
    }
    assert.deepEqual(w.calls.tabs.remove, []);
    assert.equal(w.monitor.blockedCount, 0);
    assert.equal(w.calls.notifications.create.length, 0);
  });

  await t.test('blocked domain enforcement path works when backend fetch rejects (no /analyze/youtube required)', async () => {
    const fetchCalls = [];
    const w = await bootLayer1Worker({
      fetchImpl: async (url, init) => {
        fetchCalls.push({ url: String(url), init });
        throw new Error('backend unavailable');
      },
    });
    const tab = { id: 105, url: 'https://www.facebook.com/' };
    w.tabs.set(105, tab);
    await w.monitor.handleTabChange(tab);
    assert.deepEqual(w.calls.tabs.remove, [105], 'blocked non-YouTube tab must still be removed');
    assert.equal(w.monitor.blockedCount, 1);
    assert.equal(fetchCalls.some(c => c.url.includes('/analyze/youtube')), false, 'Layer 1 must not call YouTube classifier');
  });

  await t.test('session/lifecycle gate: inactive session does not enforce Layer 1 (intentional contract)', async () => {
    const w = await bootLayer1Worker({ activateSession: false });
    w.monitor.sessionActive = false;
    w.monitor.lifecycleState = 'READY';
    const tab = { id: 106, url: 'https://www.instagram.com/' };
    w.tabs.set(106, tab);
    await w.monitor.handleTabChange(tab);
    assert.deepEqual(w.calls.tabs.remove, []);
    assert.equal(w.monitor.blockedCount, 0);
  });

  await t.test('tab listeners trigger actual handleTabChange path for update/activation/creation', async () => {
    const w = await bootLayer1Worker();
    // onUpdated (complete)
    w.tabs.set(301, { id: 301, url: 'https://www.instagram.com/' });
    w.listeners.onUpdated[0](301, { status: 'complete' }, w.tabs.get(301));
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(w.calls.tabs.remove, [301]);

    // onActivated
    w.tabs.set(302, { id: 302, url: 'https://www.tiktok.com/' });
    await w.listeners.onActivated[0]({ tabId: 302 });
    assert.deepEqual(w.calls.tabs.remove, [301, 302]);

    // onCreated (only processes if session active and url present per production logic)
    w.tabs.set(303, { id: 303, url: 'https://www.reddit.com/' });
    await w.listeners.onCreated[0](w.tabs.get(303));
    assert.deepEqual(w.calls.tabs.remove, [301, 302, 303]);
  });
});
