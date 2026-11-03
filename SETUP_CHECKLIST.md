# WorkSpace — Complete Fresh-Machine Setup Guide

This guide walks a developer through cloning the WorkSpace repository onto a fresh computer, installing, configuring, running, and verifying the current product without needing help from the original developer.

---

## 1. Project Overview

WorkSpace is a tiered focus-enforcement system that blocks distracting websites during study/work sessions. It consists of:

- **Chrome Extension (Manifest V3)** — local tab monitoring and blocking
- **FastAPI AI Backend (Python)** — Layer 2 YouTube video classification and session management
- **PostgreSQL** — session/event storage (sessions/events); **MongoDB** — URL-cache storage (optional; demo/mock mode works without it)
- **Youtube-Video-Filter (Python ML)** — YouTube video classifier using a pre-trained Keras ANN model
- **Frontend (static HTML/CSS/JS)** — landing page and dashboard (standalone, not wired to backend)
- **Node.js Voice Assistant (Express)** — optional, port 4001, not wired

---

## 2. Current Architecture

```
User Navigation in Chrome
    │
    ▼
[Chrome Extension — browser-extension/]
    ├── Layer 1: Deterministic Domain Defense (100% local, offline)
    │   └── Blocked domains → tab removed + OS notification
    │   └── Allowed domains → pass through
    │   └── YouTube hosts → Layer 2
    │
    └── Layer 2: YouTube Video Classification
          └── HTTP POST http://localhost:8000/analyze/youtube
                │
                ▼
          [FastAPI Backend — ai-backend/app/main.py]
                │
                ▼
          [Youtube-Video-Filter/model.py — Keras ANN + YouTube Data API v3]
                │
                ▼
          EDUCATION_WORK → allow tab
          DISTRACTION    → redirect to previous allowed page
          ERROR          → fail-open: allow tab
```

**Current vs Legacy vs Future:**

| Area | Status | Notes |
|------|--------|-------|
| `ai-backend/app/main.py` | CURRENT | Canonical FastAPI entry point on port 8000 |
| `browser-extension/manifest.json` + `background_simple.js` | CURRENT | Manifest V3 extension |
| `Youtube-Video-Filter/model.py` + `.keras`/`.joblib` files | CURRENT | Layer 2 ML classifier |
| `backend/src/server.js` (Node.js port 4001) | OPTIONAL / NOT WIRED | Voice assistant STT/TTS placeholder |
| `frontend/` (static HTML/CSS/JS) | OPTIONAL / NOT WIRED | Landing page and dashboard |
| `working_main.py`, `simple_main.py` | NOT EXIST | Do not reference — files do not exist |
| `frontend2/` | NOT EXIST | Directory does not exist |
| Layer 3 / Layer 4 | FUTURE | Screen analysis and biometrics — not implemented |

---

## 3. System Prerequisites

| Tool | Version | Purpose |
|------|---------|---------|
| Git | any modern | Clone repository |
| Python | 3.11+ | AI Backend + YVF model |
| Node.js | 18+ | Optional voice backend |
| Chrome | any recent | Extension installation |
| Docker | optional | MongoDB + backend via containers |
| MongoDB | 5.0+ | Optional local database (demo mode works without) |

Verify Python:
```powershell
python --version
# Expected: Python 3.11.x
```

Verify pip:
```powershell
pip --version
```

---

## 4. GitHub Clone

```powershell
git clone <your-repo-url>
cd "Workspace backend/Workspace-new"
```

---

## 5. Repository Structure Relevant to Setup

```
Workspace-new/
├── .env                                  # Root env (MONGODB_URL, DATABASE_NAME)
├── ai-backend/                           # Python FastAPI backend
│   ├── .env                              # Backend env (DEBUG, PORT, MONGODB, YOUTUBE_KEY)
│   ├── .env.example                      # Env template
│   ├── app/main.py                       # FastAPI entry point (port 8000)
│   ├── requirements.txt                  # Python dependencies
│   ├── test_backend.py                   # Integration tests (needs server running)
│   ├── test_l2_youtube.py                # Unit tests for Layer 2 (no server needed)
│   └── app/core/database.py              # MongoDB via Motor (mock if no URL)
├── browser-extension/                    # Chrome Extension (Manifest V3)
│   ├── manifest.json                     # Active manifest
│   ├── background_simple.js              # Service worker (L1 + L2 logic)
│   ├── youtube_utils.js                  # YouTube video ID extractor
│   ├── popup_simple.html                 # Extension popup UI
│   └── INSTALL.md                        # Extension-specific install guide
├── Youtube-Video-Filter/                 # ML model repository
│   ├── model.py                          # dataGatherer() classifier
│   ├── video_filter.keras                # Trained ANN weights
│   ├── column_transformer.joblib         # Preprocessing pipeline
│   ├── count_vectorizer.joblib           # Text vectorizer
│   ├── nltk_data/                        # NLTK corpora
│   ├── .env                              # YOUTUBE_KEY
│   └── requirements.txt                  # ML dependencies (tensorflow, etc.)
├── frontend/                             # Static web dashboard (not wired)
├── backend/                              # Node.js voice assistant (port 4001)
│   └── src/server.js
└── SETUP_CHECKLIST.md                    # This file
```

