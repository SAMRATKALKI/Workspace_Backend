# WorkSpace Backend - Complete Architecture Audit

**Audit Date:** 2026-09-22  
**Project:** WorkSpace AI Cognitive Performance System  
**Repository Type:** Monorepo  
**Primary Backend:** Python (FastAPI) - `ai-backend/`  
**Secondary Backend:** Node.js (Express) - `backend/`  

---

## PHASE 1 — REPOSITORY DISCOVERY

### 1. Folder Structure Tree

```
Workspace-new/
├── .git/                          # Git repository metadata
├── .turbro/                       # Turborepo cache
├── .vscode/                       # VS Code workspace config
├── ai-backend/                    # Python FastAPI AI backend (PRIMARY)
│   ├── app/
│   │   ├── __init__.py
│   │   ├── main.py                # FastAPI entrypoint, middleware, routes setup
│   │   ├── api/
│   │   │   ├── __init__.py
│   │   │   └── routes/
│   │   │       ├── __init__.py    # Router aggregation
│   │   │       ├── health.py      # Health check endpoints
│   │   │       ├── analyze_screen.py   # Screen analysis endpoint
│   │   │       ├── analyze_focus.py    # Focus detection endpoint
│   │   │       ├── analyze_tab.py     # Tab classification endpoint
│   │   │       ├── analyze_posture.py # Posture detection endpoint
│   │   │       ├── intelligent_assistant.py # AI assistant endpoints
│   │   │       ├── session.py     # Session lifecycle management
│   │   │       └── metrics.py     # Monitoring & metrics endpoints
│   │   ├── core/
│   │   │   ├── __init__.py
│   │   │   ├── auth.py            # Clerk JWT authentication
│   │   │   ├── config.py          # Pydantic settings from env vars
│   │   │   ├── database.py        # MongoDB connection, collections, indexes
│   │   │   ├── errors.py          # Custom exceptions & error handlers
│   │   │   ├── logging.py         # Request logging middleware
│   │   │   ├── metrics.py         # MetricsCollector dataclass
│   │   │   ├── rate_limiting.py (compiled .pyc only, no .py - MISSING SOURCE)
│   │   ├── models/
│   │   │   ├── __init__.py
│   │   │   ├── requests.py        # Pydantic request models
│   │   │   └── responses.py       # Pydantic response models
│   │   ├── services/
│   │   │   ├── __init__.py
│   │   │   ├── focus_service.py   # Focus analysis service (mock + real AI)
│   │   │   ├── posture_service.py # Posture analysis service (mock + MediaPipe)
│   │   │   ├── screen_analysis_service.py # CV-based screen analysis (imports cv2, numpy)
│   │   │   ├── screen_service.py  # Screen analysis service wrapper (mock + AI)
│   │   │   ├── face_analysis_service.py   # Face analysis with MediaPipe
│   │   │   ├── tab_service.py     # Tab classification + URL caching
│   │   │   ├── session_service.py # PostgreSQL session & event persistence (repository layer)
│   │   │   └── intelligence_service.py    # AI assistant coaching logic
│   │   ├── utils/
│   │   │   ├── __init__.py
│   │   │   └── cache.py          # URL cache utility
│   ├── .env                      # Environment config (for dev)
│   ├── .env.example              # Template env vars
│   ├── API_EXAMPLES.md           # API request/response examples
│   ├── calibration.json          # Face landmark calibration data
│   ├── calibrate.py              # Calibration script
│   ├── deploy.py                 # Deployment automation script
│   ├── DEPLOYMENT.md             # Production deployment guide
│   ├── Dockerfile                # Multi-stage Docker build
│   ├── docker-compose.yml        # MongoDB + Redis + Backend + Prometheus + Grafana
│   ├── face_landmarker.task      # MediaPipe model file (3.7MB)
│   ├── requirements.txt          # Python dependencies
│   ├── simple_main.py            # Simplified test FastAPI app
│   ├── working_main.py           # Working reference implementation
│   └── test_backend.py           # Test script
│
├── backend/                      # Node.js voice assistant backend (SECONDARY)
│   ├── turbo.json                # Turborepo config
│   ├── package.json              # Dependencies: express, cors, multer, axios
│   ├── src/
│   │   └── server.js             # Express server with STT/TTS placeholder endpoints
│
├── apps/
│   └── http/                     # Minimal TypeScript HTTP server (placeholder)
│       ├── package.json          # express, mongoose, zod, react, typescript
│       ├── tsconfig.json
│       └── src/
│           └── index.ts          # Basic Express hello world server
│
├── browser-extension/
│   ├── manifest.json             # Chrome Extension MV3 manifest
│   ├── background.js             # Main extension background script (tab monitoring)
│   ├── background_simple.js      # Simplified background script
│   ├── background_fixed.js       # Fixed background script
│   ├── popup.html / popup.js     # Extension popup UI
│   ├── popup_simple.html / popup_simple.js
│   ├── blocked.html              # Block redirect page
│   ├── content.js                # Content script injected into pages
│   ├── injection.js              # Injection script
│   ├── manifest_old_backup.json  # Backup manifest
│   ├── manifest_simple.json      # Simple manifest
│   ├── calibrate.py              # Icon generation
│   ├── create_icons.py           # Icon creation script
│   ├── create_simple_icons.py
│   ├── test_extension.py         # Extension testing script
│   ├── FIXES.md                  # Change log
│   ├── INSTALL.md                # Installation guide
│   ├── PRIVACY_JUSTIFICATIONS.md
│   ├── SIMPLE_INSTALL_GUIDE.md
│   ├── test_blocking.html
│   └── icons/                    # Extension icons
│
├── frontend/
│   ├── left/                     # GIF frames (video calibration data)
│   ├── right/                    # GIF frames (video calibration data)
│   ├── index.html               # Main dashboard HTML
│   ├── main.js                    # Frontend initialization
│   ├── dashboard.html            # Dashboard page
│   ├── dashboard.js              # Dashboard logic
│   ├── analytics.html            # Analytics page
│   ├── analytics.js              # Analytics page logic
│   ├── style.css                 # Styles
│   ├── analytics.css             # Analytics styles
│   ├── student.png                # Asset
│   ├── student2.png               # Asset
│   ├── bulb.png                   # Asset
│   ├── dashboard.js.backup
│   ├── test-face-frames.html     # Testing page for face detection frames
│   ├── test_dashboard.html       # Testing dashboard
│   └── SESSION_TROUBLESHOOTING.md
│
├── frontend2/                    # Empty/placeholder directory
│
├── .env                         # Root environment config
├── .npmrc                       # NPM config
├── calibration.json             # Root calibration data
├── electron_package.json        # Electron build config
├── example_requests.py          # API usage examples
├── face_landmarker.task         # MediaPipe model (3.7MB)
├── integration_package.json     # Integration package config
├── README.md                    # Root project README
└── node_modules/                # Shared node_modules
```

### 2. Entry Points

| # | File | Language | Framework | Port | Purpose |
|---|------|----------|-----------|------|---------|
| 1 | `ai-backend/app/main.py` | Python 3.11 | FastAPI + Uvicorn | 8000 | Main production backend |
| 2 | `ai-backend/working_main.py` | Python 3.11 | FastAPI + Uvicorn | 8000 | Working reference/alt entrypoint |
| 3 | `ai-backend/simple_main.py` | Python 3.11 | FastAPI + Uvicorn | 8000 | Simplified test mode |
| 4 | `backend/src/server.js` | Node.js | Express | 4001 | Voice assistant STT/TTS backend |
| 5 | `apps/http/src/index.ts` | TypeScript | Express | 3000 | Minimal HTTP placeholder server |

### 3. Main Application Flow

**Frontend/Extension → AI Backend (FastAPI) → MongoDB**

```
[Browser Extension] --(HTTP POST)--> [/analyze/tab, /analyze/screen, /analyze/focus, /session/*]
    |
    v
[FastAPI Routes] --(Depends)--> [Services Layer]
    |                              ├── ScreenService.analyze_screen()
    |                              ├── FocusService.analyze_focus()
    |                              ├── PostureService.analyze_posture()
    |                              ├── TabService.analyze_tab()
    |                              ├── SessionService.create_session/update_session()
    |                              └── IntelligenceService.process_voice_command()
    |
    v
[AI Detection] --(mock fallback if ai_modules missing)--> [Analysis Results]
    |
    v
[SessionService.record_event()] --> [PostgreSQL SessionEvents]
[SessionService.create_session()] --> [PostgreSQL Sessions]
[TabService._cache_analysis()] --> [MongoDB URL Cache Collection]
```

For the Node.js voice backend:
```
[Frontend/SDK] --> [/listen] --> [STT Placeholder] --> [Dummy Transcript]
[Frontend/SDK] --> [/speak] --> [TTS Placeholder] --> [Dummy Audio URL]
```

### 4. Backend Architecture Diagram (text format)

