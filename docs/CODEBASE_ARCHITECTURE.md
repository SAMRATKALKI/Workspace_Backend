# WorkSpace Repository — Complete Codebase Architecture

**Architectural Notice:** All file names and code locations in this document are clickable Markdown links (for example, [`background_simple.js:309`](../browser-extension/background_simple.js#L309)) that open the exact source file and line directly in VS Code. All links use repository-relative paths conforming to the WorkSpace Architecture Standardization Standard.

---

## 1. Architecture Overview

WorkSpace is an AI-powered focus and cognitive productivity enforcement environment designed to eliminate digital distractions during high-intensity study and work sessions. The system operates on a tiered defense model that combines instantaneous, zero-latency local browser policy enforcement with asynchronous machine-learning content classification.

### 1.1 Core Tiered Defense Architecture

```text
User Navigation in Chrome
    │
    ▼
[Chrome Browser Extension] (Manifest V3)
    ├── popup_simple.html / popup_simple.js (Session toggling & status UI)
    ├── background_simple.js (Active Service Worker orchestrator)
    └── youtube_utils.js (YouTube URL parsing & 11-char video ID extractor)
    │
    ├──► LAYER 1: Deterministic Domain Defense (Local, 0ms latency, 100% offline)
    │     ├── BLOCKED_DOMAIN    ──► Immediate tab removal (chrome.tabs.remove) + OS focus notification
    │     ├── ALLOWED_DOMAIN    ──► Tab allowed, recorded as previousAllowedPage & previousUserActivity
    │     ├── MIXED_CONTENT     ──► If YouTube host ──► Route to Layer 2; Else ──► Route to Layer 3
    │     └── UNKNOWN_DOMAIN    ──► Allowed for now, recorded in previousAllowedPage, routes to Layer 3
    │
    ├──► LAYER 2: YouTube Video Classifier (Active Content-Level Analysis)
    │     ├── Trigger: YouTube URL detected in background_simple.js:701
    │     ├── Extractor: youtube_utils.js:33 extracts 11-character video ID
    │     ├── Non-Video Pages: (Home, Search, Subscriptions, Channels) ──► DO NOTHING (allowed)
    │     ├── Cache Check: In-memory Map in Service Worker (youtubeClassificationCache)
    │     ├── API Call: HTTP POST http://localhost:8000/analyze/youtube {"video_id": "..."}
    │     │     │
    │     │     ▼
    │     │   [Python FastAPI Backend] (ai-backend/app/main.py:149 -> analyze_youtube.py:33)
    │     │     │
    │     │     ▼ (lazy loader with UTF-8 source compilation & CWD isolation)
    │     │   [External ML Subsystem] (Youtube-Video-Filter/model.py:22 dataGatherer)
    │     │     ├── YouTube Data API v3 snippet & transcript extraction
    │     │     └── Pre-trained Artificial Neural Network (video_filter.keras)
    │     │     │
    │     │     ▼
    │     │   Raw Classification String: "Educational content" vs non-educational
    │     │     │
    │     │     ▼
    │     │   Normalized WorkSpace Result: EDUCATION_WORK | DISTRACTION | ERROR
    │     │     │
    │     │     ▼
    │     ├── SPA Safety Check: Verifies active tab URL has not changed during analysis
    │     └── Enforcement:
    │           ├── EDUCATION_WORK ──► ALLOW tab, record in previousAllowedPage
    │           ├── DISTRACTION    ──► DO NOT CLOSE TAB! Redirect to previousAllowedPage (or fallback)
    │           │                      + OS notification ("Don't get distracted / Study from YouTube...")
    │           └── ERROR (Offline)──► FAIL-OPEN: ALLOW tab, zero disruption to user
    │
    └──► LAYER 3: Screen / Multimodal Content Analysis (FUTURE / NOT IMPLEMENTED)
          └── Intended for non-YouTube mixed/unknown content (bypassed/allowed for now)
```

---

## 2. Major Subsystems

| Subsystem Name | Responsibility | Current Status | Canonical Entry Point | Main Files | Dependencies | Communication Method | Future Role |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Active Browser Extension** | Local domain blocking, YouTube URL interception, tab state tracking, UI popup | `ACTIVE` | [`manifest.json:27`](../browser-extension/manifest.json#L27) | [`background_simple.js`](../browser-extension/background_simple.js#L1), [`youtube_utils.js`](../browser-extension/youtube_utils.js#L1), [`popup_simple.js`](../browser-extension/popup_simple.js#L1) | Chrome Extension API (MV3) | Chrome runtime messages, HTTP POST to backend | Primary client runtime for student focus enforcement |
| **FastAPI AI Backend** | Modular microservice API, PostgreSQL persistence, session/event management, Layer 2 classifier wrapper, Phase F study-plan/timetable APIs | `ACTIVE` | [`ai-backend/app/main.py`](../ai-backend/app/main.py#L1) | [`main.py`](../ai-backend/app/main.py#L1), [`core/database.py`](../ai-backend/app/core/database.py#L1), [`api/routes/session.py`](../ai-backend/app/api/routes/session.py#L1), [`api/routes/study_plan.py`](../ai-backend/app/api/routes/study_plan.py#L1) | FastAPI, Pydantic, Uvicorn, SQLAlchemy Async, asyncpg, Alembic, Clerk | HTTP REST API (`http://localhost:8000`) + PostgreSQL | Central intelligence and persistence service (PostgreSQL sole system of record) |
| **YouTube ML Classifier** | YouTube Data API v3 metadata/transcript gathering and Keras ANN inference | `ACTIVE` | [`model.py:22`](../Youtube-Video-Filter/model.py#L22) | [`model.py`](../Youtube-Video-Filter/model.py#L1), `video_filter.keras`, `column_transformer.joblib` | TensorFlow/Keras, NLTK, joblib, pandas | In-process Python invocation from `youtube_service.py` | Embedded machine learning classifier for video categorization |
| **Biometrics & CV System** | MediaPipe FaceMesh EAR, gaze, head tilt, and screen OCR analysis | `STANDBY / NOT WIRED` | [`app/main.py:1`](../app/main.py#L1) | [`main.py`](../app/main.py#L1), [`face_service.py`](../app/services/face_service.py#L1), [`analyze_face.py`](../app/api/routes/analyze_face.py#L1) | MediaPipe, OpenCV, Structlog, Motor | Independent HTTP service | Multi-modal biometric student fatigue and attention tracker |
| **Voice Assistant Prototype** | Speech-to-text and text-to-speech companion endpoints | `STANDBY / NOT WIRED` | [`backend/src/server.js:33`](../backend/src/server.js#L33) | [`server.js`](../backend/src/server.js#L1), `package.json` | Node.js, Express, Multer, Cors | Independent HTTP service (`http://localhost:4001`) | Voice coaching and verbal focus check-ins |
| **Web Dashboard** | Web frontend for analytics visualization and session status | `STANDBY / NOT WIRED` | [`frontend/index.html`](../frontend/index.html) | [`dashboard.js`](../frontend/dashboard.js#L1), [`analytics.js`](../frontend/analytics.js#L1) | Vanilla JS, CSS3, Chart libraries | HTTP fetch to backend (mock fallback if offline) | Student analytics portal and session review dashboard |
| **Frontend2 Dashboard** | Referenced in early project documentation drafts | `PREVIOUS / NOT USED` | *None* | *None (directory does not exist in repository)* | None | None | Historical architectural placeholder; superseded by `frontend/` |

---

## 3. Startup Flow

### 3.1 FastAPI AI Backend Startup Flow

```text
User / Script Invocation (`python -m uvicorn app.main:app --port 8000`)
    │
    ▼
ai-backend/app/main.py
    │
    ├──► 1. Set UTF-8 encoding environment (PYTHONUTF8=1, stdout reconfigured) [main.py:15-20]
    ├──► 2. Load settings via get_settings() from .env [app/core/config.py:14]
    ├──► 3. Initialize Lifespan Context Manager [main.py:58-91]
    │       ├── Connect database & build indexes (create_indexes) [main.py:70]
    │       └── Register shutdown hooks (close_database_connection) [main.py:87]
    ├──► 4. Configure Application Middleware [main.py:104-136]
    │       ├── RequestLoggingMiddleware [main.py:110]
    │       ├── RateLimitMiddleware [main.py:115]
    │       ├── CORSMiddleware (allow_origins + regex patterns) [main.py:120-132]
    │       └── Exception error handlers [main.py:134]
    ├──► 5. Register API Routers [main.py:138-163]
    │       ├── health.router [main.py:142]
    │       ├── analyze_screen.router [main.py:145]
    │       ├── analyze_focus.router [main.py:146]
    │       ├── analyze_tab.router [main.py:147]
    │       ├── analyze_posture.router [main.py:148]
    │       ├── analyze_youtube.router (/analyze/youtube) [main.py:149]
    │       ├── intelligent_assistant.router [main.py:152]
    │       └── session.router [main.py:155]
    │
    ▼
Uvicorn Server Active on http://0.0.0.0:8000
    │
    └──► Lazy Model Load: Youtube-Video-Filter model.py is NOT loaded at boot.
         Loaded upon the first incoming POST /analyze/youtube request [youtube_service.py:30-81]
```

### 3.2 Chrome Browser Extension Startup Flow

```text
Chrome Browser Boots or Extension Loaded in chrome://extensions/
    │
    ▼
Manifest V3 Parsing (browser-extension/manifest.json)
    │
    ├──► Register Service Worker: background_simple.js [manifest.json:27]
    ├──► Declare Popup: popup_simple.html [manifest.json:30]
    └──► Request Permissions: tabs, activeTab, storage, notifications [manifest.json:6-16]
    │
    ▼
Service Worker Initialization (background_simple.js)
    │
    ├──► 1. importScripts('youtube_utils.js') [background_simple.js:2]
    ├──► 2. Instantiate WorkSpaceMonitor singleton [background_simple.js:7]
    │       ├── Initialize Sets: blockedDomains (70+ domains), allowedDomains, mixedContentDomains
    │       └── Initialize Maps: layer2State, youtubeClassificationCache, previousAllowedPage, previousUserActivity
    ├──► 3. Execute init() [background_simple.js:120-125]
    │       ├── setupMessageListeners() [background_simple.js:545]
    │       ├── setupTabListeners() [background_simple.js:621]
    │       │     ├── chrome.tabs.onUpdated.addListener [background_simple.js:627]
    │       │     ├── chrome.tabs.onActivated.addListener [background_simple.js:638]
    │       │     ├── chrome.tabs.onCreated.addListener [background_simple.js:649]
    │       │     └── chrome.tabs.onRemoved.addListener [background_simple.js:658]
    │       └── startSession() [background_simple.js:993] (Auto-starts session tracking)
    │
    ▼
Ready for Navigation Interception
```

---

## 4. Core Features

### 4.1 Layer 1 — Deterministic Domain Defense
- **Zero-Network Dependency:** Layer 1 is evaluated entirely inside the browser's V8 JavaScript runtime using local Sets of domains. It has zero network calls, zero AI dependencies, and executes in sub-millisecond time.
- **Categorization Engine:** Evaluated via [`classifyDomain()`](../browser-extension/background_simple.js#L146-L192) using safe hostname boundary checking ([`hostnameMatches()`](../browser-extension/background_simple.js#L134-L139)) to prevent bypasses or false positives (e.g., `notinstagram.com` or `instagram.com.evil.com`).
- **Enforcement Action:** When a domain matches `this.blockedDomains`, [`enforceLayer1Block()`](../browser-extension/background_simple.js#L199-L239) is called:
  1. Prevents duplicate concurrent enforcement using `this.processingTabs` Set.
  2. Increments `this.blockedCount` and updates the Chrome action badge.
  3. Displays an OS-level focus notification via `chrome.notifications.create` FIRST before removing the tab to ensure message dispatch before MV3 worker lifecycle suspension.
  4. Removes the offending tab immediately via `chrome.tabs.remove(tab.id)`.
- **Allowed Domains:** When matching `this.allowedDomains`, the URL is recorded in `this.previousAllowedPage` and `this.previousUserActivity` for Layer 2 redirect reference.

### 4.2 Layer 2 — Content-Level YouTube Classification
- **YouTube Isolation:** Layer 2 is **strictly restricted to YouTube domains** (`youtube.com`, `youtu.be`, `youtube-nocookie.com`). Non-YouTube domains never enter Layer 2.
- **Video ID Extraction:** Extracted via [`extractYouTubeVideoId()`](../browser-extension/youtube_utils.js#L33-L80). Returns an 11-character alphanumeric string or `null`.
- **Non-Video Page Allowance:** Non-video pages (`youtube.com/`, `/results?search_query=...`, `/feed/subscriptions`, `/@channel`) yield `null` video ID. The extension deliberately takes **no blocking action**, allowing students to search for lectures.
- **Backend Classification Request:** Sends `POST /analyze/youtube` with payload `{"video_id": "..."}` to the FastAPI backend.
- **Normalization Boundary:**
  - `Education` &rarr; `EDUCATION_WORK` &rarr; Tab allowed; recorded in `previousAllowedPage`.
  - Non-education &rarr; `DISTRACTION` &rarr; Tab redirected to `previousAllowedPage`; distraction notification displayed.
  - Failure/Exception &rarr; `ERROR` &rarr; **Fail-Open Policy** applied; tab allowed without user disruption.
- **Philosophical Directive:** **DO NOT CLOSE TAB!** Layer 2 never deletes the user's tab. It gracefully updates the tab URL back to their previous educational workspace while providing constructive guidance: *"Study from YouTube, not get distracted by it."*

### 4.3 Planned Layers
- **Layer 3 (Multimodal Screen OCR & Analysis):** Planned for non-YouTube mixed-content websites (e.g., WhatsApp Web, Telegram Web, Reddit threads, ChatGPT). Will capture viewport screenshots or DOM text and analyze study relevance. Currently bypassed/allowed as standby.
- **Layer 4 (Biometric Ergonomics & Fatigue Tracking):** Standby code in [`app/services/face_service.py`](../app/services/face_service.py#L18) and [`background_simple.js:1094`](../browser-extension/background_simple.js#L1094). Uses MediaPipe Eye Aspect Ratio (EAR) for blink rate, eye gaze direction, and posture slump detection.

---

## 5. Communication Architecture

```text
[Chrome Extension Popup]
    │  Chrome Message Bus (`chrome.runtime.sendMessage`)
    ▼
[Extension Service Worker: background_simple.js]
    │
    ├──► [Local Domain Rules] (100% Offline Layer 1 Decision)
    │
    └──► HTTP POST (`http://localhost:8000/analyze/youtube`)
          │
          ▼
     [FastAPI Server: ai-backend/app/main.py]
          │
          ▼ Python Function Call (`classify_video()`)
     [Service Layer: app/services/youtube_service.py]
          │
          ▼ In-Process exec() with UTF-8 & CWD Isolation
     [ML Subsystem: Youtube-Video-Filter/model.py]
          │
          ├──► Google YouTube Data API v3 (HTTPS REST)
          └──► Keras ANN Inference (`video_filter.keras`)
```

---

## 6. Layer Model Current vs Planned

| Layer | Target Target | Implementation Status | Execution Location | Fallback Policy | Blocking Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Layer 1** | Known distracting domains (Instagram, Netflix, Steam, etc.) | `ACTIVE` | Local Chrome Extension Service Worker ([`background_simple.js:146`](../browser-extension/background_simple.js#L146)) | Zero-network local evaluation | Immediate `chrome.tabs.remove(tab.id)` + OS notification |
| **Layer 2** | YouTube video URLs (`/watch?v=...`, `/shorts/...`, `youtu.be/...`) | `ACTIVE` | Extension + FastAPI Backend + `Youtube-Video-Filter` | `FAIL-OPEN` (allow tab if backend/API fails) | `DO NOT CLOSE TAB!` Redirects to `previousAllowedPage` |
| **Layer 3** | Non-YouTube mixed domains & unknown websites | `FUTURE / NOT IMPLEMENTED` | Planned for Screen OCR / DOM heuristics | Pass-through (allow tab for now) | Planned content-warning overlay or redirect |
| **Layer 4** | Web camera biometric attention & fatigue tracking | `STANDBY / NOT WIRED` | MediaPipe FaceMesh in [`app/services/face_service.py`](../app/services/face_service.py#L18) | Mock score generator in extension | Audio alert / UI fatigue reminder |

---

## 7. Complete Architecture Tree

```text
Workspace-new/
├── .vscode/                                          [STANDBY — Workspace IDE Configuration]
│   └── settings.json                                 [Editor formatting & linting rules]
├── ai-backend/                                       [ACTIVE — Python FastAPI Intelligence Service]
│   ├── .env                                          [Configuration & YouTube API Key credentials]
│   ├── .env.example                                  [Template environment variables]
│   ├── calibrate.py                                  [STANDBY — Camera calibration script]
│   ├── calibration.json                              [STANDBY — Stored facial landmark parameters]
│   ├── requirements.txt                              [Python dependencies: FastAPI, TensorFlow, etc.]
│   ├── test_backend.py                               [STANDBY — Integration test suite for backend API]
│   ├── test_l2_youtube.py                            [ACTIVE — Unit & integration test suite for Layer 2]
│   └── app/                                          [ACTIVE — Modular Clean Architecture Backend]
│       ├── main.py                                   [ACTIVE — Canonical FastAPI application entry point]
│       ├── api/                                      [ACTIVE — Route Controllers]
│       │   ├── routes/
│       │   │   ├── health.py                         [ACTIVE — Health probe endpoints /health]
│       │   │   ├── analyze_youtube.py                [ACTIVE — Layer 2 YouTube classification /analyze/youtube]
│       │   │   ├── analyze_tab.py                    [STANDBY — Heuristic tab content analysis]
│       │   │   ├── analyze_screen.py                 [STANDBY — Screen OCR analysis endpoint]
│       │   │   ├── analyze_focus.py                  [STANDBY — Composite focus scoring endpoint]
│       │   │   ├── analyze_posture.py                [STANDBY — Posture analysis endpoint]
│       │   │   ├── intelligent_assistant.py          [STANDBY — LLM coaching and assistance endpoint]
│       │   │   ├── session.py                        [STANDBY — Session data persistence endpoint]
│       │   │   └── metrics.py                        [STANDBY — Prometheus telemetry endpoint]
│       ├── core/                                     [ACTIVE — Infrastructure & Cross-Cutting Concerns]
│       │   ├── config.py                             [ACTIVE — Pydantic Settings & environment variables]
│       │   ├── database.py                           [ACTIVE — MongoDB Motor client & collection setup]
│       │   ├── auth.py                               [STANDBY — Clerk JWT authentication validation]
│       │   ├── rate_limiting.py                      [ACTIVE — Token bucket rate limiting middleware]
│       │   ├── logging.py                            [ACTIVE — Structured JSON request logging middleware]
│       │   └── errors.py                             [ACTIVE — Global exception handlers]
│       ├── models/                                   [ACTIVE — Pydantic Data Contracts]
│       │   ├── requests.py                           [ACTIVE — YoutubeClassifyRequest (11-char validation)]
│       │   └── responses.py                          [ACTIVE — YoutubeClassifyResponse schema]
│       └── services/                                 [ACTIVE — Core Business & ML Logic]
│           ├── youtube_service.py                    [ACTIVE — YVF loader, CWD isolation, cache, normalizer]
│           ├── tab_service.py                        [STANDBY — Tab content text classification logic]
│           ├── screen_service.py                     [STANDBY — Tesseract OCR & screen content analysis]
│           ├── face_analysis_service.py              [STANDBY — MediaPipe facial landmark signal extraction]
│           ├── focus_service.py                      [STANDBY — Weighted aggregate focus index calculation]
│           ├── posture_service.py                    [STANDBY — Ergonomic posture evaluation logic]
│           ├── session_service.py                    [ACTIVE — PostgreSQL study session persistence via repositories]
│           └── intelligence_service.py               [STANDBY — Contextual study coaching recommendations]
├── app/                                              [STANDBY / NOT WIRED — Standalone CV Subsystem]
│   ├── main.py                                       [FastAPI biometric collection service]
│   ├── api/routes/
│   │   ├── analyze_face.py                           [MediaPipe FaceMesh REST endpoint]
│   │   └── analyze_screen.py                         [Standalone screen classification endpoint]
│   ├── core/
│   │   ├── config.py                                 [CV system settings]
│   │   └── database.py                               [CV system MongoDB database manager]
│   ├── models/
│   │   ├── requests.py                               [Face/Screen analysis request schemas]
│   │   └── responses.py                              [Face/Screen analysis response schemas]
│   ├── services/
│   │   ├── face_service.py                           [MediaPipe FaceMesh landmark geometry calculations]
│   │   └── screen_service.py                         [Screen capture processing]
│   └── utils/
│       └── image_utils.py                            [Base64 image decoding & color space transformations]
├── backend/                                          [STANDBY / NOT WIRED — Voice Assistant Prototype]
│   ├── package.json                                  [Node.js package metadata & dependencies]
│   └── src/
│       └── server.js                                 [Express server on port 4001 with /listen and /speak]
├── browser-extension/                                [ACTIVE — Chrome Browser Enforcement Client]
│   ├── manifest.json                                 [ACTIVE — Manifest V3 configuration & permission grants]
│   ├── background_simple.js                          [ACTIVE — Primary Service Worker, L1 engine, L2 manager]
│   ├── youtube_utils.js                              [ACTIVE — Regex-based 11-char YouTube video ID extractor]
│   ├── popup_simple.html                             [ACTIVE — Extension action popup interface]
│   ├── popup_simple.js                               [ACTIVE — Popup controller & real-time badge updater]
│   ├── create_icons.py                               [STANDBY — Icon generation utility]
│   ├── test_youtube_extractor.js                     [ACTIVE — Headless Node test suite for YouTube URLs]
│   └── test_layer2_integration.js                    [ACTIVE — Mock Chrome environment integration test suite]
├── docs/                                             [ACTIVE — Architecture & Specification Documentation]
│   ├── CODEBASE_ARCHITECTURE.md                     [ACTIVE — Canonical authoritative architecture document]
│   ├── FILE_STRUCTURE.txt                            [STANDBY — Raw repository directory listing snapshot]
│   └── LAYER2_YOUTUBE_CLASSIFIER.md                  [ACTIVE — In-depth Layer 2 specification & contracts]
├── frontend/                                         [STANDBY / NOT WIRED — Web Analytics Dashboard]
│   ├── index.html                                    [Landing page for WorkSpace focus suite]
│   ├── dashboard.html                                [Study session monitoring dashboard]
│   ├── dashboard.js                                  [Dashboard controller with mock data fallbacks]
│   ├── analytics.html                                [Detailed focus and distraction analytics view]
│   ├── analytics.js                                  [Analytics charts and metric rendering]
│   └── SESSION_TROUBLESHOOTING.md                    [Documentation on frontend-backend connectivity]
├── Youtube-Video-Filter/                             [ACTIVE — ML Model Repository]
│   ├── model.py                                      [ACTIVE — dataGatherer() data pipeline & ANN inference]
│   ├── video_filter.keras                            [ACTIVE — Trained artificial neural network weights]
│   ├── column_transformer.joblib                     [ACTIVE — Preprocessing column transformer pipeline]
│   ├── count_vectorizer.joblib                       [ACTIVE — Pre-fitted text count vectorizer]
│   └── requirements.txt                              [ML dependencies: tensorflow, nltk, scikit-learn]
├── ARCHITECTURE_AUDIT.md                             [STANDBY — Comprehensive historical audit findings]
├── example_requests.py                               [STANDBY — Sample Python scripts for manual HTTP probing]
└── SETUP_CHECKLIST.md                                [STANDBY — Development setup and verification checklist]
```

---

## 8. Communication Matrix

| Source Component | Target Component | Protocol | Endpoint / Channel | Status | Data Payload | Purpose |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| [`popup_simple.js:54`](../browser-extension/popup_simple.js#L54) | [`background_simple.js:545`](../browser-extension/background_simple.js#L545) | Chrome Message Bus | `chrome.runtime.sendMessage` | `ACTIVE` | `{ action: "get_status" }` | Query current active session state, duration, and block count |
| [`popup_simple.js:71`](../browser-extension/popup_simple.js#L71) | [`background_simple.js:545`](../browser-extension/background_simple.js#L545) | Chrome Message Bus | `chrome.runtime.sendMessage` | `ACTIVE` | `{ action: "start_session" }` | Start focus monitoring session |
| [`popup_simple.js:93`](../browser-extension/popup_simple.js#L93) | [`background_simple.js:545`](../browser-extension/background_simple.js#L545) | Chrome Message Bus | `chrome.runtime.sendMessage` | `ACTIVE` | `{ action: "stop_session" }` | Terminate focus monitoring session |
| [`background_simple.js:217`](../browser-extension/background_simple.js#L217) | Chrome Action API | Chrome Extension API | `chrome.action.setBadgeText` | `ACTIVE` | `{ text: String(count) }` | Render blocked count badge on extension toolbar icon |
| [`background_simple.js:245`](../browser-extension/background_simple.js#L245) | OS Notification System | Chrome Extension API | `chrome.notifications.create` | `ACTIVE` | `{ title: "Stay focused!", message: "..." }` | Notify user of Layer 1 immediate tab removal |
| [`background_simple.js:415`](../browser-extension/background_simple.js#L415) | [`analyze_youtube.py:33`](../ai-backend/app/api/routes/analyze_youtube.py#L33) | HTTP POST | `http://localhost:8000/analyze/youtube` | `ACTIVE` | `{"video_id": "11_CHAR_ID"}` | Request Layer 2 educational classification of YouTube video |
| [`background_simple.js:515`](../browser-extension/background_simple.js#L515) | OS Notification System | Chrome Extension API | `chrome.notifications.create` | `ACTIVE` | `{ title: "Don't get distracted", message: "..." }` | Notify user of Layer 2 redirect to educational material |
| [`background_simple.js:495`](../browser-extension/background_simple.js#L495) | Chrome Tabs API | Chrome Extension API | `chrome.tabs.update` | `ACTIVE` | `{ url: redirectTarget }` | Redirect distracting YouTube video to previous educational page |
| [`background_simple.js:231`](../browser-extension/background_simple.js#L231) | Chrome Tabs API | Chrome Extension API | `chrome.tabs.remove` | `ACTIVE` | `tab.id` | Permanently close confirmed Layer 1 distracting tab |
| [`youtube_service.py:75`](../ai-backend/app/services/youtube_service.py#L75) | [`model.py:22`](../Youtube-Video-Filter/model.py#L22) | Python In-Process | Function Call `dataGatherer(videoId)` | `ACTIVE` | `video_id: str` | Gather snippet & transcript and compute neural network prediction |
| [`model.py:23`](../Youtube-Video-Filter/model.py#L23) | Google YouTube API | HTTPS REST | `https://www.googleapis.com/youtube/v3/videos` | `ACTIVE` | `?part=snippet&id=...&key=...` | Fetch official YouTube video category and metadata snippet |
| [`frontend/dashboard.js:1`](../frontend/dashboard.js#L1) | [`ai-backend/app/main.py:1`](../ai-backend/app/main.py#L1) | HTTP GET/POST | `http://localhost:8000/session/...` | `NOT WIRED` | JSON session records | Dashboard telemetry sync (currently operates via mock fallback) |
| [`backend/src/server.js:18`](../backend/src/server.js#L18) | Speech Recognition Engine | HTTP POST | `http://localhost:4001/listen` | `NOT WIRED` | Multipart audio buffer | Audio blob processing stub |

---

## 9. Deep Dive — Layer 1 (Deterministic Domain Defense)

### 9.1 Mechanism and Zero-Latency Operation
Layer 1 is designed to operate with zero dependencies on external networks, databases, or machine learning servers. When a user navigates to any URL, Chrome invokes [`setupTabListeners()`](../browser-extension/background_simple.js#L621-L665), which routes the active tab to [`handleTabChange()`](../browser-extension/background_simple.js#L667-L717).

```text
Tab Navigation Event (onUpdated / onActivated)
    │
    ▼
background_simple.js: classifyDomain(tab.url)
    │
    ├── Step 1: Ignore internal protocols (chrome://, edge://, about:)
    ├── Step 2: Extract hostname via new URL(url).hostname.toLowerCase()
    │
    ├── Step 3: Match against blockedDomains (Set.has / hostnameMatches)
    │     └── Match found ──► Return BLOCKED_DOMAIN
    │
    ├── Step 4: Match against mixedContentDomains (YouTube, Telegram, etc.)
    │     └── Match found ──► Return MIXED_CONTENT_DOMAIN
    │
    ├── Step 5: Match against allowedDomains (GitHub, StackOverflow, etc.)
    │     └── Match found ──► Return ALLOWED_DOMAIN
    │
    └── Step 6: No matches
          └── Return UNKNOWN_DOMAIN
```

### 9.2 Blocked Domain Coverage
The active `this.blockedDomains` Set in [`background_simple.js:45-97`](../browser-extension/background_simple.js#L45-L97) covers over 70 high-distraction platforms partitioned into clear behavioral categories:
- **Social Media:** Instagram, Facebook, X (Twitter), Threads, Snapchat, Pinterest, Tumblr, Mastodon, Bluesky, Truth Social.
- **Short-Form Video:** TikTok, Likee, Kwai, ShareChat, Moj, Chingari, Roposo.
- **Entertainment & Memes:** Reddit, 4chan, 9GAG, Memedroid, Bored Panda, Imgur, Giphy, Tenor, iFunny.
- **Streaming Platforms:** Netflix, Prime Video, Disney+ Hotstar, Hulu, Max (HBO), Peacock, Paramount+, SonyLIV, Zee5, JioCinema, MX Player.
- **Live Streams:** Twitch, Vimeo, Dailymotion, Bilibili, Rumble, Kick.
- **Gaming Portals:** Steam, Epic Games, Roblox, Minecraft, PlayStation, Xbox, Riot Games, League of Legends, Battle.net, Poki, CrazyGames.
- **E-Commerce:** Amazon (in/com), Flipkart, Myntra, Ajio, Meesho, Nykaa.

### 9.3 Race-Condition & Duplicate Tab Protection
To handle rapid successive tab events (`onUpdated` firing for `loading`, `title`, and `complete`), [`enforceLayer1Block()`](../browser-extension/background_simple.js#L199-L239) uses an in-memory lock:
```javascript
if (this.processingTabs.has(tab.id)) {
    return; // Tab is already being handled
}
this.processingTabs.add(tab.id);
```
The lock is safely released inside a `finally` block after `chrome.tabs.remove(tab.id)` completes or fails.

---

## 10. Deep Dive — Layer 2 (YouTube Video Classification)

### 10.1 Interception & Video ID Extraction
Whenever [`classifyDomain()`](../browser-extension/background_simple.js#L146) flags a YouTube host, [`isYouTubeHost()`](../browser-extension/background_simple.js#L722) routes the tab into [`handleLayer2YouTube()`](../browser-extension/background_simple.js#L309-L408).
The function calls [`extractYouTubeVideoId()`](../browser-extension/youtube_utils.js#L33):
- If the URL is `youtube.com/`, `youtube.com/results`, or a channel page, `extractYouTubeVideoId` returns `null`.
- When `null` is returned, **Layer 2 takes no blocking action**. The user is allowed to navigate the page, and the URL is cached as `previousUserActivity`.
- When an 11-character video ID is found (e.g. `dMG_ROukJ0w`), classification proceeds.

### 10.2 Single Page Application (SPA) Safety Check
YouTube uses client-side history navigation (`pushState`) which updates video playback without a full page reload. Because network analysis takes 500ms to 2000ms, a student could click away to an educational video before the backend finishes analyzing a previous distraction.

To prevent incorrectly redirecting the student's new video, WorkSpace executes a mandatory post-analysis verification check in [`background_simple.js:356-378`](../browser-extension/background_simple.js#L356-L378):
```javascript
// Retrieve the freshest tab snapshot from Chrome
const activeTab = await chrome.tabs.get(tabId);
const currentVideoId = extractYouTubeVideoId(activeTab.url);

// If the user has navigated away to another video or page, DISCARD the result!
if (currentVideoId !== videoId) {
    console.log(`Tab ${tabId} navigated away while classifying ${videoId}, discarding stale result`);
    return;
}
```

### 10.3 Backend Service Execution & CWD Isolation
When the backend receives the video ID in [`analyze_youtube.py:34`](../ai-backend/app/api/routes/analyze_youtube.py#L34), it delegates to [`classify_video()`](../ai-backend/app/services/youtube_service.py#L84):
1. **Cache Verification:** In-process dictionary `_youtube_cache` is inspected.
2. **Lazy Model Compilation:** [`_get_classifier()`](../ai-backend/app/services/youtube_service.py#L30-L81) loads `Youtube-Video-Filter/model.py` using UTF-8 decoding to prevent Windows `cp1252` encoding exceptions caused by non-ASCII Hindi comments in the ML source code.
3. **CWD Directory Isolation:** Because `model.py` loads `video_filter.keras` and `column_transformer.joblib` using relative file paths, `youtube_service.py` temporarily switches the current working directory (`os.chdir`) to `Youtube-Video-Filter/` during execution and restores it in a `finally` block.
4. **Stdout Buffering:** Non-ASCII video titles printed by `model.py` are captured in `io.StringIO` to prevent terminal stream crashes on Windows machines.

### 10.4 The "DO NOT CLOSE TAB!" Enforcement Policy
When a video is classified as `DISTRACTION`, WorkSpace enforces focus without destroying browser context:
- **No Tab Termination (Normal Path):** `chrome.tabs.remove()` is never called in the normal Layer 2 execution path.
- **Smart Educational Redirect:** The tab URL is updated via `chrome.tabs.update(tab.id, { url: redirectTarget })` back to:
  1. `this.previousAllowedPage.get(tab.id)` (e.g., GitHub, Coursera, or an educational YouTube video).
  2. `this.previousUserActivity.get(tab.id)` (e.g., YouTube search results).
  3. `chrome://newtab/` (safe fallback if no prior history exists).
- **Redirect Failure Fallback:** If `chrome.tabs.update()` itself raises an exception (e.g., the tab is already closed by the user), [`enforceLayer2Block():L500-L504`](../browser-extension/background_simple.js#L500-L504) calls `chrome.tabs.remove(tab.id)` as an absolute last-resort cleanup only. This path is not the intended enforcement strategy.
- **Constructive Coaching Notification:** An OS notification is displayed with the exact coaching copy:
  - **Title:** `Don't get distracted`
  - **Message:** `Study from YouTube, not get distracted by it.`

### 10.5 Fail-Open Error Policy
If the backend server is unreachable, the YouTube Data API quota is exceeded, or transcript extraction throws an exception:
- The backend returns `{"success": false, "classification": "ERROR"}`.
- [`background_simple.js:396-399`](../browser-extension/background_simple.js#L396-L399) intercepts `ERROR` and logs:
  `[WorkSpace][L2] Decision: ALLOW (fail-open error policy)`.
- The user is allowed to proceed without interference. System crashes or network disconnects never lock students out of their browser.

---

## 11. Deep Dive — Future / Planned Layers

### 11.1 Layer 3 — Multimodal Screen Content Analysis
- **Goal:** Analyze open-ended, mixed-content web applications such as Reddit, Telegram, WhatsApp Web, and LLM chat interfaces.
- **Mechanism:** Background service will capture active tab viewports via `chrome.tabs.captureVisibleTab`, send base64 image frames to [`ai-backend/app/api/routes/analyze_screen.py`](../ai-backend/app/api/routes/analyze_screen.py#L1), and extract text using Tesseract OCR ([`screen_service.py`](../ai-backend/app/services/screen_service.py#L48)).
- **Current Status:** `FUTURE / NOT IMPLEMENTED`. Currently, non-YouTube mixed domains bypass Layer 2 and are permitted through.

### 11.2 Layer 4 — Biometric Fatigue & Ergonomic Posture Tracking
- **Goal:** Real-time webcam signal monitoring for student wellness and study fatigue.
- **Mechanism:** Evaluates MediaPipe FaceMesh landmarks in [`app/services/face_service.py:18`](../app/services/face_service.py#L18):
  - Eye Aspect Ratio (EAR) calculates blink frequency and microsleep episodes.
  - Iris coordinate tracking estimates gaze divergence from screen center.
  - Nose-to-chin vertical angle measures forward head tilt (slouching/neck strain).
- **Current Status:** `STANDBY / NOT WIRED`. Standalone server implementation exists; not wired to the active browser extension.

---

## 12. Blocking System Q&A

#### Q1: Does Layer 1 require the backend server to be running?
**No.** Layer 1 is 100% deterministic, offline, and runs locally inside the Chrome Extension Service Worker ([`background_simple.js:146`](../browser-extension/background_simple.js#L146)). It has zero network calls and will block distracting domains (Instagram, Netflix, etc.) even when the computer has no Internet access or the backend is powered off.

#### Q2: Does Layer 2 require the backend server to be running?
**Yes.** Layer 2 evaluates YouTube videos by sending an HTTP POST request to `http://localhost:8000/analyze/youtube`. The Python backend executes the `Youtube-Video-Filter` neural network to categorize the video.

#### Q3: What happens if the backend server fails or is switched off?
**Fail-Open.** If the backend is off or returns an HTTP error, the extension catches the exception, maps the result to `ERROR`, and intentionally **ALLOWS** the YouTube video ([`background_simple.js:396-399`](../browser-extension/background_simple.js#L396-L399)). WorkSpace enforces a strict policy that technical errors must never interrupt the user.

#### Q4: Does Layer 2 close the user's browser tab?
**No. DO NOT CLOSE TAB!** Layer 2 never terminates the tab during normal operation. It uses `chrome.tabs.update` to redirect the tab back to the student's previous educational page (`previousAllowedPage`), preserving their window session and workflow.

#### Q5: How are YouTube URLs identified and separated from non-video pages?
[`youtube_utils.js:33`](../browser-extension/youtube_utils.js#L33) parses the URL hostname and pathname. If the URL matches standard video formats (`/watch?v=...`, `/shorts/...`, `youtu.be/...`), it extracts the 11-character ID. For non-video pages (`/`, `/results`, `/feed/subscriptions`), it returns `null`, and Layer 2 takes no blocking action.

#### Q6: How does WorkSpace prevent race conditions during YouTube SPA navigation?
In [`background_simple.js:356-378`](../browser-extension/background_simple.js#L356-L378), after receiving the backend response, the service worker calls `chrome.tabs.get(tabId)` to inspect the *current* URL. If the user clicked to a different video while analysis was in flight, the old classification result is immediately discarded.

#### Q7: How are multiple tabs tracked without state collision?
State is partitioned on a per-tab basis using native JavaScript `Map` collections keyed by integer `tabId`:
- `this.layer2State = new Map<tabId, state>`
- `this.previousAllowedPage = new Map<tabId, url>`
- `this.previousUserActivity = new Map<tabId, activity>`
When a tab is closed, `chrome.tabs.onRemoved` safely deletes its entries ([`background_simple.js:658-664`](../browser-extension/background_simple.js#L658-L664)).

---

## 13. Implementation Location Tables

### 13.1 Extension Implementation Locations

| Functionality | Implementation File | Verified Code Location | Runtime Context |
| :--- | :--- | :--- | :--- |
| **YouTube Video ID Extraction** | [`youtube_utils.js`](../browser-extension/youtube_utils.js#L33-L80) | `extractYouTubeVideoId()` [`L33`](../browser-extension/youtube_utils.js#L33) | Chrome Extension Worker & Node tests |
| **Video ID Regex Validation** | [`youtube_utils.js`](../browser-extension/youtube_utils.js#L6-L10) | `isValidYouTubeId()` [`L6`](../browser-extension/youtube_utils.js#L6) | Chrome Extension Worker & Node tests |
| **Domain Category Classifier** | [`background_simple.js`](../browser-extension/background_simple.js#L146-L192) | `classifyDomain()` [`L146`](../browser-extension/background_simple.js#L146) | Chrome Extension Service Worker |
| **Layer 1 Tab Removal & Alert** | [`background_simple.js`](../browser-extension/background_simple.js#L199-L239) | `enforceLayer1Block()` [`L199`](../browser-extension/background_simple.js#L199) | Chrome Extension Service Worker |
| **Layer 2 YouTube Dispatcher** | [`background_simple.js`](../browser-extension/background_simple.js#L309-L408) | `handleLayer2YouTube()` [`L309`](../browser-extension/background_simple.js#L309) | Chrome Extension Service Worker |
| **Layer 2 HTTP Backend Caller** | [`background_simple.js`](../browser-extension/background_simple.js#L413-L443) | `classifyYouTubeWithBackend()` [`L413`](../browser-extension/background_simple.js#L413) | Chrome Extension Service Worker |
| **Layer 2 Redirect & Coaching** | [`background_simple.js`](../browser-extension/background_simple.js#L451-L509) | `enforceLayer2Block()` [`L451`](../browser-extension/background_simple.js#L451) | Chrome Extension Service Worker |
| **Layer 2 Notification Banner** | [`background_simple.js`](../browser-extension/background_simple.js#L515-L541) | `showLayer2DistractionNotification()` [`L515`](../browser-extension/background_simple.js#L515) | Chrome Extension Service Worker |
| **Tab Event Interception** | [`background_simple.js`](../browser-extension/background_simple.js#L621-L665) | `setupTabListeners()` [`L621`](../browser-extension/background_simple.js#L621) | Chrome Extension Service Worker |
| **Top-Level Tab Handler** | [`background_simple.js`](../browser-extension/background_simple.js#L667-L717) | `handleTabChange()` [`L667`](../browser-extension/background_simple.js#L667) | Chrome Extension Service Worker |

### 13.2 Backend Implementation Locations

| Functionality | Implementation File | Verified Code Location | Runtime Context |
| :--- | :--- | :--- | :--- |
| **FastAPI App & Middleware** | [`ai-backend/app/main.py`](../ai-backend/app/main.py#L94-L136) | `app = FastAPI()`, `setup_middleware()` [`L94`](../ai-backend/app/main.py#L94) | Python Backend Server |
| **Layer 2 Route Endpoint** | [`ai-backend/app/api/routes/analyze_youtube.py`](../ai-backend/app/api/routes/analyze_youtube.py#L33-L97) | `analyze_youtube()` [`L33`](../ai-backend/app/api/routes/analyze_youtube.py#L33) | Python Backend Server |
| **YouTube Service Orchestrator** | [`ai-backend/app/services/youtube_service.py`](../ai-backend/app/services/youtube_service.py#L84-L179) | `classify_video()` [`L84`](../ai-backend/app/services/youtube_service.py#L84) | Python Backend Server |
| **Lazy YVF Model Loader** | [`ai-backend/app/services/youtube_service.py`](../ai-backend/app/services/youtube_service.py#L30-L81) | `_get_classifier()` [`L30`](../ai-backend/app/services/youtube_service.py#L30) | Python Backend Server |
| **Request Contract Model** | [`ai-backend/app/models/requests.py`](../ai-backend/app/models/requests.py#L132-L144) | `class YoutubeClassifyRequest` [`L132`](../ai-backend/app/models/requests.py#L132) | Python Backend Server |
| **Response Contract Model** | [`ai-backend/app/models/responses.py`](../ai-backend/app/models/responses.py#L195-L204) | `class YoutubeClassifyResponse` [`L195`](../ai-backend/app/models/responses.py#L195) | Python Backend Server |
| **YVF Feature Extraction & ANN** | [`Youtube-Video-Filter/model.py`](../Youtube-Video-Filter/model.py#L22-L360) | `dataGatherer()` [`L22`](../Youtube-Video-Filter/model.py#L22) | Python In-Process ML Layer |

---

## 14. Execution Flows

### 14.1 Layer 1 Execution Chain (Immediate Domain Removal)

| Step | Trigger / File | Function / Line | Input | Operation | Output | Next Component |
| :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | Chrome Tab Event | [`setupTabListeners()`](../browser-extension/background_simple.js#L623) | `tabId, changeInfo, tab` | Filter for URL change or complete load | Active `tab` object | [`handleTabChange()`](../browser-extension/background_simple.js#L667) |
| **2** | [`background_simple.js`](../browser-extension/background_simple.js#L681) | [`classifyDomain()`](../browser-extension/background_simple.js#L146) | `tab.url` | Safe hostname match against domain sets | `{ category: 'BLOCKED_DOMAIN', hostname }` | Layer 1 Decision Switch |
| **3** | [`background_simple.js`](../browser-extension/background_simple.js#L686) | [`enforceLayer1Block()`](../browser-extension/background_simple.js#L199) | `tab, hostname` | Check `processingTabs` lock, increment block counter | Block count incremented | Badge & Notification |
| **4** | [`background_simple.js`](../browser-extension/background_simple.js#L217) | [`updateActionBadge()`](../browser-extension/background_simple.js#L278) | `this.blockedCount` | Update Chrome toolbar badge text & red background | Badge updated in UI | Notification Dispatch |
| **5** | [`background_simple.js`](../browser-extension/background_simple.js#L226) | [`showFocusNotification()`](../browser-extension/background_simple.js#L245) | `hostname` | Call `chrome.notifications.create` with focus copy | OS notification queued | Tab Removal |
| **6** | [`background_simple.js`](../browser-extension/background_simple.js#L231) | `chrome.tabs.remove()` | `tab.id` | Chrome closes the offending tab process | Tab vanished from window | `finally` Cleanup |
| **7** | [`background_simple.js`](../browser-extension/background_simple.js#L237) | `this.processingTabs.delete()` | `tab.id` | Release tab lock from active processing Set | Memory cleared | Process Finished |

### 14.2 Layer 2 Execution Chain (YouTube Classification & Redirect)

| Step | Trigger / File | Function / Line | Input | Operation | Output | Next Component |
| :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | [`background_simple.js`](../browser-extension/background_simple.js#L701) | [`isYouTubeHost()`](../browser-extension/background_simple.js#L722) | `classification.hostname` | Check for `youtube.com`, `youtu.be`, etc. | `true` | [`handleLayer2YouTube()`](../browser-extension/background_simple.js#L309) |
| **2** | [`youtube_utils.js`](../browser-extension/youtube_utils.js#L33) | [`extractYouTubeVideoId()`](../browser-extension/youtube_utils.js#L33) | `tab.url` | Parse URL pathname and search parameters | 11-char `videoId` | ID Check |
| **3** | [`background_simple.js`](../browser-extension/background_simple.js#L345) | `youtubeClassificationCache.get()` | `videoId` | Check in-memory Map for prior classification | Cached result or `undefined` | Cache Branch |
| **4** | [`background_simple.js`](../browser-extension/background_simple.js#L413) | [`classifyYouTubeWithBackend()`](../browser-extension/background_simple.js#L413) | `videoId` | HTTP POST to `http://localhost:8000/analyze/youtube` | Raw response payload | Backend API Route |
| **5** | [`analyze_youtube.py`](../ai-backend/app/api/routes/analyze_youtube.py#L34) | [`analyze_youtube()`](../ai-backend/app/api/routes/analyze_youtube.py#L34) | `YoutubeClassifyRequest` | Validate 11-char regex, delegate to service | Pydantic Request | [`classify_video()`](../ai-backend/app/services/youtube_service.py#L84) |
| **6** | [`youtube_service.py`](../ai-backend/app/services/youtube_service.py#L30) | [`_get_classifier()`](../ai-backend/app/services/youtube_service.py#L30) | *None* | Compile `model.py` with UTF-8 encoding | `dataGatherer` function | ML Invocation |
| **7** | [`model.py`](../Youtube-Video-Filter/model.py#L22) | [`dataGatherer()`](../Youtube-Video-Filter/model.py#L22) | `videoId` | Fetch snippet & transcript, run Keras ANN | English status string | Service Normalization |
| **8** | [`youtube_service.py`](../ai-backend/app/services/youtube_service.py#L155) | [`classify_video()`](../ai-backend/app/services/youtube_service.py#L84) | Raw YVF string | Case-insensitive substring match | Normalized category | HTTP Response |
| **9** | [`background_simple.js`](../browser-extension/background_simple.js#L360) | `chrome.tabs.get(tabId)` | `tabId` | Verify active tab has not navigated (SPA check) | Verified active tab | Decision Switch |
| **10** | [`background_simple.js`](../browser-extension/background_simple.js#L393) | [`enforceLayer2Block()`](../browser-extension/background_simple.js#L451) | `activeTab` (if DISTRACTION) | Resolve `redirectTarget` from `previousAllowedPage` | Redirect URL | Tab Redirection |
| **11** | [`background_simple.js`](../browser-extension/background_simple.js#L490) | [`showLayer2DistractionNotification()`](../browser-extension/background_simple.js#L515) | *None* | Display "Don't get distracted" notification | User coached | Redirection Update |
| **12** | [`background_simple.js`](../browser-extension/background_simple.js#L495) | `chrome.tabs.update()` | `tab.id, { url: redirectTarget }` | Update tab URL (DO NOT CLOSE TAB!) | Tab restored to study | Completed |

---

## 15. Decision Mapping

```text
External YVF Model String Output
    │
    ▼
ai-backend/app/services/youtube_service.py:155-159
    │
    ├── "is an educational content" (without "does not seem") ──► EDUCATION_WORK
    ├── "does not seem to be an educational content"          ──► DISTRACTION
    └── None / Exception / API failure                        ──► ERROR
    │
    ▼
FastAPI Response: {"classification": "..."}
    │
    ▼
browser-extension/background_simple.js:380-399
    │
    ├── EDUCATION_WORK:
    │     ├── Action: ALLOW tab
    │     ├── Tab State: Set tab.url into this.previousAllowedPage
    │     └── Notification: None
    │
    ├── DISTRACTION:
    │     ├── Action: DO NOT CLOSE TAB! Redirect via chrome.tabs.update
    │     ├── Tab State: Navigate to previousAllowedPage || previousUserActivity || chrome://newtab/
    │     └── Notification: Show OS notification ("Don't get distracted / Study from YouTube...")
    │
    └── ERROR:
          ├── Action: FAIL-OPEN (allow tab)
          ├── Tab State: Leave tab unchanged
          └── Notification: None (zero disruption to student)
```

---

## 16. URL Format Support

Verified against [`extractYouTubeVideoId()`](../browser-extension/youtube_utils.js#L33-L80) and unit test suite [`test_youtube_extractor.js`](../browser-extension/test_youtube_extractor.js#L1):

| URL Type | Example URL | Extracted Video ID | Extension Action |
| :--- | :--- | :---: | :--- |
| **Standard Watch URL** | `https://www.youtube.com/watch?v=dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Watch URL with Timestamps** | `https://www.youtube.com/watch?v=dMG_ROukJ0w&t=120s` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Watch URL with Playlist** | `https://www.youtube.com/watch?v=dMG_ROukJ0w&list=PL123` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Short Link (youtu.be)** | `https://youtu.be/dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Short Link with Parameters** | `https://youtu.be/dMG_ROukJ0w?t=30` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **YouTube Shorts** | `https://www.youtube.com/shorts/dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Embedded Player** | `https://www.youtube.com/embed/dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Legacy /v/ Path** | `https://www.youtube.com/v/dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Live Stream URL** | `https://www.youtube.com/live/dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Privacy-Enhanced (nocookie)** | `https://www.youtube-nocookie.com/embed/dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **Mobile Web Watch** | `https://m.youtube.com/watch?v=dMG_ROukJ0w` | `dMG_ROukJ0w` | Analyze with Layer 2 |
| **YouTube Homepage** | `https://www.youtube.com/` | `null` | **DO NOTHING** (allowed for search) |
| **Search Results Page** | `https://www.youtube.com/results?search_query=python` | `null` | **DO NOTHING** (allowed for search) |
| **Subscriptions Feed** | `https://www.youtube.com/feed/subscriptions` | `null` | **DO NOTHING** (allowed) |
| **Creator Channel Page** | `https://www.youtube.com/@freecodecamp` | `null` | **DO NOTHING** (allowed) |
| **Non-YouTube Web Page** | `https://github.com/trending` | `null` | Evaluated by Layer 1 / Pass to Layer 3 |

---

## 17. Known Architecture Boundaries & Limitations

1. **YouTube Data API v3 Quota Limits:**
   [`model.py:23`](../Youtube-Video-Filter/model.py#L23) relies on the official Google YouTube Data API v3. Free quota limits allocate 10,000 units/day (where each video snippet query costs 1 unit). If the key quota is exhausted, the backend returns `ERROR` and the extension safely applies the `FAIL-OPEN` policy.
2. **Transcript Availability Dependency:**
   `YouTubeTranscriptApi.get_transcripts` fails when video creators disable automated or manual captions. In such cases, `model.py` falls back solely to the title and category ID; if metadata is insufficient, it safely falls open.
3. **Layer 3 & Layer 4 Independence:**
   The biometric analysis module ([`app/services/face_service.py`](../app/services/face_service.py#L18)) and voice assistant prototype ([`backend/src/server.js`](../backend/src/server.js#L1)) operate as isolated services. They do not currently participate in the active browser tab blocking decision loop.
4. **V8 Service Worker In-Memory Cache Volatility:**
   In Manifest V3, Chrome suspends inactive service workers after 30 seconds of idle time. In-memory Maps (`youtubeClassificationCache`, `previousAllowedPage`) are maintained while the browser session is active, but long idle periods re-instantiate the worker. Local storage persistence ([`saveSessionData()`](../browser-extension/background_simple.js#L1033)) provides durable cross-suspension session tracking.
5. **No Source Code Refactoring Mandate:**
   This architecture document records the exact physical state of the codebase. Architectural redundancies or legacy artifacts (such as older unreferenced files or standalone endpoints) are documented truthfully according to their verified runtime status.

---

## 18. Phase F — Remaining Database Schemas (Implemented, Verified)

**Status:** Implemented and verified on PostgreSQL (additive). **Alembic head:** `a1b2c3d4e5f6` (revises `5cdbd00134bf`). **Sole persistence layer:** PostgreSQL (`SQLAlchemy[asyncio]` + `asyncpg`, Alembic). Existing Phase A–D tables/behavior (`sessions`, `session_events`, `url_cache`, guest/session ownership contracts, legacy session `session_1793801022820`) preserved; **no FK added from `sessions.user_id` to `users`**.

### 18.1 Tables, relationships, and constraints

| Table | Purpose | Key fields | Constraints / relationships |
|---|---|---|---|
| `users` | Internal app identity linked to Clerk | `id UUID PK`, `clerk_user_id VARCHAR(255) NOT NULL`, `created_at/updated_at TIMESTAMPTZ`, `is_active BOOLEAN DEFAULT true` | `UNIQUE(clerk_user_id)`; indexed. Clerk `sub` is identity source; internal PK is UUID (not Clerk ID). |
| `user_profiles` | Personal profile (1:1) | `id`, `user_id FK users`, `full_name`, `age INT NULL`, `age_recorded_at`, `photo_url` (URL/ref, no Base64), timestamps | `UNIQUE(user_id)`, `FK ON DELETE CASCADE`, `CHECK age IS NULL OR age >= 0`. |
| `academic_profiles` | Academic profile (1:1) | `id`, `user_id FK users`, `college/course/academic_year/exam_target/custom_exam_target/current_study_hours_band` (nullable), timestamps | `UNIQUE(user_id)`, `FK ON DELETE CASCADE`. |
| `study_goals` | One current mutable goal per user (no history) | `id`, `user_id FK users`, `target_daily_minutes INT NOT NULL`, `preferred_study_time`, `primary_motivation`, `custom_motivation`, timestamps | `UNIQUE(user_id)`, `FK ON DELETE CASCADE`, `CHECK target_daily_minutes > 0`. Upsert/update semantics in service layer. |
| `study_plan_templates` | Reusable template grid (max 5/user) | `id`, `user_id FK users`, `name`, timestamps | `FK ON DELETE CASCADE`; indexed `user_id`. Max 5 enforced transactionally with user-row lock (`FOR UPDATE`) + count. No daily task data. |
| `timetable_columns` | Template columns/structure | `id`, `template_id FK templates`, `column_key`, `label`, `position INT`, `config JSONB NULL` | `FK ON DELETE CASCADE`; indexed `template_id`. Supports add/delete/reorder/rename/config. |
| `daily_study_plans` | Date-specific plan (independent copy) | `id`, `user_id FK users`, `template_id FK templates NULL`, `plan_date DATE`, `columns_snapshot JSONB`, timestamps | `UNIQUE(user_id, plan_date)`, `FK user ON DELETE CASCADE`, `FK template ON DELETE SET NULL`; indexed `user_id`,`plan_date`,`template_id`. Template edits/deletes never mutate existing daily plans. |
| `daily_study_plan_entries` | Daily plan rows/task-cell data | `id`, `daily_plan_id FK daily_study_plans`, `entry_type`, `start_time/end_time` (text), `cells JSONB NOT NULL`, `position INT` | `FK ON DELETE CASCADE`; indexed `daily_plan_id`. Entries independent per plan. |
| `devices` | Registered installations | `id`, `user_id FK users`, `device_identifier` (secure random, global unique), `device_name/type`, `status`, `last_seen_at/revoked_at`, timestamps | `UNIQUE(device_identifier)` global, `FK ON DELETE CASCADE`; indexed. No fingerprints/predictable IDs; no silent cross-account transfer. |
| `pairing_codes` | Secure pairing (no HTTP endpoints in Phase F) | `id`, `user_id FK users`, `device_id FK devices NULL`, `code_hash`, `expires_at`, `consumed_at NULL`, `created_at` | `FK user ON DELETE CASCADE`, `FK device ON DELETE SET NULL`; indexed. Raw codes never stored/logged; hashed (SHA-256 of high-entropy code). |

**Migration:** `ai-backend/migrations/versions/a1b2c3d4e5f6_phase_f_remaining_database_schemas.py` (additive upgrade/downgrade verified).

### 18.2 Repositories and services (implemented)

- `app/repositories/user_repository.py`: `UserRepository`, `UserProfileRepository`, `AcademicProfileRepository`, `StudyGoalRepository` (get/create/get-or-create/for-update, 1:1 and goal upsert helpers).
- `app/repositories/study_plan_repository.py`: `StudyPlanTemplateRepository`, `DailyStudyPlanRepository` (template/column CRUD helpers, daily plan create/get/replace-entries, `delete_plans_older_than`, `retention_cutoff`).
- `app/repositories/device_repository.py`: `DeviceRepository`, `PairingCodeRepository` (global identifier lookup, active-code `SELECT ... FOR UPDATE` for atomic redemption).
- `app/services/user_service.py`: resolve/create internal user from verified Clerk `sub`.
- `app/services/study_plan_service.py`: template CRUD with transactional 5-limit (user lock + count), daily plan create-from-template (copies `columns_snapshot`, independent entries), ownership checks, update/get, `RetentionService.cleanup_daily_plans_rolling_7_days` (explicit maintenance, idempotent).
- `app/services/device_service.py`: secure `device_identifier` generation/registration, global-uniqueness conflict handling (no silent transfer), revocation persistence.
- `app/services/pairing_service.py`: cryptographically secure code generation, hash-only persistence, atomic single-use redemption with row lock/expiry/ownership checks; no HTTP endpoints.

### 18.3 Timetable API (approved minimal contract, implemented)

Authenticated (verified Clerk `sub`) and ownership-enforced; client `user_id` never trusted. Routes: `app/api/routes/study_plan.py`, schemas: `app/schemas/study_plan.py`, registered in `app/main.py`.

| Method | Endpoint | Contract |
|---|---|---|
| POST | `/study-plans/templates` | Create template `{name, columns[]}` (max 5/user, 409 on limit). |
| GET | `/study-plans/templates` | List owner templates. |
| GET | `/study-plans/templates/{template_id}` | Retrieve owner template + columns. |
| PATCH | `/study-plans/templates/{template_id}` | Update name/columns (replaces structure); does not mutate existing daily plans. |
| DELETE | `/study-plans/templates/{template_id}` | Delete template; existing daily plans remain (`template_id` set NULL). |
| POST | `/study-plans/daily` | Create daily plan `{plan_date (YYYY-MM-DD), template_id?, entries[]}`; copies template `columns_snapshot` if provided; 409 if plan exists for user/date. |
| GET | `/study-plans/daily?date=YYYY-MM-DD` | Retrieve owner plan for date. |
| PATCH | `/study-plans/daily/{plan_id}` | Update daily plan entries (independent). |

Errors: 400 validation/invalid IDs, 401 missing/invalid auth, 404 not found/not owned, 409 uniqueness/limit conflicts.

### 18.4 Rolling 7-day retention (UTC)

- **Policy:** keep `plan_date >= today_utc - 6 days`; delete `daily_study_plans` where `plan_date < today_utc - 6 days` (entries cascade). Templates and Phase A–D tables untouched. Idempotent, transactional.
- **Implementation:** `RetentionService.cleanup_daily_plans_rolling_7_days(session, today_utc=None)` in `app/services/study_plan_service.py` (explicit maintenance operation; **no scheduler/background worker; not run on startup**).
- **Invocation:** call explicitly from a controlled maintenance/admin task or future approved scheduler hook, passing `AsyncSession` (and optional `today_utc` for deterministic ops/testing).

### 18.5 Security and ownership

- Authenticated ownership via verified Clerk identity; internal user resolved/created by `clerk_user_id` for timetable flows.
- `device_identifier`: cryptographically random (`secrets`), globally unique; registration rejects cross-account conflicts (no silent transfer). No device-management HTTP endpoints in Phase F.
- Pairing codes: raw code never persisted/logged; hash-only storage; expiry enforced; atomic single-use redemption (`FOR UPDATE` + consumed timestamp) prevents replay/concurrency double-redeem; cross-user redemption rejected. No pairing HTTP endpoints, no speculative rate-limiting infra.

### 18.6 Verification (executed)

- Phase F PostgreSQL integration tests: `ai-backend/tests/test_phase_f_schemas.py` (**10 passed**, real DB, test-created records cleaned up; includes concurrency/boundary/retention/isolation checks). Migration downgrade/upgrade `a1b2c3d4e5f6 <-> 5cdbd00134bf` verified.
- Full `ai-backend` suite: `python -m pytest -q` → **98 passed, 15 warnings** (includes existing Phase A–D/regression suites and root tests; warnings are pre-existing Pydantic deprecations/test-return warnings).

### 18.7 Deferred (not implemented)

No speculative HTTP APIs for onboarding/user profiles/academic profiles/study goals/devices/pairing; no pairing rate-limiting infrastructure; no scheduler/worker for retention; no changes to Layer 1/Layer 2/session/event/URL-cache behavior. Study-goal “current mutable” semantics implemented as approved (single row per user).
