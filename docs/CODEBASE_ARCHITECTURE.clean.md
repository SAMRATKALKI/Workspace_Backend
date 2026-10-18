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

## 9. Session Feature - Complete Backtrace (Instagram vs YouTube Behavior)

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
    - `distractionScore >= 3` $ightarrow$ **BLOCK**
    - `distractionScore >= 2 && educationalScore == 0` $ightarrow$ **BLOCK**
    - `distractionScore > educationalScore && educationalScore == 0` $ightarrow$ **BLOCK**
    - `educationalScore > 0` or homepage $ightarrow$ **ALLOW**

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