```
┌─────────────────────────────────────────────────────────────────────┐
│                        CLIENT LAYER                                   │
├─────────────────────────────────────────────────────────────────────┤
│  Browser Extension  │  Next.js Frontend  │  Electron App          │
└────────────┬────────┴──────────┬─────────┴──────────┬──────────────┘
             │                   │                    │
             v                   v                    v
┌─────────────────────────────────────────────────────────────────────┐
│                      API GATEWAY / ENTRY                             │
│                        (FastAPI App)                                 │
├─────────────────────────────────────────────────────────────────────┤
│                    MIDDLEWARE LAYER                                   │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐              │
│  │CORS Middleware│  │RateLimit M/W │  │RequestLogger │              │
│  │ (dynamic     │  │ (per-minute  │  │ (request ID) │              │
│  │  origin)     │  │  limits)     │  │              │              │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘              │
└─────────┼────────────────┼──────────────────┼──────────────────────┘
          │                │                  │
          v                v                  v
┌─────────────────────────────────────────────────────────────────────┐
│                    ROUTING LAYER                                     │
│  /health, /analyze/*, /session/*, /intelligent-assistant/*, /metrics│
├─────────────────────────────────────────────────────────────────────┤
│                    DEPENDENCY INJECTION                              │
│  get_current_user() -> get_current_user() -> verify_clerk_token()   │
│  get_database() -> get_database() -> AsyncIOMotorClient             │
└─────────┬─────────────────────────────────────────────────────────────┘
          │
          v
┌─────────────────────────────────────────────────────────────────────┐
│                   SERVICE LAYER (Business Logic)                      │
│  ScreenAnalysisService  FaceAnalysisService   IntelligenceService     │
│  ScreenService          PostureService      SessionService           │
│  FocusService           TabService (cache)                         │
├─────────────────────────────────────────────────────────────────────┤
│  AI Models (optional): ai_modules.analyzers                         │
│  - analyze_screen_from_b64()                                        │
│  - analyze_focus_from_b64()                                         │
│  - analyze_distraction_from_window()                                │
└─────────┬─────────────────────────────────────────────────────────────┘
          │
          v
┌─────────────────────────────────────────────────────────────────────┐
│                  DATA LAYER (MongoDB via Motor)                       │
│  Collections: sessions, events, url_cache                            │
└─────────────────────────────────────────────────────────────────────┘
```

### 5. Request Flow Diagram

```
Request → CORS Preflight → RateLimitMiddleware → RequestLoggingMiddleware
    → Route Handler (e.g., /analyze/tab)
    → Auth Dependency (optional Clerk JWT)
    → Service Layer (TabService.analyze_tab)
    → Cache Check (MongoDB URL cache)
    → AI Analysis (tab_service or mock)
    → Event Recording (SessionService.record_event)
    → Cache Store (MongoDB URL cache)
    → Response (Pydantic TabAnalysisResponse)
    → Error Handlers (WorkspaceException, general handler)
    → Response Headers (X-Request-ID, X-Process-Time)
```

### 6. Authentication Flow

```
1. Client sends request with Authorization: Bearer <JWT> header
2. Route depends on get_optional_user() or get_current_user()
3. get_current_user() / get_optional_user() calls verify_clerk_token()
4. verify_clerk_token() calls get_jwks() to fetch Clerk JWKS keys
5. JWKS cached for jwks_cache_ttl (default 300 seconds)
6. JWT decoded and verified using python-jose with RS256 algorithm
7. Claims returned (sub = user_id, etc.)
8. If ENABLE_AUTH=false (or no CLERK_JWKS_URL), auth is skipped entirely
```

### 7. Database Flow

```
Startup: main:app lifespan → create_indexes() → AsyncIOMotorClient
    → Creates indexes on sessions, events, url_cache collections

Runtime:
- get_database() returns singleton AsyncIOMotorDatabase
- get_collection() returns specific collection
- MockDatabase used if MONGODB_URL is empty (demo mode)

Collections:
- sessions: user_id, status, start_time indexes
- events: user_id, session_id, timestamp, composite index
- url_cache: expires_at (TTL), url (unique)

Session lifecycle:
- create_session() → insert_one into sessions
- get_session() → find_one by id
- update_session() → update_one with $set
- record_event() → insert_one into events
- get_user_sessions() → find with sort
- get_active_sessions() → find by status="active"

URL cache:
- _get_cached_analysis() → find_one by url
- _cache_analysis() → update_one with $set + upsert
- Expiration handled by MongoDB TTL index on expires_at
```

### 8. External Service Integrations

| Service | Integration Point | Purpose |
|---------|-------------------|---------|
| MongoDB Atlas/Community | `ai-backend/.env` | MONGODB_URL | Persistent storage |
| Clerk | `ai-backend/app/core/auth.py` | CLERK_JWKS_URL, CLERK_JWT_AUDIENCE, CLERK_JWT_ISSUER | JWT Authentication |
| YouTube | `ai-backend/app/services/tab_service.py` | `_is_youtube_url`, `_analyze_youtube` | Educational content detection |
| Vercel | `ai-backend/app/main.py` | `allow_origin_regex` | CORS for deployments |
| Render | `background.js` | `API_BASE` | Production hosting |
| MediaPipe | `face_landmarker.task` | `face_analysis_service.py` | Face mesh/landmark detection |
| OpenCV | `requirements.txt` | `screen_analysis_service.py`, `face_analysis_service.py` | Computer vision |
| Prometheus | `docker-compose.yml` | Metrics scraping | Monitoring |
| Grafana | `docker-compose.yml` | Dashboard visualization | Monitoring |

### 9. Environment Variables Used

See Phase 3 for full table.

### 10. Third-Party APIs Used

| API | Where Used | Purpose |
|-----|-----------|---------|
| Clerk JWKS API | auth.py:43 | Fetch public keys for JWT verification |
| MongoDB Driver API | database.py | Async database operations via Motor |
| Local AI analysis (mock) | screen_service.py, focus_service.py, tab_service.py, posture_service.py | Content classification without external API |

### 11. Scheduled Jobs / Cron Jobs

**None found.** The codebase does not contain any:
- Celery workers
- APScheduler jobs
- cron jobs
- background task schedulers

The only "background" processing is:
- Browser extension alarms (`workspace-tab-check` every 5 seconds) - client-side JavaScript.
- Cache expiration is handled by MongoDB TTL index (no active cleanup needed).
- No queue/worker system (no Redis used for queues currently, only in optional docker-compose).

### 12. Middleware Chain

In `main.py:setup_middleware()`:
```
Order of middleware application:
1. RequestLoggingMiddleware (BaseHTTPMiddleware) - if enable_request_logging
2. RateLimitMiddleware - if enable_rate_limiting (source: __pycache__/rate_limiting.cpython-310.pyc, SOURCE FILE MISSING)
3. CORSMiddleware - if enable_cors (allow_origins, allow_origin_regex, allow_credentials)
4. Error handlers registered (WorkspaceException, Exception)

Plus explicit OPTIONS handler at main.py:160 for dynamic CORS.
```

### 13. Controllers (Route Handlers)

| File | Endpoints | Auth |
|------|-----------|------|
| `health.py` | GET /health, GET /health/detailed | Optional |
| `analyze_screen.py` | POST /analyze/screen | Optional |
| `analyze_focus.py` | POST /analyze/focus | Optional |
| `analyze_tab.py` | POST /analyze/tab | Optional |
| `analyze_posture.py` | POST /analyze/posture | Optional |
| `intelligent_assistant.py` | POST /intelligent-assistant/voice-command, POST /intelligent-assistant/analyze-context, GET /intelligent-assistant/motivation | Optional |
| `session.py` | POST /session/start, GET /session/{id}, PUT /session/{id}/end, GET /session/user/{user_id}, GET /session/focus/current | Mixed (start = optional, others = required) |
| `metrics.py` | GET /metrics, GET /metrics/prometheus, POST /metrics/reset, GET /metrics/health | Required |

### 14. Services

| Service | File | Key Methods | External Deps |
|---------|------|-------------|---------------|
| `ScreenService` | `services/screen_service.py` | `analyze_screen()` | `ai_modules.analyzers` (mock fallback) |
| `FocusService` | `services/focus_service.py` | `analyze_focus()` | `ai_modules.analyzers` (mock fallback) |
| `PostureService` | `services/posture_service.py` | `analyze_posture()` | Pure Python (random mock) |
| `TabService` | `services/tab_service.py` | `analyze_tab()`, `_get_cached_analysis()`, `_cache_analysis()` | `ai_modules.analyzers` (mock fallback), MongoDB |
| `SessionService` | `services/session_service.py` | `create_session()`, `get_session()`, `update_session()`, `get_user_sessions()`, `get_active_sessions()`, `record_event()` | PostgreSQL (SQLAlchemy async) |
| `IntelligenceService` | `services/intelligence_service.py` | `analyze_user_context()`, `process_voice_command()` | None (pure logic) |
| `ScreenAnalysisService` | `services/screen_analysis_service.py` | `analyze_screenshot()`, `extract_text_from_image()`, `classify_content_type()` | cv2, numpy (not in requirements.txt - MISSING DEP) |
| `FaceAnalysisService` | `services/face_analysis_service.py` | `analyze_frame()`, `calculate_eye_aspect_ratio()`, `estimate_gaze_direction()` | cv2, mediapipe (not in requirements.txt - MISSING DEP) |

### 15. Repositories / Database Layer

The application uses the **Motor** (async MongoDB driver) with a **repository pattern embedded in services**.

| Component | File | Purpose |
|-----------|------|---------|
| `database.py` | Connection: `AsyncIOMotorClient`, `get_database()` singleton, demo mode mock |
| Collections | `database.py:105` | `Collections` class: SESSIONS, EVENTS, URL_CACHE |
| Index creation | `database.py:112` | `create_indexes()` on startup |

**MongoDB Collections & Indexes:**

| Collection | Fields Indexed | Notes |
|-----------|---------------|-------|
| `sessions` | `user_id`, `status`, `start_time` | Session lifecycle |
| `events` | `user_id`, `session_id`, `timestamp`, `(user_id, timestamp)` composite | Analysis events |
| `url_cache` | `expires_at` (TTL), `url` (unique) | Auto-expiring tab analysis cache |

### 16. Models / Schemas

