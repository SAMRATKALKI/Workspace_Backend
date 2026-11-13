'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker, deferred } = require('./layer1_harness');

test('Layer 1 multiple-tab independence', async (t) => {
  await t.test('two different blocked tabs are processed independently with correct tab IDs', async () => {
    const w = await bootLayer1Worker();
    await w.navigate(1, 'https://www.instagram.com/');
    await w.navigate(2, 'https://www.tiktok.com/');
    assert.deepEqual(w.calls.tabs.remove, [1, 2]);
    assert.equal(w.monitor.blockedCount, 2);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com', 'www.tiktok.com']);
  });

  await t.test('blocking one tab does not remove an allowed tab', async () => {
    const w = await bootLayer1Worker();
    await w.navigate(10, 'https://github.com/');
    await w.navigate(11, 'https://www.instagram.com/');
    assert.deepEqual(w.calls.tabs.remove, [11]);
    assert.equal(w.monitor.blockedCount, 1);
    assert.equal(w.monitor.previousAllowedPage.get(10), 'https://github.com/');
  });

  await t.test('processing guard is scoped to tab IDs (one pending tab does not block another)', async () => {
    const gate1 = deferred();
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemove: {
          20: async (id) => { await gate1.promise; w.tabs.delete(id); },
        },
      },
    });
    w.tabs.set(20, { id: 20, url: 'https://www.instagram.com/' });
    w.tabs.set(21, { id: 21, url: 'https://www.tiktok.com/' });

    const p1 = w.monitor.handleTabChange(w.tabs.get(20));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(w.monitor.processingTabs.has(20), true);
    assert.equal(w.calls.tabs.remove.length, 1);

    await w.monitor.handleTabChange(w.tabs.get(21));
    assert.deepEqual(w.calls.tabs.remove, [20, 21], 'tab 21 must not be blocked by tab 20 pending removal');
    assert.equal(w.monitor.blockedCount, 2);

    gate1.resolve();
    await p1;
    assert.equal(w.monitor.processingTabs.has(20), false);
    assert.equal(w.monitor.processingTabs.has(21), false);
  });

  await t.test('one tab removal failure does not corrupt another tab enforcement', async () => {
    let calls = 0;
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemoveAll: async (id) => {
          calls += 1;
          if (id === 30) throw new Error('tab 30 remove failed');
          w.tabs.delete(id);
        },
      },
    });
    await w.navigate(30, 'https://www.instagram.com/');
    await w.navigate(31, 'https://www.tiktok.com/');
    assert.deepEqual(w.calls.tabs.remove, [30, 31]);
    assert.equal(calls, 2);
    assert.equal(w.monitor.blockedCount, 2);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com', 'www.tiktok.com']);
    assert.equal(w.monitor.processingTabs.has(30), false);
    assert.equal(w.monitor.processingTabs.has(31), false);
  });

  await t.test('concurrent events across tabs do not cause incorrect shared-state mutations', async () => {
    const w = await bootLayer1Worker();
    w.tabs.set(40, { id: 40, url: 'https://www.instagram.com/' });
    w.tabs.set(41, { id: 41, url: 'https://www.facebook.com/' });
    w.tabs.set(42, { id: 42, url: 'https://github.com/' });
    await Promise.all([
      w.monitor.handleTabChange(w.tabs.get(40)),
      w.monitor.handleTabChange(w.tabs.get(41)),
      w.monitor.handleTabChange(w.tabs.get(42)),
    ]);
    assert.equal(w.monitor.blockedCount, 2);
    assert.equal(new Set(w.calls.tabs.remove).size, 2);
    assert.ok(w.calls.tabs.remove.includes(40));
    assert.ok(w.calls.tabs.remove.includes(41));
    assert.ok(!w.calls.tabs.remove.includes(42));
    assert.equal(w.monitor.previousAllowedPage.get(42), 'https://github.com/');
  });
});