---

## 6. Environment Variables

### ai-backend/.env (copy from `.env.example`)

```bash
cd ai-backend
copy .env.example .env
# Windows PowerShell: Copy-Item .env.example .env
```

Required/important variables from `.env.example`:

| Variable | Default | Required? | Purpose |
|----------|---------|-----------|---------|
| `DEBUG` | false | No | Debug mode (enables /docs, /redoc) |
| `PYTHON_PORT` | 8000 | No | Backend server port |
| `MONGODB_URL` | `mongodb://localhost:27017` | No | MongoDB connection string. Empty = demo/mock mode |
| `MONGODB_DB_NAME` | `workspace_ai` | No | Database name |
| `CLERK_JWKS_URL` | None | No | Clerk auth (only needed if ENABLE_AUTH=true) |
| `CLERK_JWT_AUDIENCE` | None | No | Clerk JWT audience |
| `CLERK_JWT_ISSUER` | None | No | Clerk JWT issuer |
| `FRONTEND_URL` | None | No | CORS origin |
| `YOUTUBE_KEY` | None | **Yes for Layer 2** | YouTube Data API v3 key (from Google Cloud Console) |
| `ENABLE_AUTH` | true | No | Set `false` for local dev without Clerk |
| `ENABLE_RATE_LIMITING` | true | No | Rate limiting middleware |

### Youtube-Video-Filter/.env

Contains:
```
YOUTUBE_KEY=<your_youtube_data_api_v3_key>
```

This file already exists in the repo with a key value. **Do not commit real API keys.** Rotate/expose caution: this is a security-sensitive value.

### Security / Secret Handling

- `.env` files are local-only and must never be committed to version control
- `.gitignore` currently only ignores `node_modules` — add `.env` patterns manually if needed
- The `YOUTUBE_KEY` in `Youtube-Video-Filter/.env` and `ai-backend/.env` is a real credential; treat it as sensitive
- API keys/tokens/passwords must not be committed to Git

---

## 7. Python Virtual Environment

From the `ai-backend/` directory:

```powershell
cd ai-backend
python -m venv venv
venv\Scripts\activate        # Windows
# source venv/bin/activate   # macOS/Linux
```

Verify activation:
```powershell
python --version
pip --version
```

---

## 8. Backend Dependencies

```powershell
pip install -r requirements.txt
```

Key dependencies installed: `fastapi`, `uvicorn`, `motor`, `pymongo`, `pydantic`, `python-dotenv`, `pytest`, `structlog`.

Optional ML dependencies (`opencv-python`, `mediapipe`, `torch`, `numpy`) are commented out in `requirements.txt` — not needed for Layer 2.

---

## 9. Database Setup

The backend uses **MongoDB via Motor** (async driver).

**Option A — Run MongoDB locally:**
Install MongoDB Community Edition and start `mongod`, or run via Docker:
```powershell
docker run -d -p 27017:27017 --name workspace-mongodb mongo:5.0
```

**Option B — Demo mode (no MongoDB):**
Set `MONGODB_URL=` (empty) in `ai-backend/.env`. The backend will use an in-memory mock database and start without MongoDB. All database operations are silently no-ops.

Collections auto-created on startup: `sessions`, `events`, `url_cache`.

Database connection method: `AsyncIOMotorClient` connecting to `MONGODB_URL`, database name `MONGODB_DB_NAME`.

---

## 10. YouTube Classifier / Model Setup

Layer 2 YouTube classification requires:

1. **`Youtube-Video-Filter/` directory present** (checked into repo)
2. **Model files present:**
   - `video_filter.keras` (~984 KB)
   - `column_transformer.joblib` (~1.6 KB)
   - `count_vectorizer.joblib` (~412 KB)
   - `nltk_data/` directory
