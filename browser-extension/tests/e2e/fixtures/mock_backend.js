const http = require('http');

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(data),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (chunk) => { buf += chunk; });
    req.on('end', () => resolve(buf));
    req.on('error', reject);
  });
}

class MockBackend {
  constructor(options = {}) {
    this.host = options.host || '127.0.0.1';
    this.port = options.port || 8000;
    this.server = null;
    this.requests = [];
    this.classificationByVideoId = new Map(Object.entries(options.classificationByVideoId || {}));
    this.defaultClassification = options.defaultClassification || 'EDUCATION_WORK';
    this.classifyHttpStatus = options.classifyHttpStatus || 200;
    this.classifyHttpStatusByVideoId = new Map();
    this.classifyNetworkFailure = !!options.classifyNetworkFailure;
    this.classifyNetworkFailureByVideoId = new Set();
    this.classifyDelayMs = options.classifyDelayMs || 0;
    this.classifyDelayMsByVideoId = new Map();
    this.delayResolversByVideoId = new Map(); // videoId -> array of resolve fns for manual release
    this.sessionCounter = 0;
  }

  setClassification(videoId, classification) {
    this.classificationByVideoId.set(videoId, classification);
  }

  // test infra: simulate backend active-session conflict on POST /session/start
  setSessionStartConflict(conflict) {
    this.sessionStartConflict = !!conflict;
  }

  setDefaultClassification(classification) {
    this.defaultClassification = classification;
  }

  setClassifyHttpStatus(status) {
    this.classifyHttpStatus = status;
  }

  setClassifyHttpStatusForVideo(videoId, status) {
    if (status == null) this.classifyHttpStatusByVideoId.delete(videoId);
    else this.classifyHttpStatusByVideoId.set(videoId, status);
  }

  setClassifyNetworkFailure(enabled) {
    this.classifyNetworkFailure = !!enabled;
  }

  setClassifyNetworkFailureForVideo(videoId, enabled = true) {
    if (enabled) this.classifyNetworkFailureByVideoId.add(videoId);
    else this.classifyNetworkFailureByVideoId.delete(videoId);
  }

  setClassifyDelayMs(ms) {
    this.classifyDelayMs = ms || 0;
  }

  setClassifyDelayForVideo(videoId, ms) {
    if (ms == null) this.classifyDelayMsByVideoId.delete(videoId);
    else this.classifyDelayMsByVideoId.set(videoId, ms);
  }

  // Hold next classification request(s) for videoId until releaseClassificationForVideo is called.
  holdClassificationForVideo(videoId, count = 1) {
    if (!this.delayResolversByVideoId.has(videoId)) this.delayResolversByVideoId.set(videoId, []);
    const arr = this.delayResolversByVideoId.get(videoId);
    // marker entries represent pending holds to be consumed by incoming requests
    for (let i = 0; i < count; i++) arr.push({ hold: true });
  }

  releaseClassificationForVideo(videoId, count = 1) {
    const arr = this.delayResolversByVideoId.get(videoId) || [];
    let released = 0;
    for (const item of arr) {
      if (released >= count) break;
      if (item && typeof item.resolve === 'function') {
        item.resolve();
        item.resolve = null;
        released++;
      }
    }
  }

  clearRequests() {
    this.requests = [];
  }

  getRequests(filter = {}) {
    return this.requests.filter((r) => {
      if (filter.path && r.path !== filter.path) return false;
      if (filter.method && r.method !== filter.method) return false;
      return true;
    });
  }

  getClassificationRequests(videoId) {
    return this.requests.filter((r) => r.method === 'POST' && r.path === '/analyze/youtube' && r.body && r.body.video_id === videoId);
  }

