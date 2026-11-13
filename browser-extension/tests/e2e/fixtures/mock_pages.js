async function installMockPages(context) {
  const html = (title, body = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
  const fulfill = async (route, title, status = 200) => route.fulfill({ status, contentType: 'text/html; charset=utf-8', body: html(title) });

  // Common test domains used by suites (hostname-preserving)
  const simpleHosts = [
    'https://www.instagram.com/**',
    'https://instagram.com/**',
    'https://www.facebook.com/**',   // additional blocked domain (Group F)
    'https://m.facebook.com/**',     // blocked subdomain (Group F)
    'https://www.netflix.com/**',    // additional blocked domain
    'https://github.com/**',         // allowed domain (Group F)
    'https://stackoverflow.com/**',  // allowed domain
    'https://unknown-example.test/**', // unknown domain (Group F) - routed deterministically
    'https://example.com/**',        // unknown/non-blocked safe page used in existing tests
  ];
  for (const pattern of simpleHosts) {
    await context.route(pattern, async (route) => {
      const u = new URL(route.request().url());
      await fulfill(route, `Mock ${u.hostname}${u.pathname}`);
    });
  }

  const youtubeHtml = (title, vid) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
    <h1>${title}</h1>
    <div id="vid">${vid || ''}</div>
    <script>window.__mockYouTube = true;</script>
  </body></html>`;

  await context.route('https://www.youtube.com/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/watch') {
      const vid = url.searchParams.get('v') || 'unknown';
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: youtubeHtml(`Watch ${vid}`, vid) });
      return;
    }
    if (path === '/' || path === '') {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: youtubeHtml('YouTube Home', '') });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: youtubeHtml(`YouTube ${path}`, '') });
  });

  await context.route('https://youtube.com/**', async (route) => {
    const u = route.request().url().replace('https://youtube.com', 'https://www.youtube.com');
    await route.fulfill({ status: 302, headers: { location: u } });
  });

  await context.route('https://m.youtube.com/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/watch') {
      const vid = url.searchParams.get('v') || 'unknown';
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: youtubeHtml(`Watch ${vid}`, vid) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: youtubeHtml('YouTube Mobile', '') });
  });
}

module.exports = { installMockPages };