3. **`YOUTUBE_KEY` environment variable** set in `ai-backend/.env` and/or `Youtube-Video-Filter/.env`
   - Obtain from Google Cloud Console → YouTube Data API v3
4. **Python ML dependencies** for YVF (separate from backend requirements):
   ```powershell
   cd Youtube-Video-Filter
   pip install -r requirements.txt
   # Installs: tensorflow, numpy, pandas, nltk, joblib, scikit-learn, youtube-transcript-api, python-dotenv, streamlit
   ```

The model is **lazy-loaded** on the first `POST /analyze/youtube` request — not at backend startup.

---

## 11. Backend Startup

From the `ai-backend/` directory, with the virtual environment activated:

```powershell
python app/main.py
```

The server binds to `0.0.0.0:8000` (configurable via `PYTHON_PORT` env var).

Expected console output includes:
```
🚀 Starting WorkSpace AI Backend on port 8000
✅ Database initialization completed
```

Alternative startup with uvicorn directly:
```powershell
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

---

## 12. Backend Verification

```powershell
curl http://localhost:8000/health
# Expected: {"status": "ok", "python": true, "time": "..."}

curl http://localhost:8000/
# Expected: {"name": "WorkSpace AI Backend", "version": "1.0.0", "status": "running", ...}
```

If `DEBUG=true`, Swagger UI is available at `http://localhost:8000/docs`.

---

## 13. Chrome Extension Installation

Use `browser-extension/INSTALL.md` as the authoritative source for extension-specific steps. Summary:

1. Open Chrome → `chrome://extensions/`
2. Toggle **Developer mode** (top right)
3. Click **Load unpacked**
4. Navigate to and select the `browser-extension/` folder
5. Verify the extension appears: **WorkSpace AI Tab Monitor**
6. Click **Service worker** to view logs and confirm it's active

**Important:** The manifest at `browser-extension/manifest.json` references:
- Service worker: `background_simple.js`
- Popup: `popup_simple.html`
- Icons: `icons/icon16.png`, `icons/icon48.png`, `icons/icon128.png`
- Backend host permission: `http://localhost:8000/*`

After code changes to the extension, reload it via `chrome://extensions/` → click the **↻ (reload)** icon on the WorkSpace extension card.

---

## 14. Extension ↔ Backend Connection

The Chrome extension communicates with the backend over HTTP:

| Direction | Endpoint | Payload | Purpose |
|-----------|----------|---------|---------|
| Extension → Backend | `POST http://localhost:8000/analyze/youtube` | `{"video_id": "11_CHAR_ID"}` | Layer 2 YouTube video classification |

**Fail-open behavior:** If the backend is unreachable or returns an error, the extension receives `classification: "ERROR"` and **allows the video** without user disruption. Layer 1 (domain blocking) works 100% offline without the backend.

---

## 15. First WorkSpace Run

1. **Clone** the repository
2. **Install prerequisites** (Python 3.11+, Node.js 18+, Chrome, Git)
3. **Configure `.env`** — copy `ai-backend/.env.example` to `ai-backend/.env`, set `DEBUG=true`, `ENABLE_AUTH=false`, `MONGODB_URL=` (empty for demo mode), and `YOUTUBE_KEY` (for Layer 2)
4. **Create Python virtual environment** in `ai-backend/`
5. **Install backend dependencies** — `pip install -r requirements.txt`
6. **Configure database** — start MongoDB via Docker, or leave `MONGODB_URL` empty for demo mode
7. **Install YVF ML dependencies** — `pip install -r Youtube-Video-Filter/requirements.txt`
8. **Verify models** — confirm `Youtube-Video-Filter/video_filter.keras`, `column_transformer.joblib`, `count_vectorizer.joblib` exist
9. **Start backend** — `python app/main.py` from `ai-backend/`
10. **Verify backend** — `curl http://localhost:8000/health`
11. **Load extension** — `chrome://extensions/` → Developer mode → Load unpacked → `browser-extension/`
12. **Run WorkSpace** — open any website; Layer 1 blocks distracting domains immediately
13. **Test Layer 1** — visit instagram.com or facebook.com during an active session; tab should be removed with OS notification
14. **Test Layer 2** — visit a YouTube video page; extension sends video ID to backend, gets classification, allows educational videos or redirects distracting ones
15. **Run tests** — see section 17

