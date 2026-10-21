# WorkSpace Repository - Complete Codebase Architecture

**Note:** All file names and code locations in this document are clickable markdown links (e.g., [background_simple.js:199](../browser-extension/background_simple.js#L199)) that open the corresponding source file and line directly in VS Code.

## 1. Architecture Overview

Based on actual code inspection of the repository.

### Actual Architecture Structure

```
User
 -> Frontend (HTML/JS) - Browser Extension (popup, content, background)
 -> API Layer - FastAPI Backend ([main.py](../ai-backend/app/main.py#L81) + [working_main.py](../ai-backend/working_main.py#L60))
 -> Services Layer - ([TabService](../ai-backend/app/services/tab_service.py#L73), [SessionService](../ai-backend/app/services/session_service.py#L17), [ScreenService](../ai-backend/app/services/screen_service.py#L48), [FocusService](../ai-backend/app/services/focus_service.py#L45), [IntelligenceService](../ai-backend/app/services/intelligence_service.py#L15), [PostureService](../ai-backend/app/services/posture_service.py#L15), [FaceAnalysisService](../app/services/face_service.py#L18))
 -> Database - MongoDB (sessions, events, url_cache collections)
```

**Major Components:**

- **Browser Extension** (Manifest V3): browser-extension/ - Contains background scripts ([background_simple.js](../browser-extension/background_simple.js#L1), [background.js](../browser-extension/background.js#L1)), content scripts ([content.js](../browser-extension/content.js#L1)), popup UI ([popup_simple.html](../browser-extension/popup_simple.html), [popup_simple.js](../browser-extension/popup_simple.js#L1)). Runs in Chrome and monitors tabs in real-time.
- **Python FastAPI Backend** (ai-backend/): Main API server on port 8000 ([working_main.py](../ai-backend/working_main.py#L60) / [app/main.py](../ai-backend/app/main.py#L81)). Provides analysis endpoints, session management, AI assistant.
- **Node.js Express Backend** (backend/): Voice assistant backend on port 4001 with STT/TTS placeholder endpoints ([server.js](../backend/src/server.js#L1)).
- **Face Analysis Module** (app/): MediaPipe-based face analysis service ([face_service.py](../app/services/face_service.py#L18)) and API endpoints ([analyze_face.py](../app/api/routes/analyze_face.py#L22)).
- **Database**: MongoDB (local or Atlas). Collections: sessions, events, url_cache.

## 2. Startup Flow (python [working_main.py](../ai-backend/working_main.py))
- Runs from [working_main.py](../ai-backend/working_main.py#L27) on port 8000 (default)
- Loads config from environment ([SimpleConfig](../ai-backend/working_main.py#L27)), sets up [FastAPI app](../ai-backend/working_main.py#L60) with CORS and [lifespan](../ai-backend/working_main.py#L51)
- Registers endpoints for health, screen/focus/tab/posture/face analysis, sessions, metrics
- Uses uvicorn to serve app ([uvicorn.run](../ai-backend/working_main.py#L528))

## 3. Blocking Feature (Core Flow)
1. User starts session in extension popup ([popup_simple.js:39](../browser-extension/popup_simple.js#L39))
2. Extension monitors tabs via [chrome.tabs.onUpdated](../browser-extension/background_simple.js#L111) / [onActivated](../browser-extension/background_simple.js#L119) and alarms (5s polling: [checkCurrentTab](../browser-extension/background_simple.js#L531))
3. On tab change: checks if URL is distracting via [handleTabChange()](../browser-extension/background_simple.js#L130) -> [isDistractingSite()](../browser-extension/background_simple.js#L199) (local domain list)
4. If distracting: shows 5-second warning overlay via [showBlockingWarning()](../browser-extension/background_simple.js#L426) -> calls [blockTab()](../browser-extension/background_simple.js#L451)
5. [blockTab()](../browser-extension/background_simple.js#L451) redirects to [blocked.html](../browser-extension/blocked.html) or closes tab using Chrome APIs
6. Decision made client-side; falls back to local analysis ([localYouTubeAnalysis](../browser-extension/background_simple.js#L285)) if backend unreachable

**Why extension continues blocking after server stops:** [sessionActive](../browser-extension/background_simple.js#L3) is stored in extension service worker memory (client-side). No server shutdown signal/heartbeat. On fetch failure, extension falls back to local analysis and keeps operating.

## 4. Connection
- HTTP REST to port 8000 ([POST /analyze/tab](../ai-backend/app/api/routes/analyze_tab.py#L21) etc.)
- No WebSocket/persistent connection
- 5s polling via chrome.alarms ([checkCurrentTab()](../browser-extension/background_simple.js#L531))
- Graceful fallback to local logic on backend failure ([analyzeWithBackend()](../browser-extension/background_simple.js#L245))

## 5. Features (12 total)
1. Tab Blocking 2. Tab Monitoring 3. YouTube Smart Analysis 4. Focus Sessions 5. Backend Tab Analysis 6. Screen Analysis 7. Face Analysis (MediaPipe EAR, gaze, head tilt, fatigue; privacy-safe) 8. Posture Analysis 9. Session Management 10. Intelligent Assistant 11. Metrics/Monitoring 12. Voice Backend (Node.js placeholders)

## 6. Key Files
- [working_main.py](../ai-backend/working_main.py#L1) (entry)
- [background_simple.js](../browser-extension/background_simple.js#L1) (core blocking)
- [background.js](../browser-extension/background.js#L1) (AI integration)
- [manifest.json](../browser-extension/manifest.json)
- [tab_service.py](../ai-backend/app/services/tab_service.py#L73)
- [session_service.py](../ai-backend/app/services/session_service.py#L17)
- [face_service.py](../app/services/face_service.py#L18) / [analyze_face.py](../app/api/routes/analyze_face.py#L22) (face analysis)
- [popup_simple.js](../browser-extension/popup_simple.js#L1)

## 7. Note
All paths and function names reflect actual codebase. File created cleanly as UTF-8 text (no binary encoding issues).

---

## 8. Complete Architecture Tree - What Connects to What

WORKSPACE REPOSITORY
│
├── USER INTERACTION
│   ├── Chrome Browser
│   │   ├── Extension Popup ([popup_simple.html](../browser-extension/popup_simple.html)/[popup_simple.js](../browser-extension/popup_simple.js#L1))
│   │   │   ├── Start Session button -> [chrome.runtime.sendMessage('start_session')](../browser-extension/popup_simple.js#L41)
│   │   │   ├── Stop Session button -> [chrome.runtime.sendMessage('stop_session')](../browser-extension/popup_simple.js#L63)
│   │   │   └── Get Status -> [chrome.runtime.sendMessage('get_status')](../browser-extension/popup_simple.js#L24)
│   │   ├── Background Service Worker ([background_simple.js](../browser-extension/background_simple.js#L1))
│   │   │   ├── [chrome.tabs.onUpdated](../browser-extension/background_simple.js#L111) -> [handleTabChange()](../browser-extension/background_simple.js#L130)
│   │   │   ├── [chrome.tabs.onActivated](../browser-extension/background_simple.js#L119) -> [handleTabChange()](../browser-extension/background_simple.js#L130)
│   │   │   ├── chrome.alarms.onAlarm (5s) -> [checkCurrentTab()](../browser-extension/background_simple.js#L531)
│   │   │   ├── [chrome.runtime.onMessage](../browser-extension/background_simple.js#L42) (popup/commands)
│   │   │   │   ├── 'start_session' -> [startSession()](../browser-extension/background_simple.js#L542)
│   │   │   │   ├── 'stop_session' -> [stopSession()](../browser-extension/background_simple.js#L557)
│   │   │   │   ├── 'get_status' -> return state ([setupMessageListeners](../browser-extension/background_simple.js#L42))
│   │   │   │   └── 'check_tab' -> [checkCurrentTab()](../browser-extension/background_simple.js#L531)
│   │   │   ├── chrome.tabs API (update/remove/query)
│   │   │   ├── chrome.scripting.executeScript() ([getTabContent](../browser-extension/background_simple.js#L226))
│   │   │   ├── chrome.notifications.create() (blocked alerts)
│   │   │   ├── chrome.storage.local ([saveSessionData](../browser-extension/background_simple.js#L582))
│   │   │   └── fetch() HTTP -> Backend API ([analyzeWithBackend](../browser-extension/background_simple.js#L245))
│   │   ├── Content Script ([content.js](../browser-extension/content.js#L1))
│   │   │   ├── chrome.runtime.onMessage (overlay commands)
│   │   │   ├── window.history pushState/replaceState monitoring
│   │   │   └── DOM injection (blocking overlays)
│   │   └── Blocked Page ([blocked.html](../browser-extension/blocked.html))
│   │       ├── Countdown timer (10s)
│   │       └── Educational alternatives links
│   └── Frontend Dashboard (frontend/*.html/js)
│       ├── REST API calls -> Backend
│       └── Session/Analytics UI
│
├── PYTHON FASTAPI BACKEND (ai-backend/)
│   ├── Entry Points
│   │   ├── [working_main.py](../ai-backend/working_main.py#L1) (USED - port 8000)
│   │   │   ├── [SimpleConfig](../ai-backend/working_main.py#L27) (env vars)
│   │   │   ├── [FastAPI app](../ai-backend/working_main.py#L60) + CORS + [lifespan](../ai-backend/working_main.py#L51)
│   │   │   ├── Health endpoints ([/health](../ai-backend/working_main.py#L118), [/health/detailed](../ai-backend/working_main.py#L128))
│   │   │   ├── Analysis endpoints ([/analyze/screen](../ai-backend/working_main.py#L158), [/analyze/focus](../ai-backend/working_main.py#L194), [/analyze/tab](../ai-backend/working_main.py#L231), [/analyze/posture](../ai-backend/working_main.py#L488))
│   │   │   └── [uvicorn.run()](../ai-backend/working_main.py#L528)
│   │   └── [main.py](../ai-backend/app/main.py#L1) (ALTERNATIVE - full featured)
│   │       ├── Middleware chain ([CORS, RateLimit, RequestLogging, Errors](../ai-backend/app/main.py#L90))
│   │       ├── Route includes ([health, analyze/*, session, intelligent_assistant, metrics](../ai-backend/app/main.py#L138))
│   │       ├── [Lifespan](../ai-backend/app/main.py#L46) (create_indexes, close_db)
│   │       └── [uvicorn.run()](../ai-backend/app/main.py#L221)
│   ├── Core Layer
│   │   ├── [config.py](../ai-backend/app/core/config.py#L1) ([Settings](../ai-backend/app/core/config.py#L14), CORS origins, MongoDB, Clerk auth)
│   │   ├── [database.py](../ai-backend/app/core/database.py#L1) ([AsyncIOMotorClient / get_database](../ai-backend/app/core/database.py#L20), collections, indexes)
│   │   ├── [auth.py](../ai-backend/app/core/auth.py#L1) ([Clerk JWT verify](../ai-backend/app/core/auth.py#L54), [get_current_user](../ai-backend/app/core/auth.py#L101), [get_optional_user](../ai-backend/app/core/auth.py#L135))
│   │   ├── [errors.py](../ai-backend/app/core/errors.py#L1) ([WorkspaceException](../ai-backend/app/core/errors.py#L17), handlers)
│   │   ├── [logging.py](../ai-backend/app/core/logging.py#L1) ([RequestLoggingMiddleware](../ai-backend/app/core/logging.py#L19))
│   │   ├── [rate_limiting.py](../ai-backend/app/core/rate_limiting.py#L1) ([RateLimitMiddleware](../ai-backend/app/core/rate_limiting.py#L19) - in-memory)
│   │   └── [metrics.py](../ai-backend/app/core/metrics.py#L1) ([MetricsCollector](../ai-backend/app/core/metrics.py#L55))
│   ├── API Routes (prefix /analyze or /session or /intelligent-assistant)
│   │   ├── [health.py](../ai-backend/app/api/routes/health.py#L1) -> [GET /health](../ai-backend/app/api/routes/health.py#L19) -> HealthResponse
│   │   ├── [analyze_tab.py](../ai-backend/app/api/routes/analyze_tab.py#L1) -> [POST /analyze/tab](../ai-backend/app/api/routes/analyze_tab.py#L21) -> [TabService.analyze_tab()](../ai-backend/app/services/tab_service.py#L77)
│   │   ├── [analyze_screen.py](../ai-backend/app/api/routes/analyze_screen.py#L1) -> [POST /analyze/screen](../ai-backend/app/api/routes/analyze_screen.py#L21) -> [ScreenService.analyze_screen()](../ai-backend/app/services/screen_service.py#L52)
│   │   ├── [analyze_focus.py](../ai-backend/app/api/routes/analyze_focus.py#L1) -> [POST /analyze/focus](../ai-backend/app/api/routes/analyze_focus.py#L21) -> [FocusService.analyze_focus()](../ai-backend/app/services/focus_service.py#L49)
│   │   ├── [analyze_posture.py](../ai-backend/app/api/routes/analyze_posture.py#L1) -> [POST /analyze/posture](../ai-backend/app/api/routes/analyze_posture.py#L21) -> [PostureService.analyze_posture()](../ai-backend/app/services/posture_service.py#L19)
│   │   ├── [session.py](../ai-backend/app/api/routes/session.py#L1) -> [Session CRUD](../ai-backend/app/api/routes/session.py#L27) -> [SessionService](../ai-backend/app/services/session_service.py#L17)
│   │   ├── [intelligent_assistant.py](../ai-backend/app/api/routes/intelligent_assistant.py#L1) -> [POST /voice-command](../ai-backend/app/api/routes/intelligent_assistant.py#L19) -> [IntelligenceService.process_voice_command()](../ai-backend/app/services/intelligence_service.py#L231)
│   │   └── [metrics.py](../ai-backend/app/api/routes/metrics.py#L1) -> [GET /metrics](../ai-backend/app/api/routes/metrics.py#L19) -> Prometheus + JSON metrics
│   ├── Models
│   │   ├── [requests.py](../ai-backend/app/models/requests.py#L1) (TabAnalyzeRequest, ScreenAnalyzeRequest, SessionStartRequest, etc.)
│   │   └── [responses.py](../ai-backend/app/models/responses.py#L1) (TabAnalysisResponse, ScreenAnalysisResponse, SessionData, etc.)
│   ├── Services
│   │   ├── [tab_service.py](../ai-backend/app/services/tab_service.py#L1) ([TabService](../ai-backend/app/services/tab_service.py#L73))
│   │   │   ├── [analyze_tab(url, title)](../ai-backend/app/services/tab_service.py#L77) -> TabAnalysisResult
│   │   │   ├── [_analyze_youtube()](../ai-backend/app/services/tab_service.py#L242) (keyword matching)
│   │   │   ├── [_get_cached_analysis()](../ai-backend/app/services/tab_service.py#L182) -> MongoDB url_cache
│   │   │   ├── [_cache_analysis()](../ai-backend/app/services/tab_service.py#L200) -> MongoDB url_cache (TTL 60s)
│   │   │   └── local fallback when ai_modules missing ([analyze_distraction_from_window](../ai-backend/app/services/tab_service.py#L25))
│   │   ├── [screen_service.py](../ai-backend/app/services/screen_service.py#L1) ([ScreenService.analyze_screen()](../ai-backend/app/services/screen_service.py#L52))
│   │   ├── [focus_service.py](../ai-backend/app/services/focus_service.py#L1) ([FocusService.analyze_focus()](../ai-backend/app/services/focus_service.py#L49))
│   │   ├── [posture_service.py](../ai-backend/app/services/posture_service.py#L1) ([PostureService.analyze_posture()](../ai-backend/app/services/posture_service.py#L19))
│   │   ├── [session_service.py](../ai-backend/app/services/session_service.py#L1) ([SessionService](../ai-backend/app/services/session_service.py#L17))
│   │   │   ├── [create_session()](../ai-backend/app/services/session_service.py#L21) -> MongoDB sessions
│   │   │   ├── [get_session()](../ai-backend/app/services/session_service.py#L83), [update_session()](../ai-backend/app/services/session_service.py#L120)
│   │   │   ├── [record_event()](../ai-backend/app/services/session_service.py#L259) -> MongoDB events
│   │   │   └── [get_user_sessions()](../ai-backend/app/services/session_service.py#L194), [get_active_sessions()](../ai-backend/app/services/session_service.py#L231)
│   │   ├── [intelligence_service.py](../ai-backend/app/services/intelligence_service.py#L1) ([IntelligenceService](../ai-backend/app/services/intelligence_service.py#L15))
│   │   │   ├── [process_voice_command()](../ai-backend/app/services/intelligence_service.py#L231) (keyword-based)
│   │   │   └── [analyze_user_context()](../ai-backend/app/services/intelligence_service.py#L80)
│   │   ├── [screen_analysis_service.py](../ai-backend/app/services/screen_analysis_service.py#L1) ([ScreenAnalysisService](../ai-backend/app/services/screen_analysis_service.py#L12) - OpenCV-based - MISSING DEPS)
│   │   ├── [face_analysis_service.py](../ai-backend/app/services/face_analysis_service.py#L1) ([FaceAnalysisService](../ai-backend/app/services/face_analysis_service.py#L13) - MediaPipe-based - MISSING DEPS)
│   │   └── [cache.py](../ai-backend/app/utils/cache.py#L1) ([URLCache utility](../ai-backend/app/utils/cache.py#L16))
│   └── Database (MongoDB via Motor)
│       ├── sessions collection (user_id, status, start_time indexes: [create_indexes](../ai-backend/app/core/database.py#L112))
│       ├── events collection (user_id, session_id, timestamp indexes: [create_indexes](../ai-backend/app/core/database.py#L112))
│       └── url_cache collection (url unique, expires_at TTL index: [create_indexes](../ai-backend/app/core/database.py#L112))
│
├── FACE ANALYSIS MODULE (app/ - separate from ai-backend/)
│   ├── [main.py](../app/main.py#L1) (includes [analyze_face router](../app/main.py#L107))
│   ├── [analyze_face.py](../app/api/routes/analyze_face.py#L1) -> [POST /api/v1/analyze-face](../app/api/routes/analyze_face.py#L22)
│   ├── [face_service.py](../app/services/face_service.py#L1) ([FaceAnalysisService](../app/services/face_service.py#L18))
│   │   ├── MediaPipe Face Mesh + Face Detection
│   │   ├── OpenCV image processing
│   │   ├── [calculate_eye_aspect_ratio() (EAR)](../app/services/face_service.py#L54)
│   │   ├── [estimate_head_pose()](../app/services/face_service.py#L92)
│   │   ├── [estimate_gaze_direction() (LEFT/RIGHT/CENTER/UNKNOWN)](../app/services/face_service.py#L124)
│   │   ├── [calculate_fatigue_score()](../app/services/face_service.py#L152)
│   │   └── [analyze_frame()](../app/services/face_service.py#L174) -> FaceAnalysisResponse
│   ├── [requests.py](../app/models/requests.py#L1) ([FaceAnalysisRequest](../app/models/requests.py#L12))
│   ├── [responses.py](../app/models/responses.py#L1) ([FaceAnalysisResponse](../app/models/responses.py#L26), [GazeDirection enum](../app/models/responses.py#L11))
│   └── [database.py](../app/core/database.py#L1) ([db.store_face_event -> MongoDB](../app/core/database.py#L65))
│
├── NODE.JS VOICE BACKEND (backend/)
│   ├── src/[server.js](../backend/src/server.js#L1) (Express)
│   │   ├── [POST /listen](../backend/src/server.js#L18) -> multer + STT placeholder
│   │   ├── [POST /speak](../backend/src/server.js#L25) -> TTS placeholder
│   │   └── [GET /health](../backend/src/server.js#L13)
│   └── [package.json](../backend/package.json) (express, cors, multer)
│
└── DATABASE (MongoDB)
    ├── sessions: {id, user_id, subject, goal_minutes, status, start_time, end_time, scores, timeline, sites}
    ├── events: {session_id, user_id, type, content_type, distraction_score, focus_score, fatigue_score, timestamp}
    └── url_cache: {url, result(TabAnalysisResult), expires_at (TTL 60s)}

### Data Flow Summary

EXTENSION BLOCKING FLOW:
User browses -> [chrome.tabs.onUpdated](../browser-extension/background_simple.js#L111) fires -> background.[handleTabChange(tab)](../browser-extension/background_simple.js#L130)
    -> [sessionActive check (line 131)](../browser-extension/background_simple.js#L131) -> [isDistractingSite(domain)](../browser-extension/background_simple.js#L199) [local list]
    -> If match: [showBlockingWarning()](../browser-extension/background_simple.js#L426) -> setTimeout(5s: [line 431](../browser-extension/background_simple.js#L431)) -> [blockTab()](../browser-extension/background_simple.js#L451)
        -> chrome.tabs.update(url=[blocked.html](../browser-extension/blocked.html)) OR chrome.tabs.remove() ([blockTab line 468](../browser-extension/background_simple.js#L468))
        -> chrome.notifications.create()
    -> Else if YouTube: [handleYouTube()](../browser-extension/background_simple.js#L159) -> fetch([/analyze/tab](../browser-extension/background_simple.js#L249)) OR [localYouTubeAnalysis()](../browser-extension/background_simple.js#L285)
    -> Else: fetch(/analyze/tab) -> local fallback on error ([analyzeWithBackend line 281](../browser-extension/background_simple.js#L281))
    -> Decision -> allow/block
EXTENSION -> BACKEND API:
Extension fetch() -> [POST http://localhost:8000/analyze/tab](../browser-extension/background_simple.js#L249) {url, title}
    -> FastAPI [POST /analyze/tab](../ai-backend/app/api/routes/analyze_tab.py#L21) ([analyze_tab.py:22](../ai-backend/app/api/routes/analyze_tab.py#L22))
    -> [TabService.analyze_tab()](../ai-backend/app/services/tab_service.py#L77)
        -> Check MongoDB url_cache ([_get_cached_analysis line 182](../ai-backend/app/services/tab_service.py#L182))
        -> If hit: return cached
        -> If miss: [_analyze_youtube()](../ai-backend/app/services/tab_service.py#L242) OR [analyze_distraction_from_window()](../ai-backend/app/services/tab_service.py#L25) [ai_modules or mock]
        -> Build TabAnalysisResult
        -> Cache in MongoDB url_cache ([_cache_analysis line 200](../ai-backend/app/services/tab_service.py#L200), upsert, TTL 60s)
        -> Return TabAnalysisResponse
    -> Extension receives response -> updates local decision
SESSION LIFECYCLE:
Popup Start -> [chrome.runtime.sendMessage('start_session')](../browser-extension/popup_simple.js#L41)
    -> background.[startSession()](../browser-extension/background_simple.js#L542) -> [sessionActive=true (line 544)](../browser-extension/background_simple.js#L544), start alarms
    -> User browses -> tab events recorded via analysis
    -> Popup Stop -> [chrome.runtime.sendMessage('stop_session')](../browser-extension/popup_simple.js#L63)
    -> background.[stopSession()](../browser-extension/background_simple.js#L557) -> [sessionActive=false (line 559)](../browser-extension/background_simple.js#L559), clear alarms
    -> background.[saveSessionData()](../browser-extension/background_simple.js#L582) -> chrome.storage.local.set()
BACKEND SESSION PERSISTENCE:
Extension calls [POST /session/start](../ai-backend/app/api/routes/session.py#L27) {subject, goal_minutes}
    -> [SessionService.create_session()](../ai-backend/app/services/session_service.py#L21) -> MongoDB sessions insert
    -> Analysis events -> [SessionService.record_event()](../ai-backend/app/services/session_service.py#L259) -> MongoDB events insert
    -> Session end [PUT /session/{id}/end](../ai-backend/app/api/routes/session.py#L117) -> [SessionService.update_session()](../ai-backend/app/services/session_service.py#L120) -> MongoDB update

### Cross-Component Communication Matrix
| From | To | Protocol | Data |
|------|-----|----------|------|
| Popup (JS) | Background (JS) | [chrome.runtime.sendMessage](../browser-extension/popup_simple.js#L24) | {action: [start_session](../browser-extension/popup_simple.js#L41)/[stop_session](../browser-extension/popup_simple.js#L63)/[get_status](../browser-extension/popup_simple.js#L24)} |
| Background (JS) | Chrome APIs | Native Extension APIs | tabs.update/remove/query, scripting, notifications, storage, alarms |
| Background (JS) | Backend (Python) | HTTP REST (fetch) | [POST /analyze/tab](../ai-backend/app/api/routes/analyze_tab.py#L21) {url, title}, [POST /analyze/screen](../ai-backend/app/api/routes/analyze_screen.py#L21), [POST /session/start](../ai-backend/app/api/routes/session.py#L27) |
| Background (JS) | Content Script (JS) | chrome.scripting.executeScript | DOM overlay injection ([getTabContent line 228](../browser-extension/background_simple.js#L228)) |
| Content Script (JS) | Background (JS) | chrome.runtime.sendMessage | page_loaded, url_changed, overlay_shown |
| Frontend (HTML/JS) | Backend (Python) | HTTP REST | Same endpoints as extension |
| Backend Routes | Services | Python function calls | Request models -> Response models |
| Services | MongoDB | Motor async driver | insert/find/update with indexes ([create_indexes](../ai-backend/app/core/database.py#L112)) |
| Face Analysis (app) | MongoDB | Motor async | [db.store_face_event()](../app/core/database.py#L65) |
| Voice Backend (Node) | Frontend/Ext | HTTP REST | [POST /listen](../backend/src/server.js#L18), [POST /speak](../backend/src/server.js#L25) (placeholders) |

---

## 8. Layer 1 — Deterministic Domain Detection & Immediate Enforcement

### Purpose
Layer 1 is the **fast deterministic first line of defense** for the WorkSpace Chrome extension. It provides immediate distraction detection and enforcement based solely on hostname, without any network, AI, or backend dependency.

Layer 1 ensures:
- **Instant blocking** for confirmed distracting domains (removes tab immediately, no 5-second warning, no grace period).
- **YouTube protection**: youtube.com and subdomains are classified as `MIXED_CONTENT_DOMAIN` and never immediately blocked in Layer 1.
- **Safe subdomain matching**: exact hostname or direct subdomain match only (e.g., `instagram.com`, `www.instagram.com`, `m.instagram.com`), preventing false positives like `instagram.com.evil.com` or `notinstagram.com`.
- **Offline operation**: works fully locally — no OpenRouter, no LLM, no backend, no network requests.
- **Deterministic classification**: every domain maps to exactly one of `BLOCKED_DOMAIN`, `ALLOWED_DOMAIN`, `MIXED_CONTENT_DOMAIN`, or `UNKNOWN_DOMAIN`.

### Domain Categories

#### BLOCKED_DOMAIN
Confirmed distractions. Layer 1 immediately removes the tab and shows a focus notification.

Minimum set:
- `instagram.com`, `reddit.com`, `x.com`, `twitter.com`, `netflix.com`
- Additional: `facebook.com`, `tiktok.com`, `twitch.tv`, `discord.com`, `spotify.com`, `snapchat.com`, `pinterest.com`, `linkedin.com`, `vimeo.com`, `dailymotion.com`, `bilibili.com`, `vine.co`, `funnyordie.com`, `9gag.com`, `imgur.com`, `giphy.com`, `tenor.com`, `ifunny.co`, `bbkivines.com`, `bbkivines.co`, `carryminati.com`, `bhuvanbam.com`, `ashishchanchlani.com`, `round2hell.com`

Matching: `hostname === domain || hostname.endsWith('.' + domain)`

#### ALLOWED_DOMAIN
Domains explicitly acceptable for study. Reused from existing educational sites set:
- `khanacademy.org`, `coursera.org`, `edx.org`, `udacity.com`, `pluralsight.com`, `brilliant.org`, `w3schools.com`, `stackoverflow.com`, `github.com`, `gitlab.com`, `codecademy.com`, `freecodecamp.org`, `theodinproject.com`, `leetcode.com`, `hackerrank.com`, `codewars.com`, `topcoder.com`

#### MIXED_CONTENT_DOMAIN
Domains that can contain both productive and distracting content. **YouTube MUST NOT be blocked in Layer 1.**

Minimum set:
- `youtube.com`, `youtube-nocookie.com`, `youtu.be`

Behavior: Layer 1 does not block. Existing YouTube handler (`handleYouTube`) analyzes video content or allows homepage/search.

#### UNKNOWN_DOMAIN
A domain that cannot be deterministically classified. Do not falsely block it.

### Classification Flow

```text
Chrome tab event (onUpdated / onActivated)
    ↓
existing monitoring → sessionActive check → skip internal pages
    ↓
Layer 1: classifyDomain(url)
    │
    ├─── BLOCKED_DOMAIN ── immediate enforcement: chrome.tabs.remove() + focus notification
    │
    ├─── MIXED_CONTENT_DOMAIN ── allow (route to existing YouTube handler)
    │
    ├─── ALLOWED_DOMAIN ── fall through to existing logic
    │
    └─── UNKNOWN_DOMAIN ── fall through to existing logic
```

### Immediate Enforcement Flow (BLOCKED_DOMAIN)

```text
distracting tab detected
    ↓
classifyDomain(url) → { category: "BLOCKED_DOMAIN", hostname }
    ↓
enforceLayer1Block(tab, hostname)
    │
    ├── chrome.tabs.remove(tab.id)  — remove specific distracting tab
    │
    ├── chrome.notifications.create({
    │   type: "basic",
    │   title: "WorkSpace",
    │   message: "Stay focused. You can have that after your session.",
    │   silent: false
    │ })
    │
    └── focus notification shown, user returns to study session
```

### YouTube Mixed-Content Behavior

```text
Layer 1 classification:
  YouTube URL → MIXED_CONTENT_DOMAIN
  → Layer 1 does NOT block
  → handleTabChange routes to handleYouTube(tab)
    │   ├─ /watch?v= pages → keyword analysis (local, no AI)
    │   └─ homepage/search → allow

Result: YouTube remains available during Layer 1.
```

### Layer 1 Limitations

- **No AI / LLM / OpenRouter**: Classification is purely hostname-based
- **No network requests**: Works offline, no backend dependency
- **No screenshots / OCR / computer vision**: Pure domain matching
- **Minimum domain set**: Only covers confirmed distractions; uncategorized domains fall to existing logic
- **Subdomain safety**: Prevents `instagram.com.evil.com` → `BLOCKED_DOMAIN` but allows `instagram.com.evil.com` → `UNKNOWN_DOMAIN`
- **Internal URLs**: `chrome://`, `about:`, `chrome-extension://` handled safely (skipped before Layer 1)

### Files Changed (Layer 1)

| File | Change |
|------|--------|
| `browser-extension/background_simple.js` | Added `blockedDomains`, `allowedDomains`, `mixedContentDomains` Sets; `hostnameMatches()`, `classifyDomain()`, `enforceLayer1Block()` methods; integrated into `handleTabChange()`; updated `isDistractingSite()` to use safe matching |
| `docs/CODEBASE_ARCHITECTURE.md` | Added Layer 1 section (this documentation) |

### Layer 1 in the Extension Architecture

```
Chrome Tab Event
    ↓
existing monitoring → sessionActive check → skip internal pages
    ↓
Layer 1: classifyDomain(url)  ←── NEW: local, deterministic, no AI, no network
    │                       ↓
    │           ┌─────────────────────┐
    │           │  BLOCKED_DOMAIN   │
    │           └───────┬─────────────┘
    │                       ↓
    │               enforceLayer1Block()
    │                       ↓
    │           chrome.tabs.remove(tab.id)
    │           chrome.notifications.create()
    │           focus message shown
    │                       ↓
    │           user returns to study session
    │                       ↓
    │           ┌─────────────────────┐
    │           │ MIXED_CONTENT_DOMAIN│
    │           └───────┬─────────────┘
    │                       ↓
    │               allow / route to handleYouTube
    │                       ↓
    │           ┌─────────────────────┐
    │           │ ALLOWED_DOMAIN /    │
    │           │ UNKNOWN_DOMAIN    │
    │           └───────┬─────────────┘
    │                       ↓
    │   fall through to existing: isDistractingSite(), handleYouTube(), etc.
```

### Key Design Decisions

1. **Layer 1 is the first check** in `handleTabChange`, before any AI analysis, backend calls, or the existing `isDistractingSite` list.
2. **Safe hostname matching** replaces unsafe substring matching (`url.includes()`) to prevent false positives.
3. **Immediate enforcement**: For `BLOCKED_DOMAIN`, tab removal happens immediately with no countdown, no warning, no `blocked.html` redirect, no AI decision.
4. **YouTube exception**: `youtube.com`, `youtube-nocookie.com`, `youtu.be` are classified as `MIXED_CONTENT_DOMAIN` and never immediately blocked in Layer 1 — deferred to the existing YouTube handler.
5. **No grace period, no countdown**: For confirmed distractions, WorkSpace does not negotiate. The behavior is: Detect → Remove → Remind → Return to work.
6. **Processing guard**: `processingTabs` Set prevents duplicate enforcement if both `onUpdated` and `onActivated` fire for the same tab.

---

### Observed Behavior
- Instagram: Blocked immediately when session active
- YouTube: NOT blocked (homepage/search allowed; video analysis optional)

### Root Cause: Domain-Level Blocking with YouTube Exception
The extension uses domain-level hardcoded lists for immediate blocking ([isDistractingSite](../browser-extension/background_simple.js#L199)), with special handling for YouTube that allows homepage/search and analyzes video content ([handleYouTube](../browser-extension/background_simple.js#L159)).

---

### Complete Backtrace: Extension Load -> Session Start -> Site Visit -> Block/Allow

1. EXTENSION LOAD (Manifest V3)
    - [manifest.json](../browser-extension/manifest.json): background.service_worker = [background_simple.js](../browser-extension/background_simple.js#L1)
    - [background_simple.js](../browser-extension/background_simple.js) [constructor()](../browser-extension/background_simple.js#L2) -> [init()](../browser-extension/background_simple.js#L35)
      - [sessionActive = false (line 3)](../browser-extension/background_simple.js#L3)
      - [setupTabMonitoring() (lines 110-128)](../browser-extension/background_simple.js#L110) -> [chrome.tabs.onUpdated](../browser-extension/background_simple.js#L111)/[onActivated](../browser-extension/background_simple.js#L119) listeners
      - [setupMessageListeners() (lines 42-108)](../browser-extension/background_simple.js#L42) -> chrome.runtime.onMessage for popup commands
      - setupPolling() -> chrome.alarms every 5s (in [background.js lines 106-110](../browser-extension/background.js#L106))
      - [checkCurrentTab() (lines 531-540)](../browser-extension/background_simple.js#L531) -> initial tab check (ignored since sessionActive=false)
2. USER STARTS SESSION (via Popup)
    - [popup_simple.html](../browser-extension/popup_simple.html) loads [popup_simple.js](../browser-extension/popup_simple.js#L1)
    - [PopupController.init() (lines 11-20)](../browser-extension/popup_simple.js#L11) -> [checkSessionStatus() (lines 22-37)](../browser-extension/popup_simple.js#L22)
      - [chrome.runtime.sendMessage({action: get_status}) (line 24)](../browser-extension/popup_simple.js#L24)
    - User clicks Start -> [startSession() (line 39)](../browser-extension/popup_simple.js#L39) ([popup_simple.js line 39](../browser-extension/popup_simple.js#L39))
      - [chrome.runtime.sendMessage({action: start_session}) (line 41)](../browser-extension/popup_simple.js#L41)
    - [background_simple.js](../browser-extension/background_simple.js) message listener ([lines 42-51](../browser-extension/background_simple.js#L42))
      - case start_session: this.[startSession() (line 542)](../browser-extension/background_simple.js#L542)
        - [sessionActive = true (line 544)](../browser-extension/background_simple.js#L544)
        - [startTime = Date.now() (line 545)](../browser-extension/background_simple.js#L545)
        - [blockedCount = 0 (line 546)](../browser-extension/background_simple.js#L546)
        - [checkCurrentTab() (line 531)](../browser-extension/background_simple.js#L531) -> [handleTabChange(activeTab) (line 130)](../browser-extension/background_simple.js#L130)
        - chrome.alarms.create(workspace-tab-check, 5s interval: [background.js line 833](../browser-extension/background.js#L833))
3. USER VISITS INSTAGRAM.COM (Session Active)
    - Chrome loads instagram.com -> tab status complete
    - [chrome.tabs.onUpdated fires (lines 111-116)](../browser-extension/background_simple.js#L111) -> [handleTabChange(tab) (line 130)](../browser-extension/background_simple.js#L130)
    - [handleTabChange() (lines 130-157)](../browser-extension/background_simple.js#L130):
      - if not [sessionActive (line 131)](../browser-extension/background_simple.js#L131): return
      - [skip chrome:// etc. (lines 137-140)](../browser-extension/background_simple.js#L137)
      - [isDistractingSite(tab.url) (line 143)](../browser-extension/background_simple.js#L143)
        - [Lines 199-224](../browser-extension/background_simple.js#L199): checks hardcoded distractingDomains list
          [instagram.com, facebook.com, twitter.com, tiktok.com, netflix.com, twitch.tv, reddit.com, ...]
        - [url.includes(youtube.com) check (lines 214-216)](../browser-extension/background_simple.js#L214) -> FALSE for instagram
        - [URL hostname (line 219)](../browser-extension/background_simple.js#L219) -> instagram.com
        - [distractingDomains.some match (line 220)](../browser-extension/background_simple.js#L220) -> TRUE
      - Returns TRUE -> [showBlockingWarning(tab) (line 145)](../browser-extension/background_simple.js#L145) -> [setTimeout 5s (line 431)](../browser-extension/background_simple.js#L431) -> [blockTab(tab) (line 432)](../browser-extension/background_simple.js#L432)
        - [blockTab() (lines 451-510)](../browser-extension/background_simple.js#L451): blockedCount++, redirect to [blocked.html](../browser-extension/blocked.html), notifications
    - USER SEES: 5s warning -> [blocked.html](../browser-extension/blocked.html) -> Site Blocked
4. USER VISITS YOUTUBE.COM (Session Active)
    - [handleTabChange() (line 130)](../browser-extension/background_simple.js#L130) called
    - [isDistractingSite(tab.url) (line 143)](../browser-extension/background_simple.js#L143):
      - [Lines 214-216](../browser-extension/background_simple.js#L214): if url.includes(youtube.com) return FALSE
        # YouTube EXPLICITLY EXCLUDED from domain blocking!
      - Returns FALSE
    - [Line 150](../browser-extension/background_simple.js#L150): if tab.url.includes(youtube.com) -> [handleYouTube(tab)](../browser-extension/background_simple.js#L159)
    - [handleYouTube() (lines 159-187)](../browser-extension/background_simple.js#L159):
      - if /watch?v= in URL ([line 162](../browser-extension/background_simple.js#L162)) -> VIDEO PAGE
        - [getTabContent() (line 166)](../browser-extension/background_simple.js#L166) via [chrome.scripting.executeScript (lines 226-238)](../browser-extension/background_simple.js#L226)
        - [localYouTubeAnalysis() (line 169)](../browser-extension/background_simple.js#L169)
          - Checks title/text against [educationalKeywords (lines 293-316)](../browser-extension/background_simple.js#L293)
          - Checks against [distractingKeywords (lines 318-336)](../browser-extension/background_simple.js#L318)
          - [Scoring (lines 375-407)](../browser-extension/background_simple.js#L375):
            - [distractionScore >= 3 (line 376)](../browser-extension/background_simple.js#L376) -> BLOCK
            - [distractionScore >= 2 AND educationalScore == 0 (line 380)](../browser-extension/background_simple.js#L380) -> BLOCK
            - [educationalScore >= 3 (line 384)](../browser-extension/background_simple.js#L384) -> ALLOW
            - [Default (lines 400-404)](../browser-extension/background_simple.js#L400): ALLOW if any educational keyword
        - If is_distracting -> [showBlockingWarning() (line 173)](../browser-extension/background_simple.js#L173) -> [blockTab() (line 432)](../browser-extension/background_simple.js#L432)
      - else (homepage/search/channel) -> ALLOW ([lines 180-183](../browser-extension/background_simple.js#L180))
    - USER SEES: YouTube loads normally (unless non-educational video)
5. PERIODIC CHECKS (Every 5s via chrome.alarms)
    - chrome.alarms.onAlarm -> [checkCurrentTab() (line 531)](../browser-extension/background_simple.js#L531) -> [handleTabChange() (line 130)](../browser-extension/background_simple.js#L130)

---

### Key Code Locations

| Behavior | File & Location | Function | Line Range |
|----------|-----------------|----------|------------|
| Domain block list | [background_simple.js:199](../browser-extension/background_simple.js#L199) | [`isDistractingSite()`](../browser-extension/background_simple.js#L199) | [lines 199-224](../browser-extension/background_simple.js#L199) |
| YouTube exclusion | [background_simple.js:213](../browser-extension/background_simple.js#L213) | [`isDistractingSite()`](../browser-extension/background_simple.js#L213) | [lines 213-216](../browser-extension/background_simple.js#L213) |
| YouTube handler | [background_simple.js:159](../browser-extension/background_simple.js#L159) | [`handleYouTube()`](../browser-extension/background_simple.js#L159) | [lines 159-187](../browser-extension/background_simple.js#L159) |
| YouTube analysis | [background_simple.js:285](../browser-extension/background_simple.js#L285) | [`localYouTubeAnalysis()`](../browser-extension/background_simple.js#L285) | [lines 285-424](../browser-extension/background_simple.js#L285) |
| Block execution | [background_simple.js:451](../browser-extension/background_simple.js#L451) | [`blockTab()`](../browser-extension/background_simple.js#L451) | [lines 451-510](../browser-extension/background_simple.js#L451) |
| Warning overlay | [background_simple.js:426](../browser-extension/background_simple.js#L426) | [`showBlockingWarning()`](../browser-extension/background_simple.js#L426) | [lines 426-444](../browser-extension/background_simple.js#L426) |
| Session start/stop | [background_simple.js:542](../browser-extension/background_simple.js#L542) | [`startSession()`](../browser-extension/background_simple.js#L542) / [`stopSession()`](../browser-extension/background_simple.js#L557) | [lines 542-580](../browser-extension/background_simple.js#L542) |

---

### Why Instagram Blocked, YouTube Not

| Site | Blocking Mechanism | Result |
|------|-------------------|--------|
| Instagram | [isDistractingSite()](../browser-extension/background_simple.js#L199) -> hardcoded list -> TRUE -> immediate block | BLOCKED |
| YouTube homepage | [isDistractingSite()](../browser-extension/background_simple.js#L214) -> explicit return FALSE -> [handleYouTube()](../browser-extension/background_simple.js#L180) -> allows | ALLOWED |
| YouTube video | [handleYouTube()](../browser-extension/background_simple.js#L159) -> [localYouTubeAnalysis()](../browser-extension/background_simple.js#L285) -> keyword scoring -> depends | CONDITIONAL |

No screen analysis is used for tab blocking. The [screen_analysis_service.py](../ai-backend/app/services/screen_analysis_service.py#L12) exists but is NOT wired to extension tab monitoring. Extension uses:
1. Domain list matching (instant block for known distracting sites: [isDistractingSite](../browser-extension/background_simple.js#L199))
2. YouTube title/text keyword analysis (local, no screen capture: [localYouTubeAnalysis](../browser-extension/background_simple.js#L285))
3. Optional backend /analyze/tab (falls back to local: [analyzeWithBackend](../browser-extension/background_simple.js#L245))

---

### [background.js](../browser-extension/background.js#L1) (Alternative Implementation)

- [handleTabChange line 135](../browser-extension/background.js#L135): instagram.com -> immediate block
- [Line 142](../browser-extension/background.js#L142): YouTube -> [monitorYouTubeContent()](../browser-extension/background.js#L163) -> calls BACKEND [POST /analyze/tab](../ai-backend/app/api/routes/analyze_tab.py#L21) first
- [Line 719](../browser-extension/background.js#L719): [shouldBlockTab()](../browser-extension/background.js#L719) checks distraction_score > 50 OR content_type OR domain list
- [manifest.json](../browser-extension/manifest.json) uses [background_simple.js](../browser-extension/background_simple.js#L1)

---

### Summary

- Domain-level: Yes, for Instagram/Facebook/TikTok/Netflix/etc. (hardcoded list: [isDistractingSite line 199](../browser-extension/background_simple.js#L199))
- YouTube: Special exception - homepage allowed ([lines 180-183](../browser-extension/background_simple.js#L180)), videos analyzed by keywords ([localYouTubeAnalysis line 285](../browser-extension/background_simple.js#L285))
- Screen analysis: NOT used for tab blocking (exists in [screen_analysis_service.py](../ai-backend/app/services/screen_analysis_service.py#L12) but unwired)
- Backend analysis: Optional fallback ([analyzeWithBackend line 245](../browser-extension/background_simple.js#L245)), not required for blocking

---

# Blocking System — How Website and YouTube Blocking Works

## Question

"How does the WorkSpace blocking feature work from the moment I load the browser extension into Chrome, and how is it connected to the browser extension such that it can block websites or YouTube videos?

Why is the blocking functionality still able to block some websites or YouTube videos even after I close/stop the WorkSpace backend server?"

## Short Answer

WorkSpace website and video blocking is **entirely client-side within the Chrome browser extension service worker**. The extension detects URLs, makes blocking decisions, and enforces them locally using native Chrome Extension APIs (`chrome.tabs`, `chrome.scripting`).

Specifically:
1. **Domain Blocking (e.g., Instagram, Facebook, Netflix):** Evaluated against a hardcoded in-memory domain array inside the extension service worker.
2. **YouTube Video Blocking:** Evaluated by extracting the video page title and text locally via `chrome.scripting.executeScript` and scoring them against extensive local lists of educational vs. distracting keywords.
3. **Enforcement:** Executed directly via `chrome.tabs.update(tabId, { url: blocked.html })` or `chrome.tabs.remove(tabId)`.
4. **Session State:** Stored in the extension's service worker memory (`this.sessionActive = true`).

The backend server is **NOT in the critical path of blocking**. In the active service worker ([background_simple.js](../browser-extension/background_simple.js#L1)), backend calls are completely bypassed in favor of local analysis. Even in the alternative implementation ([background.js](../browser-extension/background.js#L1)), network calls to the backend are wrapped in `try/catch` blocks that fall back to local analysis on error. Therefore, stopping or closing the backend server has **zero effect** on the extension's ability to block distracting websites and YouTube videos.

---

## 1. Blocking Architecture

```
Chrome Browser
  │
  ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Browser Extension (Client-Side, Chrome Manifest V3)                          │
│                                                                             │
│  ┌─────────────────────────┐      chrome.runtime.sendMessage('start_session')│
│  │ Popup UI                │ ───────────────────────────────────────────┐   │
│  │ (popup_simple.html / js)│                                            │   │
│  └─────────────────────────┘                                            │   │
│                                                                         ▼   │
│  ┌───────────────────────────────────────────────────────────────────────┐  │
│  │ Background Service Worker (background_simple.js)                      │  │
│  │                                                                       │  │
│  │  1. Session State: this.sessionActive = true (In-Memory)              │  │
│  │  2. Event Triggers: chrome.tabs.onUpdated / chrome.tabs.onActivated   │  │
│  │  3. Router: handleTabChange(tab)                                      │  │
│  │       ├── Domain List Match: isDistractingSite(url)                   │  │
│  │       │     └── Hardcoded 200+ domain array                           │  │
│  │       └── YouTube Analyzer: handleYouTube(tab)                        │  │
│  │             ├── DOM Extraction: chrome.scripting.executeScript        │  │
│  │             └── Keyword Scoring: localYouTubeAnalysis(tab, content)  │  │
│  │  4. Timer Warning: showBlockingWarning(tab) -> setTimeout(5s)         │  │
│  │  5. Enforcement: blockTab(tab)                                        │  │
│  │       ├── Primary: chrome.tabs.update(url = blocked.html)             │  │
│  │       ├── Fallback 1: chrome.tabs.remove(tabId)                       │  │
│  │       └── Fallback 2: chrome.scripting.executeScript(window.close)    │  │
│  └───────────────────────────────────┬───────────────────────────────────┘  │
│                                      │                                      │
│                                      ▼                                      │
│  ┌───────────────────────────────────────────────────────────────────────┐  │
│  │ Blocked Page (blocked.html)                                           │  │
│  │  - Shows blocked URL & reason                                         │  │
│  │  - Offers educational alternatives (Khan Academy, Coursera, etc.)     │  │
│  │  - 10s countdown timer -> window.close() / redirect to safe site      │  │
│  └───────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────┘
                                       │
                                       │ (Optional / Standalone / Unused)
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ FastAPI Backend Server (localhost:8000)                                     │
│  - Endpoint: POST /analyze/tab (analyze_tab.py -> TabService.analyze_tab()) │
│  - MongoDB Cache: url_cache collection                                      │
│  - Status: NOT required for blocking; extension operates fully offline.     │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Where It Is Implemented

| Component | File & Line | Function / Section | Role in Blocking |
|---|---|---|---|
| Manifest Configuration | [manifest.json:26-28](../browser-extension/manifest.json#L26) | `background.service_worker` | Declares `background_simple.js` as the active service worker for MV3 |
| Extension Startup | [background_simple.js:2](../browser-extension/background_simple.js#L2) | `constructor()` / `init()` | Initializes session state, creates timer maps, registers listeners |
| Session Controller | [popup_simple.js:39](../browser-extension/popup_simple.js#L39) | `startSession()` | Sends `'start_session'` message to service worker |
| Message Handler | [background_simple.js:42](../browser-extension/background_simple.js#L42) | `setupMessageListeners()` | Receives `'start_session'` and activates `this.sessionActive = true` |
| Session State Activation | [background_simple.js:542](../browser-extension/background_simple.js#L542) | `startSession()` | Sets `this.sessionActive = true` and records `this.startTime` |
| Navigation Trigger | [background_simple.js:111](../browser-extension/background_simple.js#L111) | `chrome.tabs.onUpdated` | Fires on page load (`status === 'complete'`) and calls `handleTabChange` |
| Tab Activation Trigger | [background_simple.js:119](../browser-extension/background_simple.js#L119) | `chrome.tabs.onActivated` | Fires when user switches tabs and calls `handleTabChange` |
| Central Flow Controller | [background_simple.js:130](../browser-extension/background_simple.js#L130) | `handleTabChange(tab)` | Gates on `sessionActive`, filters internal URLs, routes to domain or YouTube checks |
| Domain Detection | [background_simple.js:199](../browser-extension/background_simple.js#L199) | `isDistractingSite(url)` | Performs hostname substring matching against hardcoded domain array |
| YouTube Bypass | [background_simple.js:214](../browser-extension/background_simple.js#L214) | `isDistractingSite:214` | Explicitly returns `false` for `youtube.com` to prevent blanket domain blocking |
| YouTube Controller | [background_simple.js:159](../browser-extension/background_simple.js#L159) | `handleYouTube(tab)` | Allows homepage/search; targets `/watch?v=` video pages for deep analysis |
| DOM Inspection | [background_simple.js:226](../browser-extension/background_simple.js#L226) | `getTabContent(tab)` | Injects script via `chrome.scripting.executeScript` to extract page title & text |
| Local Video Scoring | [background_simple.js:285](../browser-extension/background_simple.js#L285) | `localYouTubeAnalysis()` | Evaluates extracted text against educational vs. distracting keyword lists |
| Warning Delay | [background_simple.js:426](../browser-extension/background_simple.js#L426) | `showBlockingWarning()` | Sets a 5-second `setTimeout` countdown before enforcing the block |
| Blocking Enforcement | [background_simple.js:451](../browser-extension/background_simple.js#L451) | `blockTab(tab)` | Updates tab URL to `blocked.html`, closes tab, or executes force-close script |
| Blocked Landing Page | [blocked.html:1](../browser-extension/blocked.html#L1) | `<script>` (line 163) | Renders warning UI, educational alternative links, and 10s auto-close countdown |
| Session Archival | [background_simple.js:582](../browser-extension/background_simple.js#L582) | `saveSessionData()` | Saves stats (`blockedCount`, `blockedSitesList`) to `chrome.storage.local` |
| Optional Backend Endpoint | [analyze_tab.py:21](../ai-backend/app/api/routes/analyze_tab.py#L21) | `POST /analyze/tab` | FastAPI route for tab analysis (bypassed by active service worker) |
| Backend Tab Service | [tab_service.py:77](../ai-backend/app/services/tab_service.py#L77) | `TabService.analyze_tab()` | Backend service with MongoDB caching and YouTube keyword parsing |

---

## 3. What Happens When the Extension Loads

```
Chrome Loads Extension (Developer Mode / Unpacked)
       │
       ▼
Reads manifest.json (Manifest V3)
       │ [manifest.json:26-28] Declares "background_simple.js" as service_worker
       ▼
Spins up Extension Service Worker (background_simple.js)
       │ [background_simple.js:1] Instantiates: const tabMonitor = new WorkSpaceTabMonitor()
       ▼
Executes constructor()
       │ [background_simple.js:3] this.sessionActive = false (blocking disabled by default)
       │ [background_simple.js:7] this.blockingTimers = new Map()
       ▼
Executes init()
       ├── [background_simple.js:42] setupMessageListeners()
       │     └── Attaches chrome.runtime.onMessage listener for popup commands
       ├── [background_simple.js:110] setupTabMonitoring()
       │     ├── [background_simple.js:111] chrome.tabs.onUpdated.addListener(...)
       │     └── [background_simple.js:119] chrome.tabs.onActivated.addListener(...)
       └── [background_simple.js:531] checkCurrentTab()
             └── Queries active tab -> calls handleTabChange(tab)
                   └── Gated: if (!this.sessionActive) return (No action taken yet)
```

The extension sits completely dormant and will **never block any site** until the user explicitly begins a session in the popup.

---

## 4. Blocking Execution Flow

When the user activates a session, the end-to-end call chain executes entirely within Chrome:

```
Step 1: User clicks "Start Session" in popup UI (popup_simple.html)
        ↓
Step 2: popup_simple.js:39 -> startSession() executes:
        chrome.runtime.sendMessage({ action: 'start_session' }) [popup_simple.js:41]
        ↓
Step 3: background_simple.js:43 -> chrome.runtime.onMessage listener intercepts action
        ↓
Step 4: background_simple.js:542 -> startSession() sets:
        this.sessionActive = true [background_simple.js:544]
        this.startTime = Date.now() [background_simple.js:545]
        ↓
Step 5: User navigates or switches tabs in Chrome
        ↓
Step 6: Chrome fires tab event:
        chrome.tabs.onUpdated [background_simple.js:111] OR
        chrome.tabs.onActivated [background_simple.js:119]
        ↓
Step 7: handleTabChange(tab) [background_simple.js:130]
        ├── Check sessionActive: if (!this.sessionActive) return; [background_simple.js:131]
        ├── Check internal pages: chrome://, chrome-extension:// -> skip [background_simple.js:137]
        │
        ├── ROUTE A: Standard Website (e.g. instagram.com, netflix.com, reddit.com)
        │     ↓
        │     isDistractingSite(tab.url) [background_simple.js:199]
        │       ├── Extracts domain from URL [background_simple.js:219]
        │       └── Array.some match against distractingDomains [background_simple.js:220]
        │             → Match found: returns TRUE
        │     ↓
        │     showBlockingWarning(tab) [background_simple.js:426]
        │       └── Sets 5000ms timer: setTimeout(..., 5000) [background_simple.js:431]
        │     ↓ (after 5 seconds)
        │     blockTab(tab) [background_simple.js:451]
        │       ├── Increments this.blockedCount++ [background_simple.js:464]
        │       ├── Method 1: chrome.tabs.update(tab.id, { url: blocked.html }) [background_simple.js:473]
        │       ├── Method 2 (fallback): chrome.tabs.remove(tab.id) [background_simple.js:481]
        │       └── Method 3 (fallback): chrome.scripting.executeScript(window.close) [background_simple.js:489]
        │
        └── ROUTE B: YouTube (youtube.com)
              ↓
              isDistractingSite(tab.url) checks url.includes('youtube.com') -> returns FALSE [background_simple.js:214-216]
              ↓
              handleYouTube(tab) [background_simple.js:159]
                ├── Check if video: if (!tab.url.includes('/watch?v=')) -> ALLOW homepage/search [background_simple.js:180-183]
                └── If video page:
                      ↓
                      getTabContent(tab) [background_simple.js:226]
                        └── chrome.scripting.executeScript extracts document.title & innerText [background_simple.js:228-237]
                      ↓
                      localYouTubeAnalysis(tab, tabContent) [background_simple.js:285]
                        ├── Matches title & text against educationalKeywords [background_simple.js:293-316]
                        ├── Matches title & text against distractingKeywords [background_simple.js:318-336]
                        └── Evaluates scoring logic [background_simple.js:375-407]
                              → If distracting: returns { is_distracting: true }
                      ↓
                      showBlockingWarning(tab) [background_simple.js:173] -> blockTab(tab) [background_simple.js:432]
```

---

## 5. Detection → Decision → Enforcement

WorkSpace strictly separates the stages of the blocking pipeline:

```
┌─────────────────────────┐      ┌─────────────────────────┐      ┌─────────────────────────┐
│        DETECTION        │      │        DECISION         │      │       ENFORCEMENT       │
│  "What is the content?" │ ───> │   "Should it be blocked?"│ ───> │  "How is it stopped?"   │
└─────────────────────────┘      └─────────────────────────┘      └─────────────────────────┘
```

### 1. Detection (Signal Extraction)
- **Domain Sites:** Extracted via standard browser URL parsing `new URL(tab.url).hostname` ([background_simple.js:219](../browser-extension/background_simple.js#L219)).
- **YouTube Videos:** Extracted by injecting a lightweight content extractor via `chrome.scripting.executeScript` ([background_simple.js:228](../browser-extension/background_simple.js#L228)) to read:
  - `document.title`
  - `document.body.innerText.substring(0, 1000)`
  - Fallback: `tab.title` from Chrome's tab object if script execution fails.

### 2. Decision (Policy Evaluation)
- **Domain Sites:** Evaluated in [isDistractingSite()](../browser-extension/background_simple.js#L199) against the 200+ domain list. If the hostname matches (e.g. `instagram.com`), decision is instantly `TRUE`.
- **YouTube Videos:** Evaluated in [localYouTubeAnalysis()](../browser-extension/background_simple.js#L285):
  - Keyword match count for educational terms (`educationalScore`)
  - Keyword match count for entertainment terms (`distractionScore`)
  - Strict conditional matrix ([lines 375-407](../browser-extension/background_simple.js#L375)):
    - `distractionScore >= 3` $
ightarrow$ **BLOCK**
    - `distractionScore >= 2 && educationalScore == 0` $
ightarrow$ **BLOCK**
    - `distractionScore > educationalScore && educationalScore == 0` $
ightarrow$ **BLOCK**
    - `educationalScore > 0` or homepage $
ightarrow$ **ALLOW**

### 3. Enforcement (Execution)
- Initiated in [showBlockingWarning()](../browser-extension/background_simple.js#L426): logs a warning and arms a 5000ms timer.
- Executed in [blockTab()](../browser-extension/background_simple.js#L451):
  1. **Primary Action:** `chrome.tabs.update(tab.id, { url: blockedUrl })` ([line 473](../browser-extension/background_simple.js#L473)) redirects the tab to the extension's packaged [blocked.html](../browser-extension/blocked.html).
  2. **First Fallback:** `chrome.tabs.remove(tab.id)` ([line 481](../browser-extension/background_simple.js#L481)) immediately closes the tab if redirect fails.
  3. **Second Fallback:** `chrome.scripting.executeScript` executing `window.close()` / `about:blank` ([lines 489-496](../browser-extension/background_simple.js#L489)).

### 4. Recovery (Return to Focus)
- [blocked.html:139-152](../browser-extension/blocked.html#L139) displays approved educational links (Khan Academy, Coursera, GitHub, Stack Overflow).
- [blocked.html:176-184](../browser-extension/blocked.html#L176) runs a 10-second countdown timer that automatically closes the tab (`window.close()`) or redirects to a neutral search engine (`https://www.google.com`).

---

## 6. YouTube Blocking Flow

YouTube is deliberately excluded from blanket domain blocking in [background_simple.js:214-216](../browser-extension/background_simple.js#L214):

```javascript
// YouTube is handled separately - don't block youtube.com directly
if (url.includes('youtube.com')) {
    return false;
}
```

Instead, it passes through a specialized three-tier classification pipeline:

```
                                  YouTube URL
                                       │
                    ┌──────────────────┴──────────────────┐
                    ▼                                     ▼
        Non-Video Page (/ or /results)             Video Page (/watch?v=)
                    │                                     │
                    ▼                                     ▼
                 ALLOW                          getTabContent(tab)
     (Allows browsing & searching)            [chrome.scripting.executeScript]
                                                          │
                                                          ▼
                                                localYouTubeAnalysis()
                                             (Scoring: Title + DOM text)
                                                          │
                                ┌─────────────────────────┴─────────────────────────┐
                                ▼                                                   ▼
                     Distraction Condition Matched                          Educational / Neutral
                     - distractionScore >= 3                                - educationalScore >= 3
                     - distractionScore >= 2 & edu == 0                     - educationalScore >= 1 & dist == 0
                     - distractionScore > edu & edu == 0                    - Any educational keyword match
                                │                                                   │
                                ▼                                                   ▼
                              BLOCK                                               ALLOW
                      showBlockingWarning()                                 notifyEducational()
                                │                                                   │
                                ▼                                                   ▼
                        (Wait 5 Seconds)                                    Playback Continues
                                │
                                ▼
                           blockTab()
                    (Redirect to blocked.html)
```

### Keyword Dictionaries
- **Educational Dictionary ([lines 293-316](../browser-extension/background_simple.js#L293)):** Contains 64 keywords, including `tutorial`, `lecture`, `calculus`, `physics`, `programming`, `algorithm`, `khan academy`, `mit opencourseware`, `coursera`, `stanford`, `neet`, `jee`.
- **Distracting Dictionary ([lines 318-336](../browser-extension/background_simple.js#L318)):** Contains 54 keywords, including `music video`, `gaming video`, `gameplay`, `meme compilation`, `prank video`, `comedy video`, `vlog`, `trailer`, `tiktok video`, `instagram reel`, `funny clip`.

---

## 7. Backend Connection

### Where Is the Backend in the Code?

The backend FastAPI server provides an endpoint for tab analysis at [ai-backend/app/api/routes/analyze_tab.py:21](../ai-backend/app/api/routes/analyze_tab.py#L21):

```
HTTP POST http://localhost:8000/analyze/tab
Payload:  { "url": "https://...", "title": "...", "timestamp": 123456789 }
Handler:  TabService.analyze_tab() -> checks MongoDB url_cache -> parses YouTube/distraction
Response: { "status": "success", "result": { "distraction_score": 85, "is_distraction": true, ... } }
```

### How Does the Extension Connect to It?

In [background_simple.js:245-283](../browser-extension/background_simple.js#L245), a helper function `analyzeWithBackend(tab, content)` is defined to call this endpoint.

**HOWEVER, inspect lines 130-158 of `background_simple.js`:**
```javascript
async handleTabChange(tab) {
    if (!this.sessionActive) return;
    this.currentTab = tab;

    if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) return;

    if (this.isDistractingSite(tab.url)) {
        await this.showBlockingWarning(tab);
        return;
    }

    if (tab.url.includes('youtube.com')) {
        await this.handleYouTube(tab);
        return;
    }
}
```

Notice that `analyzeWithBackend()` is **never called anywhere in `handleTabChange`**.
And in `handleYouTube` ([lines 168-169](../browser-extension/background_simple.js#L168)):
```javascript
// Use local analysis instead of backend (backend might not be working)
const analysis = this.localYouTubeAnalysis(tab, tabContent);
```
The active extension code deliberately bypasses backend analysis and routes all traffic directly to `localYouTubeAnalysis()`.

### Is Backend Communication Required for Blocking?
**No. It is 100% optional and currently unwired from the live blocking loop.** The extension performs zero HTTP network requests to decide or enforce blocking.

---

## 8. Why Blocking Works When the Server Is Off

This explains why stopping or closing the backend server does not halt blocking behavior:

### 1. Zero Network Dependency in the Blocking Path
The active service worker ([background_simple.js](../browser-extension/background_simple.js#L1)) never makes an HTTP request to `localhost:8000` when deciding to block Instagram, YouTube, or any distracting website. The evaluation logic is compiled entirely into the Chrome extension bundle running in the user's browser process.

### 2. Session State Lives in Browser Memory
The boolean flag `this.sessionActive` is stored directly in the JavaScript runtime heap of Chrome's background service worker ([background_simple.js:3](../browser-extension/background_simple.js#L3), [background_simple.js:544](../browser-extension/background_simple.js#L544)). Closing the external Python server sends no signal to Chrome; the extension's service worker retains `this.sessionActive === true` and keeps monitoring tabs.

### 3. Native Chrome APIs Require No Server
Enforcement uses internal browser APIs (`chrome.tabs.update`, `chrome.tabs.remove`, `chrome.scripting.executeScript`). These APIs communicate directly with Chrome's native C++ tab manager, not an external web server.

### 4. YouTube Analysis Runs via In-Browser Script Injection
YouTube titles and body text are read using `chrome.scripting.executeScript` inside Chrome and matched against local JavaScript string arrays. No external AI API or backend natural language processing is invoked.

### 5. Deterministic Behavior Matrix

| Server Status | Extension Session | Distracting Domain (Instagram, Netflix) | YouTube Distracting Video | YouTube Educational Video | YouTube Homepage |
|---|---|---|---|---|---|
| **Server Running** | Active (`true`) | **BLOCKED** (Local list) | **BLOCKED** (Local keywords) | **ALLOWED** (Local keywords) | **ALLOWED** (Exclusion rule) |
| **Server STOPPED** | Active (`true`) | **BLOCKED** (Local list) | **BLOCKED** (Local keywords) | **ALLOWED** (Local keywords) | **ALLOWED** (Exclusion rule) |
| **Server STOPPED** | Inactive (`false`)| **ALLOWED** (Monitoring off) | **ALLOWED** (Monitoring off) | **ALLOWED** (Monitoring off) | **ALLOWED** (Monitoring off) |

The server status has **no impact** on the blocking outcome.

---

## 9. Data / Communication Flow

| From | To | Mechanism | Payload / Data | Purpose | Required for Blocking? |
|---|---|---|---|---|---|
| Popup Controller | Service Worker | `chrome.runtime.sendMessage` | `{ action: 'start_session' }` | Activates session monitoring | **Yes** (to start session) |
| Popup Controller | Service Worker | `chrome.runtime.sendMessage` | `{ action: 'stop_session' }` | Deactivates session monitoring | No (stops blocking) |
| Chrome Tab Manager | Service Worker | `chrome.tabs.onUpdated` | `tabId`, `changeInfo`, `tab` | Signals page load completion | **Yes** (primary trigger) |
| Chrome Tab Manager | Service Worker | `chrome.tabs.onActivated` | `{ tabId, windowId }` | Signals user switching active tabs | **Yes** (trigger on tab switch) |
| Service Worker | YouTube Page DOM | `chrome.scripting.executeScript` | Injected extractor function | Reads `document.title` and `innerText` | **Yes** (for YouTube videos) |
| Service Worker | Chrome Tab Manager | `chrome.tabs.update` | `{ url: 'blocked.html?url=...' }` | Redirects tab to blocking screen | **Yes** (primary enforcement) |
| Service Worker | Chrome Tab Manager | `chrome.tabs.remove` | `tab.id` | Closes tab if redirect fails | **Yes** (fallback enforcement) |
| Service Worker | Local Storage | `chrome.storage.local.set` | Session stats, blocked list, start time | Archives session history | No (telemetry only) |
| Service Worker | FastAPI Backend | `fetch('http://localhost:8000/analyze/tab')` | `{ url, title, timestamp }` | Optional remote AI classification | **No** (unwired in active worker) |

---

## 10. Current Implementation Status

| Implementation Component | File Reference | Status | Evidence in Codebase |
|---|---|---|---|
| Simple Tab Monitor (Active Service Worker) | [background_simple.js](../browser-extension/background_simple.js#L1) | **ACTIVE / USED** | Declared as `background.service_worker` in [manifest.json:27](../browser-extension/manifest.json#L27) |
| Simple Popup Controller | [popup_simple.js](../browser-extension/popup_simple.js#L1) | **ACTIVE / USED** | Declared as `default_popup` script in [manifest.json:30](../browser-extension/manifest.json#L30) |
| Hardcoded Domain Blocking | [background_simple.js:199](../browser-extension/background_simple.js#L199) | **ACTIVE / USED** | 200+ domain list directly executed on every tab navigation event |
| Local YouTube Analysis | [background_simple.js:285](../browser-extension/background_simple.js#L285) | **ACTIVE / USED** | Keyword scoring pipeline directly executed on YouTube watch URLs |
| Packaged Blocked Screen | [blocked.html](../browser-extension/blocked.html) | **ACTIVE / USED** | Loaded via `chrome.runtime.getURL('blocked.html')` in `blockTab()` line 469 |
| Advanced AI Monitor | [background.js](../browser-extension/background.js#L1) | **ALTERNATIVE** | Older/full-featured script; connects to backend but has local fallback; not referenced in `manifest.json` |
| Fixed Service Worker | [background_fixed.js](../browser-extension/background_fixed.js#L1) | **ALTERNATIVE** | Intermediate refactored version; not referenced in `manifest.json` |
| Injected Content Script | [content.js](../browser-extension/content.js#L1) | **STANDBY / NOT WIRED** | Contains overlay DOM injection logic; not declared under `content_scripts` in active `manifest.json` |
| Backend Tab Analysis Endpoint | [analyze_tab.py:21](../ai-backend/app/api/routes/analyze_tab.py#L21) | **FALLBACK / STANDALONE** | Fully operational on FastAPI server, but active extension does not invoke it |
| OpenCV Screen Analysis | [screen_analysis_service.py:12](../ai-backend/app/services/screen_analysis_service.py#L12) | **NOT WIRED** | Python OpenCV screen capture service; not connected to extension tab blocking |
| MediaPipe Face Analysis | [face_analysis_service.py:13](../ai-backend/app/services/face_analysis_service.py#L13) | **NOT WIRED** | Python MediaPipe service; completely independent of browser tab blocking |

---

## 11. In Short

The complete mental model of WorkSpace blocking:

```
1. Load Extension      -> manifest.json registers background_simple.js service worker.
2. User Action         -> User clicks "Start Session" in popup_simple.html.
3. State Set           -> background_simple.js sets this.sessionActive = true in memory.
4. User Browses        -> Chrome triggers chrome.tabs.onUpdated on navigation.
5. Detection           ->
     • Known site (Instagram, Netflix, etc.) -> matches local domain list in isDistractingSite().
     • YouTube video (/watch?v=)            -> extracts title & text via executeScript,
                                               scores local keywords in localYouTubeAnalysis().
6. Decision            -> Made 100% locally by JavaScript logic inside Chrome.
7. Enforcement         ->
     • Arms 5-second timer via showBlockingWarning().
     • Calls blockTab() -> redirects tab to extension's blocked.html using chrome.tabs.update().
8. Server Off?         -> Nothing breaks. The Python backend is never queried for blocking.
```

---

# Why Does WorkSpace Require Loading the Chrome Extension to Test Blocking?

## Question

"Why do I currently have to load the unpacked Chrome extension every time I need to test changes to the blocking system?"

## 1. Short Answer

You must load the unpacked extension into Chrome every time because **the entire active blocking system lives and executes inside the Chrome Extension Service Worker ([background_simple.js](../browser-extension/background_simple.js#L1)), completely independent of the server**:

1. **The Code Resides in the Browser:** Distraction detection ([isDistractingSite](../browser-extension/background_simple.js#L199)), YouTube keyword scoring ([localYouTubeAnalysis](../browser-extension/background_simple.js#L285)), decision logic, 5-second countdown timers ([showBlockingWarning](../browser-extension/background_simple.js#L426)), and tab redirection ([blockTab](../browser-extension/background_simple.js#L451)) are implemented directly as JavaScript methods within the extension service worker. None of this code runs on the Python backend server.
2. **Hard Dependency on Chrome-Exclusive APIs:** The script directly invokes proprietary Chromium APIs (`chrome.tabs.onUpdated`, `chrome.tabs.update`, `chrome.tabs.remove`, `chrome.scripting.executeScript`, `chrome.runtime.onMessage`, `chrome.alarms`). Executing the script outside Chrome (e.g., via `node background_simple.js`) instantly throws `ReferenceError: chrome is not defined`.
3. **Chrome Caches Unpacked Code in Process Memory:** When you edit code in VS Code, Chrome does NOT watch the filesystem or auto-reload the extension. Chrome compiles and holds the extension's JavaScript bundle in the memory of an isolated V8 Service Worker process. Until you manually navigate to `chrome://extensions/` and click "Reload" (or "Load unpacked"), Chrome continues executing the old, in-memory snapshot of your code.
4. **No Headless or Mock Testing Infrastructure Exists in the Repo:** The repository currently lacks test harnesses (such as Jest with `jest-chrome` mocks or Puppeteer/Playwright headless runners) that could evaluate the extension's JavaScript logic outside of a live Chrome GUI session.

---

## 2. Current Blocking Architecture

The diagram below illustrates where code resides on disk versus where it actually executes at runtime:

```
+---------------------------------------------------------------------------------------------------+
| FILESYSTEM (d:/Workspace backend/Workspace-new/)                                                  |
|                                                                                                   |
|  Developer edits:                                                                                 |
|   • browser-extension/background_simple.js  <--- Contains actual blocking logic                   |
|   • browser-extension/popup_simple.js        <--- Contains session toggle controls                |
|   • browser-extension/blocked.html           <--- Contains blocked landing page                   |
|   • browser-extension/manifest.json          <--- Extension configuration                         |
|                                                                                                   |
|  [Filesystem edits DO NOT automatically reflect in Chrome!]                                       |
+---------------------------------------------------------------------------------------------------+
                                            │
                                            │ Manual User Action:
                                            │ 1. Open chrome://extensions/
                                            │ 2. Enable Developer mode
                                            │ 3. Click "Load unpacked" (or "Reload")
                                            ▼
+---------------------------------------------------------------------------------------------------+
| CHROME BROWSER RUNTIME (Isolated V8 Process)                                                      |
|                                                                                                   |
|  Chrome reads manifest.json:27 & instantiates Service Worker in RAM                               |
|  new WorkSpaceMonitor() (background_simple.js:1012)                                               |
|                                                                                                   |
|  Registers Native Listeners:                                                                      |
|   ├── chrome.tabs.onUpdated (background_simple.js:111)                                            |
|   ├── chrome.tabs.onActivated (background_simple.js:119)                                          |
|   └── chrome.runtime.onMessage (background_simple.js:43)                                          |
|                                                                                                   |
|  Local Execution Pipeline:                                                                        |
|   ├── Session State: this.sessionActive = true (In-Memory RAM)                                    |
|   ├── General Sites: isDistractingSite() (background_simple.js:199) -> 200+ local domain array    |
|   ├── YouTube Videos: localYouTubeAnalysis() (background_simple.js:285) -> 80+ keyword list       |
|   ├── Warning Timer: showBlockingWarning() (background_simple.js:426) -> 5s grace period          |
|   └── Enforcement: blockTab() (background_simple.js:451) -> chrome.tabs.update / chrome.tabs.remove |
|                                                                                                   |
|  Target UI: chrome-extension://<id>/blocked.html (Packaged inside extension bundle)               |
+---------------------------------------------------------------------------------------------------+
                                            │
                                            │ [ACTIVE EXTENSION DOES NOT CONNECT TO BACKEND]
                                            │ Line 168: // Use local analysis instead of backend
                                            │           // (backend might not be working)
                                            ▼
+---------------------------------------------------------------------------------------------------+
| FASTAPI BACKEND SERVER (ai-backend/ on http://localhost:8000)                                     |
|                                                                                                   |
|  • working_main.py:60 / app/main.py:81                                                            |
|  • TabService.analyze_tab() (tab_service.py:77)                                                   |
|  • POST /analyze/tab (analyze_tab.py:21)                                                          |
|                                                                                                   |
|  CURRENT STATUS: STANDALONE / UNWIRED                                                             |
|  • Server runs independently on port 8000.                                                        |
|  • Returns advisory classification JSON: { content_type, distraction_score, recommended_action } |
|  • Cannot intercept browser tabs, read active Chrome windows, or enforce tab closure.             |
|  • Stopping this server has ZERO effect on browser tab blocking.                                  |
+---------------------------------------------------------------------------------------------------+
```

---

## 3. Current Blocking Flow

Here is the exact real-world execution flow from extension load to tab enforcement, verified against source lines:

```
Developer edits background_simple.js in editor
        │
        ▼
User opens Chrome -> chrome://extensions/ -> Clicks "Load unpacked" (or circular "Reload")
        │
        ├─► Chrome parses manifest.json:27 (manifest.json#L27)
        │
        ├─► Chrome allocates an isolated background Service Worker execution environment
        │
        ▼
background_simple.js:1012 executes top-level script:
        │
        ├─► new WorkSpaceMonitor() (background_simple.js#L1012)
        │       │
        │       └─► init() (background_simple.js#L35)
        │               │
        │               ├─► setupMessageListeners() (background_simple.js#L42)
        │               │       └─► Registers chrome.runtime.onMessage.addListener
        │               │
        │               ├─► setupTabListeners() (background_simple.js#L109)
        │               │       ├─► Registers chrome.tabs.onUpdated.addListener (L111)
        │               │       └─► Registers chrome.tabs.onActivated.addListener (L119)
        │               │
        │               └─► startSession() (background_simple.js#L39, L542)
        │                       └─► Sets this.sessionActive = true in worker RAM
        │
        ▼
User navigates to a URL in a Chrome tab (e.g., instagram.com or youtube.com/watch?v=...)
        │
        ▼
Chrome triggers chrome.tabs.onUpdated event (background_simple.js#L111)
        │
        ├─► Passed parameters: tabId, changeInfo { status: 'complete' }, tab
        │
        ▼
handleTabChange(tab) (background_simple.js#L130)
        │
        ├─► Guard: if (!this.sessionActive) return; (L131)
        │
        ├──► Branch A: Standard Website Navigation (L137-142)
        │       │
        │       ├─► Caller: handleTabChange(tab)
        │       ├─► Callee: isDistractingSite(tab.url) (background_simple.js#L199)
        │       ├─► Data: URL string (e.g., 'https://www.instagram.com/p/...')
        │       ├─► Mechanism: Regex & string.includes() against local 200+ domain array
        │       │
        │       └─► If MATCH found (Distracting):
        │               ├─► showBlockingWarning(tab) (background_simple.js#L426)
        │               │       └─► Sets 5-second grace countdown timer in Map
        │               │
        │               └─► blockTab(tab) (background_simple.js#L451)
        │                       ├─► Primary: chrome.tabs.update(tab.id, { url: blockedUrl }) (L469)
        │                       ├─► Fallback 1: chrome.tabs.remove(tab.id) (L478)
        │                       └─► Fallback 2: chrome.scripting.executeScript(window.close) (L485)
        │
        └──► Branch B: YouTube Navigation (L143-146)
                │
                ├─► Caller: handleTabChange(tab)
                ├─► Callee: handleYouTube(tab) (background_simple.js#L159)
                │
                ├─► URL Check: If homepage/feed (L180-184), ALLOW immediately (return;)
                │
                ├─► If Video (/watch?v=):
                │       ├─► chrome.scripting.executeScript (background_simple.js#L161)
                │       │       └─► Injected into page DOM to extract document.title & innerText
                │       │
                │       ├─► localYouTubeAnalysis(tab, pageContent) (background_simple.js#L285)
                │       │       ├─► Data: { title: "...", text: "..." }
                │       │       ├─► Mechanism: Scores against local educational vs distracting keyword arrays
                │       │       └─► Decision: distractingKeywords.length > educationalKeywords.length
                │       │
                │       └─► If Distracting:
                │               ├─► showBlockingWarning(tab) (background_simple.js#L426)
                │               └─► blockTab(tab) (background_simple.js#L451)
                │
                ▼
Result: Tab displays chrome-extension://<id>/blocked.html with 10s countdown timer
```

---

## 4. Where Blocking Logic Lives

The active blocking logic lives **exclusively in the browser extension directory**:

| Component | File & Verified Line Reference | What It Actually Does | Where It Executes |
|---|---|---|---|
| Service Worker Declaration | [manifest.json:27](../browser-extension/manifest.json#L27) | Declares `background_simple.js` as the extension's entry point | Chrome Extension Engine |
| Chrome Permissions | [manifest.json:8-16](../browser-extension/manifest.json#L8-L16) | Requests `tabs`, `scripting`, `storage`, `alarms`, `notifications` | Chrome Security Sandbox |
| Monitor Class Definition | [background_simple.js:1](../browser-extension/background_simple.js#L1) | Defines `class WorkSpaceMonitor` and constructor state | Chrome V8 Service Worker |
| Auto-Initialization | [background_simple.js:1012](../browser-extension/background_simple.js#L1012) | Calls `new WorkSpaceMonitor()` at script root | Chrome V8 Service Worker |
| Navigation Event Binding | [background_simple.js:111](../browser-extension/background_simple.js#L111) | Listens to `chrome.tabs.onUpdated` on every page load | Chrome Extension Process |
| Tab Focus Event Binding | [background_simple.js:119](../browser-extension/background_simple.js#L119) | Listens to `chrome.tabs.onActivated` when user switches tabs | Chrome Extension Process |
| Main Event Router | [background_simple.js:130](../browser-extension/background_simple.js#L130) | `handleTabChange(tab)` orchestrates inspection | Chrome Extension Process |
| Domain Blacklist & Detection | [background_simple.js:199](../browser-extension/background_simple.js#L199) | `isDistractingSite(url)` tests 200+ local domains | Chrome Extension Process |
| YouTube DOM Extraction | [background_simple.js:161](../browser-extension/background_simple.js#L161) | Calls `chrome.scripting.executeScript` into tab DOM | Active YouTube Tab Context |
| YouTube Keyword Scoring | [background_simple.js:285](../browser-extension/background_simple.js#L285) | `localYouTubeAnalysis(tab, content)` scores keywords | Chrome Extension Process |
| Warning Timer System | [background_simple.js:426](../browser-extension/background_simple.js#L426) | `showBlockingWarning(tab)` arms 5-second countdown | Chrome Extension Process |
| Browser Tab Enforcement | [background_simple.js:451](../browser-extension/background_simple.js#L451) | `blockTab(tab)` calls `chrome.tabs.update` / `remove` | Chrome Extension Process |
| Blocked Landing Page | [blocked.html](../browser-extension/blocked.html) | Packaged HTML showing redirect countdown & safe sites | Chrome Tab Renderer |
| Popup UI Session Controller | [popup_simple.js:39](../browser-extension/popup_simple.js#L39) | Sends `start_session` / `stop_session` messages | Chrome Extension Popup |

### Contrast: Standalone Backend Code

In contrast, the backend contains:
- `TabService.analyze_tab()` ([tab_service.py:77](../ai-backend/app/services/tab_service.py#L77))
- `POST /analyze/tab` ([analyze_tab.py:21](../ai-backend/app/api/routes/analyze_tab.py#L21))

This Python service performs classification when invoked via HTTP, but **it has no connection to the active extension service worker** and possesses no technical capability to manipulate Chrome tabs.

---

## 5. Why Chrome Is Required

Testing changes to blocking currently requires Chrome because of four technical realities:

### 1. Proprietary Browser Extension API Surface
`background_simple.js` depends directly on Chromium-specific global objects that exist only when running as an extension:
- `chrome.tabs` (to detect active URLs, update tab addresses, or remove tabs)
- `chrome.scripting` (to inject code into YouTube DOMs)
- `chrome.runtime` (to listen for messages from popups and locate extension assets via `getURL`)
- `chrome.alarms` (for periodic polling fallback)
- `chrome.storage` (for local persistence)

Attempting to run `background_simple.js` with standard JavaScript runtimes (like Node.js) fails immediately with:
```
ReferenceError: chrome is not defined
    at WorkSpaceMonitor.setupMessageListeners (background_simple.js:43:9)
    at WorkSpaceMonitor.init (background_simple.js:37:14)
    at new WorkSpaceMonitor (background_simple.js:32:14)
    at Object.<anonymous> (background_simple.js:1012:1)
```

### 2. In-Memory V8 Service Worker Lifecycle
When you load an unpacked extension into Chrome:
1. Chrome parses `manifest.json`.
2. Chrome loads `background_simple.js` into an isolated V8 process.
3. The script is compiled and executed in RAM.
4. When you save changes in your code editor to `background_simple.js`, **Chrome does not observe file modification events on disk**. The running Service Worker continues executing the previously compiled byte-code from RAM.
5. To execute updated code, Chrome must be instructed to unload the old Service Worker and re-read the directory from disk via **"Reload"** on `chrome://extensions/`.

### 3. DOM & Tab Sandboxing
Only an installed Chrome extension possessing declared permissions ([manifest.json:8-16](../browser-extension/manifest.json#L8-L16)) has the browser privilege to:
- Intercept user navigation across unrelated third-party domains (e.g., `instagram.com`).
- Inject content scripts or programmatic scripts into cross-origin pages (`youtube.com`).
- Forcibly replace or destroy active browser tabs.
No external script or backend server can perform these actions.

---

## 6. Server vs Extension

| Responsibility Area | Extension Service Worker ([background_simple.js](../browser-extension/background_simple.js#L1)) | FastAPI Backend Server ([working_main.py](../ai-backend/working_main.py#L60) / [tab_service.py](../ai-backend/app/services/tab_service.py#L77)) |
|---|---|---|
| **Distraction Detection** | **PRIMARY & ACTIVE**<br>Evaluates 200+ domains locally in [isDistractingSite:199](../browser-extension/background_simple.js#L199) and scores YouTube keywords in [localYouTubeAnalysis:285](../browser-extension/background_simple.js#L285). | **STANDALONE / UNWIRED**<br>Contains rule-based and keyword logic in [tab_service.py:77](../ai-backend/app/services/tab_service.py#L77), but is not queried by the active extension. |
| **Blocking Decision** | **100% LOCAL**<br>Determines whether a tab is permitted, warned, or blocked entirely in browser memory. | **ADVISORY ONLY**<br>Returns `{ recommended_action: "block" }` when queried via HTTP, but makes no decisions for the browser. |
| **Tab Enforcement** | **100% ENFORCER**<br>Calls native Chrome APIs (`chrome.tabs.update`, `chrome.tabs.remove`) in [blockTab:451](../browser-extension/background_simple.js#L451). | **CANNOT ENFORCE**<br>Has zero access to Chrome processes, OS windows, or user browser tabs. |
| **Session State** | **IN-MEMORY (`this.sessionActive`)**<br>Maintains active session state in Service Worker RAM ([background_simple.js:3](../browser-extension/background_simple.js#L3)). | **OPTIONAL PERSISTENCE**<br>Stores session documents in MongoDB via [session_service.py](../ai-backend/app/services/session_service.py#L17). |
| **Required for Blocking?** | **YES — ABSOLUTELY REQUIRED** | **NO — NOT REQUIRED** |

---

## 7. What Can Be Tested Without Chrome

The repository currently provides the following independent testing capabilities outside of Chrome:

### 1. Backend REST Endpoints via `ai-backend/test_backend.py`
The test script [test_backend.py](../ai-backend/test_backend.py#L1) can run directly from a Python terminal against a running FastAPI server:
- `test_health_endpoint()` ([test_backend.py:18](../ai-backend/test_backend.py#L18)) tests `GET http://localhost:8000/health`.
- `test_root_endpoint()` ([test_backend.py:40](../ai-backend/test_backend.py#L40)) tests `GET http://localhost:8000/`.
- `test_cors_headers()` ([test_backend.py:59](../ai-backend/test_backend.py#L59)) tests CORS headers.
- `test_screen_analysis()` ([test_backend.py:80](../ai-backend/test_backend.py#L80)) tests `POST /analyze/screen`.
- `test_tab_analysis()` ([test_backend.py:117](../ai-backend/test_backend.py#L117)) sends `{ url, title }` to `POST /analyze/tab` and verifies JSON classification.

### 2. Direct Service Invocation in Python
You can import and execute backend services directly in Python scripts:
```python
import asyncio
from app.services.tab_service import TabService

result = asyncio.run(TabService.analyze_tab("https://www.instagram.com"))
print(result.recommended_action)  # "block"
```

### 3. FastAPI Interactive Documentation
When `python working_main.py` is running, visiting `http://localhost:8000/docs` allows manual invocation of every backend API route via Swagger UI.

### 4. Manifest Integrity Validation
The script [test_extension.py](../browser-extension/test_extension.py#L1) verifies that `manifest.json` is valid JSON and that referenced icons and scripts exist on disk (note: line 11 contains a hardcoded directory path that must match your environment).

---

## 8. What Requires Chrome

The following core behaviors **cannot be tested without Chrome** under the current implementation:

1. **Tab Navigation Interception:** Verifying that navigating to a URL triggers `chrome.tabs.onUpdated` ([background_simple.js:111](../browser-extension/background_simple.js#L111)).
2. **Tab Switch Interception:** Verifying that switching tabs triggers `chrome.tabs.onActivated` ([background_simple.js:119](../browser-extension/background_simple.js#L119)).
3. **Domain Blacklist Matching:** Verifying that a specific domain is caught by `isDistractingSite()` ([background_simple.js:199](../browser-extension/background_simple.js#L199)).
4. **YouTube In-Page DOM Extraction:** Verifying that `chrome.scripting.executeScript` ([background_simple.js:161](../browser-extension/background_simple.js#L161)) accurately extracts `document.title` and `innerText` from live YouTube watch pages.
5. **Local Keyword Scoring:** Verifying that YouTube titles/descriptions are classified as educational vs distracting by `localYouTubeAnalysis()` ([background_simple.js:285](../browser-extension/background_simple.js#L285)).
6. **Grace Period Timers:** Verifying that `showBlockingWarning()` ([background_simple.js:426](../browser-extension/background_simple.js#L426)) initiates the 5-second countdown.
7. **Tab Redirection to `blocked.html`:** Verifying that `blockTab()` ([background_simple.js:451](../browser-extension/background_simple.js#L451)) successfully replaces the tab location using `chrome.tabs.update()`.
8. **Tab Closure Fallback:** Verifying that `chrome.tabs.remove()` closes the tab if redirection fails.
9. **Blocked Screen Experience:** Verifying countdown timer (10s) and educational resource links inside [blocked.html](../browser-extension/blocked.html).
10. **Popup Session Controls:** Verifying that clicking "Start Session" in [popup_simple.js:39](../browser-extension/popup_simple.js#L39) sends the runtime message that enables monitoring.
11. **Testing with `test_blocking.html`:** The file [test_blocking.html](../browser-extension/test_blocking.html#L116) explicitly checks `if (chrome && chrome.runtime)`. If opened in a normal browser tab without the extension runtime, it displays `❌ Extension API not available`.

---

## 9. What Happens When the Backend Is Off

When the backend server (`ai-backend`) is completely shut down:

- **100% of extension blocking functionality remains operational.**
- `isDistractingSite()` continues matching against its local array of 200+ domains.
- `handleYouTube()` continues extracting DOM content and scoring local keywords.
- `blockTab()` continues redirecting tabs to the locally packaged `blocked.html`.
- `this.sessionActive` remains `true` in Chrome Service Worker RAM.
- **Why?** The active service worker ([background_simple.js](../browser-extension/background_simple.js#L1)) never contacts `http://localhost:8000` during tab monitoring. The server is not in the execution path.

---

## 10. Current Development Limitation

The requirement to load the unpacked extension into Chrome on every change is a direct consequence of the following **current technical limitations**:

1. **Tight Coupling of Logic to Chrome APIs:**
   The business logic of WorkSpace blocking (the 200+ domain blacklist and the 80+ YouTube keyword scoring rules) is implemented directly inside methods of `WorkSpaceMonitor` in `background_simple.js`. It is not separated into pure, environment-agnostic JavaScript functions or modules that can be imported and verified with a standalone Node.js test runner.
2. **Absence of a Browser Extension Test Mock Framework:**
   There is currently no testing environment (such as Jest or Vitest paired with `jest-chrome` or `sinon-chrome`) configured in `browser-extension/`. Consequently, `background_simple.js` cannot be run in automated unit tests because global `chrome.*` objects do not exist.
3. **Absence of Headless Browser Automation:**
   The repository does not contain automated end-to-end browser tests (such as Playwright or Puppeteer scripts) configured to launch a Chromium instance with `--load-extension=browser-extension/`. Testing requires a human developer to manually click through the Chrome UI.
4. **No Hot-Reloading in Chrome MV3:**
   Chrome Manifest V3 Service Workers do not support automatic file-watching hot reloads for unpacked extensions. When a source file is saved on disk, Chrome continues running the old in-memory version until the user manually triggers a reload in `chrome://extensions/`.

---

## 11. In Short

The technical reality of why Chrome is required to test blocking in the current implementation:

- **Where the blocking engine runs:** Exclusively inside Chrome's V8 Service Worker process ([background_simple.js](../browser-extension/background_simple.js#L1)).
- **Where the backend server runs:** In Python on port 8000 ([working_main.py](../ai-backend/working_main.py#L60)), completely decoupled and unwired from the active extension's blocking loop.
- **Why Node.js cannot run the code:** `background_simple.js` crashes immediately with `ReferenceError: chrome is not defined` because it is tightly coupled to Chrome extension APIs.
- **Why file edits don't apply automatically:** Chrome loads unpacked extensions into RAM. Modifying files on disk does not update Chrome's memory until you manually click "Reload" or "Load unpacked" on `chrome://extensions/`.
- **What can be tested without Chrome right now:** Only the standalone Python backend endpoints (`ai-backend/test_backend.py`) and Python service methods (`TabService.analyze_tab()`), which do not perform actual browser tab blocking.

---

# Feature Connections & Backend Purpose — How WorkSpace Connects and Why the Backend Exists

## Question 1: How Do All WorkSpace Features Currently Work and Connect?

"How do all WorkSpace features currently work and connect across the browser extension, Python backend, Node backend, frontend, and database? Which are active, fallback, or unused, and what happens when the backend server is off?"

---

### 1. Comprehensive Feature Implementation & Connection Matrix

The table below catalogs every feature in the WorkSpace repository, detailing its implementation file, verified lines, trigger, next execution step, server dependency, and operational status:

| # | Feature Name | Implementation File & Verified Line | Runtime Status | Server Online Behavior | Server Offline Behavior | Trigger Mechanism | Next Execution Step | Data Passed |
|---|---|---|---|---|---|---|---|---|
| 1 | **Domain Tab Blocking** | [background_simple.js:199](../browser-extension/background_simple.js#L199)<br>[background_simple.js:451](../browser-extension/background_simple.js#L451)<br>[blocked.html](../browser-extension/blocked.html) | **ACTIVE** | **Fully Operational**<br>(Evaluates 200+ local domains) | **Fully Operational**<br>(Zero network calls) | `chrome.tabs.onUpdated` ([line 111](../browser-extension/background_simple.js#L111)) | `showBlockingWarning()` ([line 426](../browser-extension/background_simple.js#L426)) -> `blockTab()` ([line 451](../browser-extension/background_simple.js#L451)) | `tab.url`, `tab.id` -> `chrome.tabs.update(blockedUrl)` |
| 2 | **Real-Time Tab Monitoring** | [background_simple.js:109](../browser-extension/background_simple.js#L109)<br>[background_simple.js:130](../browser-extension/background_simple.js#L130)<br>[background_simple.js:531](../browser-extension/background_simple.js#L531) | **ACTIVE** | **Fully Operational**<br>(Monitors tab updates & switches) | **Fully Operational**<br>(Local Chrome event bus) | Chrome navigation & tab activation events | `handleTabChange()` ([line 130](../browser-extension/background_simple.js#L130)) | `tabId`, `changeInfo`, `tab` object |
| 3 | **YouTube Smart Analysis** | [background_simple.js:159](../browser-extension/background_simple.js#L159)<br>[background_simple.js:161](../browser-extension/background_simple.js#L161)<br>[background_simple.js:285](../browser-extension/background_simple.js#L285) | **ACTIVE** | **Fully Operational**<br>(Scrapes DOM & scores 80+ keywords) | **Fully Operational**<br>(Zero network calls) | `handleTabChange()` on `youtube.com/watch` | `chrome.scripting.executeScript` ([line 161](../browser-extension/background_simple.js#L161)) -> `localYouTubeAnalysis()` ([line 285](../browser-extension/background_simple.js#L285)) | DOM `title`, `innerText` -> keyword score -> `blockTab()` |
| 4 | **Focus Session (Extension)** | [popup_simple.js:39](../browser-extension/popup_simple.js#L39)<br>[background_simple.js:42](../browser-extension/background_simple.js#L42)<br>[background_simple.js:542](../browser-extension/background_simple.js#L542) | **ACTIVE** | **Fully Operational**<br>(Toggles `this.sessionActive`) | **Fully Operational**<br>(State held in worker RAM) | User clicks "Start/Stop Session" in popup | `chrome.runtime.sendMessage` -> `startSession()` ([line 542](../browser-extension/background_simple.js#L542)) | `{ action: 'start_session' }` -> `chrome.storage.local` |
| 5 | **Backend Tab Classification** | [working_main.py:231](../ai-backend/working_main.py#L231)<br>[tab_service.py:77](../ai-backend/app/services/tab_service.py#L77)<br>[analyze_tab.py:21](../ai-backend/app/api/routes/analyze_tab.py#L21) | **STANDALONE / UNWIRED**<br>(Fallback in [background.js:189](../browser-extension/background.js#L189)) | Responds with JSON classification score | Connection Refused / 500 error | External HTTP POST `/analyze/tab` | Pydantic validation -> `TabAnalysisResult` | `{ url, title }` -> `{ content_type, distraction_score, recommended_action }` |
| 6 | **Screen Content Analysis** | [working_main.py:158](../ai-backend/working_main.py#L158)<br>[screen_service.py:48](../ai-backend/app/services/screen_service.py#L48)<br>[screen_analysis_service.py:12](../ai-backend/app/services/screen_analysis_service.py#L12)<br>[dashboard.js:300](../frontend/dashboard.js#L300) | **STANDALONE / MOCKED** | Returns mock JSON payload | `dashboard.js:320` catches error -> returns demo data | HTTP POST `/analyze/screen` or timer in dashboard | Pattern size check -> `AnalysisResult` | `{ screenshot_data, user_id, session_id }` -> mock score |
| 7 | **Face & Focus Analysis** | [working_main.py:194](../ai-backend/working_main.py#L194)<br>[focus_service.py:48](../ai-backend/app/services/focus_service.py#L48)<br>[face_service.py:18](../app/services/face_service.py#L18)<br>[background_simple.js:809](../browser-extension/background_simple.js#L809) | **STANDALONE / SIMULATED** | Server returns mock/MediaPipe EAR scores | Extension simulates time-of-day math ([line 815](../browser-extension/background_simple.js#L815)) | HTTP POST `/analyze/focus` or Extension 10s timer | MediaPipe FaceMesh (app) or random variation (extension) | `{ frame_data }` -> `{ ear, gaze, focus_score, fatigue }` |
| 8 | **Posture Monitoring** | [working_main.py:488](../ai-backend/working_main.py#L488)<br>[posture_service.py:44](../ai-backend/app/services/posture_service.py#L44)<br>[background_simple.js:827](../browser-extension/background_simple.js#L827)<br>[dashboard.js:324](../frontend/dashboard.js#L324) | **STANDALONE / SIMULATED** | Server returns mock `{ posture_status: "good" }` | Extension simulates slouching/leaning math ([line 831](../browser-extension/background_simple.js#L831)) | HTTP POST `/analyze/posture` or Extension timer | Simulated posture score generation | Base64 frame -> `{ posture_score, recommendations }` |
| 9 | **Backend Session Management** | [session.py:27](../ai-backend/app/api/routes/session.py#L27)<br>[session_service.py:17](../ai-backend/app/services/session_service.py#L17) | **STANDALONE / UNWIRED** | Manages sessions in MongoDB | Connection Refused | HTTP POST `/session/start`, `PUT /session/{id}/end` | Inserts session document into MongoDB collection | `{ subject, goal_minutes, user_id }` -> Mongo document |
| 10 | **AI Coaching Assistant** | [intelligent_assistant.py:19](../ai-backend/app/api/routes/intelligent_assistant.py#L19)<br>[intelligence_service.py:15](../ai-backend/app/services/intelligence_service.py#L15)<br>[dashboard.js:359](../frontend/dashboard.js#L359) | **STANDALONE / DISABLED** | Matches keywords to motivational tips | `dashboard.js` button disabled ([line 58](../frontend/dashboard.js#L58)) | HTTP POST `/intelligent-assistant/voice-command` | `IntelligenceService.process_voice_command()` | `{ command }` -> `{ response, motivation, insights }` |
| 11 | **Backend System Metrics** | [metrics.py:25](../ai-backend/app/api/routes/metrics.py#L25)<br>[metrics.py:15](../ai-backend/app/core/metrics.py#L15) | **STANDALONE** | Returns request count and latency | Connection Refused | HTTP GET `/metrics` | `MetricsCollector.get_metrics()` | None -> `{ request_count, error_count, avg_latency }` |
| 12 | **Voice Backend (Node.js)** | [server.js:18](../backend/src/server.js#L18)<br>[server.js:25](../backend/src/server.js#L25) | **UNUSED / STUB** | Returns dummy transcript / audio URL | Connection Refused | HTTP POST on port 4001 (`/listen`, `/speak`) | Multer memory storage -> hardcoded string | Audio blob / `{ text }` -> dummy response |
| 13 | **Web Analytics Dashboard** | [dashboard.html](../frontend/dashboard.html)<br>[dashboard.js:8](../frontend/dashboard.js#L8)<br>[analytics.html](../frontend/analytics.html)<br>[analytics.js:1](../frontend/analytics.js#L1) | **PARTIALLY CONNECTED** | Displays session metrics; falls back to demo data | Renders simulated metrics and face animation | User opens HTML page in browser | DOM manipulation, CSS animations, timer intervals | Local state, simulated metrics, dummy chart arrays |

---

### 2. Actual Execution Flows

The code proves three distinct execution realities across the codebase:

#### Flow A: Live Browser Extension Blocking (100% Client-Side)
```
User navigates tab in Chrome
        │
        ▼
chrome.tabs.onUpdated (background_simple.js#L111)
        │
        ▼
handleTabChange(tab) (background_simple.js#L130)
        │
        ├──► [Standard Domain]: isDistractingSite(url) (background_simple.js#L199)
        │         └─► Matches local 200+ domain array
        │
        └──► [YouTube Video]: handleYouTube(tab) (background_simple.js#L159)
                  ├─► chrome.scripting.executeScript (extracts title & text)
                  └─► localYouTubeAnalysis() (background_simple.js#L285)
        │
        ▼ (If distracting)
showBlockingWarning(tab) (background_simple.js#L426) -> Arms 5s grace timer
        │
        ▼
blockTab(tab) (background_simple.js#L451)
        │
        ▼
chrome.tabs.update(tabId, { url: chrome.runtime.getURL('blocked.html') })
```

#### Flow B: Frontend Dashboard Execution (Demo / Fallback Driven)
```
User opens frontend/dashboard.html
        │
        ▼
AIDashboard.init() (dashboard.js#L37)
        │
        ├─► User clicks "Start Session" (dashboard.js#L53)
        │         └─► Creates local session: 'session_' + Date.now() (in RAM)
        │
        ├─► Screen Analysis Interval (dashboard.js#L229)
        │         ├─► Calls fetch('http://localhost:8000/analyze/screen') (dashboard.js#L302)
        │         ├─► If Server Online: receives mock JSON
        │         └─► If Server Offline: catch (error) -> getDemoScreenAnalysis() (dashboard.js#L320)
        │
        └─► Voice Assistant (dashboard.js#L348)
                  └─► Explicitly commented out at line 58: // DISABLED to avoid CORS errors
```

#### Flow C: Standalone Python Backend Telemetry (API & Tests)
```
ai-backend/test_backend.py OR example_requests.py OR external curl
        │
        ▼
FastAPI Server (working_main.py#L60 or app/main.py#L81 on port 8000)
        │
        ├──► POST /analyze/tab (working_main.py#L231)
        │         └─► Keyword matching against request title & URL -> returns JSON
        │
        ├──► POST /api/v1/analyze-face (app/api/routes/analyze_face.py#L22)
        │         └─► FaceAnalysisService (MediaPipe FaceMesh) -> EAR & Gaze
        │
        └──► POST /session/start (app/api/routes/session.py#L27)
                  └─► SessionService (app/services/session_service.py#L17) -> MongoDB
```

---

### 3. Overall Dependency & Communication Map

The WorkSpace codebase consists of **three decoupled islands** rather than a tightly coupled monolithic pipeline:

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ISLAND 1: ACTIVE CHROME EXTENSION (browser-extension/)                           │
│                                                                                  │
│  • Entry: manifest.json:27 -> background_simple.js:1                             │
│  • Logic: 200+ domain array, YouTube keyword scoring, 5s countdown, tab redirect │
│  • State: In-Memory (this.sessionActive) + chrome.storage.local                  │
│  • Dependencies: Chrome Extension APIs ONLY                                      │
│  • Network: ZERO outgoing HTTP requests in active monitoring loop                │
└──────────────────────────────────────────────────────────────────────────────────┘
                                          ▲
                         NO CONNECTION    │    NO CONNECTION
                         (Bypassed at L168│    (externally_connectable missing)
                                          ▼
┌─────────────────────────────────────────┴────────────────────────────────────────┐
│ ISLAND 2: FRONTEND DASHBOARD (frontend/)                                         │
│                                                                                  │
│  • Entry: dashboard.html, analytics.html                                         │
│  • Logic: dashboard.js:8, analytics.js:1                                         │
│  • State: Local in-memory object (this.sessionData)                              │
│  • Network: Attempts fetch to http://localhost:8000; falls back to demo data     │
└──────────────────────────────────────────────────────────────────────────────────┘
                                          │
                         OPTIONAL HTTP    │    (Disabled in dashboard.js:58)
                                          ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ISLAND 3: BACKEND AI & SERVICE PLATFORM (ai-backend/, app/, backend/)           │
│                                                                                  │
│  • Python FastAPI (ai-backend/working_main.py, app/main.py on port 8000)          │
│      ├── Tab classification: working_main.py:231 / tab_service.py:77             │
│      ├── Screen OCR / classification: screen_service.py:48                       │
│      ├── MediaPipe Face Analysis: app/services/face_service.py:18                │
│      ├── Session tracking: session_service.py:17 -> MongoDB                     │
│      └── Motivational AI Assistant: intelligence_service.py:15                   │
│                                                                                  │
│  • Node.js Voice Backend (backend/src/server.js on port 4001)                    │
│      └── /listen (STT stub) & /speak (TTS stub) -> UNUSED                        │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

### 4. Impact of Code Changes (Component Blast Radius)

If you modify files in the current codebase, here is the exact blast radius:

1. **Modifying `browser-extension/background_simple.js`:**
   - **Affects:** Browser tab blocking, domain matching, YouTube classification, and extension warning timers.
   - **Does NOT affect:** The Python backend, Node backend, frontend dashboard, or database.
   - **Requirement:** Must reload the extension in `chrome://extensions/`.
2. **Modifying `ai-backend/working_main.py` or `ai-backend/app/`:**
   - **Affects:** API responses returned to `test_backend.py`, `example_requests.py`, and Swagger UI (`/docs`).
   - **Does NOT affect:** Active Chrome extension tab blocking (which does not query these endpoints).
   - **Requirement:** Restart Uvicorn process.
3. **Modifying `frontend/dashboard.js`:**
   - **Affects:** Visual metric cards and activity logs in `dashboard.html`.
   - **Does NOT affect:** Chrome extension tab blocking or backend server logic.
4. **Modifying `backend/src/server.js`:**
   - **Affects:** Port 4001 stub responses only. No other component in the repository is affected.

---

## Question 2: If the Backend Is Not Connected to the Extension, What Is the Backend Actually For?

"Why do the Python backend and Node backend exist in the repository if the extension blocks websites locally? What are they actually for?"

---

### 1. The Python Backend (`ai-backend/` and `app/`)

#### Actual Purpose
The Python backend was built as a **multimodal behavioral intelligence and ML signal collection platform**. Its architectural role is to process heavy data streams that a browser extension cannot efficiently or privately handle on its own:
- **Computer Vision & OCR:** Analyzing screen screenshots via OpenCV to detect IDE code patterns, text density, and application windows ([screen_analysis_service.py:12](../ai-backend/app/services/screen_analysis_service.py#L12)).
- **Biometric Face Mesh Analysis:** Running Google MediaPipe FaceMesh to calculate Eye Aspect Ratio (EAR) for blink rate, head tilt, gaze direction, and fatigue estimation without storing raw video frames ([face_service.py:18](../app/services/face_service.py#L18)).
- **AI Coaching & Motivation:** A rule-based coaching engine that correlates focus scores and session duration to return contextual study tips ([intelligence_service.py:15](../ai-backend/app/services/intelligence_service.py#L15)).
- **Central Session & Telemetry Persistence:** Storing structured session summaries, distraction events, and focus timelines in MongoDB ([session_service.py:17](../ai-backend/app/services/session_service.py#L17)).

#### Implemented Routes & Services

| Backend Entrypoint | Route & Method | Backing Service | Intended Data Processed |
|---|---|---|---|
| [working_main.py:118](../ai-backend/working_main.py#L118) | `GET /health` | System health check | System status & uptime timestamp |
| [working_main.py:158](../ai-backend/working_main.py#L158) | `POST /analyze/screen` | Mock Screen Analyzer | Base64 PNG screenshot -> distraction & focus scores |
| [working_main.py:194](../ai-backend/working_main.py#L194) | `POST /analyze/focus` | Mock Focus Analyzer | Base64 webcam frame -> fatigue & focus score |
| [working_main.py:231](../ai-backend/working_main.py#L231) | `POST /analyze/tab` | Inline Tab Classifier | URL and page title -> educational vs distracting classification |
| [working_main.py:488](../ai-backend/working_main.py#L488) | `POST /analyze/posture` | Mock Posture Analyzer | Base64 webcam frame -> posture status & recommendations |
| [app/main.py:138](../ai-backend/app/main.py#L138) | `GET /health` | [health.py:17](../ai-backend/app/api/routes/health.py#L17) | Database connectivity & service readiness |
| [app/main.py:141](../ai-backend/app/main.py#L141) | `POST /analyze/screen` | [screen_service.py:48](../ai-backend/app/services/screen_service.py#L48) | Image payload size analysis -> `AnalysisResult` |
| [app/main.py:142](../ai-backend/app/main.py#L142) | `POST /analyze/focus` | [focus_service.py:48](../ai-backend/app/services/focus_service.py#L48) | Video frame size analysis -> `AnalysisResult` |
| [app/main.py:143](../ai-backend/app/main.py#L143) | `POST /analyze/tab` | [tab_service.py:77](../ai-backend/app/services/tab_service.py#L77) | URL & title classification with MongoDB caching |
| [app/main.py:144](../ai-backend/app/main.py#L144) | `POST /analyze/posture` | [posture_service.py:44](../ai-backend/app/services/posture_service.py#L44) | Posture detection & recommendations |
| [app/main.py:147](../ai-backend/app/main.py#L147) | `POST /intelligent-assistant/voice-command` | [intelligence_service.py:15](../ai-backend/app/services/intelligence_service.py#L15) | Natural language command -> motivational coaching tip |
| [app/main.py:150](../ai-backend/app/main.py#L150) | `POST /session/start`<br>`PUT /session/{id}/end` | [session_service.py:17](../ai-backend/app/services/session_service.py#L17) | Session lifecycle tracking -> MongoDB `sessions` collection |
| [app/main.py:154](../ai-backend/app/main.py#L154) | `GET /metrics` | [metrics.py:15](../ai-backend/app/core/metrics.py#L15) | Prometheus-style request and latency telemetry |
| [app/main.py:107](../app/main.py#L107) | `POST /api/v1/analyze-face` | [face_service.py:18](../app/services/face_service.py#L18) | Real MediaPipe FaceMesh -> EAR, gaze vector, head pose |
| [app/main.py:108](../app/main.py#L108) | `POST /api/v1/analyze-screen` | [screen_analysis_service.py:12](../ai-backend/app/services/screen_analysis_service.py#L12) | OpenCV screen OCR & code pattern matching |

#### Who Currently Calls the Python Backend?

1. **Integration Test Scripts:**
   - [ai-backend/test_backend.py](../ai-backend/test_backend.py#L1) runs automated tests against `/health`, `/analyze/screen`, and `/analyze/tab`.
   - [example_requests.py](../example_requests.py#L1) sends sample base64 images to `/api/v1/analyze-face` and `/api/v1/analyze-screen`.
2. **Frontend Dashboard (Intermittent / Fallback):**
   - [frontend/dashboard.js:302](../frontend/dashboard.js#L302) and [line 326](../frontend/dashboard.js#L326) attempt to send periodic screen and posture payloads to `http://localhost:8000`. When offline, they catch the failure and render demo data.
3. **The Active Chrome Extension:**
   - **DOES NOT CALL IT.** In [background_simple.js:168](../browser-extension/background_simple.js#L168), the call was explicitly redirected to local keyword scoring.

#### Database Storage in Python Backend
- In `working_main.py`: Database connection is disabled ([line 136](../ai-backend/working_main.py#L136): `"database": "not_connected"`).
- In `ai-backend/app/core/database.py`: Connects to MongoDB via Motor if `MONGODB_URL` is set; otherwise falls back to an in-memory `MockDatabase` ([line 37](../ai-backend/app/core/database.py#L37)).
- In `app/core/database.py`: Connects to MongoDB to persist privacy-safe biometric vectors in the `face_signals` collection.

#### What Happens When the Python Server Is Off?
- **Zero impact on extension tab blocking:** Distracting domains and YouTube videos are still blocked with 100% fidelity.
- **Zero impact on extension popup:** Starting and stopping sessions continues via Chrome Service Worker memory.
- **Frontend dashboard falls back to simulated data:** The dashboard logs a connection warning and continues displaying simulated productivity percentages.
- **Only backend tests fail:** `test_backend.py` outputs `Cannot connect to server`.

---

### 2. The Node.js Voice Backend (`backend/src/server.js`)

#### Actual Purpose
The Node.js Express server on port 4001 was designed as a **Voice Assistant Microservice** for handling real-time speech input and audio synthesis.

#### Implemented Routes
- `GET /health` ([server.js:13](../backend/src/server.js#L13)): Returns `{ status: 'ok' }`.
- `POST /listen` ([server.js:18](../backend/src/server.js#L18)): Accepts an audio file upload via Multer memory storage and returns a dummy string:
  ```javascript
  const dummyTranscript = 'This is a placeholder transcript.';
  res.json({ transcript: dummyTranscript });
  ```
- `POST /speak` ([server.js:25](../backend/src/server.js#L25)): Accepts `{ text }` and returns a dummy audio URL:
  ```javascript
  const placeholderUrl = `https://dummy-tts.example.com/audio?text=${encodeURIComponent(text)}`;
  res.json({ audioUrl: placeholderUrl });
  ```

#### Who Calls the Node Backend?
**Nobody.**
- Grepping the codebase reveals **zero calls** to port 4001, `/listen`, or `/speak` from the Chrome extension, popup, or frontend.
- `dashboard.js:34` defines `voiceBackend: 'http://localhost:4001'`, but never invokes it (the voice button in `dashboard.js:58` was disabled to prevent CORS issues).

#### Database & Server Offline Behavior
- **Database:** It has no database connection.
- **Server Offline:** Shutting down or never starting `backend/src/server.js` causes zero errors anywhere in WorkSpace.
- **Status:** An uncalled prototype stub.

---

### 3. Summary Mental Model: Why Does the Backend Exist?

The backend exists in the repository because WorkSpace was conceived as an **ambient, multimodal productivity coach** spanning:
1. Client-side URL blocking in Chrome.
2. Server-side computer vision (screen analysis & MediaPipe face tracking).
3. Conversational coaching & speech synthesis.

During development, the developer made tab and video blocking **100% self-contained inside the extension** to ensure immediate response times (0ms network latency) and complete offline reliability. As a result:
- The **Extension** became the standalone, fully functional enforcement agent.
- The **Backend** remains a standalone analytical server ready to receive telemetry, but is not currently in the critical path of daily website blocking.