**Requests (`models/requests.py`):**
- `BaseRequest` - base class with optional `user_id`, `session_id`
- `VoiceCommandRequest` - `command`, optional `user_context`
- `ScreenAnalyzeRequest` - `screenshot_data` (base64), validated
- `FocusAnalyzeRequest` - `frame_data` (base64), validated
- `TabAnalyzeRequest` - `url`, optional `title`, `timestamp`
- `PostureAnalyzeRequest` - `frame_data` (base64)
- `SessionStartRequest` - `subject`, optional `goal_minutes` (1-480)
- `SessionEndRequest` - `session_id`, `average_focus` (0-100), `scores`, `timeline`, `sites`
- `ExtensionStatsRequest` - `action` (enum), `site`, `duration`
- `BlockSiteRequest` - `site`, `duration` (60-86400)
- `LastEduUrlRequest` - `url` (validated http/https)
- `SimulateBlockRequest` - `site`

**Responses (`models/responses.py`):**
- `BaseResponse` - `success`, `timestamp`
- `AnalysisResult` - `content_type`, `distraction_score`, `focus_score`, `fatigue_score`, `detected_indicators`
- `ScreenAnalysisResponse` - wraps `AnalysisResult`
- `FocusAnalysisResponse` - wraps `AnalysisResult`
- `TabAnalysisResult` - extends `AnalysisResult` + `is_distraction`, `severity`, `site_name`, `warning_level`, `recommended_action`
- `TabAnalysisResponse` - wraps `TabAnalysisResult`
- `PostureAnalysisResult` - `posture_status`, `analysis_timestamp`, `recommendations`
- `PostureAnalysisResponse` - wraps `PostureAnalysisResult`
- `SessionData` - session document model
- `SessionStartResponse`, `SessionGetResponse`, `SessionEndResponse`, `UserSessionsResponse`
- `FocusSessionResponse` - current session status
- `ExtensionStats`, `ExtensionSettings`, `ExtensionStatusResponse`
- `HealthResponse`, `ErrorResponse`, `VoiceAssistantResponse`

### 17. Utilities

| File | Purpose | Used By |
|------|---------|---------|
| `cache.py` | `URLCache` class - get/set/clear methods for MongoDB-backed URL caching | `tab_service.py` |
| `__init__.py` | Empty package marker | Python imports |

### 18. Config Files

| File | Purpose |
|------|---------|
| `ai-backend/.env` | Local dev environment (test mode, demo DB) |
| `ai-backend/.env.example` | Template for all environment variables |
| `ai-backend/Dockerfile` | Multi-stage Python 3.11 slim build |
| `ai-backend/docker-compose.yml` | MongoDB 5.0, Redis 7, Backend, Prometheus, Grafana |
| `ai-backend/requirements.txt` | Python dependencies |
| `ai-backend/turbo.json` | Turborepo task configuration (dev script) |
| `backend/package.json` | Node.js dependencies for voice backend |
| `apps/http/package.json` | TypeScript Express server |
| `apps/http/tsconfig.json` | TypeScript configuration |
| `browser-extension/manifest.json` | Chrome Extension MV3 manifest |
| `calibration.json` | Pre-recorded face landmark data for fatigue/focus/happy/sad/stress states |

---

## PHASE 2 — DEPENDENCY ANALYSIS

### Required Runtimes

| Component | Runtime | Version Required |
|-----------|---------|-----------------|
| AI Backend | Python | 3.11+ |
| Voice Backend | Node.js | 18+ (Express 4.18) |
| HTTP App | Node.js | 18+ (TypeScript) |
| MongoDB | Database | 5.0+ |
| Redis | Cache (optional) | 7+ |

### Node.js Version

- **Node.js**: 18+
- No `.nvmrc` or `engines` field found in package.json
- `backend/package.json` uses Express `^4.18.2`
- `apps/http/package.json` uses Express `^5.2.1` (Express 5)

### Python Version

- **Python**: 3.11+
- `Dockerfile` uses `python:3.11-slim`
- `deploy.py` checks for 3.11+
- `requirements.txt` requires `fastapi==0.104.1`

### Database Requirements

- **MongoDB 5.0+**
- Connection string: `MONGODB_URL=mongodb://localhost:27017`
- Database name: `workspace_ai`
- Collections: `sessions`, `events`, `url_cache`
- Indexes: user_id, status, start_time, timestamp, expires_at (TTL), url (unique)

### Redis Requirements

- **Redis 7+ (optional)**
- Used for: distributed caching (optional enhancement)
- Currently: `REDIS_URL=redis://localhost:6379` in `.env.example`
- **NOT actively used in application code** - the code only uses MongoDB for caching
- Docker compose includes Redis but the app doesn't import/use it

### Queue Requirements

- **None found.** No Celery, RQ, Dramatiq, or any queue library.
- No background job workers required.

### Storage Requirements

- **MongoDB data**: Persistent volume for `mongodb_data`
- **Uploads**: `./uploads:/app/uploads` volume mount
- **Logs**: `./logs:/app/logs` volume mount
- **Redis data**: Persistent volume for `redis_data` (optional)

### External Services

| Service | Purpose | Required? |
|---------|---------|-----------|
| Clerk | Authentication | Optional (can disable with ENABLE_AUTH=false) |
| MongoDB Atlas | Cloud database | Optional (local MongoDB works) |
| Prometheus | Metrics | Optional (monitoring profile in docker-compose) |
| Grafana | Dashboards | Optional (monitoring profile) |

### Exact Installation Commands

```bash
# 1. Python virtual environment and dependencies (AI Backend)
cd ai-backend
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt

# 2. Node.js dependencies (Voice Backend)
cd ../backend
npm install

# 3. Start MongoDB (local)
mongod
# OR Docker:
docker run -d -p 27017:27017 --name workspace-mongodb mongo:5.0

# 4. Start AI Backend
cd ../ai-backend
cp .env.example .env
# Edit .env with your configuration
python app/main.py
# OR: uvicorn app.main:app --reload --port 8000

# 5. Start Voice Backend (if needed)
cd ../backend
npm run dev
# Listens on port 4001
```

---

## PHASE 3 — ENVIRONMENT VARIABLES AUDIT

### Full Environment Variable Table

| Variable Name | Where Used | Required/Optional | Purpose | Example Value Format |
|---------------|------------|-------------------|---------|---------------------|
| `DEBUG` | config.py:20 | Optional (default false) | Enable/disable debug mode | `true`, `false` |
| `PYTHON_PORT` | config.py:21 | Optional (default 8000) | Port for FastAPI server | `8000` |
| `MONGODB_URL` | config.py:24 | Required (or empty for demo) | MongoDB connection string | `mongodb://user:pass@host:port/db` |
| `MONGODB_DB_NAME` | config.py:25 | Optional (default workspace_ai) | MongoDB database name | `workspace_ai` |
| `CLERK_JWKS_URL` | config.py:28 | Optional | Clerk JWKS endpoint for JWT | `https://domain.clerk.accounts.dev/.well-known/jwks.json` |
| `CLERK_JWT_AUDIENCE` | config.py:29 | Optional | JWT audience claim | `your-audience` |
| `CLERK_JWT_ISSUER` | config.py:30 | Optional | JWT issuer claim | `https://domain.clerk.accounts.dev` |
| `FRONTEND_URL` | config.py:33 | Optional | CORS origins | `http://localhost:3000` |
| `FRONTEND_VERCEL_URL` | config.py:34 | Optional | Vercel deployment URL | `https://app.vercel.app` |
| `ALLOWED_ORIGINS` | config.py:35 | Optional | Static CORS origins list | JSON array |
| `DEFAULT_EDU_URL` | config.py:46 | Optional | Default educational URL | YouTube embed URL |
| `URL_CACHE_TTL` | config.py:51 | Optional (default 60) | URL cache TTL in seconds | `60` |
| `JWKS_CACHE_TTL` | config.py:52 | Optional (default 300) | JWKS cache TTL in seconds | `300` |
| `ENABLE_RATE_LIMITING` | config.py:55 | Optional (default true) | Enable rate limiting | `true`, `false` |
| `RATE_LIMIT_REQUESTS_PER_MINUTE` | config.py:56 | Optional (default 100) | Global rate limit | `100` |
| `ANALYSIS_RATE_LIMIT_PER_MINUTE` | config.py:57 | Optional (default 30) | Analysis endpoint rate limit | `30` |
| `AUTH_RATE_LIMIT_PER_5MIN` | config.py:58 | Optional (default 10) | Auth failure rate limit | `10` |
| `LOG_LEVEL` | config.py:61 | Optional (default INFO) | Logging level | `INFO`, `DEBUG` |
| `ENABLE_REQUEST_LOGGING` | config.py:62 | Optional (default false) | Enable request logging | `true`, `false` |
| `MAX_CONCURRENT_ANALYSES` | config.py:65 | Optional (default 10) | Max concurrent AI analyses | `10` |
| `ANALYSIS_TIMEOUT_SECONDS` | config.py:66 | Optional (default 30) | Analysis timeout | `30` |
| `ENABLE_CORS` | config.py:69 | Optional (default true) | Enable CORS | `true`, `false` |
| `ENABLE_AUTH` | config.py:70 | Optional (default true) | Enable auth globally | `true`, `false` |
| `ENABLE_METRICS` | config.py:73 | Optional (default false) | Enable metrics endpoints | `true`, `false` |
| `METRICS_PORT` | config.py:74 | Optional | Metrics port | `9090` |
| `REDIS_URL` | .env.example:14 | Optional | Redis URL (not used in code) | `redis://localhost:6379` |
| `ENVIRONMENT` | .env.example:69 | Optional | Deployment environment | `production`, `development` |
| `SENTRY_DSN` | .env.example:70 | Optional | Sentry error tracking | `https://xxx@sentry.io/xxx` |
| `PORT` | server.js:32 (backend/) | Optional (default 4001) | Port for Node.js voice server | `4001` |