---

## 16. Manual Product Verification

### Layer 1 (offline, no backend required)

1. Start a Chrome session with the extension loaded
2. Navigate to `https://www.instagram.com` or `https://www.facebook.com`
3. Expected: tab is immediately removed; OS focus notification appears ("Stay focused. You can have that after your session.")
4. Extension badge shows blocked count increment

### Layer 2 (requires backend + YOUTUBE_KEY)

1. Ensure backend is running on `http://localhost:8000`
2. Navigate to a YouTube video page (e.g., `https://www.youtube.com/watch?v=VIDEO_ID`)
3. Expected: extension extracts video ID, calls `/analyze/youtube`, receives EDUCATION_WORK or DISTRACTION
   - EDUCATION_WORK: video plays normally
   - DISTRACTION: tab redirects to previous allowed page; OS notification ("Don't get distracted")
4. Non-video YouTube pages (homepage, search, channel) are allowed without classification

### Backend API endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `GET /health` | GET | Basic health check |
| `GET /` | GET | Service info |
| `POST /analyze/youtube` | POST | Layer 2 YouTube classification |
| `POST /analyze/tab` | POST | Tab content analysis (standalone) |
| `POST /analyze/screen` | POST | Screen analysis (standalone) |
| `POST /session/start` | POST | Start study session |
| `GET /session/focus/current` | GET | Current session status |

---

## 17. Automated Tests

### Layer 2 Unit Tests (no server required)

```powershell
cd ai-backend
python test_l2_youtube.py
# Expected: All 5 tests pass (input contract, category mapping, caching, fail-open)
```

### Backend Integration Tests (server required)

```powershell
cd ai-backend
# Start backend first: python app/main.py
python test_backend.py
# Expected: Health, root, CORS, screen analysis, tab analysis all pass
# Requires server running on localhost:8000
```

---

## 18. Development Workflow

1. Make code changes
2. Backend: restart `python app/main.py` (or use `--reload` with uvicorn)
3. Extension: reload at `chrome://extensions/`
4. Run `python test_l2_youtube.py` for Layer 2 changes
5. Run `python test_backend.py` for backend API changes (server must be running)

---

## 19. Docker Setup

Docker is supported via `ai-backend/Dockerfile` and `ai-backend/docker-compose.yml`.

```powershell
cd ai-backend
docker-compose up -d
# Starts: MongoDB (port 27017), Redis (port 6379), Backend (port 8000)
```

With monitoring:
```powershell
docker-compose --profile monitoring up -d
# Adds: Prometheus (9090), Grafana (3000)
```

The Docker compose file references `./scripts/init-mongo.js` and monitoring volumes that may not exist in the repository — verify before using in production.

**Note:** Docker is optional. Manual setup (sections 7–14) is the primary path.

---

## 20. Frontend Setup

The `frontend/` directory contains static HTML/CSS/JS files (landing page, dashboard, analytics). No build step or Node.js server is required.

To serve locally:
```powershell
cd frontend
python3 -m http.server 8000
# Or simply open frontend/index.html directly in a browser
```

**Current status:** The frontend is NOT wired to the backend. It operates with mock data fallbacks. The `frontend/dashboard.js` and `frontend/analytics.js` reference backend endpoints but the connection is not active.

`frontend2/` does not exist in the repository.

---

## 21. Troubleshooting

| Symptom | Cause | Verification | Fix |
|---------|-------|--------------|-----|
| `ModuleNotFoundError: No module named 'fastapi'` | Dependencies not installed | `pip list` \| grep fastapi | `pip install -r ai-backend/requirements.txt` |
| Port 8000 already in use | Another process on port 8000 | `netstat -ano \| findstr :8000` | Change `PYTHON_PORT` in `.env` or kill conflicting process |
| Backend fails to start | Missing `.env` or bad env var | Check `ai-backend/.env` exists | Copy `.env.example` to `.env`, verify values |
| `MONGODB_URL` connection refused | MongoDB not running | `curl http://localhost:8000/health/detailed` | Start MongoDB or set `MONGODB_URL=` empty for demo mode |
| YVF model files missing | `Youtube-Video-Filter/` not present | `ls Youtube-Video-Filter/*.keras *.joblib` | Ensure directory and model files are present |
| `UnicodeEncodeError` on Windows | YVF model.py has Hindi Unicode | Backend logs show cp1252 error | Backend already handles this via UTF-8 source compilation |
| Extension not loading | Invalid manifest or missing files | `chrome://extensions/` shows error | Verify `browser-extension/manifest.json`, `background_simple.js`, icons exist |
| Service worker inactive | Extension not enabled | `chrome://extensions/` → check toggle | Enable extension, click reload |
| Layer 2 not classifying YouTube | Backend not running or no YOUTUBE_KEY | `curl http://localhost:8000/analyze/youtube` -d '{"video_id":"dMG_ROukJ0w"}' | Start backend, set `YOUTUBE_KEY`, verify model files |
| Layer 2 returns ERROR | YouTube API quota exceeded or transcript unavailable | Backend logs show YVF returned None | This is expected fail-open behavior; extension allows video |
| Chrome manifest error | `popup_simple.html` missing | Extension details page shows error | Verify `popup_simple.html` exists in `browser-extension/` |
| `rate_limiting.py` import error | Source file missing | `ls ai-backend/app/core/rate_limiting.py` | File exists in current repo; if missing, comment out RateLimitMiddleware import in main.py |

