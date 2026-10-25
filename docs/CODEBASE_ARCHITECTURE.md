# WorkSpace Repository - Complete Codebase Architecture

**Note:** All file names and code locations in this document are clickable markdown links (e.g., [`background_simple.js:306`](../browser-extension/background_simple.js#L306)) that open the corresponding source file and line directly in VS Code.

---

## 1. Architecture Overview

WorkSpace is an AI-powered focus and productivity enforcement environment designed to eliminate digital distractions during study sessions. The system employs a multi-tier layered defense architecture combining instant local browser policy enforcement with machine-learning content analysis.

### Actual Tiered Architecture Structure

```text
User Navigation in Chrome
    │
    ▼
[Chrome Browser Extension] (Manifest V3)
    ├── popup_simple.html / popup_simple.js (Session toggling & status pill)
    ├── background_simple.js (Active Service Worker & orchestrator)
    └── youtube_utils.js (YouTube URL parsing & 11-char video ID extractor)
    │
    ├──► LAYER 1: Deterministic Domain Defense (Local, 0ms, 100% offline)
    │     ├── BLOCKED_DOMAIN    ──► Immediate tab removal (chrome.tabs.remove) + OS focus notification
    │     ├── ALLOWED_DOMAIN    ──► Tab allowed, recorded as previousAllowedPage
    │     ├── MIXED_CONTENT     ──► YouTube routes to Layer 2; non-YouTube routes to Layer 3
    │     └── UNKNOWN_DOMAIN    ──► Tab allowed for now, recorded as previousAllowedPage, routes to Layer 3
    │
    ├──► LAYER 2: YouTube Video Classifier (Active Content-Level Analysis)
    │     ├── Trigger: YouTube URL detected in background_simple.js:665
    │     ├── Extractor: youtube_utils.js:33 extracts 11-character video ID
    │     ├── Non-Video Pages: (Home, Search, Subscriptions, Channels) ──► DO NOTHING (allowed)
    │     ├── Cache Check: In-memory Map in Service Worker (youtubeClassificationCache)
    │     ├── API Call: HTTP POST http://localhost:8000/analyze/youtube {"video_id": "..."}
    │     │       ▼
    │     │   [Python FastAPI Backend] (ai-backend/working_main.py:684)
    │     │       ▼ (lazy loader with UTF-8 support)
    │     │   [External ML Subsystem] (Youtube-Video-Filter/model.py:22 dataGatherer)
    │     │       ├── YouTube Data API v3 snippet & transcript extraction
    │     │       └── Pre-trained Artificial Neural Network (video_filter.keras)
    │     │       ▼
    │     │   Classification string: "Educational content" vs non-educational
    │     │       ▼
    │     │   Normalized WorkSpace Result: EDUCATION_WORK | DISTRACTION | ERROR
    │     │       ▼
    │     ├── SPA Safety Check: Verifies active tab URL has not changed during analysis
    │     └── Enforcement:
    │           ├── EDUCATION_WORK ──► ALLOW tab, record in previousAllowedPage
    │           ├── DISTRACTION    ──► DO NOT CLOSE TAB! Redirect to previousAllowedPage (or chrome://newtab/)
    │           │                      + OS notification ("Don't get distracted / Study from YouTube...")
    │           └── ERROR (Offline)──► FAIL-OPEN: ALLOW tab, zero disruption to user
    │
    └──► LAYER 3: Screen / Multimodal Content Analysis (FUTURE / NOT IMPLEMENTED)
          └── Intended for non-YouTube mixed/unknown content (bypassed/allowed for now)
```

### Major Repository Subsystems

1. **Active Browser Extension** (`browser-extension/`, Manifest V3):
   - Service worker: [`background_simple.js`](../browser-extension/background_simple.js#L1) (ACTIVE, declared in [`manifest.json:27`](../browser-extension/manifest.json#L27)).
   - URL & Video ID Extractor: [`youtube_utils.js`](../browser-extension/youtube_utils.js#L1) (loaded via `importScripts`).
   - User popup interface: [`popup_simple.html`](../browser-extension/popup_simple.html) & [`popup_simple.js`](../browser-extension/popup_simple.js#L1).
2. **Active Python FastAPI Backend** (`ai-backend/`):
   - Entry point: [`working_main.py`](../ai-backend/working_main.py#L72) running on port 8000.
   - Hosts the active Layer 2 YouTube endpoint [`POST /analyze/youtube`](../ai-backend/working_main.py#L684).
   - Manages execution directory and lazy-import of the neural network model.
3. **External ML Dependency** (`Youtube-Video-Filter/`):
   - Core classifier: [`model.py:dataGatherer`](../Youtube-Video-Filter/model.py#L22).
   - Artifacts: `video_filter.keras`, `column_transformer.joblib`, `count_vectorizer.joblib`.
   - Requires `YOUTUBE_KEY` set in `ai-backend/.env`.
4. **Alternative / Historical Python Backend** (`ai-backend/app/`):
   - Entry point: [`app/main.py`](../ai-backend/app/main.py#L81) with full route architecture, Motor MongoDB client, Clerk authentication, and Prometheus metrics. Contains earlier prototypes of [`TabService`](../ai-backend/app/services/tab_service.py#L73) and [`SessionService`](../ai-backend/app/services/session_service.py#L17).
5. **Computer Vision & Biometric Modules** (`app/`, `ai-backend/`):
   - MediaPipe face landmark analysis: [`face_service.py`](../app/services/face_service.py#L18) and [`analyze_face.py`](../app/api/routes/analyze_face.py#L22).
   - Screen analysis: [`screen_service.py`](../ai-backend/app/services/screen_service.py#L48). Standalone/mocked, not wired to tab blocking.
6. **Voice Backend** (`backend/`):
   - Node.js Express server on port 4001 ([`server.js`](../backend/src/server.js#L1)) with stub endpoints (`/listen`, `/speak`). Unused prototype.
7. **Frontend Web Dashboards** (`frontend/`, `frontend2/`):
   - Static analytics and study session UIs ([`dashboard.html`](../frontend/dashboard.html), [`dashboard.js`](../frontend/dashboard.js#L1)). Standalone demo/fallback driven.

---

## 2. Startup Flow

### 1. Python Backend Startup (`python working_main.py`)
- Executed from `ai-backend/` via:
  ```bash
  python working_main.py
  ```
- Loads environment variables from `.env` via [`SimpleConfig`](../ai-backend/working_main.py#L39).
- Instantiates [`FastAPI app`](../ai-backend/working_main.py#L72) with CORS middleware configured for all origins.
- Registers core endpoints:
  - System health: [`GET /health`](../ai-backend/working_main.py#L130), [`GET /health/detailed`](../ai-backend/working_main.py#L140).
  - Layer 2 YouTube Classifier: [`POST /analyze/youtube`](../ai-backend/working_main.py#L684).
  - Standalone/legacy analysis: [`POST /analyze/screen`](../ai-backend/working_main.py#L170), [`POST /analyze/focus`](../ai-backend/working_main.py#L206), [`POST /analyze/tab`](../ai-backend/working_main.py#L243), [`POST /analyze/posture`](../ai-backend/working_main.py#L500).
- Starts Uvicorn server on `0.0.0.0:8000` ([`working_main.py:793`](../ai-backend/working_main.py#L793)).
- The external classifier model ([`model.py`](../Youtube-Video-Filter/model.py#L361)) is **lazy-loaded** on the very first incoming `/analyze/youtube` request, keeping the initial backend boot time under 1 second.

### 2. Browser Extension Startup
- User loads unpacked extension directory `browser-extension/` into Chrome (`chrome://extensions/`).
- Chrome parses [`manifest.json`](../browser-extension/manifest.json) and registers [`background_simple.js`](../browser-extension/background_simple.js#L1) as the Service Worker.
- Service worker executes top-level script:
  - Calls `importScripts('youtube_utils.js')` ([`background_simple.js:2`](../browser-extension/background_simple.js#L2)) to load YouTube URL parsing functions.
  - Instantiates `new WorkSpaceMonitor()` ([`background_simple.js:1414`](../browser-extension/background_simple.js#L1414)).
  - Constructor initializes internal state: `this.layer2State = new Map()`, `this.youtubeClassificationCache = new Map()`, `this.previousAllowedPage = new Map()`, `this.processingTabs = new Set()`.
  - Invokes `init()` ([`background_simple.js:117`](../browser-extension/background_simple.js#L117)), binding message listeners and tab listeners ([`setupTabListeners()`](../browser-extension/background_simple.js#L605)).
  - Auto-starts session tracking ([`this.startSession()`](../browser-extension/background_simple.js#L121)), setting `this.sessionActive = true`.

---

## 3. Core Blocking Features (Layer 1 vs Layer 2)

WorkSpace implements two distinct, complementary blocking mechanisms:

### Layer 1: Deterministic Domain Blocking (General Distractions)
1. **Trigger:** User navigates to any URL; Chrome fires `chrome.tabs.onUpdated` or `chrome.tabs.onActivated` ([`background_simple.js:611`](../browser-extension/background_simple.js#L611)).
2. **Evaluation:** [`classifyDomain(url)`](../browser-extension/background_simple.js#L160) performs zero-latency hostname matching.
3. **If `BLOCKED_DOMAIN`** (e.g., `instagram.com`, `netflix.com`, `reddit.com`):
   - Calls [`enforceLayer1Block(tab, hostname)`](../browser-extension/background_simple.js#L196).
   - Shows OS-level focus notification ([`showFocusNotification()`](../browser-extension/background_simple.js#L242)): Title: `"WorkSpace"`, Message: `"Stay focused. You can have that after your session."`.
   - Immediately removes the tab via `chrome.tabs.remove(tab.id)` ([`background_simple.js:228`](../browser-extension/background_simple.js#L228)).
   - Does NOT use countdown timers, warning overlays, `blocked.html`, or backend queries.

### Layer 2: YouTube Video-Level Classification (Educational vs Distraction)
1. **Trigger:** `classifyDomain()` categorizes YouTube as `MIXED_CONTENT_DOMAIN` and routes to [`handleLayer2YouTube(tab)`](../browser-extension/background_simple.js#L306).
2. **Video ID Extraction:** Calls [`extractYouTubeVideoId(url)`](../browser-extension/youtube_utils.js#L33).
   - If non-video page (`youtube.com/`, `/results`, `/feed/subscriptions`, `/@channel`): **DO NOTHING**. Tab remains open, no notification, no backend call.
   - If valid 11-char video ID: Proceed to classification.
3. **Classification:** Extension sends `POST http://localhost:8000/analyze/youtube` with `{ "video_id": videoId }`.
   - FastAPI loads `Youtube-Video-Filter/model.py:dataGatherer` and evaluates video snippet and transcript using an ANN.
   - Backend normalizes result to `EDUCATION_WORK` or `DISTRACTION`.
4. **SPA Race Condition Check:** Extension checks `chrome.tabs.get(tabId)` to ensure the user has not navigated away during analysis ([`background_simple.js:354-372`](../browser-extension/background_simple.js#L354-L372)).
5. **Enforcement:**
   - **`EDUCATION_WORK`:** Tab remains open. Tab URL is saved to `this.previousAllowedPage.set(tabId, url)` ([`background_simple.js:379`](../browser-extension/background_simple.js#L379)).
   - **`DISTRACTION`:** Calls [`enforceLayer2Block(tab)`](../browser-extension/background_simple.js#L443):
     - **DOES NOT CLOSE THE TAB.**
     - Retrieves the most recent valid educational/allowed page from `this.previousAllowedPage.get(tabId)`. If none exists, falls back to `chrome://newtab/`.
     - Redirects the tab via `chrome.tabs.update(tab.id, { url: redirectTarget })` ([`background_simple.js:479`](../browser-extension/background_simple.js#L479)).
     - Displays custom WorkSpace notification ([`showLayer2DistractionNotification()`](../browser-extension/background_simple.js#L499)):
       - Title: `"Don't get distracted"`
       - Message: `"Study from YouTube, not get distracted by it."`
   - **`ERROR` / Backend Unreachable:** **Fail-Open Policy** ([`background_simple.js:388-391`](../browser-extension/background_simple.js#L388-L391)). Decision is `ALLOW`. Tab remains open, logging a warning.

---

## 4. Connection & Communication Architecture

- **Extension ↔ Backend:** Asynchronous HTTP REST requests over `http://localhost:8000` via standard browser `fetch()`. No WebSocket or persistent connection is required.
- **Layer 1:** 100% network-free. Zero requests to `localhost:8000` or external servers.
- **Layer 2:** Dispatches single `POST /analyze/youtube` request per unique video ID. Subsequent visits to the same video ID hit the extension's in-memory cache `this.youtubeClassificationCache` and backend cache `_youtube_cache`.
- **Backend ↔ External ML:** In-process Python invocation (`importlib` lazy loading) calling `dataGatherer(videoId)` directly in `working_main.py`.

---

## 5. WorkSpace Layer Model (Current vs Planned)

```text
┌────────────────────────────────────────────────────────────────────────┐
│ LAYER 1: Deterministic Domain Detection                                │
│ Status: IMPLEMENTED & ACTIVE                                           │
│ Target: Domain hostnames (Instagram, Netflix, Reddit, Khan Academy...) │
│ Engine: In-memory JavaScript Set matching                              │
│ Decision: Fast Allow / Fast Block / Route to Mixed                     │
│ Network: ZERO network dependency                                       │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ (YouTube only)
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ LAYER 2: YouTube Video Content Classifier                              │
│ Status: IMPLEMENTED & ACTIVE                                           │
│ Target: YouTube video watch pages (11-character video IDs)             │
│ Engine: Youtube-Video-Filter (YouTube Data API v3 + ANN model)         │
│ Decision: Education (Allow & Remember) vs Distraction (Redirect)       │
│ Network: Extension -> FastAPI POST /analyze/youtube                    │
│ Fallback: Fail-Open (Allow) on API/network errors                      │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ (Non-YouTube Mixed & Unknown)
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ LAYER 3: Computer Vision / Screen & Content Analysis                   │
│ Status: FUTURE / NOT IMPLEMENTED                                       │
│ Target: Generic mixed sites (web.whatsapp.com, telegram.org, uncategorized)
│ Engine: Planned screen capture OCR & visual model analysis             │
│ Current Behavior: Bypassed / Allowed through without blocking          │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 6. Complete Architecture Tree - What Connects to What

```text
WORKSPACE REPOSITORY
│
├── USER INTERACTION
│   ├── Chrome Browser Runtime
│   │   ├── Extension Popup (popup_simple.html / popup_simple.js)
│   │   │   ├── "Start Session" ──► chrome.runtime.sendMessage('start_session') [popup_simple.js#L71]
│   │   │   ├── "Stop Session"  ──► chrome.runtime.sendMessage('stop_session') [popup_simple.js#L93]
│   │   │   ├── "Get Status"    ──► chrome.runtime.sendMessage('get_status') [popup_simple.js#L54]
│   │   │   └── Tab Block Event ◄── chrome.runtime.onMessage ('tab_blocked') [popup_simple.js#L29]
│   │   │
│   │   ├── Background Service Worker (background_simple.js - ACTIVE SERVICE WORKER)
│   │   │   ├── importScripts('youtube_utils.js') [background_simple.js#L2]
│   │   │   ├── Tab Listeners:
│   │   │   │   ├── chrome.tabs.onUpdated [background_simple.js#L611]
│   │   │   │   └── chrome.tabs.onActivated [background_simple.js#L622]
│   │   │   │       └──► handleTabChange(tab) [background_simple.js#L633]
│   │   │   │
│   │   │   ├── Layer 1 Evaluation:
│   │   │   │   └── classifyDomain(tab.url) [background_simple.js#L160]
│   │   │   │         ├── BLOCKED_DOMAIN ──► enforceLayer1Block() [background_simple.js#L196]
│   │   │   │         │                        ├── chrome.notifications.create ('Stay focused...') [L249]
│   │   │   │         │                        └── chrome.tabs.remove(tab.id) [L228]
│   │   │   │         ├── ALLOWED_DOMAIN ──► previousAllowedPage.set(tab.id, tab.url) [L659]
│   │   │   │         └── MIXED_CONTENT (YouTube) ──► handleLayer2YouTube() [background_simple.js#L306]
│   │   │   │
│   │   │   ├── Layer 2 Evaluation:
│   │   │   │   ├── extractYouTubeVideoId(url) [youtube_utils.js#L33]
│   │   │   │   │     ├── null (homepage/search/channel) ──► DO NOTHING (allowed)
│   │   │   │   │     └── videoId (11 chars) ──► Proceed
│   │   │   │   ├── In-memory Cache Check: youtubeClassificationCache.has(videoId) [L339]
│   │   │   │   ├── classifyYouTubeWithBackend(videoId) [background_simple.js#L405]
│   │   │   │   │     └──► fetch('http://localhost:8000/analyze/youtube', POST)
│   │   │   │   ├── SPA Race Condition Check: chrome.tabs.get(tabId) [L354]
│   │   │   │   │     └── Discards result if tab navigated away
│   │   │   │   └── Decision Handling:
│   │   │   │         ├── EDUCATION_WORK ──► previousAllowedPage.set(tab.id, activeTab.url) [L379]
│   │   │   │         ├── DISTRACTION    ──► enforceLayer2Block(activeTab) [background_simple.js#L443]
│   │   │   │         │                        ├── redirectTarget = previousAllowedPage.get(tab.id) || 'chrome://newtab/'
│   │   │   │         │                        ├── showLayer2DistractionNotification() [L499]
│   │   │   │         │                        └── chrome.tabs.update(tab.id, { url: redirectTarget }) [L479]
│   │   │   │         └── ERROR / Down   ──► FAIL-OPEN (allow tab, log warning) [L390]
│   │   │   │
│   │   │   ├── State Storage:
│   │   │   │   ├── this.sessionActive = boolean (V8 worker memory)
│   │   │   │   ├── this.previousAllowedPage = Map<tabId, url> (V8 worker memory)
│   │   │   │   ├── this.youtubeClassificationCache = Map<videoId, result> (V8 worker memory)
│   │   │   │   └── this.layer2State = Map<tabId, state> (V8 worker memory)
│   │   │   │
│   │   │   └── Chrome APIs Used:
│   │   │         ├── chrome.tabs (onUpdated, onActivated, get, update, remove)
│   │   │         ├── chrome.notifications (create)
│   │   │         ├── chrome.action (setBadgeText, setBadgeBackgroundColor)
│   │   │         ├── chrome.runtime (sendMessage, onMessage, getURL)
│   │   │         └── chrome.storage.local (session persistence)
│   │   │
│   │   ├── Standalone / Alternative Extension Files:
│   │   │   ├── background.js (ALTERNATIVE - older AI tab monitor, not in manifest.json)
│   │   │   ├── background_fixed.js (ALTERNATIVE - intermediate refactor, not in manifest.json)
│   │   │   ├── content.js (STANDBY / NOT WIRED - DOM injection script, not in manifest.json)
│   │   │   └── blocked.html (PREVIOUS / NOT USED IN L1 OR L2 - replaced by direct removal & previous page redirect)
│   │   │
│   │   └── Headless Test Suites (Runnable without Chrome GUI):
│   │       ├── test_youtube_extractor.js (Unit tests for 20 URL variants)
│   │       └── test_layer2_integration.js (Full mock Chrome integration: SPA safety, redirect, notifications)
│   │
│   └── Frontend Dashboards (frontend/ & frontend2/)
│       ├── dashboard.html / dashboard.js (PARTIALLY CONNECTED - attempts HTTP to 8000; falls back to demo data)
│       └── analytics.html / analytics.js (STANDALONE - renders simulated metrics)
│
├── PYTHON FASTAPI BACKEND (ai-backend/)
│   ├── working_main.py (ACTIVE ENTRY POINT - port 8000)
│   │   ├── SimpleConfig [working_main.py#L39]
│   │   ├── FastAPI App [working_main.py#L72]
│   │   ├── POST /analyze/youtube [working_main.py#L684] (ACTIVE LAYER 2 ENDPOINT)
│   │   │     ├── 11-char regex validation (^[a-zA-Z0-9_-]{11}$) [L724]
│   │   │     ├── In-process cache check: _youtube_cache [L733]
│   │   │     └── _run_yvf_classification(video_id) [working_main.py#L607]
│   │   │           ├── _get_yvf_classifier() lazy loader [L563]
│   │   │           ├── Dynamic CWD switch to Youtube-Video-Filter/
│   │   │           ├── Calls dataGatherer(video_id)
│   │   │           └── Output mapping:
│   │   │                 "is an Educational content" ──► EDUCATION_WORK
│   │   │                 "does not seem to be"       ──► DISTRACTION
│   │   │                 Exception / None            ──► ERROR (fail-open)
│   │   ├── Standalone Endpoints:
│   │   │     ├── GET /health, GET /health/detailed [L130, L140]
│   │   │     ├── POST /analyze/screen [L170] (mocked)
│   │   │     ├── POST /analyze/focus [L206] (mocked)
│   │   │     ├── POST /analyze/tab [L243] (keyword heuristic)
│   │   │     └── POST /analyze/posture [L500] (mocked)
│   │   └── test_l2_youtube.py (ACTIVE UNIT & INTEGRATION TEST SUITE for Layer 2)
│   │
│   └── app/main.py (ALTERNATIVE ENTRY POINT - full architecture)
│       ├── Core: config.py, database.py (Motor/MongoDB), auth.py (Clerk), metrics.py
│       └── Routes: analyze_tab.py, analyze_screen.py, analyze_focus.py, session.py, intelligent_assistant.py
│
├── EXTERNAL ML CLASSIFIER (Youtube-Video-Filter/)
│   ├── model.py [Youtube-Video-Filter/model.py#L1]
│   │   ├── dataGatherer(videoId) [model.py#L22]
│   │   │     ├── YouTube Data API v3 snippet query (requires YOUTUBE_KEY in .env)
│   │   │     ├── YouTubeTranscriptApi.get_transcripts()
│   │   │     ├── NLP preprocessing (NLTK PorterStemmer, stop words, cleaning)
│   │   │     ├── TF-IDF vectorization (count_vectorizer.joblib, column_transformer.joblib)
│   │   │     └── ANN Inference: load_video_filter_model() (video_filter.keras) [model.py#L361]
│   │   └── Output: "The video ... is an Educational content" vs "Video ... does not seem to be..."
│   └── Dependencies: TensorFlow/Keras, NLTK, joblib, pandas, youtube_transcript_api
│
├── COMPUTER VISION & BIOMETRICS (app/ & ai-backend/app/services/)
│   ├── app/services/face_service.py [face_service.py#L18] (MediaPipe FaceMesh EAR, Gaze, Tilt - STANDALONE)
│   ├── app/api/routes/analyze_face.py [analyze_face.py#L22] (POST /api/v1/analyze-face - STANDALONE)
│   └── ai-backend/app/services/screen_analysis_service.py (OpenCV OCR - STANDALONE)
│
├── NODE.JS VOICE BACKEND (backend/)
│   └── server.js [server.js#L1] (Port 4001, POST /listen, POST /speak - UNUSED STUB)
│
└── DATABASE
    └── MongoDB (local / Atlas)
        ├── Collections: sessions, events, url_cache, face_signals
        └── Status: NOT CONNECTED to active Layer 1 or Layer 2 execution paths
```

### Cross-Component Communication Matrix

| Source Component | Target Component | Protocol | Endpoint / Channel | Status | Data Payload | Purpose |
|---|---|---|---|---|---|---|
| Extension Popup | Service Worker | Chrome Message Bus | `chrome.runtime.sendMessage` | **ACTIVE** | `{ action: 'start_session' }` | Toggle focus session |
| Chrome Tab Bus | Service Worker | Chrome Event API | `chrome.tabs.onUpdated` / `onActivated` | **ACTIVE** | `tabId, changeInfo, tab` | Navigation detection |
| Service Worker (L1) | Chrome Tab API | Chrome Native API | `chrome.tabs.remove(tabId)` | **ACTIVE** | `tabId` | Immediate close of blocked domain |
| Service Worker (L1) | OS Notifications | Chrome Native API | `chrome.notifications.create` | **ACTIVE** | Title: `"WorkSpace"`, Msg: `"Stay focused..."` | Focus reminder |
| **Service Worker (L2)** | **FastAPI Backend** | **HTTP REST (POST)** | `http://localhost:8000/analyze/youtube` | **ACTIVE** | `{ "video_id": "11_chars" }` | **Request YouTube video classification** |
| **FastAPI Backend** | **Youtube-Video-Filter** | **In-Process Call** | `dataGatherer(videoId)` | **ACTIVE** | `videoId` string | **ANN ML classification** |
| Service Worker (L2) | Chrome Tab API | Chrome Native API | `chrome.tabs.update(tabId, {url})` | **ACTIVE** | Previous allowed URL or `chrome://newtab/` | Redirect distracting YouTube video |
| Service Worker (L2) | OS Notifications | Chrome Native API | `chrome.notifications.create` | **ACTIVE** | Title: `"Don't get distracted"`, Msg: `"Study from YouTube..."` | Custom YouTube guidance notification |
| Frontend Dashboard | FastAPI Backend | HTTP REST (POST) | `http://localhost:8000/analyze/screen` | **INTERMITTENT** | Base64 screenshot | Demo metrics (catches error if server off) |
| Frontend Dashboard | Node Backend | HTTP REST (POST) | `http://localhost:4001/listen` | **DISABLED** | Audio blob | Disabled in `dashboard.js:58` |
| Extension Service Worker | MongoDB | Direct Connection | None | **NOT WIRED** | None | Extension holds state in RAM & local storage |
| FastAPI `working_main.py` | MongoDB | Motor / PyMongo | None | **NOT WIRED** | None | Disabled (`database: not_connected`) |

---

## 7. Layer 1 — Deterministic Domain Detection & Immediate Enforcement

### Purpose
Layer 1 is the **ultra-fast, deterministic first line of defense** embedded directly in the Chrome extension service worker ([`background_simple.js`](../browser-extension/background_simple.js#L160)). It inspects the hostname of every navigated tab with **zero network latency, zero backend dependency, and zero AI overhead**.

### Domain Categories

1. **`BLOCKED_DOMAIN`**:
   - Confirmed unproductive distractions.
   - Set includes: `instagram.com`, `facebook.com`, `x.com`, `twitter.com`, `threads.net`, `tiktok.com`, `reddit.com`, `netflix.com`, `primevideo.com`, `hotstar.com`, `hulu.com`, `twitch.tv`, `discord.com`, `pinterest.com`, `snapchat.com`, `9gag.com`, etc.
   - Matching rule ([`hostnameMatches()`](../browser-extension/background_simple.js#L147)): `hostname === domain || hostname.endsWith('.' + domain)`. Safe against subdomains (`m.instagram.com`), while immune to phishing (`instagram.com.evil.com`).
   - **Enforcement:** Calls [`enforceLayer1Block(tab, hostname)`](../browser-extension/background_simple.js#L196). Immediately removes the offending tab via `chrome.tabs.remove(tab.id)` and shows OS notification:
     ```text
     Title: WorkSpace
     Message: Stay focused. You can have that after your session.
     ```
2. **`ALLOWED_DOMAIN`**:
   - Explicit educational and productive study domains.
   - Set includes: `khanacademy.org`, `coursera.org`, `edx.org`, `udacity.com`, `pluralsight.com`, `brilliant.org`, `w3schools.com`, `stackoverflow.com`, `github.com`, `gitlab.com`, `codecademy.com`, `freecodecamp.org`, `leetcode.com`, `hackerrank.com`, etc.
   - **Action:** Tab allowed immediately. URL is tracked in `this.previousAllowedPage.set(tab.id, tab.url)` ([`background_simple.js:659`](../browser-extension/background_simple.js#L659)) so that subsequent distractions can redirect back to it.
3. **`MIXED_CONTENT_DOMAIN`**:
   - Domains that host both valuable study material and entertainment.
   - Primary member: `youtube.com`, `youtu.be`, `youtube-nocookie.com`.
   - **Action:** Layer 1 **DOES NOT BLOCK** YouTube. It routes the tab directly to Layer 2 ([`handleLayer2YouTube()`](../browser-extension/background_simple.js#L666)).
4. **`UNKNOWN_DOMAIN`**:
   - Domains not present in the blocked, allowed, or mixed sets.
   - **Action:** Allowed through for now, tracked as valid `previousAllowedPage`, and designated for future Layer 3 content analysis.

### Layer 1 Execution Flow

```text
Chrome tab event (onUpdated / onActivated)
    │
    ▼
sessionActive check (Service Worker RAM)
    │
    ▼
skip internal pages (chrome://, chrome-extension://, edge://, about:)
    │
    ▼
classifyDomain(url) [background_simple.js#L160]
    │
    ├──► BLOCKED_DOMAIN
    │       ├── showFocusNotification("WorkSpace", "Stay focused...") [L242]
    │       └── chrome.tabs.remove(tab.id) [L228]
    │
    ├──► ALLOWED_DOMAIN
    │       ├── previousAllowedPage.set(tab.id, tab.url) [L659]
    │       └── Allow tab
    │
    ├──► MIXED_CONTENT (YouTube)
    │       └── Handoff to Layer 2: handleLayer2YouTube(tab) [L666]
    │
    └──► UNKNOWN_DOMAIN (or non-YouTube mixed)
            ├── previousAllowedPage.set(tab.id, tab.url) [L674]
            └── Allow tab (awaiting future Layer 3)
```

---

## 8. Layer 2 — YouTube Video-Level Classification & Previous-Page Enforcement

Layer 2 is the **content-aware intelligence layer dedicated exclusively to YouTube**. Because YouTube contains both high-value lectures (tutorials, courses, documentation) and major entertainment distractions (vlogs, music, gaming, comedy), domain-level blocking is insufficient. Layer 2 inspects the specific video being watched using machine learning.

### 1. What Triggers Layer 2?
Layer 2 is triggered when `classifyDomain()` identifies a YouTube host (`youtube.com`, `m.youtube.com`, `youtu.be`, `youtube-nocookie.com`) during tab navigation:

```text
User navigates / clicks video
    │
    ▼
chrome.tabs.onUpdated (url change or status 'complete') [background_simple.js#L611]
    │
    ▼
handleTabChange(tab) [background_simple.js#L633]
    │
    ▼
isYouTubeHost(classification.hostname) === true [background_simple.js#L665]
    │
    ▼
handleLayer2YouTube(tab) [background_simple.js#L306]
```

### 2. Video ID Extraction (`youtube_utils.js`)

Layer 2 delegates all URL parsing to [`extractYouTubeVideoId(url)`](../browser-extension/youtube_utils.js#L33).

#### Input Contract
The classifier expects **only the 11-character YouTube video ID** (matching regex `^[a-zA-Z0-9_-]{11}$`), never a full URL.

#### Supported YouTube URL Formats
| URL Type | Example URL | Extracted Video ID | Action |
|---|---|---|---|
| Standard Watch | `https://www.youtube.com/watch?v=dMG_ROukJ0w` | `dMG_ROukJ0w` | Enter Layer 2 Classifier |
| Watch with timestamp | `https://www.youtube.com/watch?v=k7RM-ot2NWY&t=365s` | `k7RM-ot2NWY` | Enter Layer 2 Classifier |
| Mobile Watch | `https://m.youtube.com/watch?v=dMG_ROukJ0w` | `dMG_ROukJ0w` | Enter Layer 2 Classifier |
| Short Link | `https://youtu.be/IHzfpfirE8w` | `IHzfpfirE8w` | Enter Layer 2 Classifier |
| Shorts URL | `https://www.youtube.com/shorts/IHzfpfirE8w` | `IHzfpfirE8w` | Enter Layer 2 Classifier |
| Embed URL | `https://www.youtube.com/embed/dMG_ROukJ0w` | `dMG_ROukJ0w` | Enter Layer 2 Classifier |
| Live Stream | `https://www.youtube.com/live/dMG_ROukJ0w` | `dMG_ROukJ0w` | Enter Layer 2 Classifier |
| Legacy v path | `https://www.youtube.com/v/dMG_ROukJ0w` | `dMG_ROukJ0w` | Enter Layer 2 Classifier |
| No-cookie Embed | `https://www.youtube-nocookie.com/embed/dMG_ROukJ0w` | `dMG_ROukJ0w` | Enter Layer 2 Classifier |

#### Non-Video Pages (`extractYouTubeVideoId` returns `null`)
The following pages do not contain a specific video ID and **MUST NOT** be classified or blocked:
- Homepage: `https://www.youtube.com/`
- Search queries: `https://www.youtube.com/results?search_query=python`
- Subscriptions: `https://www.youtube.com/feed/subscriptions`
- Channel profiles: `https://www.youtube.com/@veritasium` or `https://www.youtube.com/channel/...`

When `videoId === null`:
```javascript
// background_simple.js:316-321
if (!videoId) {
    console.log('[WorkSpace][L2] YouTube page detected');
    console.log('[WorkSpace][L2] No video ID');
    console.log('[WorkSpace][L2] No Layer 2 classification');
    return; // Tab remains open, no block, waits for user to pick a video
}
```

### 3. Complete Step-by-Step Layer 2 Execution Chain

The table below traces the exact execution path across all files and components:

| Step | Trigger / File | Function / Line | Input | Operation | Output | Next Component |
|---|---|---|---|---|---|---|
| **1** | User navigates YouTube | [`background_simple.js:611`](../browser-extension/background_simple.js#L611) | `tabId`, `changeInfo`, `tab` | Intercepts navigation; handles both standard loads and SPA URL changes | Dispatches `tab` object | [`handleTabChange()`](../browser-extension/background_simple.js#L633) |
| **2** | Host check | [`background_simple.js:665`](../browser-extension/background_simple.js#L665) | `tab.url` | Matches `isYouTubeHost()` against YouTube domains | Routes to Layer 2 | [`handleLayer2YouTube()`](../browser-extension/background_simple.js#L306) |
| **3** | URL Extraction | [`youtube_utils.js:33`](../browser-extension/youtube_utils.js#L33) | `tab.url` | Parses URL pathname/searchParams with regex validation | 11-char `videoId` or `null` | Return to `handleLayer2YouTube` |
| **4** | Video ID Check | [`background_simple.js:316`](../browser-extension/background_simple.js#L316) | `videoId` | If `null`, logs "No video ID" and returns | `null` -> DO NOTHING | Tab remains open |
| **5** | Deduplication | [`background_simple.js:327`](../browser-extension/background_simple.js#L327) | `tabId`, `videoId` | Checks `this.layer2State` for ongoing analysis of the same video | Skips redundant calls | Return if duplicate |
| **6** | Cache Lookup | [`background_simple.js:339`](../browser-extension/background_simple.js#L339) | `videoId` | Checks `this.youtubeClassificationCache` Map in memory | Cached result or `undefined` | Skip to Step 10 if hit |
| **7** | Dispatch to Backend | [`background_simple.js:405`](../browser-extension/background_simple.js#L405) | `videoId` | Dispatches `fetch('http://localhost:8000/analyze/youtube', {method: 'POST', body: {video_id}})` | HTTP Promise | Python FastAPI Backend |
| **8** | Backend Validation | [`working_main.py:724`](../ai-backend/working_main.py#L724) | JSON `{"video_id": "..."}` | Validates 11-char regex `^[a-zA-Z0-9_-]{11}$`; checks `_youtube_cache` | Validated ID or HTTP 400 | [`_run_yvf_classification()`](../ai-backend/working_main.py#L607) |
| **9** | ANN Model Execution | [`model.py:22`](../Youtube-Video-Filter/model.py#L22) | `videoId` string | Calls YouTube Data API v3, extracts transcript, vectorizes text, runs ANN model | String classification output | Returns to `working_main.py` |
| **10** | Backend Normalization | [`working_main.py:664`](../ai-backend/working_main.py#L664) | Model output string | Checks for `"Educational content"` -> `EDUCATION_WORK`; else `DISTRACTION` | `{ success, classification, video_id }` | Returns JSON to Extension |
| **11** | Extension Caching | [`background_simple.js:346`](../browser-extension/background_simple.js#L346) | Classification JSON | Saves valid result to `this.youtubeClassificationCache.set(videoId, result)` | In-memory cache entry | Proceeds to Step 12 |
| **12** | **SPA Safety Check** | [`background_simple.js:354`](../browser-extension/background_simple.js#L354) | `tabId`, `videoId` | Queries `chrome.tabs.get(tabId)`. Verifies `extractYouTubeVideoId(activeTab.url) === videoId` | Match boolean | If mismatch -> **DISCARD RESULT** |
| **13a** | Decision: Educational | [`background_simple.js:375`](../browser-extension/background_simple.js#L375) | `EDUCATION_WORK` | Updates `this.previousAllowedPage.set(tabId, activeTab.url)` | State updated | **ALLOW**: Playback continues |
| **13b** | Decision: Distraction | [`background_simple.js:381`](../browser-extension/background_simple.js#L381) | `DISTRACTION` | Invokes [`enforceLayer2Block(activeTab)`](../browser-extension/background_simple.js#L443) | Enters enforcement flow | Step 14 |
| **13c** | Decision: Error | [`background_simple.js:388`](../browser-extension/background_simple.js#L388) | `ERROR` / Network down | Logs failure, invokes fail-open policy | Fail-open decision | **ALLOW**: Tab stays open |
| **14** | Previous Page Lookup | [`background_simple.js:460`](../browser-extension/background_simple.js#L460) | `tab.id` | Retrieves `this.previousAllowedPage.get(tab.id)`. Falls back to `'chrome://newtab/'` | `redirectTarget` URL | Step 15 |
| **15** | Notification | [`background_simple.js:474`](../browser-extension/background_simple.js#L474) | Predefined strings | Calls `chrome.notifications.create` with custom message | OS notification displayed | Step 16 |
| **16** | Tab Redirection | [`background_simple.js:479`](../browser-extension/background_simple.js#L479) | `tab.id`, `redirectTarget` | Calls `chrome.tabs.update(tab.id, { url: redirectTarget })` | Tab navigated away | Enforcement Complete (Tab NOT closed) |

### 4. Backend Contract (`POST /analyze/youtube`)

#### Route
```http
POST http://localhost:8000/analyze/youtube
Content-Type: application/json
```

#### Request Schema
```json
{
  "video_id": "dMG_ROukJ0w"
}
```

#### Input Validation Rules
- `video_id` is required, must be a non-empty string.
- Must strictly match regex `^[a-zA-Z0-9_-]{11}$`.
- Full URLs (e.g., `https://www.youtube.com/watch?v=...`) or empty strings are rejected with **HTTP 400 Bad Request**:
  ```json
  {
    "detail": "Invalid video_id format '...'. Expected an 11-character YouTube video ID (not a URL)."
  }
  ```

#### Response Schemas
- **Success (Educational):**
  ```json
  {
    "success": true,
    "classification": "EDUCATION_WORK",
    "video_id": "dMG_ROukJ0w",
    "raw_result": "The video dMG_ROukJ0w is an Educational content",
    "error": null,
    "cached": false
  }
  ```
- **Success (Distraction):**
  ```json
  {
    "success": true,
    "classification": "DISTRACTION",
    "video_id": "9bZkp7q19f0",
    "raw_result": "Video 9bZkp7q19f0 does not seem to be an educational content.",
    "error": null,
    "cached": false
  }
  ```
- **Technical Failure (Fail-Open):**
  ```json
  {
    "success": false,
    "classification": "ERROR",
    "video_id": "invalid_or_failing",
    "raw_result": null,
    "error": "Classifier load failed: ...",
    "cached": false
  }
  ```

### 5. The External `Youtube-Video-Filter` Subsystem

The `Youtube-Video-Filter` repository provides the artificial intelligence backbone for Layer 2:

- **Location:** `Youtube-Video-Filter/` (at workspace root).
- **Entry function:** [`model.py:dataGatherer(videoId)`](../Youtube-Video-Filter/model.py#L22).
- **Execution Lifecycle in Backend:**
  1. [`working_main.py:_get_yvf_classifier()`](../ai-backend/working_main.py#L563) uses `importlib` to load `model.py` dynamically with UTF-8 encoding.
  2. The working directory is temporarily switched to `Youtube-Video-Filter/` so that relative asset references (`video_filter.keras`, `column_transformer.joblib`, `count_vectorizer.joblib`, and `nltk_data/`) resolve properly.
  3. Standard output from the classifier's `print()` statements is redirected to an in-memory buffer to prevent Windows console encoding crashes on non-ASCII titles (Hindi text, emojis).
- **How `dataGatherer` Works:**
  - Calls `https://www.googleapis.com/youtube/v3/videos` using `YOUTUBE_KEY` to extract snippet title, category ID, and description.
  - Queries `YouTubeTranscriptApi.get_transcripts` for transcripts across `['hi', 'en-US', 'en-IN', 'en-GB', 'en']`.
  - Concatenates cleaned title, description keywords, and transcript text.
  - Passes features through `count_vectorizer.joblib` and `column_transformer.joblib`.
  - Executes binary classification with `video_filter.keras` (ANN model).
  - If output probability `> 0.5`:
    - Returns `"The video {id} is an Educational content"`
  - Otherwise:
    - Returns `"Video {id} does not seem to be an educational content."`

### 6. Classification Boundary & WorkSpace Decision Mapping

| External Model Output | WorkSpace Normalized Classification | Extension Action | Tab State | Notification Shown |
|---|---|---|---|---|
| `"The video ... is an Educational content"` | `EDUCATION_WORK` | **ALLOW** | Remains open; URL saved to `previousAllowedPage` | None |
| `"Video ... does not seem to be..."` | `DISTRACTION` | **ENFORCE (REDIRECT)** | Redirected to `previousAllowedPage` or `chrome://newtab/` | `"Don't get distracted / Study from YouTube..."` |
| Any other non-educational text | `DISTRACTION` | **ENFORCE (REDIRECT)** | Redirected to `previousAllowedPage` or `chrome://newtab/` | `"Don't get distracted / Study from YouTube..."` |
| YouTube API Quota Exceeded / Network Error | `ERROR` | **ALLOW (FAIL-OPEN)** | Remains open; warning logged | None |
| Backend Unreachable / Server Down | `ERROR` | **ALLOW (FAIL-OPEN)** | Remains open; warning logged | None |

### 7. Single-Page Application (SPA) Safety & Race Condition Prevention

YouTube operates as a client-side Single-Page Application. When a user clicks from Video A to Video B, the page does not reload; instead, YouTube updates `window.location` via the HTML5 History API.

This introduces a critical asynchronous race condition:
```text
User opens Video A (Distraction)
    │
    ▼
classifyYouTubeWithBackend("Video A") starts asynchronously (takes 400-800ms)
    │
    ▼
User immediately clicks Video B (Calculus Tutorial)
    │
    ▼
Backend classification for Video A finishes: DISTRACTION!
    │
    ▼
QUESTION: Does the extension blindly redirect Video B away because Video A was a distraction?
```

**WorkSpace's Solution:** Pre-enforcement verification ([`background_simple.js:350-372`](../browser-extension/background_simple.js#L350-L372)):
1. Before taking any action on a classification result, the extension calls `await chrome.tabs.get(tabId)`.
2. It extracts the video ID currently active in that tab:
   ```javascript
   const currentVideoId = extractYouTubeVideoId(activeTab.url);
   if (currentVideoId !== videoId) {
       console.log(`[WorkSpace][L2] Tab navigated to different video (${currentVideoId}) while classifying ${videoId}, discarding stale result`);
       return; // STALE RESULT DISCARDED
   }
   ```
3. If the user navigated away to another video or page while the classifier was thinking, the stale result is discarded cleanly.

### 8. Previous-Page Enforcement Mechanics

Layer 2 introduces the **Previous Valid Page Redirection** model, replacing destructive tab closure:

- **Where Stored:** In the Service Worker's in-memory Map: `this.previousAllowedPage = new Map()` ([`background_simple.js:26`](../browser-extension/background_simple.js#L26)), keyed by `tabId`.
- **When Updated:**
  - Whenever an `ALLOWED_DOMAIN` loads in that tab ([`background_simple.js:659`](../browser-extension/background_simple.js#L659)).
  - Whenever an `UNKNOWN_DOMAIN` loads in that tab ([`background_simple.js:674`](../browser-extension/background_simple.js#L674)).
  - Whenever an educational YouTube video (`EDUCATION_WORK`) is confirmed ([`background_simple.js:379`](../browser-extension/background_simple.js#L379)).
- **When a Distraction Occurs:**
  - The tab is **NOT closed**.
  - `const previousAllowedUrl = this.previousAllowedPage.get(tab.id);`
  - If a previous valid educational URL exists for that tab, `chrome.tabs.update(tab.id, { url: previousAllowedUrl })` navigates the user back to where they were being productive.
  - If the tab has no recorded history (e.g., opened directly to a distracting video in a fresh tab), the fallback target is `'chrome://newtab/'` ([`background_simple.js:468`](../browser-extension/background_simple.js#L468)).
  - Redirect loop protection: The tab ID is locked in `this.processingTabs` during redirection ([`background_simple.js:449`](../browser-extension/background_simple.js#L449)).

### 9. Custom WorkSpace Notification

When a Layer 2 distraction is redirected, the user receives an OS-level notification ([`background_simple.js:499-520`](../browser-extension/background_simple.js#L499-L520)):

```text
Title: Don't get distracted
Message: Study from YouTube, not get distracted by it.
Icon: icons/icon48.png
Type: basic
```

This clearly communicates the positive coaching philosophy of WorkSpace: YouTube is welcome as a study resource, but entertainment videos are redirected during focus sessions.

---

# Blocking System — How Website and YouTube Blocking Works

## Question

"How does the blocking feature actually work for websites and YouTube? Where is it implemented, what is the exact execution flow when a distracting website or YouTube video is opened, how does it decide what to block, how does it connect to the backend server, and why does it still work even when the backend server is completely off?"

---

## Short Answer

WorkSpace's blocking system operates as a **two-tier defense architecture** dividing responsibilities between fast in-browser domain matching and server-assisted video classification:

1. **For General Websites (Instagram, Netflix, Reddit, etc.) — LAYER 1:**
   - **Where:** 100% self-contained in the Chrome Extension Service Worker ([`background_simple.js`](../browser-extension/background_simple.js#L160)).
   - **Decision:** Purely local, zero-latency hostname matching against in-memory Sets ([`classifyDomain`](../browser-extension/background_simple.js#L160)).
   - **Enforcement:** **Instant tab removal** via `chrome.tabs.remove(tab.id)` ([`background_simple.js:228`](../browser-extension/background_simple.js#L228)) and an OS notification ([`showFocusNotification`](../browser-extension/background_simple.js#L242)): *"Stay focused. You can have that after your session."*
   - **Server Dependency:** **Zero.** Operates 100% offline; closing the Python backend has zero effect on domain blocking.

2. **For YouTube Videos — LAYER 2:**
   - **Where:** Orchestrated by the extension service worker ([`background_simple.js:306`](../browser-extension/background_simple.js#L306)), assisted by the FastAPI backend ([`working_main.py:684`](../ai-backend/working_main.py#L684)) and the external Artificial Neural Network classifier ([`Youtube-Video-Filter/model.py:22`](../Youtube-Video-Filter/model.py#L22)).
   - **Extraction:** When a YouTube navigation occurs, [`extractYouTubeVideoId()`](../browser-extension/youtube_utils.js#L33) extracts the exact 11-character video ID. Non-video pages (home, search, channel, subscriptions) are ignored (**DO NOTHING**; tab remains open).
   - **Decision:** Extension sends `POST http://localhost:8000/analyze/youtube` with `{ "video_id": "..." }`. The backend evaluates snippet metadata and transcript text through the ANN model, returning `EDUCATION_WORK` or `DISTRACTION`.
   - **Enforcement:** **Does NOT close the tab!** If distracting, the tab is redirected to the user's previous valid educational page (`this.previousAllowedPage.get(tab.id)` or `chrome://newtab/`) via `chrome.tabs.update()`, accompanied by an OS notification: *"Study from YouTube, not get distracted by it."*
   - **Server Dependency:** The backend is contacted for un-cached video classifications. If the server is offline or fails, the extension enforces a **fail-open policy**, keeping the video open to prevent study disruption.

---

## 1. Blocking Architecture

```text
+---------------------------------------------------------------------------------------------------+
| CHROME EXTENSION RUNTIME (V8 Isolated Service Worker)                                              |
|                                                                                                   |
|  [Tab Navigation Event] ──► chrome.tabs.onUpdated / onActivated (background_simple.js:611)        |
|                                    │                                                              |
|                                    ▼                                                              |
|                       this.sessionActive === true?                                                |
|                                    │                                                              |
|                                    ▼                                                              |
|                  Layer 1: classifyDomain(tab.url) (background_simple.js:160)                      |
|                                    │                                                              |
|         ┌──────────────────────────┼──────────────────────────┐                                   |
|         ▼                          ▼                          ▼                                   |
|   BLOCKED_DOMAIN             ALLOWED_DOMAIN             MIXED_CONTENT (YouTube)                   |
|   (instagram, netflix...)    (khanacademy, github...)   (youtube.com/...)                         |
|         │                          │                          │                                   |
|         ▼                          ▼                          ▼                                   |
|   enforceLayer1Block()     previousAllowedPage.set()   handleLayer2YouTube()                      |
|   • chrome.notifications    • URL stored in RAM        • extractYouTubeVideoId(url)               |
|   • chrome.tabs.remove()   • Tab stays open                   │                                   |
|   • Tab DESTROYED                                      ┌──────┴──────┐                            |
|                                                        ▼             ▼                            |
|                                                   null (Home)   11-char videoId                   |
|                                                        │             │                            |
|                                                   DO NOTHING         ▼                            |
|                                                  (Tab stays)    Cache Hit in RAM?                 |
|                                                                 /             \                   |
|                                                               YES              NO                 |
|                                                                │               │                  |
|                                                                │        fetch(localhost:8000)     |
+----------------------------------------------------------------┼───────────────┼──────────────────+
                                                                 │               │ HTTP POST /analyze/youtube
                                                                 │               ▼
+----------------------------------------------------------------┼───+------------------------------+
| WORKSPACE FASTAPI BACKEND (ai-backend/working_main.py:684)     │   |                              |
|                                                                │   | 1. Regex validation          |
|                                                                │   | 2. Lazy-loads YVF model      |
|                                                                │   | 3. Switches CWD to YVF       |
|                                                                │   | 4. Runs ANN inference        |
|                                                                │   | 5. Normalizes to WorkSpace   |
|                                                                │   +--------------┬---------------+
|                                                                │                  │ JSON Response
|                                                                ▼                  ▼
+----------------------------------------------------------------+------------------+---------------+
| EXTENSION LAYER 2 DECISION & ENFORCEMENT (background_simple.js:374)                               |
|                                                                                                   |
|   1. SPA Safety Check: Verifies tab still on same videoId (chrome.tabs.get)                       |
|                                                                                                   |
|   2. If EDUCATION_WORK:                                                                           |
|      • previousAllowedPage.set(tabId, url)                                                        |
|      • ACTION: ALLOW tab (video plays uninterrupted)                                              |
|                                                                                                   |
|   3. If DISTRACTION:                                                                              |
|      • enforceLayer2Block(tab)                                                                    |
|      • DO NOT CLOSE TAB!                                                                          |
|      • redirectTarget = previousAllowedPage.get(tabId) || 'chrome://newtab/'                      |
|      • chrome.notifications.create ("Study from YouTube, not get distracted by it.")              |
|      • chrome.tabs.update(tab.id, { url: redirectTarget })                                        |
|                                                                                                   |
|   4. If ERROR / Backend Down:                                                                     |
|      • FAIL-OPEN: ALLOW tab, log warning (user is never blocked due to technical errors)          |
+---------------------------------------------------------------------------------------------------+
```

---

## 2. Where It Is Implemented

| Functionality | Implementation File | Verified Code Location | Runtime Context |
|---|---|---|---|
| **Active Service Worker Entry** | [`browser-extension/manifest.json`](../browser-extension/manifest.json#L27) | Line 27 (`background.service_worker`) | Chrome MV3 |
| **YouTube Utilities Import** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L2) | Line 2 (`importScripts('youtube_utils.js')`) | Service Worker |
| **Video ID Extractor** | [`browser-extension/youtube_utils.js`](../browser-extension/youtube_utils.js#L33) | Lines 33-80 (`extractYouTubeVideoId()`) | Service Worker / Node.js |
| **Domain Classifier (L1)** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L160) | Lines 160-189 (`classifyDomain()`) | Service Worker |
| **Immediate Domain Enforcer (L1)** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L196) | Lines 196-236 (`enforceLayer1Block()`) | Service Worker |
| **L1 Focus Notification** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L242) | Lines 242-269 (`showFocusNotification()`) | Service Worker |
| **YouTube Controller (L2)** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L306) | Lines 306-400 (`handleLayer2YouTube()`) | Service Worker |
| **Backend Dispatcher (L2)** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L405) | Lines 405-435 (`classifyYouTubeWithBackend()`) | Service Worker |
| **Previous-Page Redirection Enforcer (L2)** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L443) | Lines 443-493 (`enforceLayer2Block()`) | Service Worker |
| **L2 Coaching Notification** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L499) | Lines 499-526 (`showLayer2DistractionNotification()`) | Service Worker |
| **Navigation Event Listeners** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L605) | Lines 605-631 (`setupTabListeners()`) | Service Worker |
| **Central Tab Router** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L633) | Lines 633-680 (`handleTabChange()`) | Service Worker |
| **Session State Controller** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L944) | Lines 944-972 (`startSession()`, `stopSession()`) | Service Worker |
| **FastAPI Layer 2 Endpoint** | [`ai-backend/working_main.py`](../ai-backend/working_main.py#L684) | Lines 684-765 (`@app.post("/analyze/youtube")`) | Python Backend |
| **External Model Adapter** | [`ai-backend/working_main.py`](../ai-backend/working_main.py#L563) | Lines 563-674 (`_get_yvf_classifier`, `_run_yvf_classification`) | Python Backend |
| **Neural Network Classifier** | [`Youtube-Video-Filter/model.py`](../Youtube-Video-Filter/model.py#L22) | Lines 22-370 (`dataGatherer()`, `load_video_filter_model()`) | ML Subsystem |

---

## 3. What Happens When the Extension Loads

```text
User opens Chrome -> Chrome boots MV3 Service Worker
        │
        ├─► importScripts('youtube_utils.js') [background_simple.js:2]
        │       └─► Compiles extractYouTubeVideoId & isValidYouTubeId into worker global scope
        │
        ├─► new WorkSpaceMonitor() [background_simple.js:1414]
        │       │
        │       ├─► Allocates in-memory data structures in worker V8 RAM:
        │       │       ├── this.layer2State = new Map()                (track ongoing tab analysis)
        │       │       ├── this.youtubeClassificationCache = new Map() (cache video decisions)
        │       │       ├── this.previousAllowedPage = new Map()        (track valid study URLs)
        │       │       └── this.processingTabs = new Set()             (prevent duplicate race conditions)
        │       │
        │       └─► init() [background_simple.js:117]
        │               │
        │               ├─► setupMessageListeners() [background_simple.js:529]
        │               │       └─► Listens for 'start_session', 'stop_session', 'get_status'
        │               │
        │               ├─► setupTabListeners() [background_simple.js:605]
        │               │       ├─► chrome.tabs.onUpdated.addListener (fires on status 'complete' & SPA URL change)
        │               │       └─► chrome.tabs.onActivated.addListener (fires when user clicks tabs)
        │               │
        │               └─► startSession() [background_simple.js:121, 944]
        │                       └─► Sets this.sessionActive = true in RAM
```

---

## 4. Blocking Execution Flow

### Flow A: General Website (Instagram, Netflix, Reddit) — Layer 1
```text
User navigates to instagram.com
        │
        ▼
chrome.tabs.onUpdated -> handleTabChange(tab) [background_simple.js#L633]
        │
        ▼
classifyDomain("https://www.instagram.com/p/...") [background_simple.js#L160]
        │
        ▼
Category matched: BLOCKED_DOMAIN
        │
        ▼
enforceLayer1Block(tab, "instagram.com") [background_simple.js#L196]
        │
        ├─► updateActionBadge() (Badge text incremented in browser toolbar)
        │
        ├─► showFocusNotification("instagram.com") [background_simple.js#L242]
        │       └─► chrome.notifications.create: "Stay focused. You can have that after your session."
        │
        └─► chrome.tabs.remove(tab.id) [background_simple.js#L228]
                └─► TAB IS REMOVED IMMEDIATELY FROM WINDOW
```

### Flow B: YouTube Video (Educational vs Distraction) — Layer 2
```text
User clicks a video on YouTube
        │
        ▼
chrome.tabs.onUpdated (urlChanged or complete) [background_simple.js#L611]
        │
        ▼
handleTabChange(tab) -> isYouTubeHost === true [background_simple.js#L665]
        │
        ▼
handleLayer2YouTube(tab) [background_simple.js#L306]
        │
        ├─► extractYouTubeVideoId(tab.url) [youtube_utils.js#L33]
        │       └─► Candidate ID: "dMG_ROukJ0w" (11 characters)
        │
        ├─► Check Cache: youtubeClassificationCache.has("dMG_ROukJ0w")
        │
        ├─► If Cache Miss:
        │       └─► fetch('http://localhost:8000/analyze/youtube', POST) [background_simple.js#L407]
        │                 │
        │                 ▼
        │           FastAPI working_main.py:684 -> _run_yvf_classification()
        │                 │
        │                 ▼
        │           Youtube-Video-Filter/model.py: dataGatherer("dMG_ROukJ0w")
        │                 │
        │                 ▼
        │           ANN Model Output: "The video ... is an Educational content"
        │                 │
        │                 ▼
        │           FastAPI Response: { "classification": "EDUCATION_WORK", "video_id": "dMG_ROukJ0w" }
        │
        ├─► SPA Safety Verification: [background_simple.js#L354]
        │       └─► activeTab = await chrome.tabs.get(tabId)
        │       └─► extractYouTubeVideoId(activeTab.url) === "dMG_ROukJ0w"?
        │             • YES: Proceed to enforcement
        │             • NO (user clicked away): Discard stale result!
        │
        └─► DECISION & ENFORCEMENT:
                │
                ├── If EDUCATION_WORK:
                │       ├── previousAllowedPage.set(tabId, activeTab.url) [background_simple.js#L379]
                │       └── ACTION: ALLOW (video continues playback)
                │
                ├── If DISTRACTION:
                │       ├── enforceLayer2Block(activeTab) [background_simple.js#L443]
                │       │     ├── DO NOT CLOSE TAB!
                │       │     ├── redirectTarget = previousAllowedPage.get(tabId) || 'chrome://newtab/'
                │       │     ├── showLayer2DistractionNotification()
                │       │     │     └─► "Don't get distracted / Study from YouTube, not get distracted by it."
                │       │     └── chrome.tabs.update(tabId, { url: redirectTarget })
                │       └── ACTION: Tab seamlessly navigated back to study page
                │
                └── If ERROR / Server Offline:
                        └── ACTION: FAIL-OPEN (ALLOW tab, log warning in console)
```

---

## 5. Detection → Decision → Enforcement

| Stage | Layer 1 (General Domains) | Layer 2 (YouTube Videos) |
|---|---|---|
| **1. Detection (Signal Extraction)** | Extracts `hostname` via `new URL(url).hostname.toLowerCase()` | Extracts 11-char `videoId` via regex parsing in `extractYouTubeVideoId()` |
| **2. Decision (Policy Evaluation)** | In-memory Set inclusion (`blockedDomains.has(hostname)`) | ML inference via `POST /analyze/youtube` and `Youtube-Video-Filter` |
| **3. Enforcement (Action)** | **Destructive:** `chrome.tabs.remove(tab.id)` immediately closes the offending tab | **Constructive:** `chrome.tabs.update(tab.id, { url: previousAllowedUrl })` redirects the tab |
| **4. User Notification** | OS basic notification: *"Stay focused. You can have that after your session."* | OS basic notification: *"Study from YouTube, not get distracted by it."* |
| **5. Offline Resilience** | 100% deterministic local; never calls network | **Fail-open:** If backend is unavailable, tab stays open; zero false blocks |

---

## 6. YouTube Blocking Flow: Current vs Previous Implementation

### CURRENT IMPLEMENTATION (Verified in Active Codebase)
The active Layer 2 implementation uses machine learning content analysis and graceful tab redirection:
1. **Extraction:** URL is parsed into an 11-character ID using [`youtube_utils.js`](../browser-extension/youtube_utils.js#L33).
2. **Analysis:** The ID is transmitted via HTTP POST to [`POST /analyze/youtube`](../ai-backend/working_main.py#L684) on port 8000.
3. **ML Classification:** `Youtube-Video-Filter/model.py` queries YouTube Data API v3 and transcript API, vectors features, and classifies using a pre-trained Keras ANN.
4. **Action:**
   - Educational videos remain open and update `previousAllowedPage`.
   - Distracting videos are **redirected** to the user's last valid study page (or `chrome://newtab/`) and trigger the coaching notification *"Study from YouTube, not get distracted by it."*.
   - Technical failures fail open.

### PREVIOUS IMPLEMENTATION (Deprecated / Replaced)
Earlier iterations of WorkSpace relied on local keyword heuristics:
1. **DOM Scraping:** Extension called `chrome.scripting.executeScript` to inject a content extractor reading `document.title` and `document.body.innerText`.
2. **Keyword Dictionaries:** Evaluated a local 64-keyword educational dictionary against a 54-keyword distraction dictionary.
3. **Warning Countdown:** Displayed a 5-second blocking warning overlay (`showBlockingWarning`).
4. **Enforcement:** Called `chrome.tabs.update(tab.id, { url: chrome.runtime.getURL('blocked.html') })`, locking the user out via a countdown timer page.

*Why it was replaced:* DOM scraping was fragile against YouTube's dynamic Polymer UI updates, keyword lists produced severe false positives on complex titles, and `blocked.html` forced an abrasive lockout instead of returning the user to their actual study material.

---

## 7. Backend Connection

### Where Is the Backend in the Code?

1. **Active Layer 2 Route:**
   - Location: [`ai-backend/working_main.py:684`](../ai-backend/working_main.py#L684)
   - Route: `POST http://localhost:8000/analyze/youtube`
   - Handles: Ingesting `{"video_id": "..."}`, verifying regex, executing `Youtube-Video-Filter`, and returning classification JSON.
2. **Legacy / Standalone Route:**
   - Location: [`ai-backend/working_main.py:243`](../ai-backend/working_main.py#L243) and [`ai-backend/app/api/routes/analyze_tab.py:21`](../ai-backend/app/api/routes/analyze_tab.py#L21)
   - Route: `POST http://localhost:8000/analyze/tab`
   - Handles: Receiving `{ url, title }` and performing keyword analysis. Standalone test endpoint, not called by the active extension.

### How Does the Extension Connect to It?

The extension invokes standard Fetch API from within the MV3 service worker ([`background_simple.js:405-435`](../browser-extension/background_simple.js#L405-L435)):

```javascript
async classifyYouTubeWithBackend(videoId) {
    try {
        const response = await fetch('http://localhost:8000/analyze/youtube', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ video_id: videoId })
        });
        if (!response.ok) throw new Error(`Backend HTTP error: ${response.status}`);
        const data = await response.json();
        return {
            classification: data.classification || 'ERROR',
            videoId: data.video_id || videoId,
            raw_result: data.raw_result || null,
            error: data.error || null
        };
    } catch (err) {
        console.log('[WorkSpace][L2] Backend classification call failed:', err.message);
        return { classification: 'ERROR', videoId: videoId, error: err.message };
    }
}
```

### Is Backend Communication Required for Blocking?

- **For Layer 1 (Social Media, Streaming, Adult, Games):** **NO.** Layer 1 operates with zero network dependency.
- **For Layer 2 (YouTube Videos):** **YES for initial classification.** The extension queries `localhost:8000`. However:
  - Repeated views of the same video are served instantly from `this.youtubeClassificationCache` in RAM.
  - If the server is offline or fails, Layer 2 defaults to **FAIL-OPEN (ALLOW)**, ensuring that a dead server never blocks educational browsing.

---

## 8. Why Blocking Works When the Server Is Off

Developers frequently observe that stopping the Python backend does not stop WorkSpace from blocking websites. Here is the architectural explanation:

1. **Zero Network Dependency in Layer 1:** The code that identifies and terminates Instagram, Netflix, or Reddit tabs lives 100% inside `background_simple.js`. It never emits an HTTP packet.
2. **Session State Resides in Browser Process RAM:** `this.sessionActive` is held in Chrome's V8 heap. Chrome does not poll the backend for session liveness; shutting down Uvicorn sends no signal to Chrome.
3. **Chrome Native C++ APIs:** Tab closing and tab updating communicate directly with the local Chromium process manager.
4. **Layer 2 Fails Open Rather Than Crashing:** When the backend is off, `fetch('http://localhost:8000/analyze/youtube')` rejects with `Failed to fetch`. The `catch` block returns `classification: "ERROR"`, and Layer 2 safely allows the video to play.

### Complete Deterministic Behavior Matrix

| Server Status | Session Status | Target URL | Responsible Layer | Action Taken | Tab Outcome | Notification |
|---|---|---|---|---|---|---|
| **ONLINE** | Active (`true`) | `instagram.com` | **Layer 1** | Immediate Block | **Tab Removed** | `"Stay focused..."` |
| **STOPPED** | Active (`true`) | `instagram.com` | **Layer 1** | Immediate Block | **Tab Removed** | `"Stay focused..."` |
| **ONLINE** | Active (`true`) | `youtube.com/watch?v=edu` | **Layer 2** | `EDUCATION_WORK` | **Tab Allowed** | None |
| **ONLINE** | Active (`true`) | `youtube.com/watch?v=dist`| **Layer 2** | `DISTRACTION` | **Tab Redirected** | `"Study from YouTube..."` |
| **STOPPED** | Active (`true`) | `youtube.com/watch?v=any` | **Layer 2** | `ERROR` (Fail-Open) | **Tab Allowed** | None |
| **STOPPED** | Active (`true`) | `youtube.com/` (Home/Search)| **Layer 2** | `DO_NOTHING` | **Tab Allowed** | None |
| **ANY** | Inactive (`false`)| Any URL | None | Session Inactive | **Tab Allowed** | None |

---

## 9. Data / Communication Flow

| From | To | Channel | Payload | Purpose | Critical for Blocking? |
|---|---|---|---|---|---|
| Popup UI | Service Worker | `chrome.runtime.sendMessage` | `{ action: 'start_session' }` | Enables session monitoring | **Yes** (to start) |
| Chrome Tab Manager | Service Worker | `chrome.tabs.onUpdated` | `tabId, changeInfo, tab` | Signals navigation & URL changes | **Yes** (primary trigger) |
| Service Worker | Chrome Tab Manager | `chrome.tabs.remove` | `tabId` | Terminates Layer 1 blocked tab | **Yes** (L1 enforcement) |
| Service Worker | OS Notifications | `chrome.notifications.create` | `{ title, message, iconUrl }` | Informs user of enforcement action | **Yes** (user awareness) |
| **Service Worker** | **FastAPI Backend** | **HTTP POST (port 8000)** | `{ "video_id": "11_chars" }` | **Requests YouTube classification** | **Yes** (for L2 decisions) |
| **FastAPI Backend** | **Service Worker** | **HTTP Response** | `{ "classification": "..." }` | **Returns WorkSpace classification** | **Yes** (for L2 decisions) |
| Service Worker | Chrome Tab Manager | `chrome.tabs.update` | `{ url: redirectTarget }` | Redirects Layer 2 distracting tab | **Yes** (L2 enforcement) |
| Service Worker | Local Storage | `chrome.storage.local.set` | Session metrics & block counts | Telemetry archive | No (monitoring only) |

---

## 10. Current Implementation Status

| Component | File Location | Code Status | Runtime Role |
|---|---|---|---|
| **Active Service Worker** | [`browser-extension/background_simple.js`](../browser-extension/background_simple.js#L1) | **ACTIVE / USED** | Core orchestrator for Layer 1 and Layer 2 |
| **YouTube Extractor** | [`browser-extension/youtube_utils.js`](../browser-extension/youtube_utils.js#L1) | **ACTIVE / USED** | 11-char video ID extraction; tested by 20 unit tests |
| **FastAPI Layer 2 Handler**| [`ai-backend/working_main.py`](../ai-backend/working_main.py#L684) | **ACTIVE / USED** | Port 8000 endpoint for `/analyze/youtube` |
| **ANN Model Classifier** | [`Youtube-Video-Filter/model.py`](../Youtube-Video-Filter/model.py#L22) | **ACTIVE / USED** | Neural network video classifier |
| **Extension Popup** | [`browser-extension/popup_simple.js`](../browser-extension/popup_simple.js#L1) | **ACTIVE / USED** | Session start/stop controls |
| **Extension Mock Test** | [`browser-extension/test_layer2_integration.js`](../browser-extension/test_layer2_integration.js#L1) | **ACTIVE / USED** | Headless Chrome API mock test suite (8/8 pass) |
| **Backend Layer 2 Test**| [`ai-backend/test_l2_youtube.py`](../ai-backend/test_l2_youtube.py#L1) | **ACTIVE / USED** | Headless Python API test suite (6/6 pass) |
| **Packaged Blocked Page** | [`browser-extension/blocked.html`](../browser-extension/blocked.html) | **PREVIOUS / UNUSED** | Replaced by instant removal (L1) & redirect (L2) |
| **Local Keyword Scraper**| [`browser-extension/background_simple.js:285`](../browser-extension/background_simple.js#L285) | **PREVIOUS / UNUSED** | Replaced by Layer 2 ANN classifier |
| **Advanced AI Monitor** | [`browser-extension/background.js`](../browser-extension/background.js#L1) | **ALTERNATIVE** | Older prototype worker; not referenced in `manifest.json` |
| **Content Script** | [`browser-extension/content.js`](../browser-extension/content.js#L1) | **STANDBY / NOT WIRED**| DOM overlay script; not in active `manifest.json` |
| **OpenCV Screen OCR** | [`ai-backend/app/services/screen_analysis_service.py`](../ai-backend/app/services/screen_analysis_service.py#L12) | **STANDALONE** | Standalone CV module; not wired to tab blocking |
| **MediaPipe Face Mesh** | [`app/services/face_service.py`](../app/services/face_service.py#L18) | **STANDALONE** | Standalone biometric module; not wired to tab blocking |
| **MongoDB Session Service**| [`ai-backend/app/services/session_service.py`](../ai-backend/app/services/session_service.py#L17) | **STANDALONE** | Legacy session persistence; disabled in `working_main.py` |

---

## 11. In Short

```text
1. Extension Loaded  -> manifest.json registers background_simple.js; imports youtube_utils.js.
2. Session Started   -> User clicks "Start Session" in popup; this.sessionActive = true in RAM.
3. User Navigates    -> chrome.tabs.onUpdated triggers handleTabChange(tab).
4. Layer 1 Check     -> classifyDomain(url):
                          • If BLOCKED_DOMAIN -> chrome.tabs.remove() + "Stay focused" OS notification.
                          • If ALLOWED_DOMAIN -> Track in previousAllowedPage, allow tab.
                          • If YouTube        -> Route to Layer 2.
5. Layer 2 Check     -> extractYouTubeVideoId(url):
                          • If null (homepage/search/channel) -> DO NOTHING (tab allowed).
                          • If videoId -> Query FastAPI POST /analyze/youtube -> Youtube-Video-Filter ANN.
                          • If EDUCATION_WORK -> Track in previousAllowedPage, allow tab.
                          • If DISTRACTION    -> DO NOT CLOSE TAB! Redirect to previousAllowedPage
                                                 + "Study from YouTube" OS notification.
                          • If ERROR / Offline-> FAIL-OPEN: Tab allowed, user uninterrupted.
```

---

# Why Does WorkSpace Require Loading the Chrome Extension to Test Blocking?

## Question

"Why do I currently have to load the unpacked Chrome extension every time I need to test changes to the blocking system?"

---

## 1. Short Answer

Historically, developers had to load the unpacked extension into Chrome every time because the entire blocking system lived inside Chrome's isolated V8 service worker process, and no headless test harnesses existed.

**CURRENT ARCHITECTURAL UPDATE:**
While live end-to-end testing still requires a running Chrome browser, **WorkSpace now includes automated headless testing suites that can evaluate the blocking logic without opening Chrome**:

1. **Headless Unit Tests for YouTube URL Extraction:** [`node browser-extension/test_youtube_extractor.js`](../browser-extension/test_youtube_extractor.js#L1) runs 20 URL test cases in Node.js in ~100ms.
2. **Headless Integration Tests with Mock Chrome Runtime:** [`node browser-extension/test_layer2_integration.js`](../browser-extension/test_layer2_integration.js#L1) mocks `chrome.tabs`, `chrome.notifications`, and `chrome.runtime`, verifying SPA race conditions, tab redirection, DO_NOTHING logic, and fail-open policies in Node.js.
3. **Headless Backend Layer 2 Tests:** [`python ai-backend/test_l2_youtube.py`](../ai-backend/test_l2_youtube.py#L1) tests input validation, ANN category mapping, RAM caching, and error handling in Python.

Loading the unpacked extension into Chrome (`chrome://extensions/`) is now only required when:
- Testing the **live user visual experience** (verifying that tabs actually redirect or vanish in real time).
- Testing **real OS-level toast notifications** rendered by the operating system.
- Testing **live browser tab switching and user interactions** on actual live web pages.

---

## 2. Current Blocking Architecture (disk vs runtime)

```text
+---------------------------------------------------------------------------------------------------+
| FILESYSTEM (d:/Workspace backend/Workspace-new/)                                                  |
|                                                                                                   |
|  Developer edits:                                                                                 |
|   • browser-extension/background_simple.js  <--- Service worker (Layer 1 + Layer 2 orchestrator)  |
|   • browser-extension/youtube_utils.js      <--- YouTube URL parsing & 11-char ID extractor       |
|   • browser-extension/popup_simple.js        <--- Session toggle controls                          |
|   • ai-backend/working_main.py               <--- FastAPI backend & Layer 2 endpoint              |
|   • Youtube-Video-Filter/model.py            <--- Artificial Neural Network classifier            |
+---------------------------------------------------------------------------------------------------+
                       │                                                     │
                       │ Live Testing:                                       │ Headless Testing (No Chrome):
                       │ Manual reload in chrome://extensions/               │ node test_layer2_integration.js
                       ▼                                                     ▼
+-------------------------------------------------------+  +----------------------------------------+
| CHROME BROWSER RUNTIME (Isolated V8 Process)          |  | HEADLESS MOCK RUNTIME (Node.js/Python) |
|                                                       |  |                                        |
|  • Instantiates WorkSpaceMonitor in RAM               |  |  • MockChrome API emulates tabs,       |
|  • Listens to chrome.tabs.onUpdated / onActivated     |  |    notifications, and message bus      |
|  • Layer 1: Local hostname matching                   |  |  • Evaluates Layer 2 SPA safety        |
|  • Layer 2: HTTP fetch to FastAPI on port 8000        |  |  • Evaluates previous-page redirect    |
|  • Enforces via chrome.tabs.remove & tabs.update      |  |  • Runs in continuous integration / CI |
+-------------------------------------------------------+  +----------------------------------------+
```

---

## 3. Current Blocking Flow

The diagram below details the live execution flow from code edit to tab enforcement:

```text
Developer edits background_simple.js or youtube_utils.js in VS Code
        │
        ├─► [Option A: Fast Automated Test - NO CHROME]
        │         └─► Run: node browser-extension/test_layer2_integration.js
        │               └─► Verifies SPA safety, previousAllowedPage tracking, redirection in 200ms
        │
        └─► [Option B: Live Browser Test - REQUIRES CHROME]
                  │
                  ▼
User opens chrome://extensions/ -> Clicks circular "Reload" button
        │
        ├─► Chrome re-reads manifest.json:27 & instantiates Service Worker
        │
        ▼
background_simple.js:1414 executes:
        │
        ├─► importScripts('youtube_utils.js') [L2]
        │
        ├─► new WorkSpaceMonitor() [L1414]
        │       ├── Allocates layer2State, youtubeClassificationCache, previousAllowedPage in RAM
        │       ├── setupTabListeners() -> Registers chrome.tabs.onUpdated & onActivated [L605]
        │       └── startSession() -> Sets this.sessionActive = true in RAM [L121, 944]
        │
        ▼
User opens a tab in Chrome
        │
        ▼
handleTabChange(tab) [L633]
        │
        ├──► [General Distraction]: classifyDomain() -> BLOCKED_DOMAIN
        │         ├── showFocusNotification() ("Stay focused...") [L242]
        │         └── chrome.tabs.remove(tab.id) [L228]
        │
        └──► [YouTube Video]: isYouTubeHost === true -> handleLayer2YouTube(tab) [L306]
                  ├── extractYouTubeVideoId(tab.url) -> "dMG_ROukJ0w"
                  ├── HTTP POST http://localhost:8000/analyze/youtube
                  ├── Python backend runs Youtube-Video-Filter ANN classifier
                  ├── Returns { classification: "EDUCATION_WORK" | "DISTRACTION" }
                  ├── SPA Safety check: tab still on same video?
                  │     • If EDU: Allow tab, save to previousAllowedPage
                  │     • If DISTRACTION: Redirect to previousAllowedPage + notification
                  │     • If ERROR / Server down: FAIL-OPEN (allow tab)
```

---

## 4. Where Blocking Logic Lives

| Logic Component | Execution Process | Host Environment | Network Access |
|---|---|---|---|
| **Layer 1 Domain Evaluation** | Extension Service Worker | Chrome V8 Process | Zero (Offline) |
| **Layer 1 Tab Removal** | Extension Service Worker | Chrome Native API | Zero (Local) |
| **YouTube Video ID Parsing** | Extension Service Worker | Chrome V8 Process | Zero (Local) |
| **Layer 2 SPA Safety Check** | Extension Service Worker | Chrome V8 Process | Zero (Local) |
| **Layer 2 Video Classification**| Python FastAPI Server | Python 3.11 Runtime | Localhost (port 8000) |
| **ML Inference (ANN)** | External ML Subsystem | Python 3.11 / TensorFlow | Local / YouTube API v3 |
| **Layer 2 Tab Redirection** | Extension Service Worker | Chrome Native API | Zero (Local) |
| **Previous Page State** | Extension Service Worker | Chrome V8 Heap Memory | Zero (In-Memory Map) |

---

## 5. Why Chrome Is Required for Live Testing

Chrome remains necessary for full end-to-end manual validation due to three browser architectural constraints:

1. **Proprietary Chromium Extensions API:**
   Methods like `chrome.tabs.onUpdated`, `chrome.tabs.update`, `chrome.tabs.remove`, and `chrome.notifications.create` exist only inside a Chromium-based browser. Attempting to run `background_simple.js` directly in bare Node.js throws `ReferenceError: chrome is not defined`.
2. **In-Memory Service Worker Lifecycle:**
   Chrome compiles extension code into a persistent background V8 isolate. Edits saved to disk in VS Code are **not** hot-reloaded automatically by Chrome. Until the developer navigates to `chrome://extensions/` and clicks "Reload", Chrome continues executing the previously cached bytecode snapshot.
3. **Tab Sandboxing & Security Boundaries:**
   An external Python server or script cannot inspect, query, or close tabs in Google Chrome without the Chrome Extension API acting as an authenticated in-browser agent.

---

## 6. Server vs Extension Comparison

| Responsibility | Chrome Extension (`browser-extension/`) | Python Backend (`ai-backend/`) |
|---|---|---|
| **Primary Role** | In-browser policy enforcer & event sensor | Heavy ML inference & classification server |
| **Runtime Process** | Google Chrome V8 Worker Process | Python 3.11 / Uvicorn Process |
| **Can Intercept Tabs?** | **YES** (via `chrome.tabs` API) | **NO** (cannot touch browser windows) |
| **Can Close/Redirect Tabs?**| **YES** (`chrome.tabs.remove`, `tabs.update`) | **NO** (no browser access) |
| **Layer 1 Domain Logic** | **YES** (100% self-contained) | **NO** (not involved) |
| **Layer 2 ML Classifier** | **NO** (delegates via HTTP POST) | **YES** (hosts `Youtube-Video-Filter`) |
| **Session State (Active?)** | Held in `this.sessionActive` in worker RAM | Held in optional MongoDB or memory |
| **Impact if Stopped** | Distraction blocking stops entirely | Layer 1 still works; Layer 2 fails open |

---

## 7. What Can Be Tested Without Chrome

The repository provides extensive test coverage that executes completely outside of Google Chrome:

### 1. YouTube Extractor Unit Tests ([`test_youtube_extractor.js`](../browser-extension/test_youtube_extractor.js#L1))
```bash
node browser-extension/test_youtube_extractor.js
```
- Tests 20 YouTube URL variations (desktop, mobile, `youtu.be`, shorts, embeds, live streams, no-cookie, timestamps).
- Tests negative non-video pages (homepage, search results, subscriptions feed, channel pages) to confirm they return `null`.
- **Verified Result:** 20/20 tests pass.

### 2. Extension Layer 2 Integration Tests ([`test_layer2_integration.js`](../browser-extension/test_layer2_integration.js#L1))
```bash
node browser-extension/test_layer2_integration.js
```
- Emulates Chrome's `chrome.tabs` and `chrome.notifications` APIs.
- Verifies:
  1. Homepage & search pages return `DO_NOTHING`; tab remains open.
  2. Educational videos are allowed, tab stays open, and URL is recorded in `previousAllowedPage`.
  3. Distracting videos redirect to `previousAllowedPage` and fire the coaching notification.
  4. Distracting videos without a previous page redirect to `chrome://newtab/`.
  5. Asynchronous SPA race conditions (Video A -> Video B) discard stale classifications.
  6. Layer 1 allowed domains correctly populate `previousAllowedPage`.
- **Verified Result:** 8/8 tests pass.

### 3. Backend Layer 2 Tests ([`test_l2_youtube.py`](../ai-backend/test_l2_youtube.py#L1))
```bash
python ai-backend/test_l2_youtube.py
```
- Tests `POST /analyze/youtube` contract on the FastAPI backend:
  1. Empty video ID returns HTTP 400.
  2. Full URLs instead of 11-char IDs return HTTP 400.
  3. Model output `"Educational content"` maps to `EDUCATION_WORK`.
  4. Model non-educational output maps to `DISTRACTION`.
  5. In-process caching returns cached results on repeated queries.
  6. Classifier errors return `classification: "ERROR"` for fail-open handling.
- **Verified Result:** 6/6 tests pass.

### 4. General Backend REST Tests ([`test_backend.py`](../ai-backend/test_backend.py#L1))
```bash
python ai-backend/test_backend.py
```
- Evaluates `/health`, `/analyze/screen`, and legacy `/analyze/tab` against a running FastAPI instance.

### 5. Interactive Swagger UI
- Visiting `http://localhost:8000/docs` allows manual invocation and schema inspection of all backend endpoints.

---

## 8. What Requires Chrome

Manual verification inside Google Chrome is required for:
1. **Live Browser Tab Navigation:** Verifying that clicking links in YouTube fires `chrome.tabs.onUpdated` with `changeInfo.url`.
2. **Actual Tab Redirection Experience:** Verifying that a distracting YouTube video transitions smoothly back to the previous study tab without flickering.
3. **OS-Level Toast Notifications:** Verifying that Windows/macOS notification centers render the `"Don't get distracted"` notification.
4. **Popup Session Toggling:** Verifying that clicking "Start Session" in `popup_simple.html` toggles the green status pill and starts monitoring.

---

## 9. What Happens When the Backend Is Off

When the Python server (`ai-backend`) is completely shut down:
- **Layer 1 Domain Blocking is 100% OPERATIONAL:** Instagram, Netflix, Reddit, and all other distracting domains continue to be blocked immediately upon navigation.
- **Layer 2 YouTube Classification FAILS OPEN:** When a YouTube video loads, the fetch to `http://localhost:8000/analyze/youtube` fails with a connection error. The extension catches this error and returns `classification: "ERROR"`, defaulting to **ALLOW**. The YouTube tab remains open and uninterrupted.
- **Popup Controls are 100% OPERATIONAL:** Starting, stopping, and viewing session status works normally via Chrome's background service worker.

---

## 10. Current Development Limitation

While headless unit and integration testing is now implemented via `test_layer2_integration.js` and `test_l2_youtube.py`, the repository does not yet include a full end-to-end browser automation harness (e.g., Puppeteer or Playwright running Chrome in `--headless=new` mode with extension support). Adding Playwright extension testing is a planned enhancement to eliminate the need for manual browser reloading entirely.

---

## 11. In Short

- **Why Chrome was historically required:** The blocking code executed in Chrome V8 worker memory, used Chrome-exclusive APIs, and lacked mock harnesses.
- **What changed:** WorkSpace now includes **three automated headless test suites** ([`test_youtube_extractor.js`](../browser-extension/test_youtube_extractor.js#L1), [`test_layer2_integration.js`](../browser-extension/test_layer2_integration.js#L1), [`test_l2_youtube.py`](../ai-backend/test_l2_youtube.py#L1)) that test URL parsing, SPA safety, redirect logic, and backend classification without opening Chrome.
- **When Chrome is still needed:** Only for final validation of live user experience, real OS notifications, and live tab switches.

---

# Feature Connections & Backend Purpose — How WorkSpace Connects and Why the Backend Exists

## Question 1: How Do All WorkSpace Features Currently Work and Connect?

"How do all WorkSpace features currently work and connect across the browser extension, Python backend, Node backend, frontend, and database? Which are active, fallback, or unused, and what happens when the backend server is off?"

---

### 1. Comprehensive Feature Implementation & Connection Matrix

The table below catalogs every feature in the WorkSpace repository, detailing its implementation file, verified lines, runtime status, server dependency, trigger, and data payload:

| # | Feature Name | Implementation File & Verified Line | Runtime Status | Server Online Behavior | Server Offline Behavior | Trigger Mechanism | Next Execution Step | Data Passed |
|---|---|---|---|---|---|---|---|---|
| 1 | **Layer 1 Domain Blocking** | [`background_simple.js:160`](../browser-extension/background_simple.js#L160)<br>[`background_simple.js:196`](../browser-extension/background_simple.js#L196) | **ACTIVE / USED** | **Fully Operational**<br>(Evaluates local domain Sets) | **Fully Operational**<br>(Zero network calls) | `chrome.tabs.onUpdated` ([line 611](../browser-extension/background_simple.js#L611)) | `enforceLayer1Block()` ([line 196](../browser-extension/background_simple.js#L196)) | `tab.url`, `hostname` -> `chrome.tabs.remove(tabId)` |
| 2 | **Real-Time Tab Monitoring** | [`background_simple.js:605`](../browser-extension/background_simple.js#L605)<br>[`background_simple.js:633`](../browser-extension/background_simple.js#L633) | **ACTIVE / USED** | **Fully Operational**<br>(Monitors updates & switches) | **Fully Operational**<br>(Local Chrome event bus) | Chrome navigation & tab activation events | `handleTabChange()` ([line 633](../browser-extension/background_simple.js#L633)) | `tabId`, `changeInfo`, `tab` object |
| 3 | **Layer 2 YouTube Classifier** | [`background_simple.js:306`](../browser-extension/background_simple.js#L306)<br>[`youtube_utils.js:33`](../browser-extension/youtube_utils.js#L33)<br>[`working_main.py:684`](../ai-backend/working_main.py#L684)<br>[`model.py:22`](../Youtube-Video-Filter/model.py#L22) | **ACTIVE / USED** | **Fully Operational**<br>(ANN model classifies video ID) | **Fails Open (Allow)**<br>(Zero disruption to user) | Navigation to YouTube watch URL | `classifyYouTubeWithBackend()` -> `enforceLayer2Block()` | `videoId` -> HTTP POST `/analyze/youtube` -> `EDUCATION_WORK` / `DISTRACTION` |
| 4 | **Focus Session (Extension)** | [`popup_simple.js:69`](../browser-extension/popup_simple.js#L69)<br>[`background_simple.js:529`](../browser-extension/background_simple.js#L529)<br>[`background_simple.js:944`](../browser-extension/background_simple.js#L944) | **ACTIVE / USED** | **Fully Operational**<br>(Toggles `this.sessionActive`) | **Fully Operational**<br>(State held in worker RAM) | User clicks "Start/Stop Session" in popup | `chrome.runtime.sendMessage` -> `startSession()` ([line 944](../browser-extension/background_simple.js#L944)) | `{ action: 'start_session' }` -> RAM & local storage |
| 5 | **Backend Tab Analysis (Legacy)** | [`working_main.py:243`](../ai-backend/working_main.py#L243)<br>[`tab_service.py:77`](../ai-backend/app/services/tab_service.py#L77)<br>[`analyze_tab.py:21`](../ai-backend/app/api/routes/analyze_tab.py#L21) | **STANDALONE / UNWIRED**<br>(Fallback in [`background.js:189`](../browser-extension/background.js#L189)) | Responds with JSON classification score | Connection Refused / 500 error | External HTTP POST `/analyze/tab` | Pydantic validation -> `TabAnalysisResult` | `{ url, title }` -> `{ content_type, distraction_score }` |
| 6 | **Screen Content Analysis** | [`working_main.py:170`](../ai-backend/working_main.py#L170)<br>[`screen_service.py:48`](../ai-backend/app/services/screen_service.py#L48)<br>[`screen_analysis_service.py:12`](../ai-backend/app/services/screen_analysis_service.py#L12) | **STANDALONE / MOCKED** | Returns mock JSON payload | `dashboard.js` catches error -> returns demo data | HTTP POST `/analyze/screen` or dashboard timer | Pattern size check -> `AnalysisResult` | `{ screenshot_data, user_id }` -> mock score |
| 7 | **Face & Focus Analysis** | [`working_main.py:206`](../ai-backend/working_main.py#L206)<br>[`focus_service.py:48`](../ai-backend/app/services/focus_service.py#L48)<br>[`face_service.py:18`](../app/services/face_service.py#L18) | **STANDALONE / SIMULATED** | Server returns MediaPipe EAR / gaze vectors | Extension simulates math ([line 815](../browser-extension/background_simple.js#L815)) | HTTP POST `/analyze/focus` or `/api/v1/analyze-face` | MediaPipe FaceMesh -> blink rate, gaze, head pose | Base64 webcam frame -> `{ ear, gaze, focus_score }` |
| 8 | **Posture Monitoring** | [`working_main.py:500`](../ai-backend/working_main.py#L500)<br>[`posture_service.py:44`](../ai-backend/app/services/posture_service.py#L44) | **STANDALONE / SIMULATED** | Server returns mock `{ posture_status: "good" }` | Extension simulates slouching/leaning math | HTTP POST `/analyze/posture` | Simulated posture evaluation | Base64 frame -> `{ posture_score, recommendations }` |
| 9 | **Backend Session Management** | [`session.py:27`](../ai-backend/app/api/routes/session.py#L27)<br>[`session_service.py:17`](../ai-backend/app/services/session_service.py#L17) | **STANDALONE / UNWIRED** | Manages sessions in MongoDB | Connection Refused | HTTP POST `/session/start`, `PUT /session/{id}/end` | Inserts session document into MongoDB collection | `{ subject, goal_minutes }` -> Mongo document |
| 10 | **AI Coaching Assistant** | [`intelligent_assistant.py:19`](../ai-backend/app/api/routes/intelligent_assistant.py#L19)<br>[`intelligence_service.py:15`](../ai-backend/app/services/intelligence_service.py#L15) | **STANDALONE / DISABLED** | Matches keywords to motivational tips | `dashboard.js` button disabled ([line 58](../frontend/dashboard.js#L58)) | HTTP POST `/intelligent-assistant/voice-command` | `IntelligenceService.process_voice_command()` | `{ command }` -> `{ response, motivation }` |
| 11 | **Backend System Metrics** | [`metrics.py:25`](../ai-backend/app/api/routes/metrics.py#L25)<br>[`metrics.py:15`](../ai-backend/app/core/metrics.py#L15) | **STANDALONE** | Returns request count and latency | Connection Refused | HTTP GET `/metrics` | `MetricsCollector.get_metrics()` | None -> Prometheus telemetry |
| 12 | **Voice Backend (Node.js)** | [`server.js:18`](../backend/src/server.js#L18)<br>[`server.js:25`](../backend/src/server.js#L25) | **UNUSED / STUB** | Returns dummy transcript / audio URL | Connection Refused | HTTP POST on port 4001 (`/listen`, `/speak`) | Multer memory storage -> hardcoded string | Audio blob -> dummy JSON |
| 13 | **Web Analytics Dashboard** | [`dashboard.html`](../frontend/dashboard.html)<br>[`dashboard.js:8`](../frontend/dashboard.js#L8) | **PARTIALLY CONNECTED** | Displays metrics; falls back to demo data | Renders simulated metrics and face animation | User opens HTML page in browser | DOM manipulation, chart animations | Local state, simulated metrics, dummy arrays |

---

### 2. Actual Execution Flows

The codebase exhibits three distinct execution realities:

#### Flow A: Live Browser Extension Blocking (Layer 1 + Layer 2)
```text
User navigates tab in Chrome
        │
        ▼
chrome.tabs.onUpdated [background_simple.js#L611]
        │
        ▼
handleTabChange(tab) [background_simple.js#L633]
        │
        ├──► [General Distraction]: classifyDomain(url) -> BLOCKED_DOMAIN
        │         ├── showFocusNotification() ("Stay focused...") [L242]
        │         └── chrome.tabs.remove(tab.id) [L228]
        │
        ├──► [Study Domain]: classifyDomain(url) -> ALLOWED_DOMAIN
        │         ├── previousAllowedPage.set(tab.id, tab.url) [L659]
        │         └── Allow tab (playback / browsing continues)
        │
        └──► [YouTube Watch Page]: isYouTubeHost === true -> handleLayer2YouTube(tab) [L306]
                  ├── extractYouTubeVideoId(url) -> 11-char videoId [youtube_utils.js#L33]
                  ├── Check memory cache (youtubeClassificationCache)
                  ├── fetch('http://localhost:8000/analyze/youtube', POST) [L407]
                  │         └── FastAPI runs Youtube-Video-Filter ANN classifier
                  ├── SPA Race Condition Check: tab still on same videoId?
                  │     • If EDUCATION_WORK: Allow tab, save to previousAllowedPage [L379]
                  │     • If DISTRACTION: enforceLayer2Block(tab) [L443]
                  │           - DO NOT CLOSE TAB!
                  │           - Redirect to previousAllowedPage (or chrome://newtab/) [L479]
                  │           - Show "Study from YouTube, not get distracted by it." notification [L499]
                  │     • If ERROR / Offline: Fail-open (allow tab, log warning) [L390]
```

#### Flow B: Frontend Dashboard Execution (Demo / Fallback Driven)
```text
User opens frontend/dashboard.html
        │
        ▼
AIDashboard.init() [dashboard.js#L37]
        │
        ├─► User clicks "Start Session" [dashboard.js#L53]
        │         └─► Creates local session in RAM: 'session_' + Date.now()
        │
        ├─► Periodic Screen Analysis [dashboard.js#L229]
        │         ├─► Calls fetch('http://localhost:8000/analyze/screen')
        │         ├─► If Server Online: receives mock JSON
        │         └─► If Server Offline: catch (error) -> getDemoScreenAnalysis() [dashboard.js#L320]
        │
        └─► Voice Assistant Button [dashboard.js#L348]
                  └─► Explicitly commented out at line 58: // DISABLED to avoid CORS errors
```

#### Flow C: Python Backend Telemetry & Layer 2 API
```text
HTTP Request (from Extension Layer 2 OR test scripts OR curl)
        │
        ▼
FastAPI Server (working_main.py:72 on port 8000)
        │
        ├──► POST /analyze/youtube [working_main.py#L684] (ACTIVE LAYER 2)
        │         ├── Regex validation -> In-process cache check
        │         ├── _run_yvf_classification() -> Youtube-Video-Filter dataGatherer()
        │         └── Normalization: EDUCATION_WORK | DISTRACTION | ERROR
        │
        ├──► POST /api/v1/analyze-face [app/api/routes/analyze_face.py#L22] (STANDALONE)
        │         └── FaceAnalysisService (MediaPipe FaceMesh) -> EAR & Gaze
        │
        └──► POST /session/start [app/api/routes/session.py#L27] (STANDALONE)
                  └── SessionService -> MongoDB sessions collection
```

---

### 3. Overall Dependency & Communication Map

The WorkSpace repository is structured around **three primary islands**, with an **active HTTP bridge connecting Island 1 and Island 3 for Layer 2 YouTube classification**:

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ISLAND 1: ACTIVE CHROME EXTENSION (browser-extension/)                           │
│                                                                                  │
│  • Entry: manifest.json:27 -> background_simple.js:1                             │
│  • Imports: youtube_utils.js (11-char video ID extractor)                        │
│  • Layer 1: In-memory domain sets, instant tab removal, "Stay focused" alert      │
│  • Layer 2: YouTube handler, SPA race safety, previous-page redirect, coaching   │
│  • State: In-Memory (this.sessionActive, previousAllowedPage, cache)             │
│  • Dependencies: Chrome Extension APIs ONLY                                      │
└────────────────────────────────────────┬─────────────────────────────────────────┘
                                         │
                        ACTIVE HTTP POST │ (port 8000)
                        /analyze/youtube │ Layer 2 Classification
                                         ▼
┌──────────────────────────────────────────────────────────────────────────────────┐
│ ISLAND 3: BACKEND AI & SERVICE PLATFORM (ai-backend/, Youtube-Video-Filter/)     │
│                                                                                  │
│  • Python FastAPI (ai-backend/working_main.py on port 8000)                      │
│      ├── Layer 2 Endpoint: POST /analyze/youtube (working_main.py:684)           │
│      │     └── In-process call to Youtube-Video-Filter/model.py:dataGatherer     │
│      │           ├── YouTube Data API v3 + YouTube Transcript API                │
│      │           └── Pre-trained ANN Model (video_filter.keras)                  │
│      ├── Screen OCR / classification: screen_service.py:48 (mocked)              │
│      ├── MediaPipe Face Analysis: app/services/face_service.py:18 (standalone)   │
│      ├── Session tracking: session_service.py:17 -> MongoDB (standalone)         │
│      └── Motivational AI Assistant: intelligence_service.py:15 (standalone)     │
│                                                                                  │
│  • Node.js Voice Backend (backend/src/server.js on port 4001 - UNUSED STUB)      │
└──────────────────────────────────────────────────────────────────────────────────┘
                                         ▲
                           OPTIONAL HTTP │ (Falls back to demo data if offline)
                                         │
┌────────────────────────────────────────┴─────────────────────────────────────────┐
│ ISLAND 2: FRONTEND DASHBOARD (frontend/, frontend2/)                             │
│                                                                                  │
│  • Entry: dashboard.html, analytics.html                                         │
│  • Logic: dashboard.js, analytics.js                                             │
│  • State: Local in-memory object (this.sessionData)                              │
│  • Connection: Queries localhost:8000 for screen analysis; falls back to demo    │
│  • Status: NOT connected to active extension (no shared session state)           │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

### 4. Impact of Code Changes (Component Blast Radius)

1. **Modifying `browser-extension/background_simple.js` or `youtube_utils.js`:**
   - **Affects:** Browser tab blocking, Layer 1 domain rules, Layer 2 extraction, previous-page redirection, and notifications.
   - **Does NOT affect:** Python backend routes, Node server, or frontend dashboards.
   - **Requirement:** Run `node browser-extension/test_layer2_integration.js` to verify; reload extension in `chrome://extensions/` for live testing.
2. **Modifying `ai-backend/working_main.py` or `Youtube-Video-Filter/model.py`:**
   - **Affects:** Layer 2 `/analyze/youtube` classification responses and model inference.
   - **Does NOT affect:** Layer 1 domain tab blocking (which continues operating 100% locally).
   - **Requirement:** Run `python ai-backend/test_l2_youtube.py` to verify; restart Uvicorn process.
3. **Modifying `frontend/dashboard.js`:**
   - **Affects:** Visual metric cards and activity logs in `dashboard.html`.
   - **Does NOT affect:** Chrome extension tab blocking or backend server logic.
4. **Modifying `backend/src/server.js`:**
   - **Affects:** Port 4001 stub responses only. No other subsystem is affected.

---

## Question 2: If the Backend Is Not Connected to the Extension, What Is the Backend Actually For?

"Why do the Python backend and Node backend exist in the repository if the extension blocks websites locally? What are they actually for?"

---

### 1. The Python Backend (`ai-backend/`, `Youtube-Video-Filter/`, and `app/`)

#### Actual Current Purpose
The premise of this question has evolved with the implementation of Layer 2:
1. **The Python backend IS NOW ACTIVELY CONNECTED to the extension:**
   The Chrome extension actively calls [`POST http://localhost:8000/analyze/youtube`](../ai-backend/working_main.py#L684) on every un-cached YouTube video watch page to perform machine-learning content classification. The backend acts as the host and runner for the `Youtube-Video-Filter` neural network model.
2. **Platform for Multimodal Behavioral Intelligence:**
   Beyond Layer 2, the Python backend was built to process heavy analytical pipelines that cannot run efficiently or privately inside a lightweight browser extension service worker:
   - **Computer Vision Screen OCR:** Analyzing screen screenshots via OpenCV to detect IDE code patterns, text density, and active window titles ([`screen_analysis_service.py:12`](../ai-backend/app/services/screen_analysis_service.py#L12)).
   - **Biometric Face Mesh Analysis:** Running Google MediaPipe FaceMesh to calculate Eye Aspect Ratio (EAR) for blink rate, head tilt, gaze vector, and fatigue estimation without saving raw video frames ([`face_service.py:18`](../app/services/face_service.py#L18)).
   - **AI Coaching Engine:** A rule-based coaching system that correlates focus scores and session duration to return contextual study tips ([`intelligence_service.py:15`](../ai-backend/app/services/intelligence_service.py#L15)).
   - **Centralized Telemetry & Persistence:** Storing structured session summaries, distraction events, and focus timelines in MongoDB ([`session_service.py:17`](../ai-backend/app/services/session_service.py#L17)).

#### Implemented Routes & Services

| Backend Entrypoint | Route & Method | Backing Service / Module | Current Operational Status |
|---|---|---|---|
| [`working_main.py:684`](../ai-backend/working_main.py#L684) | `POST /analyze/youtube` | [`Youtube-Video-Filter/model.py`](../Youtube-Video-Filter/model.py#L22) | **ACTIVE** — Called by Extension Layer 2 |
| [`working_main.py:130`](../ai-backend/working_main.py#L130) | `GET /health` | Inline health checker | **ACTIVE** — Health monitoring |
| [`working_main.py:170`](../ai-backend/working_main.py#L170) | `POST /analyze/screen` | Mock Screen Analyzer | **STANDALONE** — Called by dashboard |
| [`working_main.py:206`](../ai-backend/working_main.py#L206) | `POST /analyze/focus` | Mock Focus Analyzer | **STANDALONE** — API test endpoint |
| [`working_main.py:243`](../ai-backend/working_main.py#L243) | `POST /analyze/tab` | Legacy Tab Classifier | **STANDALONE** — Legacy keyword endpoint |
| [`working_main.py:500`](../ai-backend/working_main.py#L500) | `POST /analyze/posture` | Mock Posture Analyzer | **STANDALONE** — API test endpoint |
| [`app/api/routes/analyze_face.py:22`](../app/api/routes/analyze_face.py#L22) | `POST /api/v1/analyze-face` | [`face_service.py:18`](../app/services/face_service.py#L18) | **STANDALONE** — MediaPipe FaceMesh |
| [`app/api/routes/session.py:27`](../ai-backend/app/api/routes/session.py#L27) | `POST /session/start` | [`session_service.py:17`](../ai-backend/app/services/session_service.py#L17) | **STANDALONE** — MongoDB session CRUD |

#### Who Currently Calls the Python Backend?
1. **The Active Chrome Extension:**
   Calls `POST http://localhost:8000/analyze/youtube` whenever a user navigates to an un-cached YouTube video watch page ([`background_simple.js:407`](../browser-extension/background_simple.js#L407)).
2. **Automated Integration Test Suites:**
   - [`test_l2_youtube.py`](../ai-backend/test_l2_youtube.py#L1) verifies Layer 2 contracts and error handling.
   - [`test_backend.py`](../ai-backend/test_backend.py#L1) verifies general health and analysis endpoints.
   - [`example_requests.py`](../example_requests.py#L1) sends sample payloads to MediaPipe face analysis.
3. **Frontend Dashboard (Intermittent / Fallback):**
   - [`dashboard.js:302`](../frontend/dashboard.js#L302) sends periodic screen analysis requests to `http://localhost:8000/analyze/screen`, falling back to simulated data if offline.

---

### 2. The Node.js Voice Backend (`backend/src/server.js`)

#### Actual Purpose
The Node.js Express server on port 4001 was designed as a **Voice Assistant Microservice** for speech-to-text (STT) and text-to-speech (TTS) audio synthesis.

#### Implemented Routes
- `GET /health` ([`server.js:13`](../backend/src/server.js#L13)): Returns `{ status: 'ok' }`.
- `POST /listen` ([`server.js:18`](../backend/src/server.js#L18)): Multer upload endpoint returning dummy transcript string: `'This is a placeholder transcript.'`.
- `POST /speak` ([`server.js:25`](../backend/src/server.js#L25)): Returns dummy audio URL: `'https://dummy-tts.example.com/audio?...'`.

#### Who Calls the Node Backend?
**Nobody.**
- There are **zero calls** to port 4001 from the Chrome extension, popup, or backend.
- `dashboard.js:34` defines `voiceBackend: 'http://localhost:4001'`, but line 58 explicitly disabled the feature (`// DISABLED to avoid CORS errors`).
- Status: An uncalled prototype stub.

---

### 3. Summary Mental Model: Why Does the Backend Exist?

The backend exists in the repository because WorkSpace is designed as a **hybrid edge-and-cloud architecture**:
1. **Edge Enforcement (Chrome Extension):**
   - Handles fast, deterministic domain blocking locally (Layer 1) to guarantee zero latency and 100% offline reliability.
   - Enforces tab redirection and OS notifications inside the browser runtime.
2. **Server Intelligence (FastAPI & Youtube-Video-Filter):**
   - Handles heavy machine-learning workloads (Layer 2 YouTube video classification via Keras ANN) that cannot run inside a lightweight Manifest V3 service worker.
   - Hosts multimodal biometric services (MediaPipe FaceMesh, OpenCV screen analysis) and session telemetry for future system expansion.
