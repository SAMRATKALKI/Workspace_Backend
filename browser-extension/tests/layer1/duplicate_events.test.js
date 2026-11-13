'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker, deferred } = require('./layer1_harness');

test('Layer 1 duplicate-event prevention and processing guard behavior', async (t) => {
  await t.test('same blocked tab event triggered twice while removal is pending does not duplicate enforcement', async () => {
    const removeGate = deferred();
    let removeCalls = 0;
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemove: {
          1: async (id) => {
            removeCalls += 1;
            await removeGate.promise;
            w.tabs.delete(id);
          },
        },
      },
    });
    const tab = { id: 1, url: 'https://www.instagram.com/' };
    w.tabs.set(1, tab);

    const p1 = w.monitor.handleTabChange(tab);
    const p2 = w.monitor.handleTabChange(tab);
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(removeCalls, 1, 'chrome.tabs.remove must be called once for overlapping duplicate events');
    assert.equal(w.monitor.blockedCount, 1, 'blocked count must increment once');
    assert.equal(w.calls.notifications.create.length, 1, 'notification must be created once');
    assert.equal(w.monitor.processingTabs.has(1), true, 'processing guard should be held while removal pending');

    removeGate.resolve();
    await Promise.all([p1, p2]);
    assert.equal(w.monitor.processingTabs.has(1), false, 'processing guard must be cleaned up after success');
  });

  await t.test('multiple navigation events for same tab with fast removal do not overlap when guard is cleaned (sequential behavior)', async () => {
    // Production clears processingTabs in finally after await tabs.remove resolves.
    // With immediate removal, sequential duplicate events can be processed sequentially.
    const w = await bootLayer1Worker();
    const tab = { id: 2, url: 'https://www.instagram.com/' };
    w.tabs.set(2, tab);
    await w.monitor.handleTabChange(tab);
    await w.monitor.handleTabChange(tab); // same tab/url again
    assert.deepEqual(w.calls.tabs.remove, [2, 2], 'sequential events after cleanup may both enforce (actual production behavior)');
    assert.equal(w.monitor.blockedCount, 2);
    assert.equal(w.calls.notifications.create.length, 2);
    assert.equal(w.monitor.processingTabs.has(2), false);
  });

  await t.test('processing guard cleanup after failure allows later independent event for same tab ID', async () => {
    let attempt = 0;
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemove: {
          3: async () => {
            attempt += 1;
            if (attempt === 1) throw new Error('transient remove failure');
            w.tabs.delete(3);
          },
        },
      },
    });
    const tab = { id: 3, url: 'https://www.instagram.com/' };
    w.tabs.set(3, tab);
    await w.monitor.handleTabChange(tab);
    assert.equal(attempt, 1);
    assert.equal(w.monitor.processingTabs.has(3), false);

    w.tabs.set(3, { id: 3, url: 'https://www.instagram.com/again' });
    await w.monitor.handleTabChange(w.tabs.get(3));
    assert.equal(attempt, 2, 'later event should be processed after cleanup');
    assert.deepEqual(w.calls.tabs.remove, [3, 3]);
    assert.equal(w.monitor.blockedCount, 2);
  });

  await t.test('asynchronous race: overlapping events on same tab share single in-flight enforcement', async () => {
    const gate = deferred();
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemoveAll: async (id) => { await gate.promise; w.tabs.delete(id); },
      },
    });
    const tab = { id: 4, url: 'https://www.tiktok.com/' };
    w.tabs.set(4, tab);
    const inflight = [
      w.monitor.handleTabChange(tab),
      w.monitor.enforceLayer1Block(tab, 'www.tiktok.com'),
      w.monitor.handleTabChange(tab),
    ];
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(w.calls.tabs.remove.length, 1);
    assert.equal(w.monitor.blockedCount, 1);
    assert.equal(w.calls.notifications.create.length, 1);
    gate.resolve();
    await Promise.all(inflight);
    assert.equal(w.monitor.processingTabs.has(4), false);
  });
});