---

## 22. Security / Secret Handling

- `.env` files contain sensitive values (API keys, database URLs, secrets)
- Never commit `.env` to version control
- The `YOUTUBE_KEY` in `Youtube-Video-Filter/.env` and `ai-backend/.env` is a real YouTube Data API v3 key — rotate if exposed
- `MONGODB_URL` may contain credentials — use connection strings without embedded passwords where possible
- `ENABLE_AUTH=false` disables Clerk authentication for local development; do not use in production without proper Clerk configuration
- `.gitignore` currently only ignores `node_modules` — consider adding `.env*` patterns

---

## 23. Fresh-Machine Checklist

```
[ ] Git installed and configured
[ ] Python 3.11+ installed
[ ] pip installed
[ ] Node.js 18+ installed (optional, for voice backend)
[ ] Chrome browser installed
[ ] Docker installed (optional)
[ ] Repository cloned to local machine
[ ] cd to repository root
[ ] cd ai-backend && python -m venv venv
[ ] venv\Scripts\activate (Windows)
[ ] pip install -r requirements.txt
[ ] cd .. && cd Youtube-Video-Filter && pip install -r requirements.txt
[ ] cd .. && cd ai-backend
[ ] Copy-Item .env.example .env (Windows) or cp .env.example .env (Unix)
[ ] Edit .env: DEBUG=true, ENABLE_AUTH=false, MONGODB_URL= (empty for demo), YOUTUBE_KEY=<your key>
[ ] Start MongoDB (Docker or local) OR leave MONGODB_URL empty for demo mode
[ ] python app/main.py (from ai-backend/)
[ ] curl http://localhost:8000/health → {"status": "ok", ...}
[ ] Chrome: chrome://extensions/ → Developer mode → Load unpacked → browser-extension/
[ ] Visit instagram.com → tab removed (Layer 1)
[ ] Visit youtube.com/watch?v=... → classified (Layer 2, if backend + YOUTUBE_KEY configured)
[ ] cd ai-backend && python test_l2_youtube.py → all tests pass
```

---

## 24. Setup Completion Criteria

Setup is complete when all of the following are true:

1. **Backend running** — `python app/main.py` starts without errors on port 8000
2. **Health check passes** — `curl http://localhost:8000/health` returns `{"status": "ok", "python": true, ...}`
3. **Extension loaded** — WorkSpace AI Tab Monitor appears in `chrome://extensions/` with active service worker
4. **Layer 1 works** — Visiting a blocked domain (e.g., instagram.com) removes the tab and shows OS notification
5. **Layer 2 works** (if YOUTUBE_KEY configured) — Visiting a YouTube video page triggers backend classification; result is EDUCATION_WORK, DISTRACTION, or ERROR (fail-open allows)
6. **Demo mode works** — With empty `MONGODB_URL`, backend starts and serves requests using mock database
7. **Tests pass** — `python test_l2_youtube.py` passes all 5 tests

---

### Files Inspected (verification against source of truth)