### MISSING INFORMATION REQUIRED FROM OWNER

1. **CLERK_JWKS_URL**
   - Needed in: `ai-backend/app/core/auth.py:43`
   - Purpose: Fetch Clerk public keys for JWT verification
   - Status: Need owner Clerk domain credentials

2. **CLERK_JWT_AUDIENCE**
   - Needed in: `ai-backend/app/core/auth.py:85`
   - Purpose: Validate JWT audience claim
   - Status: Need owner's Clerk JWT audience value

3. **CLERK_JWT_ISSUER**
   - Needed in: `ai-backend/app/core/auth.py:86`
   - Purpose: Validate JWT issuer claim
   - Status: Need owner's Clerk JWT issuer URL

4. **MONGODB_URL** (Production)
   - Needed in: `ai-backend/app/core/database.py:69`
   - Purpose: MongoDB connection string for production
   - Status: Current value in config.py contains hardcoded credentials (see security note)
   - Note: Current default `mongodb+srv://kbharat84265:SjgpL1UbSskmfFBO@cluster0.tfyruuc.mongodb.net/workspaceai` appears to be committed credentials

5. **SENTRY_DSN**
   - Needed in: `.env.example` (referenced but not actively used in code)
   - Purpose: Error tracking integration
   - Status: Not currently implemented in code; placeholder in .env.example

---

## PHASE 4 — DATABASE REVERSE ENGINEERING

### Database Type

- **MongoDB** (NoSQL document database)
- **Driver**: Motor (async Python driver for MongoDB)
- **Version**: 5.0+

### ORM Used

- No traditional ORM. Uses Motor directly (ODM-like pattern).
- Pydantic models used for request/response validation, not for MongoDB document schema.
- Documents stored as Python dicts via Motor's API.

### Models

The database stores two types of documents:

1. **Sessions** (in `sessions` collection)
2. **Events** (in `events` collection)
3. **URL Cache** (in `url_cache` collection)

### ER Diagram (Text Version)

```
┌─────────────────────────────────────────────────────────────────┐
│                        SESSIONS Collection                       │
├─────────────────────────────────────────────────────────────────┤
│ {                                                               │
│   id: String (PK)        ← "session_{timestamp}"                │
│   user_id: String        ← Indexed                              │
│   subject: String                                              │
│   goal_minutes: Integer                                         │
│   status: String         ← "active", "completed"  (Indexed)    │
│   start_time: String     ← ISO date string (Indexed)            │
│   end_time: String?                                          │
│   average_focus: Float                                          │
│   scores: [Float]                                               │
│   timeline: [{timestamp, event}]?                               │
│   sites: [{url, title, time_spent}]?                           │
│ }                                                               │
└─────────────────────────────────────────────────────────────────┘
       │ 1
       │
       │ N (one session has many events)
       ▼
┌─────────────────────────────────────────────────────────────────┐
│                        EVENTS Collection                          │
├─────────────────────────────────────────────────────────────────┤
│ {                                                               │
│   _id: ObjectId (PK)                                            │
│   session_id: String      ← Indexed (ref to sessions.id)        │
│   user_id: String         ← Indexed                              │
│   type: String            ← "screen_analysis", "tab_analysis",  │
│                            ← "focus_analysis", "posture_analysis"│
│   content_type: String    ← "educational", "neutral",            │
│                            ← "high_distraction"                  │
│   distraction_score: Float (0-100)                              │
│   focus_score: Float?     (0-100)                                │
│   fatigue_score: Float?   (0-100)                                │
│   timestamp: String       ← ISO date string (Indexed)            │
│ }                                                               │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│                        URL_CACHE Collection                      │
├─────────────────────────────────────────────────────────────────┤
│ {                                                               │
│   _id: ObjectId (PK)                                            │
│   url: String          ← Unique index                          │
│   result: {TabAnalysisResult}  ← Serialized Pydantic model     │
│   expires_at: String    ← TTL index (auto-delete)              │
│ }                                                               │
└─────────────────────────────────────────────────────────────────┘
       │ 1
       │ references cached results
       ▼
[TabService._get_cached_analysis() → find_one({"url": url})]
```

### Relationships

| From | To | Type | Cardinality | Implementation |
|------|----|------|-------------|----------------|
| sessions | events | One-to-Many | 1 → N | `events.session_id` references `sessions.id` |
| sessions | users | Many-to-One (implicit) | N → 1 | `sessions.user_id` stored as plain string (no User collection) |
| url_cache | - | Standalone | N/A | TTL-based cache, no references |

### Entity Explanations

#### User
- **Not a MongoDB collection.**
- `user_id` is a string stored on sessions and events documents.
- In production, user identity comes from **Clerk JWT claims** (`sub` field).
- In `session.py:47`: `user_id = current_user.get("sub")` or falls back to `request.user_id` or "guest".

#### Session
- **Collection:** `sessions`
- **Purpose:** Track study/focus session lifecycle.
- **Lifecycle:** Created via POST `/session/start` → stored in DB → Events recorded against it → Updated via PUT `/session/{id}/end` → status changes to "completed".
- **Key fields:** `id`, `user_id`, `subject`, `goal_minutes`, `status`, `start_time`, `end_time`, `average_focus`, `scores`, `timeline`, `sites`.
- **Indexes:** `user_id`, `status`, `start_time`.

#### Focus Logs (Events)
- **Collection:** `events`
- **Purpose:** Records all analysis events (screen, focus, posture, tab, face).
- **Written by:** `SessionService.record_event()` called from each analyze route.
- **Key fields:** `session_id`, `user_id`, `type`, `content_type`, `distraction_score`, `focus_score`, `fatigue_score`, `timestamp`.
- **Indexes:** `user_id`, `session_id`, `timestamp`, composite `(user_id, timestamp)`.

#### Timetable
- **Not implemented.** No timetable entity, collection, or endpoint exists in the codebase.

#### Analytics
- **Not a collection.** Analytics functionality is provided through:
  - The `events` collection (raw event data)
  - The `metrics` endpoints in `metrics.py`
  - The `MetricsCollector` in `core/metrics.py` (in-memory, not persisted)
- No aggregation pipeline for analytics exists currently.

#### Distraction Tracking
- **Implicit.** Distraction tracking is done through:
  - Tab analysis (`TabService` — keyword matching for distraction sites)
  - Focus analysis (`FocusService` — mock-based attention scoring)
  - Screen analysis (`ScreenService` — content classification)
  - All results recorded as events in `events` collection with `content_type` and `distraction_score`.

#### URL Cache
- **Collection:** `url_cache`
- **Purpose:** Cache tab analysis results to avoid re-analyzing same URLs.
- **TTL:** 60 seconds (configurable via `URL_CACHE_TTL`).
- **Indexes:** `expires_at` (TTL auto-delete), `url` (unique).

---

## PHASE 5 — API DOCUMENTATION

### Base URL
```
Production: https://backend-workspace-vccb.onrender.com
Local:      http://localhost:8000
```

### Authentication
- **Most endpoints**: Optional Bearer JWT (Clerk)
- **Session GET/END, User sessions, Metrics**: Require Bearer JWT
- **Voice assistant**: No auth (separate Express backend)

### 1. Health Check

#### GET /health
- **Purpose**: Basic health check
- **Authentication**: None
- **Response** (200):
```json
{
  "status": "ok",
  "python": true,
  "time": "2024-01-15T10:30:00.000Z"
}
```

#### GET /health/detailed
- **Purpose**: Health check with database connectivity test
- **Authentication**: None
- **Dependencies**: `get_database()`
- **Response** (200):
```json
{
  "status": "ok",
  "python": true,
  "time": "2024-01-15T10:30:00.000Z"
}
```
- **Errors** (503): Database connection failed

### 2. Screen Analysis

#### POST /analyze/screen
- **Purpose**: Analyze screen content from base64 screenshot
- **Authentication**: Optional (Bearer JWT)
- **Request Body**:
```json
{
  "screenshot_data": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...",
  "user_id": "user_123",
  "session_id": "session_456"
}
```
- **Response** (200):
```json
{
  "success": true,
  "analysis_type": "screen",
  "user_id": "user_123",
  "session_id": "session_456",
  "result": {
    "content_type": "educational",
    "distraction_score": 15.5,
    "focus_score": 84.5,
    "fatigue_score": null,
    "detected_indicators": ["text_content", "structured_layout"]
  },
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```
- **Errors** (400): Invalid screenshot data
- **Errors** (500): Screen analysis failed

### 3. Focus Analysis

#### POST /analyze/focus
- **Purpose**: Analyze user focus from video frame (face/eye tracking)
- **Authentication**: Optional (Bearer JWT)
- **Request Body**:
```json
{
  "frame_data": "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ...",
  "user_id": "user_123",
  "session_id": "session_456"
}
```
- **Response** (200):
```json
{
  "success": true,
  "analysis_type": "focus",
  "user_id": "user_123",
  "session_id": "session_456",
  "result": {
    "content_type": "neutral",
    "distraction_score": 25.0,
    "focus_score": 75.0,
    "fatigue_score": 30.0,
    "detected_indicators": ["eye_contact", "upright_posture"]
  },
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```
- **Errors** (400): Invalid frame data
- **Errors** (500): Focus analysis failed

### 4. Tab Analysis

