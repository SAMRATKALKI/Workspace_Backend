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
