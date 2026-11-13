'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker } = require('./layer1_harness');

function plain(obj) {
  return obj && typeof obj === 'object' ? { category: obj.category, hostname: obj.hostname } : obj;
}

test('Layer 1 domain classification - hostnameMatches and classifyDomain', async (t) => {
  const { monitor } = await bootLayer1Worker();

  await t.test('hostnameMatches: exact, subdomain, boundary-safe', () => {
    assert.equal(monitor.hostnameMatches('instagram.com', 'instagram.com'), true);
    assert.equal(monitor.hostnameMatches('www.instagram.com', 'instagram.com'), true);
    assert.equal(monitor.hostnameMatches('m.instagram.com', 'instagram.com'), true);
    assert.equal(monitor.hostnameMatches('instagram.com.example.org', 'instagram.com'), false);
    assert.equal(monitor.hostnameMatches('notinstagram.com', 'instagram.com'), false);
    assert.equal(monitor.hostnameMatches('evilinstagram.com', 'instagram.com'), false);
    assert.equal(monitor.hostnameMatches('WWW.INSTAGRAM.COM', 'instagram.com'), true);
    assert.equal(monitor.hostnameMatches('', 'instagram.com'), false);
    assert.equal(monitor.hostnameMatches('instagram.com', ''), false);
  });

  await t.test('classifyDomain: blocked exact/www/subdomain from configured set', () => {
    assert.deepEqual(plain(monitor.classifyDomain('https://instagram.com/')), { category: 'BLOCKED_DOMAIN', hostname: 'instagram.com' });
    assert.deepEqual(plain(monitor.classifyDomain('https://www.instagram.com/reels/')), { category: 'BLOCKED_DOMAIN', hostname: 'www.instagram.com' });
    assert.deepEqual(plain(monitor.classifyDomain('https://m.instagram.com/')), { category: 'BLOCKED_DOMAIN', hostname: 'm.instagram.com' });
  });

  await t.test('classifyDomain: allowed exact/subdomain from configured set', () => {
    assert.deepEqual(plain(monitor.classifyDomain('https://github.com/')), { category: 'ALLOWED_DOMAIN', hostname: 'github.com' });
    assert.deepEqual(plain(monitor.classifyDomain('https://www.github.com/openai')), { category: 'ALLOWED_DOMAIN', hostname: 'www.github.com' });
    assert.deepEqual(plain(monitor.classifyDomain('https://stackoverflow.com/questions/1')), { category: 'ALLOWED_DOMAIN', hostname: 'stackoverflow.com' });
  });

  await t.test('classifyDomain: mixed-content domains', () => {
    assert.deepEqual(plain(monitor.classifyDomain('https://youtube.com/')), { category: 'MIXED_CONTENT_DOMAIN', hostname: 'youtube.com' });
    assert.deepEqual(plain(monitor.classifyDomain('https://www.youtube.com/watch?v=dQw4w9WgXcQ')), { category: 'MIXED_CONTENT_DOMAIN', hostname: 'www.youtube.com' });
    assert.deepEqual(plain(monitor.classifyDomain('https://youtu.be/dQw4w9WgXcQ')), { category: 'MIXED_CONTENT_DOMAIN', hostname: 'youtu.be' });
    assert.deepEqual(plain(monitor.classifyDomain('https://web.whatsapp.com/')), { category: 'MIXED_CONTENT_DOMAIN', hostname: 'web.whatsapp.com' });
  });

  await t.test('classifyDomain: unknown domain', () => {
    assert.deepEqual(plain(monitor.classifyDomain('https://example.org/')), { category: 'UNKNOWN_DOMAIN', hostname: 'example.org' });
  });

  await t.test('classifyDomain: boundary-safe lookalikes must not match blocked domain', () => {
    const r1 = plain(monitor.classifyDomain('https://instagram.com.example.org/path'));
    assert.equal(r1.category, 'UNKNOWN_DOMAIN');
    assert.equal(r1.hostname, 'instagram.com.example.org');
    const r2 = plain(monitor.classifyDomain('https://notinstagram.com/'));
    assert.equal(r2.category, 'UNKNOWN_DOMAIN');
    assert.equal(r2.hostname, 'notinstagram.com');
  });

  await t.test('classifyDomain: invalid, empty, missing, and non-HTTP/internal schemes', () => {
    assert.deepEqual(plain(monitor.classifyDomain('not-a-url')), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain('')), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain(null)), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain(undefined)), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain('chrome://extensions/')), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain('edge://settings')), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain('about:blank')), { category: 'UNKNOWN_DOMAIN', hostname: null });
    assert.deepEqual(plain(monitor.classifyDomain('chrome-extension://abcdef/popup.html')), { category: 'UNKNOWN_DOMAIN', hostname: null });
  });

  await t.test('classifyDomain: URL with credentials and unusual port', () => {
    const blocked = plain(monitor.classifyDomain('https://user:pass@instagram.com:8443/path?q=1'));
    assert.equal(blocked.category, 'BLOCKED_DOMAIN');
    assert.equal(blocked.hostname, 'instagram.com');
    const allowed = plain(monitor.classifyDomain('https://user:pass@github.com:443/repo'));
    assert.equal(allowed.category, 'ALLOWED_DOMAIN');
    assert.equal(allowed.hostname, 'github.com');
  });

  await t.test('classifyDomain: hostname case normalization', () => {
    const r = plain(monitor.classifyDomain('https://WWW.FaceBook.COM/profile'));
    assert.equal(r.category, 'BLOCKED_DOMAIN');
    assert.equal(r.hostname, 'www.facebook.com');
  });

  await t.test('classifyDomain: trailing-dot hostname behavior (URL parser dependent)', () => {
    // Verify actual production behavior without inventing expectations.
    const r = plain(monitor.classifyDomain('https://instagram.com./'));
    assert.ok(['BLOCKED_DOMAIN', 'UNKNOWN_DOMAIN'].includes(r.category));
    // If parsed hostname preserves trailing dot, boundary-safe match may fail; assert consistency.
    if (r.hostname === 'instagram.com.') {
      assert.equal(r.category, 'UNKNOWN_DOMAIN');
    } else if (r.hostname === 'instagram.com') {
      assert.equal(r.category, 'BLOCKED_DOMAIN');
    }
  });
});