#### POST /analyze/tab
- **Purpose**: Analyze browser tab content for educational vs distraction classification
- **Authentication**: Optional (Bearer JWT)
- **Request Body**:
```json
{
  "url": "https://www.youtube.com/watch?v=QiKZtWA7rJc",
  "title": "Calculus 1 - Derivatives Explained",
  "timestamp": 1705316200
}
```
- **Response** (200):
```json
{
  "success": true,
  "analysis_type": "browser_tab",
  "result": {
    "content_type": "educational",
    "distraction_score": 5.0,
    "focus_score": 95.0,
    "fatigue_score": null,
    "is_distraction": false,
    "severity": "low",
    "site_name": "youtube.com",
    "warning_level": "none",
    "recommended_action": "none",
    "detected_indicators": ["youtube_educational_content"]
  },
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```
- **Errors** (400): URL validation failed
- **Errors** (500): Tab analysis failed

### 5. Posture Analysis

#### POST /analyze/posture
- **Purpose**: Analyze user posture from video frame
- **Authentication**: Optional (Bearer JWT)
- **Request Body**:
```json
{
  "frame_data": "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQ...",
  "user_id": "user_123",
  "session_id": "session_456"
}
```
- **Response** (200):
```json
{
  "success": true,
  "analysis_type": "posture",
  "user_id": "user_123",
  "session_id": "session_456",
  "result": {
    "posture_status": "good",
    "analysis_timestamp": "2024-01-15T10:30:00.000Z",
    "recommendations": []
  },
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```
- **Errors** (400): Invalid frame data
- **Errors** (500): Posture analysis failed

### 6. Intelligent Assistant

#### POST /intelligent-assistant/voice-command
- **Purpose**: Process voice command with AI-powered contextual response
- **Authentication**: Optional (Bearer JWT)
- **Request Body**:
```json
{
  "command": "start session",
  "user_context": {
    "focus_level": 75,
    "fatigue_level": 20
  }
}
```
- **Response** (200):
```json
{
  "success": true,
  "response": "🚀 Session started! Focus mode activated.",
  "action": "start_session",
  "motivation": "Let us make this session count! 🎯",
  "user_state": "normal_focus",
  "insights": [],
  "recommendations": [],
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```

#### POST /intelligent-assistant/analyze-context
- **Purpose**: Analyze user context for coaching recommendations
- **Authentication**: Optional
- **Request Body**: `dict` (arbitrary user context)
- **Response** (200): `VoiceAssistantResponse`

#### GET /intelligent-assistant/motivation
- **Purpose**: Get a motivational message
- **Authentication**: Optional
- **Response** (200): `VoiceAssistantResponse`

### 7. Session Management

#### POST /session/start
- **Purpose**: Start a new study session
- **Authentication**: Optional
- **Request Body**:
```json
{
  "subject": "Calculus Study",
  "goal_minutes": 120,
  "user_id": "user_123"
}
```
- **Response** (200):
```json
{
  "success": true,
  "data": {
    "session": {
      "id": "session_1705316200000",
      "user_id": "user_123",
      "subject": "Calculus Study",
      "goal_minutes": 120,
      "status": "active",
      "start_time": "2024-01-15T10:30:00.000Z",
      "end_time": null,
      "average_focus": 0.0,
      "scores": [],
      "timeline": [],
      "sites": []
    }
  },
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```
- **Errors** (400): Missing subject or user_id
- **Errors** (500): Session creation failed

#### GET /session/{session_id}
- **Purpose**: Retrieve session by ID
- **Authentication**: Required (Bearer JWT) — user must own the session
- **Response** (200): `SessionGetResponse`
- **Errors** (403): Access denied (not session owner)
- **Errors** (404): Session not found
- **Errors** (500): Retrieval failed

#### PUT /session/{session_id}/end
- **Purpose**: End session with results
- **Authentication**: Required (Bearer JWT)
- **Request Body**:
```json
{
  "session_id": "session_1705316200000",
  "average_focus": 78.5,
  "scores": [85.0, 75.0, 80.0, 90.0, 70.0],
  "timeline": [{"timestamp": "...", "event": "session_start"}, ...],
  "sites": [{"url": "...", "title": "...", "time_spent": 1800}]
}
```
- **Response** (200): `SessionEndResponse` (status = "completed")
- **Errors** (400): Invalid scores or average_focus out of range
- **Errors** (403): Access denied
- **Errors** (404): Session not found
- **Errors** (500): Update failed

#### GET /session/user/{user_id}
- **Purpose**: Get all sessions for a user
- **Authentication**: Required (Bearer JWT) — only own sessions
- **Response** (200):
```json
{
  "success": true,
  "data": {
    "sessions": [SessionData, ...]
  },
  "timestamp": "..."
}
```
- **Errors** (403): Access denied
- **Errors** (500): Retrieval failed

#### GET /session/focus/current
- **Purpose**: Get current active focus session
- **Authentication**: None
- **Response** (200): `FocusSessionResponse`
- **Errors** (500): Retrieval failed

### 8. Metrics

#### GET /metrics
- **Purpose**: Get application metrics summary
- **Authentication**: Required (Bearer JWT)
- **Response** (200): Metrics dictionary with requests, analysis, sessions, performance, errors

#### GET /metrics/prometheus
- **Purpose**: Prometheus-format metrics
- **Authentication**: Required (Bearer JWT)
- **Response** (200): Plain text Prometheus metrics
- **Content-Type**: `text/plain`

#### POST /metrics/reset
- **Purpose**: Reset all metrics (admin)
- **Authentication**: Required
- **Response** (200): `{"message": "Metrics reset successfully"}`

#### GET /metrics/health
- **Purpose**: Health status of metrics system
- **Authentication**: None
- **Response** (200): `{"status": "healthy/degraded/unhealthy", "error_rate": ..., "avg_response_time": ..., "uptime_seconds": ...}`

### 9. Voice Assistant (Node.js Backend on port 4001)

#### POST /listen
- **Purpose**: Receive audio blob, return (placeholder) transcript
- **Authentication**: None
- **Content-Type**: multipart/form-data (audio file upload via multer)
- **Response** (200):
```json
{
  "transcript": "This is a placeholder transcript."
}
```

#### POST /speak
- **Purpose**: Text-to-speech (placeholder)
- **Authentication**: None
- **Request Body**:
```json
{
  "text": "Hello world"
}
```
- **Response** (200):
```json
{
  "audioUrl": "https://dummy-tts.example.com/audio?text=Hello%20world"
}
```

#### GET /health
- **Purpose**: Health check for Node.js backend
- **Response** (200): `{"status": "ok"}`

---

## PHASE 6 — RUNTIME SETUP

### SETUP_CHECKLIST.md

```markdown
# WorkSpace Backend — Local Setup Checklist

## Prerequisites

1. **Python 3.11+**
   - Download from: https://www.python.org/downloads/
   - Verify: `python --version` (should show 3.11+)

2. **Node.js 18+**
   - Download from: https://nodejs.org/
   - Verify: `node --version` (should show v18+)

3. **MongoDB 5.0+**
   - Option A (Docker): `docker run -d -p 27017:27017 --name mongodb mongo:5.0`
   - Option B (Local): https://www.mongodb.com/docs/manual/installation/
   - Option C (Atlas): Create MongoDB Atlas cluster, get connection string

4. **Redis 7+ (optional)**
   - Option A (Docker): `docker run -d -p 6379:6379 --name redis redis:7-alpine`
   - Option B (Local): https://redis.io/docs/getting-started/

## Setup Steps (Numbered)

### Step 1: Clone the repository

```bash
git clone <your-repo-url>
cd "Workspace backend/Workspace-new"
```

### Step 2: Set up AI Backend (Python/FastAPI)

```bash
cd ai-backend

# Create virtual environment
python -m venv venv

# Activate (Windows)
venv\Scripts\activate
# Activate (Unix/Mac)
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Configure environment
cp .env.example .env
# Edit .env:

# For development (no auth, demo mode):
DEBUG=true
ENABLE_AUTH=false
MONGODB_URL=    # Leave empty for demo/mode

# For production:
# - Set MONGODB_URL to your MongoDB connection string
# - Set CLERK_JWKS_URL, CLERK_JWT_AUDIENCE, CLERK_JWT_ISSUER
# - Set FRONTEND_URL to your frontend URL
# - Set DEBUG=false
# - Set ENABLE_AUTH=true
```

### Step 3: Start MongoDB (if not already running)

```bash
# Using Docker
docker run -d -p 27017:27017 --name workspace-mongodb mongo:5.0

# Verify
mongo --eval "db.runCommand({ping: 1})"
```

### Step 4: Start AI Backend

```bash
cd ai-backend

# Option A: Run directly
python app/main.py

# Option B: Run with uvicorn (development with auto-reload)
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload

# Option C: Run working reference implementation (if main.py has import issues)
python working_main.py

# Option D: Run simple test mode
python simple_main.py

# Verify: curl http://localhost:8000/health
# Should return: {"status": "ok", "python": true, "time": "..."}
```

### Step 5: Run Database Migrations (Index Creation)

The application automatically creates indexes on startup via the `lifespan` handler.
No separate migration command is needed.

If you want to run manually:
```bash
python -c "
import asyncio
from app.core.database import create_indexes
asyncio.run(create_indexes())
"
```

### Step 6: (Optional) Set up Node.js Voice Backend

```bash
cd backend
npm install
npm run dev
# Listens on port 4001
# Endpoints: GET /health, POST /listen, POST /speak
```

### Step 7: (Optional) Set up Redis

Redis is included in docker-compose but not actively used by the application code.
If you want to enable it for future features:

```bash
docker run -d -p 6379:6379 --name workspace-redis redis:7-alpine
```

### Step 8: (Optional) Run Tests

```bash
cd ai-backend
python test_backend.py
# This requires the server to be running on localhost:8000
```

### Step 9: Verify Everything Works

```bash
# Check AI backend health
curl http://localhost:8000/health

# Check screen analysis
curl -X POST http://localhost:8000/analyze/screen \
  -H "Content-Type: application/json" \
  -d '{"screenshot_data": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "user_id": "test"}'