- `SETUP_CHECKLIST.md` (this file — rewritten)
- `browser-extension/INSTALL.md` (unchanged, used as source material)
- `README.md` (not present at repository root)
- `.env` (root and ai-backend/)
- `.env.example` (ai-backend/)
- `.gitignore` (root)
- `ai-backend/requirements.txt`
- `ai-backend/app/main.py` (port 8000, entry point)
- `ai-backend/app/core/config.py` (all env vars)
- `ai-backend/app/core/database.py` (MongoDB + mock mode)
- `ai-backend/app/api/routes/analyze_youtube.py` (`/analyze/youtube` endpoint)
- `ai-backend/app/services/youtube_service.py` (YVF loader, lazy load, CWD isolation)
- `ai-backend/test_backend.py` (integration tests)
- `ai-backend/test_l2_youtube.py` (Layer 2 unit tests)
- `ai-backend/Dockerfile` (port 8000)
- `ai-backend/docker-compose.yml` (MongoDB, Redis, backend, monitoring)
- `browser-extension/manifest.json` (Manifest V3, background_simple.js, popup_simple.html)
- `browser-extension/background_simple.js` (L1 + L2 logic, fail-open policy)
- `browser-extension/youtube_utils.js` (video ID extraction)
- `Youtube-Video-Filter/model.py` (dataGatherer, ANN inference)
- `Youtube-Video-Filter/requirements.txt` (ML dependencies)
- `Youtube-Video-Filter/.env` (YOUTUBE_KEY)
- `backend/src/server.js` (Node.js voice backend, port 4001)
- `frontend/` (static HTML/CSS/JS, not wired)

### File Modified

- `SETUP_CHECKLIST.md` — complete rewrite

### Verified Setup Flow

1. Clone repo → `cd ai-backend` → `python -m venv venv` → activate → `pip install -r requirements.txt`
2. `cd ../Youtube-Video-Filter` → `pip install -r requirements.txt`
3. Copy `.env.example` to `.env`, configure `DEBUG=true`, `ENABLE_AUTH=false`, `MONGODB_URL=` (demo mode), `YOUTUBE_KEY`
4. Start MongoDB (optional) → `python app/main.py` → `curl http://localhost:8000/health`
5. Chrome → `chrome://extensions/` → Developer mode → Load unpacked `browser-extension/`
6. Visit blocked site → Layer 1 block. Visit YouTube video → Layer 2 classification via backend.
7. `python test_l2_youtube.py` → all tests pass

### Required Prerequisites

- Git, Python 3.11+, pip, Chrome browser
- Node.js 18+ (optional, voice backend only)
- Docker (optional, for containerized MongoDB/backend)

### Required Environment Variables

| File | Variable | Required for |
|------|----------|--------------|
| `ai-backend/.env` | `DEBUG` | Local dev (set `true`) |
| `ai-backend/.env` | `PYTHON_PORT` | Backend port (default 8000) |
| `ai-backend/.env` | `MONGODB_URL` | Database (empty = demo mode) |
| `ai-backend/.env` | `MONGODB_DB_NAME` | Database name (default `workspace_ai`) |
| `ai-backend/.env` | `ENABLE_AUTH` | Set `false` for local dev without Clerk |
| `ai-backend/.env` | `YOUTUBE_KEY` | **Required for Layer 2 YouTube classification** |
| `Youtube-Video-Filter/.env` | `YOUTUBE_KEY` | Same key for YVF model.py |

### Backend Startup Command

```powershell
cd ai-backend
python app/main.py
# Server: http://0.0.0.0:8000
```

### Database Setup

MongoDB 5.0+ via Docker (`docker run -d -p 27017:27017 --name workspace-mongodb mongo:5.0`) or local install. **Demo mode works without MongoDB** — set `MONGODB_URL=` empty.

### Extension Setup

`chrome://extensions/` → Developer mode → Load unpacked → select `browser-extension/` folder. Reload after code changes via the ↻ button on the extension card.

### Tests

- `cd ai-backend && python test_l2_youtube.py` — Layer 2 unit tests (no server needed)
- `cd ai-backend && python test_backend.py` — Integration tests (requires server on port 8000)

### Unverified / Unknown Items

- `frontend/dashboard.js` references backend endpoints but the frontend-backend connection is not wired (mock fallbacks only)
- `YOUTUBE_KEY` values in `.env` files are real credentials that should be rotated
- Docker compose references `./scripts/init-mongo.js` and monitoring volume mounts that may not exist
- `apps/http/` directory referenced in ARCHITECTURE_AUDIT.md does not exist

### Conflicts Between INSTALL.md and SETUP_CHECKLIST.md

None. `INSTALL.md` remains unchanged and is used as source material for extension-specific steps. `SETUP_CHECKLIST.md` provides the complete product setup flow and references `INSTALL.md` for extension details.