  async waitForClassificationRequest(videoId, count = 1, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.getClassificationRequests(videoId).length >= count) return this.getClassificationRequests(videoId);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for ${count} classification request(s) for ${videoId}. Have: ${this.getClassificationRequests(videoId).length}`);
  }

  async start() {
    if (this.server) return;
    this.server = http.createServer(async (req, res) => {
      try {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          });
          res.end();
          return;
        }

        const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const path = url.pathname;
        let bodyText = '';
        let bodyJson = null;
        if (req.method === 'POST' || req.method === 'PUT') {
          bodyText = await readBody(req);
          try { bodyJson = bodyText ? JSON.parse(bodyText) : null; } catch { bodyJson = null; }
        }

        const record = {
          method: req.method,
          path,
          url: req.url,
          headers: req.headers,
          bodyText,
          body: bodyJson,
          timestamp: Date.now(),
        };
        this.requests.push(record);

        if (req.method === 'GET' && path === '/health') {
          sendJson(res, 200, { status: 'ok', service: 'mock-ai-backend' });
          return;
        }

        if (req.method === 'POST' && path === '/debug/layer2/event') {
          sendJson(res, 200, { success: true });
          return;
        }

        if (req.method === 'POST' && path === '/analyze/youtube') {
          const videoId = bodyJson && bodyJson.video_id ? String(bodyJson.video_id) : '';

          // Per-video/manual hold support: wait until explicitly released
          const holds = this.delayResolversByVideoId.get(videoId);
          if (holds && holds.length > 0) {
            const idx = holds.findIndex((h) => h && h.hold && typeof h.resolve !== 'function');
            if (idx !== -1) {
              await new Promise((resolve) => { holds[idx].resolve = resolve; });
            }
          }

          if (this.classifyNetworkFailure || this.classifyNetworkFailureByVideoId.has(videoId)) {
            try { req.socket.destroy(); } catch {}
            return;
          }
          const delayMs = this.classifyDelayMsByVideoId.has(videoId) ? this.classifyDelayMsByVideoId.get(videoId) : this.classifyDelayMs;
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));

          const classification = this.classificationByVideoId.has(videoId)
            ? this.classificationByVideoId.get(videoId)
            : this.defaultClassification;

          const status = this.classifyHttpStatusByVideoId.has(videoId) ? this.classifyHttpStatusByVideoId.get(videoId) : this.classifyHttpStatus;
          if (status !== 200) {
            sendJson(res, status, { detail: `Mock HTTP ${status}` });
            return;
          }

          if (classification === 'ERROR') {
            sendJson(res, 200, {
              success: false,
              classification: 'ERROR',
              video_id: videoId,
              raw_result: null,
              error: 'Mock classifier error',
              cached: false,
            });
            return;
          }

          sendJson(res, 200, {
            success: true,
            classification,
            video_id: videoId,
            raw_result: classification === 'EDUCATION_WORK' ? 'is an educational content' : 'does not seem to be an educational content',
            error: null,
            cached: false,
          });
          return;
        }

        // ADDITIVE (test infra only; no Layer1/2 change): support reconcile GET /session/focus/current
        if (req.method === 'GET' && path === '/session/focus/current') {
          if (this.activeSessionId) {
            sendJson(res, 200, {
              success: true, session_active: true, session_id: this.activeSessionId,
              subject: 'WorkSpace Focus Session', duration_minutes: 60,
              session_start: this.activeSessionStart || new Date().toISOString(),
              elapsed_minutes: 0, target_minutes: 60, distractions_blocked: 0, productivity_score: 0.0,
            });
          } else {
            sendJson(res, 200, { success: true, session_active: false, session_start: null, elapsed_minutes: 0, target_minutes: 120, distractions_blocked: 0, productivity_score: 0.0 });
          }
          return;
        }

        if (req.method === 'POST' && path === '/session/start') {
          // active-session conflict: return existing active session (adopted; no duplicate create)
          if (this.sessionStartConflict && this.activeSessionId) {
            sendJson(res, 409, {
              success: true, error: 'active session already exists',
              data: { session: { id: this.activeSessionId, user_id: 'guest', subject: 'WorkSpace Focus Session', goal_minutes: 60, start_time: this.activeSessionStart || new Date().toISOString(), end_time: null, average_focus: null } },
            });
            return;
          }
          this.sessionCounter += 1;
          const id = `mock-session-${this.sessionCounter}`;
          this.activeSessionId = id;
          this.activeSessionStart = new Date().toISOString();
          sendJson(res, 200, {
            success: true,
            data: {
              session: {
                id,
                user_id: 'guest',
                subject: bodyJson && bodyJson.subject ? bodyJson.subject : 'WorkSpace Focus Session',
                goal_minutes: bodyJson && bodyJson.goal_minutes ? bodyJson.goal_minutes : 60,
                start_time: new Date().toISOString(),
                end_time: null,
                average_focus: null,
              },
            },
          });
          return;
        }

        if (req.method === 'PUT' && /^\/session\/[^/]+\/end$/.test(path)) {
          const sessionId = path.split('/')[2];
          if (this.activeSessionId === sessionId) this.activeSessionId = null;
          sendJson(res, 200, {
            success: true,
            data: {
              session: {
                id: sessionId,
                ended: true,
                average_focus: bodyJson ? bodyJson.average_focus : null,
              },
            },
          });
          return;
        }

        sendJson(res, 404, { detail: `Not found: ${req.method} ${path}` });
      } catch (err) {
        try { sendJson(res, 500, { detail: String(err && err.message || err) }); } catch {}
      }
    });

    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  async stop() {
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
  }
}

module.exports = { MockBackend };