# Check tab analysis
curl -X POST http://localhost:8000/analyze/tab \
  -H "Content-Type: application/json" \
  -d '{"url": "https://youtube.com/watch?v=123", "title": "Python Tutorial for Beginners"}'

# Check root endpoint
curl http://localhost:8000/
```

### Step 10: Access API Documentation (Debug Mode Only)

If `DEBUG=true`:
- Swagger UI: http://localhost:8000/docs
- ReDoc: http://localhost:8000/redoc

## Docker Deployment (Alternative)

```bash
# Full stack with MongoDB, Redis, Prometheus, Grafana
cd ai-backend
docker-compose up -d

# With monitoring stack
docker-compose --profile monitoring up -d

# View logs
docker-compose logs -f backend

# Backend exposed on: http://localhost:8000
# MongoDB on: localhost:27017
# Redis on: localhost:6379 (if started)
# Prometheus on: http://localhost:9090
# Grafana on: http://localhost:3000 (admin/admin)
```

## Seeders

**No seed data or seeder files exist in the repository.**

## Queue Workers / Background Jobs

**None required.** The application does not use any queue system.
Browser extension polling is client-side (JavaScript alarms).

## Common Issues & Troubleshooting

1. **Import errors on main.py**
   - The hard-coded path `sys.path.append('/Users/user/bharat/workspace/ai-backend')` on line 18
     is wrong and will cause an import error.
   - **Fix**: This path should be replaced with the actual local path, or better,
     removed entirely since Python usually handles package-relative imports correctly.
   - **Workaround**: Use `working_main.py` instead which has proper path handling.

2. **Missing rate_limiting.py source**
   - `main.py` imports `RateLimitMiddleware` from `app.core.rate_limiting`
   - Only `rate_limiting.cpython-310.pyc` exists in `__pycache__/`
   - **Fix needed**: The source file `rate_limiting.py` is missing.

3. **Missing ai_modules package**
   - Services import from `ai_modules.analyzers` but this package doesn't exist
   - Mock implementations are used as fallback — this is expected for development.

4. **Hardcoded MongoDB credentials**
   - `config.py:24` has a default MongoDB URL with credentials in plaintext

5. **Missing computer vision dependencies**
   - `screen_analysis_service.py` and `face_analysis_service.py` import `cv2` and
     `mediapipe` which are NOT in `requirements.txt`
   - These are currently unused by the route handlers (which use the simpler
     `screen_service.py` and `focus_service.py` that have mock fallbacks)
```

---

## PHASE 7 — CONNECTION MAPPING

### Dependency Graph

```
Frontend/Extension
    │
    ├── HTTP requests to:
    │   ├── POST /analyze/tab
    │   ├── POST /analyze/screen  
    │   ├── POST /analyze/focus
    │   ├── POST /analyze/posture
    │   ├── POST /session/start
    │   ├── GET /session/{id}
    │   ├── PUT /session/{id}/end
    │   ├── POST /intelligent-assistant/voice-command
    │   └── GET /session/focus/current
    │
    v
API Routes (main.py)
    │
    ├── health.py → HealthResponse
    ├── analyze_screen.py → ScreenService.analyze_screen() → SessionService.record_event()
    ├── analyze_focus.py → FocusService.analyze_focus() → SessionService.record_event()
    ├── analyze_tab.py → TabService.analyze_tab() → SessionService.record_event()
    ├── analyze_posture.py → PostureService.analyze_posture() → SessionService.record_event()
    ├── intelligent_assistant.py → IntelligenceService.process_voice_command()
    ├── session.py → SessionService.create_session() / get_session() / update_session()
    └── metrics.py → MetricsCollector.get_metrics_summary()
    │
    v
Services Layer
    │
    ├── screen_service.py → analyze_screen_from_b64() [ai_modules OR mock]
    ├── focus_service.py → analyze_focus_from_b64() [ai_modules OR mock]
    ├── posture_service.py → _mock_posture_detection() [random]
    ├── tab_service.py → 
    │   ├── analyze_distraction_from_window() [ai_modules OR mock]
    │   ├── _get_cached_analysis() → get_database() → MongoDB url_cache
    │   └── _cache_analysis() → get_database() → MongoDB url_cache
    ├── session_service.py → get_database() → MongoDB sessions/events
    ├── intelligence_service.py → (pure logic, no external deps)
    ├── screen_analysis_service.py → cv2, numpy [MISSING DEPS]
    └── face_analysis_service.py → cv2, mediapipe [MISSING DEPS]
    │
    v
Database Layer
    │
    └── get_database() → AsyncIOMotorClient (MongoDB)
        ├── sessions collection (create_indexes, insert, find, update)
        ├── events collection (insert_one, find)
        └── url_cache collection (find_one, update_one with TTL)
```

### Socket Events Flow

**None found.** The backend does not implement WebSocket or Socket.IO handlers.
The browser extension uses HTTP polling (alarms API every 5 seconds) rather than sockets.

### AI Features Flow

```
Frontend (browser extension / dashboard)
    │
    ├── POST /analyze/screen (screenshot data)
    │   └── screen_service.py → analyze_screen_from_b64()
    │       (uses ai_modules if available, else mock based on image size)
    │
    ├── POST /analyze/focus (video frame)
    │   └── focus_service.py → analyze_focus_from_b64()
    │       (uses ai_modules if available, else mock based on frame size)
    │
    ├── POST /analyze/tab (url + title)
    │   └── tab_service.py → 
    │       1. Check cache (MongoDB url_cache)
    │       2. If frontend/localhost → educational (score 0)
    │       3. If YouTube → _analyze_youtube() with keyword matching
    │       4. Else → analyze_distraction_from_window() [ai_modules OR mock]
    │       5. Cache result in MongoDB
    │
    ├── POST /analyze/posture (video frame)
    │   └── posture_service.py → _mock_posture_detection() (random based on size)
    │
    └── POST /intelligent-assistant/voice-command
        └── intelligence_service.py → process_voice_command()
            (keyword matching for session control, status, motivation)
```

### File Breakage Analysis

#### ai-backend/app/main.py
- **Direct dependencies**: config.py, database.py, errors.py, rate_limiting.py (MISSING), logging.py, all route files
- **Indirect dependencies**: auth.py, metrics_collector, all services
- **If changed**: Application startup, middleware chain, route registration will break

#### ai-backend/app/core/config.py
- **Direct dependencies**: pydantic_settings.BaseSettings
- **Indirect dependencies**: Everything that calls `get_settings()`
- **If changed**: All services, auth, database, middleware break

#### ai-backend/app/core/database.py
- **Direct dependencies**: motor.AsyncIOMotorClient, config.py
- **Indirect dependencies**: All services that call `get_database()` or `get_collection()`
- **If changed**: All database operations break

#### ai-backend/app/core/auth.py
- **Direct dependencies**: python-jose (jwt), requests, config.py
- **Indirect dependencies**: Any route using `get_current_user` or `get_optional_user`
- **If changed**: Authentication on session/metrics endpoints breaks

#### ai-backend/app/api/routes/*.py
- **Direct dependencies**: Respective services, models, auth
- **Indirect dependencies**: database, config
- **If changed**: Specific endpoint behavior breaks, but others continue

#### ai-backend/app/services/tab_service.py
- **Direct dependencies**: database.py, config.py, responses.py
- **Indirect dependencies**: cache.py (uses get_collection), session_service.py
- **If changed**: Tab analysis breaks, URL caching breaks

#### ai-backend/app/services/session_service.py
- **Direct dependencies**: database.py, models/responses.py
- **Indirect dependencies**: All analysis routes (they call record_event)
- **If changed**: Session creation/update/all event recording breaks

#### backend/src/server.js
- **Direct dependencies**: express, cors, multer
- **Indirect dependencies**: None (standalone Express app)
- **If changed**: Voice assistant endpoints on port 4001 break

---

## PHASE 8 — WORKSPACE FEATURE MAPPING

### 1. Authentication
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Clerk JWT Auth | auth.py | None (JWT-based) | All /session/* (except /start), /metrics/* | Clerk JWKS API |
| Optional Auth | auth.py, get_optional_user | None | /health, /analyze/*, /intelligent-assistant/*, /session/focus/current | None |

### 2. User Profiles
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Implicit (no profile entity) | session_service.py | sessions (user_id field), events (user_id field) | /session/start, /session/user/{user_id} | Clerk (user_id from JWT sub claim) |

### 3. Timetable System
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| **NOT IMPLEMENTED** | None | None | None | None |

### 4. Focus Sessions
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Session lifecycle | session_service.py, session.py | sessions, events | POST /session/start, PUT /session/{id}/end, GET /session/{id}, GET /session/focus/current | Clerk (auth) |
| Focus analysis | focus_service.py, analyze_focus.py | events (focus_analysis events) | POST /analyze/focus | None (mock fallback) |
| Focus metrics | metrics.py, metrics_service | None (in-memory) | GET /metrics | None |

### 5. Screen Monitoring
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Screen analysis | screen_service.py, analyze_screen.py | events (screen_analysis events) | POST /analyze/screen | ai_modules (optional), CV (optional) |
| Advanced screen analysis | screen_analysis_service.py | None | Not wired to routes | cv2, numpy (MISSING from requirements) |

### 6. Screenshot Processing
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Base64 image input | requests.py (ScreenAnalyzeRequest) | None | POST /analyze/screen | None (mock classification) |
| Face/landmark analysis | face_analysis_service.py, calibration.py | None | Not wired to routes | MediaPipe, cv2 (MISSING from requirements) |

### 7. Distraction Detection
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Tab classification | tab_service.py, analyze_tab.py | url_cache (cache) | POST /analyze/tab | YouTube API (keyword matching, not API) |
| YouTube educational detection | tab_service.py (_analyze_youtube) | None | POST /analyze/tab | None |
| Distraction keywords | tab_service.py and working_main.py | None | POST /analyze/tab | None |
| Browser extension blocking | background.js | None | Client-side only | Backend API |

### 8. Analytics
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Event tracking | session_service.py (record_event) | events | POST /analyze/* (auto-records events) | None |
| Metrics collection | core/metrics.py | None (in-memory) | GET /metrics, GET /metrics/prometheus | Prometheus (optional, docker) |
| Session analytics | session_service.py | sessions | GET /session/user/{id} | None |
| Productivity insights | intelligence_service.py | None | GET /intelligent-assistant/motivation, POST /intelligent-assistant/analyze-context | None |

### 9. Reports
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| **NOT IMPLEMENTED** | None | None | None | None |

### 10. Notifications
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Browser notifications | background.js (chrome.notifications.create) | None | Client-side | None (extension API) |
| **Backend has no notification system** | | | | |

### 11. Voice Assistant
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Voice command processing | intelligence_service.py, intelligent_assistant.py | None | POST /intelligent-assistant/voice-command, GET /intelligent-assistant/motivation, POST /intelligent-assistant/analyze-context | None (keyword-based) |
| Voice backend (separate) | backend/src/server.js | None | POST /listen, POST /speak | None (placeholder) |

### 12. AI Features
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Contextual AI assistant | intelligence_service.py | None | /intelligent-assistant/* | None (rules-based) |
| Tab analysis (AI keyword matching) | tab_service.py | url_cache | POST /analyze/tab | None |
| Screen analysis (AI mock) | screen_service.py | None | POST /analyze/screen | ai_modules (optional) |
| Focus analysis (AI mock) | focus_service.py | None | POST /analyze/focus | ai_modules (optional) |
| Posture analysis (mock) | posture_service.py | None | POST /analyze/posture | None |
| Face analysis (MediaPipe) | face_analysis_service.py | None | Not wired to routes | MediaPipe (MISSING from deps) |

### 13. Admin Tools
| Component | Files | DB Tables | Endpoints | External Services |
|-----------|-------|-----------|-----------|-------------------|
| Metrics reset | metrics.py | None | POST /metrics/reset | None |
| **LIMITED** — only metrics reset exists | | | | |

---

## PHASE 9 — SECURITY AUDIT

### SECURITY_REPORT.md

```markdown
# WorkSpace AI Backend — Security Audit Report

**Date**: 2026-09-22  
**Scope**: ai-backend/, backend/, browser-extension/, apps/

---

## 1. Authentication

### Status: WEAK / OPTIONAL BY DEFAULT

**Findings:**

1. **Authentication is optional by default** (config.py:70, `enable_auth: bool = True`)
   - If `CLERK_JWKS_URL` is not set, ALL endpoints run without authentication
   - The `.env` test file explicitly disables auth: `ENABLE_AUTH=false`

2. **Hardcoded production Clerk URL in source code** (config.py:24)
   - `mongodb_url` default contains MongoDB Atlas credentials (see credentials issue)
   - This is a MongoDB credential leak, not Clerk

3. **Clerk JWT verification uses RS256**
   - `jwt.decode()` from `python-jose` verifies issuer and audience
   - Properly checks `Authorization: Bearer` header format

4. **Optional auth pattern**
   - Analysis endpoints use `get_optional_user` (returns None if not authenticated)
   - Session endpoints use `get_current_user` (raises 401 if not authenticated)
   - This is a reasonable pattern for public AI APIs but requires careful endpoint-by-endpoint review

### Recommendations:
- Set `ENABLE_AUTH=true` and configure Clerk in production
- Consider requiring auth for all analysis endpoints to prevent abuse
- Rotate the exposed MongoDB Atlas credentials immediately

---

## 2. Authorization

### Status: MINIMAL

**Findings:**

1. **No role-based access control (RBAC)**
   - All authenticated users have the same privileges
   - No admin/editor/viewer distinction beyond auth/no-auth

2. **Session ownership checks exist but are optional**
   - `GET /session/{id}` checks ownership (session.user_id != current_user.sub → 403)
   - `GET /session/user/{user_id}` checks ownership (requested ID must match auth user)
   - `PUT /session/{id}/end` checks ownership
   - But `POST /session/start` does NOT require auth (falls back to "guest")

3. **Metrics endpoints require auth** (good)
   - `/metrics/*` requires `get_current_user`

### Recommendations:
- Add explicit role/permission model
- Require auth for session start
- Add audit logging for all session access

---

## 3. Secrets

### Status: CRITICAL

**Critical Findings:**

1. **HARDCODED MONGODB CREDENTIALS IN SOURCE CODE** (config.py:24)
   ```
   mongodb_url: str = "mongodb+srv://kbharat84265:SjgpL1UbSskmfFBO@cluster0.tfyruuc.mongodb.net/workspaceai"
   ```
   - This is a plaintext credential in source code
   - Should be replaced immediately
   - The username `kbharat84265` and password `SjgpL1UbSskmfFBO` are exposed

2. **No secret manager integration**
   - Uses `.env` files only
   - No AWS Secrets Manager, HashiCorp Vault, or Google Secret Manager
   - No environment-specific secret handling beyond `.env`

3. **Hardcoded path in main.py** (line 18)
   ```python
   sys.path.append('/Users/user/bharat/workspace/ai-backend')
   ```
   - Exposes local filesystem path structure
   - Will break in any non-identical environment

### Recommendations:
- **IMMEDIATE**: Rotate MongoDB Atlas credentials
- Move all secrets to environment variables only (remove from config.py defaults)
- Use a secret manager in production
- Fix the hardcoded path in main.py

---

## 4. Token Handling

### Status: ACCEPTABLE

**Findings:**

1. **JWT verification** uses proper algorithms (`RS256`), issuer, and audience checks
2. **No token storage** — tokens are passed fresh each request via Authorization header
3. **JWKS caching** is implemented (5-minute cache)
4. **Tokens are parsed via Bearer header** — standard OAuth pattern

### Recommendations:
- Consider adding token revocation checking
- Add token expiry validation (currently handled by library)

---

## 5. Input Validation

### Status: GOOD (Pydantic models)

**Findings:**

1. **All request bodies use Pydantic models** with type validation
2. **Validators exist**:
   - `ScreenAnalyzeRequest`: Validates base64 format
   - `FocusAnalyzeRequest`: Validates base64 format
   - `SessionStartRequest`: Validates `goal_minutes` range (1-480)
   - `SessionEndRequest`: Validates `average_focus` range (0-100)
   - `ExtensionStatsRequest`: Validates action enum
   - `BlockSiteRequest`: Validates site non-empty
   - `LastEduUrlRequest`: Validates URL starts with http/https

3. **No SQL injection risk** — MongoDB queries use parameterized filter dicts

### Recommendations:
- Add file upload size limits (multipart uploads)
- Add base64 string length limits
- Validate content type for image uploads

---

## 6. Rate Limiting

### Status: PARTIALLY IMPLEMENTED

**Findings:**

1. **RateLimitMiddleware is imported** in main.py:23
   ```python
   from app.core.rate_limiting import RateLimitMiddleware
   ```
2. **Source file `rate_limiting.py` is MISSING** from the repository
3. **Only `rate_limiting.cpython-310.pyc` exists in `__pycache__`**
4. **Import would fail** if Python version is not 3.10 or if .pyc is incompatible

### Recommendations:
- Restore `rate_limiting.py` source file
- Implement proper rate limiting using a library like `slowapi` or `fastapi-limiter`
- Use Redis backend for distributed rate limiting

---

## 7. CORS

### Status: ACCEPTABLE but RISKY

**Findings:**

1. **Dynamic CORS origins** configured (main.py:114)
2. **Allows all `.vercel.app` subdomains** via regex: `r"https://.*\.vercel\.app"`
3. **Allow-credentials=True** with wildcard-ish origins
4. **Custom OPTIONS handler** (main.py:160) for browser extension compatibility
5. **Exposes all headers** via `expose_headers=["*"]`

**Risks:**
- Allowing all `.vercel.app` subdomains could permit unauthorized subdomains
- `allow_headers=["*"]` with `allow_credentials=True` may not work with all browsers

### Recommendations:
- Restrict Vercel regex to known app domains
- Use specific header allowlist
- Consider per-endpoint CORS configuration

---

## 8. File Uploads

### Status: NOT APPLICABLE (Base64 in JSON, not multipart)

**Findings:**

1. **Screen/focus/posture analysis** receive base64-encoded image data in JSON body
2. **No actual file uploads** via multipart/form-data
3. **Node.js backend** (`backend/src/server.js`) uses multer.memoryStorage() for audio upload
   - No file size limits configured
   - No file type validation
   - No storage path validation (uses memory storage, minimal risk)

### Recommendations:
- Add base64 payload size limits
- Add validation for image format before processing
- Add multer limits for the voice backend

---

## 9. Dependency Security

**Findings:**

1. **Missing dependencies** (referenced but not in requirements.txt):
   - `cv2` (OpenCV) — used in `screen_analysis_service.py` and `face_analysis_service.py`
   - `mediapipe` — used in `face_analysis_service.py`
   - `numpy` — used in both analysis services
   - `structlog` — used in `screen_analysis_service.py` and `face_analysis_service.py`

2. **These files appear to be from an older version** and are NOT wired into the current routes
   - The active services use `screen_service.py` and `focus_service.py` with mock fallbacks

3. **Python packages** (all pinned):
   - `fastapi==0.104.1` — no known CVEs at this version
   - `pydantic==2.5.0` — recent, likely safe
   - `python-jose[cryptography]==3.3.0` — JWT library
   - `motor==3.3.2` — MongoDB async driver
   - `pymongo==4.6.0` — MongoDB sync driver (included with motor)
   - `Pillow==10.1.0` — image processing

4. **Node.js dependencies** — not pinned to exact versions in package.json

### Recommendations:
- Run `pip-audit` to check for known vulnerabilities
- Either remove unused services (`screen_analysis_service.py`, `face_analysis_service.py`) or add dependencies to requirements.txt
- Pin Node.js dependency versions in package.json

---

## 10. Network Security

**Findings:**

1. **MongoDB connection** — the default URL uses MongoDB Atlas (TLS by default)
2. **No HTTPS enforcement** — application runs on HTTP unless behind a proxy
3. **No security headers** — no helmet-like middleware
4. **Health check endpoints** are publicly accessible without auth

### Recommendations:
- Deploy behind HTTPS-terminating reverse proxy
- Add security headers (X-Content-Type-Options, X-Frame-Options, etc.)
- Add request body size limits

---

## Summary

| Category | Status | Severity |
|----------|--------|----------|
| Secrets in source code | CRITICAL | 🔴 Exposed MongoDB credentials |
| Rate limiting source missing | HIGH | 🔴 Middleware will fail on import |
| Auth optional by default | HIGH | 🟠 Can run fully unauthenticated |
| Missing dependencies (cv2/mediapipe) | MEDIUM | 🟡 Services won't import if used |
| Hardcoded filesystem path | MEDIUM | 🟡 Will break imports |
| No RBAC | MEDIUM | 🟠 Minimal authorization |
| CORS too permissive | MEDIUM | 🟠 All vercel.app subdomains allowed |
| Missing security headers | LOW | 🟡 Easy fix |
| No file upload validation | LOW | 🟡 Node.js backend only |
```

---

## PHASE 10 — OWNER QUESTIONS

### Credentials and Information Required From Owner

After thorough code analysis, only credentials that are **referenced in the codebase** should be requested:

1. **CLERK_JWKS_URL**
   - **Where used**: `ai-backend/app/core/auth.py:43`
   - **Purpose**: Fetch Clerk public JSON Web Key Set for JWT verification
   - **Status**: Currently `None` by default — auth disabled without it
   - **Action required**: Provide Clerk JWKS URL (e.g., `https://your-domain.clerk.accounts.dev/.well-known/jwks.json`)

2. **CLERK_JWT_AUDIENCE**
   - **Where used**: `ai-backend/app/core/auth.py:85`
   - **Purpose**: Validate JWT audience claim
   - **Status**: Currently `None` by default
   - **Action required**: Provide Clerk JWT audience value

3. **CLERK_JWT_ISSUER**
   - **Where used**: `ai-backend/app/core/auth.py:86`
   - **Purpose**: Validate JWT issuer claim
   - **Status**: Currently `None` by default
   - **Action required**: Provide Clerk JWT issuer URL (e.g., `https://your-domain.clerk.accounts.dev`)

4. **MONGODB_URL (Production Replacement)**
   - **Where used**: `ai-backend/app/core/config.py:24`
   - **Purpose**: MongoDB connection string
   - **Status**: **CRITICAL** — hardcoded Atlas credentials found in source code:
     `mongodb+srv://kbharat84265:SjgpL1UbSskmfFBO@cluster0.tfyruuc.mongodb.net/workspaceai`
   - **Action required**: 
     - Rotate these credentials immediately
     - Provide a new MongoDB connection string
     - Remove hardcoded default from config.py

5. **SENTRY_DSN**
   - **Where used**: Referenced in `.env.example` only, NOT in actual application code
   - **Purpose**: Error tracking (placeholded)
   - **Status**: Not implemented
   - **Action required**: Only if you plan to enable Sentry monitoring

### NOT Required (not referenced in code):
- OpenAI Key, Gemini Key, AWS Credentials, Cloudinary Credentials, Firebase Credentials, SMTP Credentials
- None of these are imported or referenced anywhere in the codebase

---

## PHASE 11 — EXECUTION

### Local Setup Plan

**Prerequisites**: Python 3.11+, Node.js 18+, MongoDB 5.0+

**Step 1: Start MongoDB**
```bash
docker run -d -p 27017:27017 --name workspace-mongodb mongo:5.0
```

**Step 2: Set up AI Backend**
```bash
cd ai-backend
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
# Edit .env:
# MONGODB_URL=mongodb://localhost:27017
# DEBUG=true (for development)
# ENABLE_AUTH=false (skip Clerk for local dev)
```

**Step 3: Start AI Backend**
```bash
# Use working_main.py to avoid the hardcoded path issue in main.py
python working_main.py
# OR fix main.py first, then:
# python app/main.py
```

**Step 4: (Optional) Start Voice Backend**
```bash
cd backend
npm install
npm run dev  # Port 4001
```

**Step 5: Load Browser Extension**
- Go to `chrome://extensions`
- Enable "Developer mode"
- Click "Load unpacked" and select `browser-extension/`
- The extension uses `background_simple.js` as configured in manifest.json

### Startup Commands

| Service | Command | Port | Logs |
|---------|---------|------|------|
| AI Backend | `python app/main.py` or `python working_main.py` | 8000 | stdout |
| Voice Backend | `npm run dev` (in backend/) | 4001 | stdout |
| MongoDB | `docker run -d -p 27017:27017 ... mongo:5.0` | 27017 | Docker logs |
| Redis | `docker run -d -p 6379:6379 ... redis:7-alpine` | 6379 | Docker logs |

### Services Explained

1. **AI Backend (FastAPI, port 8000)** — Main API server handling all AI analysis (screen, focus, posture, tab classification), session management, and AI assistant features. Connects to PostgreSQL for session/event persistence; MongoDB remains for the URL-cache path.

2. **Voice Backend (Express, port 4001)** — Minimal voice assistant server with STT (`/listen`) and TTS (`/speak`) placeholder endpoints. Currently returns dummy data.

3. **PostgreSQL (port 5432)** — Relational database storing sessions and analysis events (schema managed by Alembic). **MongoDB (port 27017)** — Document database storing the URL analysis cache. Indexes auto-created on startup (Mongo) / Alembic (PostgreSQL).

4. **Redis (port 6379)** — Included in docker-compose but not used by application code. Reserved for future distributed caching.

5. **Browser Extension** — Chrome Extension (MV3) that monitors tabs, sends analysis requests to the AI backend, and blocks distracting content. Runs entirely client-side.

### Ports Summary

| Port | Service | Purpose |
|------|---------|---------|
| 8000 | AI Backend (Python/FastAPI) | Main API |
| 4001 | Voice Backend (Node.js/Express) | Voice processing (placeholder) |
| 27017 | MongoDB | Database |
| 6379 | Redis | Caching (optional, unused) |
| 3000 | Grafana (docker monitoring profile) | Dashboards |
| 9090 | Prometheus (docker monitoring profile) | Metrics |

### How Frontend Connects to Backend

```
1. Browser Extension (background_simple.js)
   - API_BASE = 'https://backend-workspace-vccb.onrender.com'
   - Sends POST /analyze/tab requests with {url, title}
   - Sends POST /analyze/screen requests with {screenshot_data}
   - Polls every 5 seconds via chrome.alarms
   - Handles blocking client-side (closes tabs, shows overlays)

2. Next.js Frontend (frontend/)
   - HTML/JS dashboard files
   - Calls same API endpoints for session management and analytics
   - CORS configured to allow localhost:3000

3. Node.js Voice Backend
   - Separate Express server on port 4001
   - Endpoints: /listen (audio STT), /speak (TTS)
   - Uses CORS, express.json middleware
```

### Data Flow Through the System

```
1. User browses in browser with extension installed
2. Extension detects tab change → calls /analyze/tab with URL and title
3. Backend checks URL cache (MongoDB) → if cached, returns cached result
4. If not cached, TabService classifies content:
   - YouTube → keyword-based educational/distraction detection
   - Other sites → keyword matching + mock classification
5. Result cached in MongoDB (60-second TTL)
6. If session active, event recorded in PostgreSQL session_events table
7. Extension receives analysis → decides whether to block/allow tab
8. If blocked, extension closes tab and shows notification
9. Focus sessions (camera frames) flow similarly through /analyze/focus
10. Session data persisted in PostgreSQL for later retrieval
```

### Fresh Machine Setup

1. **Install prerequisites**: Python 3.11+, Node.js 18+, Docker
2. **Start MongoDB**: `docker run -d -p 27017:27017 mongo:5.0`
3. **Clone and setup AI Backend**:
   ```bash
   cd ai-backend
   python -m venv venv && source venv/bin/activate
   pip install -r requirements.txt
   cp .env.example .env
   ```
4. **Configure .env**: Set MONGODB_URL, optionally enable Clerk auth
5. **Start backend**: `python working_main.py`
6. **(Optional) Start voice backend**: `cd backend && npm install && npm run dev`
7. **Load extension**: Chrome extensions page → Load unpacked → browser-extension/
8. **Verify**: `curl http://localhost:8000/health` → should return `{"status": "ok", ...}`

### Critical Issues to Fix Before Production

1. **Remove hardcoded MongoDB credentials from config.py** (`ai-backend/app/core/config.py:24`)
2. **Rotate exposed MongoDB Atlas password**
3. **Fix hardcoded path in main.py** (line 18: `/Users/user/bharat/workspace/ai-backend`)
4. **Restore missing rate_limiting.py** source file (only .pyc exists)
5. **Add cv2, mediapipe, numpy, structlog to requirements.txt** (used by unused services) or remove those services
6. **Configure Clerk authentication** for production
7. **Set ENABLE_AUTH=true** in production
