# WorkSpace

**A cognitive discipline system for serious students.**

> "Discipline is a skill that can be trained. WorkSpace is the training ground."

<p>
  <img alt="Python 3.11" src="https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.104-009688?logo=fastapi&logoColor=white" />
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-15%2F16-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Vanilla JS" src="https://img.shields.io/badge/Frontend-Vanilla_JS_ES_Modules-F7DF1E?logo=javascript&logoColor=black" />
  <img alt="Chrome Extension MV3" src="https://img.shields.io/badge/Chrome_Extension-Manifest_V3-4285F4?logo=googlechrome&logoColor=white" />
  <img alt="TensorFlow Keras" src="https://img.shields.io/badge/ML-TensorFlow_%2F_Keras-FF6F00?logo=tensorflow&logoColor=white" />
  <img alt="License MIT" src="https://img.shields.io/badge/License-MIT-green" />
</p>

---

## Table of Contents

- [What is WorkSpace?](#what-is-workspace)
- [Why WorkSpace Exists](#why-workspace-exists)
- [Interface Preview](#interface-preview)
- [Feature Tour](#feature-tour)
- [Repository Map](#repository-map)
- [System Architecture](#system-architecture)
- [The Tiered Defense Model](#the-tiered-defense-model)
- [AI Backend Architecture](#ai-backend-architecture)
- [Data Model](#data-model)
- [Frontend Architecture](#frontend-architecture)
- [The YouTube Educational Classifier](#the-youtube-educational-classifier)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
- [Running Everything](#running-everything)
- [API Surface](#api-surface)
- [Testing](#testing)
- [Documentation](#documentation)
- [Project Status & Roadmap](#project-status--roadmap)
- [Contributing](#contributing)
- [License](#license)

---

## What is WorkSpace?

WorkSpace is a **desktop-first study cockpit** that enforces focus instead of gamifying it. It combines four cooperating pieces:

| Plane | What it does | Lives in |
|---|---|---|
| **Enforcement** | Blocks distracting domains locally and classifies YouTube videos before they derail a session | `browser-extension/` |
| **Intelligence** | Session lifecycle, study plans, analytics, auth, and ML inference over HTTP | `ai-backend/` |
| **Experience** | Landing page, onboarding calibration, dashboard, timetable, analytics | `Workspace frontend/client/` |
| **Persistence** | Sessions, events, plans, goals, profiles, caches | PostgreSQL |

When you start a session, WorkSpace removes the noise around you, tracks your engagement, and when the session ends it asks for an honest reflection. Over time it maps that feedback against your baseline goals to expose where focus slips and how much your cognitive stamina has grown.

At a glance:

| | |
|---|---|
| **Product** | WorkSpace — cognitive discipline / focus enforcement |
| **Surfaces** | Desktop web app, Chrome extension |
| **Monorepo** | Python services, vanilla JS client, Chrome extension, ML module, docs |
| **Primary backend** | FastAPI on `:8000` |
| **Frontend dev server** | `local_server.py` on `:3000` |
| **Database** | PostgreSQL (system of record) |
| **Identity** | Clerk (RS256 JWT verified against JWKS) |
| **Theme** | Dark-only by design |

---

## Why WorkSpace Exists

Most productivity tools optimize for *motivation*: streaks, confetti, colorful dashboards. That creates an illusion of productivity while leaving students distracted and inconsistent.

Serious preparation — JEE, NEET, civil services, placement season, research — needs deep uninterrupted focus, structure, honest self-assessment, and showing up even when you don't feel like it.

WorkSpace is built on **discipline over motivation**. It treats a study session not as a block of time to check off, but as deliberate training designed to expand daily cognitive capacity.

---

## Interface Preview

Screenshots live in [`Workspace frontend/screenshots/`](Workspace%20frontend/screenshots).

### Landing

The entry point: a dark, immersive hero with the WorkSpace lightbulb identity.

![WorkSpace landing page](Workspace%20frontend/screenshots/landing_page.png)

### Analytics

Insight into study patterns beyond a simple streak counter.

![WorkSpace analytics page](Workspace%20frontend/screenshots/analytical_page.png)

### Authentication

Sign in before entering the workspace.

![WorkSpace authentication page](Workspace%20frontend/screenshots/auth_page.png)

### Onboarding & Baseline Calibration

A four-step calibration captures your starting point before the first session.

| Step 1 | Step 2 |
|---|---|
| ![Onboarding step 1](Workspace%20frontend/screenshots/onboarding_page.png) | ![Onboarding step 2](Workspace%20frontend/screenshots/onboarding_page2.png) |

| Step 3 | Final step |
|---|---|
| ![Onboarding step 3](Workspace%20frontend/screenshots/onboarding_page3.png) | ![Onboarding final step](Workspace%20frontend/screenshots/onboarding_finalpage.png) |

### Study Sheet (Timetable)

Plan the day, then let the dashboard consume it.

![WorkSpace timetable sheet page](Workspace%20frontend/screenshots/timetable_sheet_page.png)

### Dashboard

The main cockpit: consistency heatmap, live session timer, current session card, and study-capacity growth.

![WorkSpace dashboard page](Workspace%20frontend/screenshots/dashboard_page.png)

---

## Feature Tour

### The three pillars

| Pillar | Question it answers | What it actually does |
|---|---|---|
| **Consistency Heatmap** | *"Have I been showing up consistently?"* | Maps focused study effort per day on a GitHub-style grid. Gaps and active streaks are visible, so a three-day zero-effort block can't hide behind a previous high day. |
| **Focus Monitoring** | *"Is WorkSpace monitoring my session?"* | Tracks the live session, pauses, idle periods, and window deflections, producing a real-time focus score and an accountability check when you return. |
| **Study Capacity Growth** | *"Am I improving over time?"* | Calibrates baseline target hours from your profile and gradually raises targets as consistency holds. Actual hours are overlaid against the baseline target. |

### Supporting features

- **Live session timer** — `HH:MM:SS` countdown with a circular progress ring, derived from the backend's persisted `start_time` + `goal_minutes` (the backend is the single timer authority).
- **Current session card** — subject, topic, goal, and the *actual* end time of the active session.
- **Timetable / Study Sheet** — daily study plans with study blocks and breaks; a session can be started against a timetable entry.
- **Onboarding calibration** — captures a baseline profile and persists a draft across steps.
- **Browser enforcement** — Layer 1 domain blocking and Layer 2 YouTube classification (details below).
- **Study plans & profile** — templates, daily plans, study goals, and profile management through the API.

---

## Repository Map

```text
Workspace-new/
├── ai-backend/                 # FastAPI intelligence service (PostgreSQL + Clerk + Layer 2)
│   ├── app/
│   │   ├── main.py             # Canonical entry point (app.main:app)
│   │   ├── api/routes/         # health, analyze_*, session, study_plan, profile, metrics...
│   │   ├── core/               # config, database, auth, rate limiting, logging, errors
│   │   ├── models/             # Pydantic request/response contracts
│   │   ├── services/           # Business logic (sessions, plans, YouTube, focus, screen...)
│   │   └── utils/
│   ├── migrations/             # Alembic schema history
│   └── tests/                  # Pytest suite
│
├── browser-extension/          # Chrome Manifest V3 focus-enforcement client
│   ├── background_simple.js    # Service worker: Layer 1 + Layer 2 orchestration
│   ├── youtube_utils.js        # 11-character video-ID extraction
│   ├── popup_simple.html/js    # Session toggle & status popup
│   └── tests/                  # Layer 1 & end-to-end Node tests
│
├── Workspace frontend/         # The WorkSpace desktop experience (dark-only)
│   ├── client/                 # Vanilla JS ES modules
│   │   ├── app/                # Shell: router, api client, config, storage
│   │   ├── shared/             # Design tokens, common styles, UI components
│   │   └── modules/            # authentication, onboarding, dashboard, session,
│   │                           # timetable, schedule, analytics, focus-monitor,
│   │                           # profile, settings
│   ├── server/                 # Express API scaffold (routes/controllers/services/db)
│   ├── local_server.py         # Dev server on :3000 + runtime config injection
│   ├── screenshots/            # Product screenshots used in this README
│   └── docs/                   # Product, architecture, and development docs
│
├── Youtube-Video-Filter/       # NLP + Keras ANN educational-content classifier
│   ├── model.py                # YouTube metadata/transcript gathering + inference
│   ├── video_filter.keras      # Trained network
│   └── *.joblib                # Preprocessing pipelines
│
├── app/                        # Standalone CV biometric service (STANDBY / NOT WIRED)
├── backend/                    # Node.js voice assistant prototype (STANDBY / NOT WIRED)
├── frontend/                   # Legacy static dashboard (NOT WIRED)
├── docs/                       # Repository-wide architecture & contract documentation
├── SETUP.md                    # Windows 11 setup guide (backend)
├── SETUP_CHECKLIST.md          # Fresh-machine setup walkthrough
└── ARCHITECTURE_AUDIT.md       # Historical architecture audit
```

---

## System Architecture

WorkSpace is a monorepo of cooperating runtimes: a browser extension enforcing focus, a FastAPI service providing intelligence and persistence, a vanilla-JS frontend for the human-facing experience, and an embedded ML classifier.

```mermaid
flowchart TB
    subgraph Clients["Client surfaces"]
        FE["WorkSpace Frontend<br/>Vanilla JS · localhost:3000"]
        EXT["Chrome Extension<br/>Manifest V3"]
    end

    subgraph Identity["Identity"]
        CLERK["Clerk<br/>sign-in + RS256 JWT"]
    end

    subgraph Backend["ai-backend · FastAPI · localhost:8000"]
        API["REST API<br/>routers + middleware"]
        AUTH["Auth dependencies<br/>JWKS verification"]
        SVC["Service layer<br/>sessions · study plans · profile<br/>YouTube · focus · screen · posture"]
        REPO["Repositories<br/>SQLAlchemy Async"]
    end

    subgraph ML["Youtube-Video-Filter"]
        YVF["NLP pipeline + Keras ANN<br/>video_filter.keras"]
    end

    subgraph Data["Persistence"]
        PG[("PostgreSQL<br/>system of record")]
    end

    YT["YouTube Data API v3"]

    FE -->|"Bearer JWT"| API
    EXT -->|"Layer 2 classification"| API
    FE -.-> CLERK
    API --> AUTH
    AUTH -.->|"fetch JWKS"| CLERK
    API --> SVC
    SVC --> REPO
    REPO --> PG
    SVC -->|"classify_video(video_id)"| YVF
    YVF -->|"metadata + transcript"| YT
```

**Design principles**

- **Detection is separate from enforcement.** The backend classifies and persists; the extension decides what to do with a result.
- **Fail-open on technical errors.** A backend outage must never lock a student out of their browser.
- **The backend is the single source of truth for time.** Timers are read-models over persisted session timestamps, never a second authority.
- **Identity comes only from a verified token.** Client-supplied `user_id` is never trusted for ownership.

---

## The Tiered Defense Model

Enforcement escalates from cheap and certain to expensive and intelligent:

```mermaid
flowchart TD
    NAV["User navigates in Chrome"] --> CLS{"classifyDomain(url)"}

    CLS -->|"blocked domain"| L1["LAYER 1<br/>Deterministic Domain Defense"]
    CLS -->|"allowed domain"| ALLOW1["Allow tab<br/>remember page"]
    CLS -->|"YouTube host"| L2["LAYER 2<br/>YouTube Video Classifier"]
    CLS -->|"mixed / unknown"| L3["LAYER 3<br/>Screen Analysis (planned)"]

    L1 --> REMOVE["Close tab<br/>+ OS focus notification"]

    L2 --> VID{"11-char video ID?"}
    VID -->|"no: home, search, channel"| NOOP["No action"]
    VID -->|"yes"| POST["POST /analyze/youtube"]
    POST --> CAT{"Classification"}
    CAT -->|"EDUCATION_WORK"| ALLOW3["Allow tab"]
    CAT -->|"DISTRACTION"| REDIR["Redirect to previous<br/>allowed page + coaching toast"]
    CAT -->|"ERROR"| FAILOPEN["Fail open · allow tab"]

    L3 --> L4["LAYER 4<br/>Biometric & fatigue<br/>(standby)"]
```

| Layer | Target | Status | Where it runs | Action |
|---|---|---|---|---|
| **Layer 1** | Known distracting domains (social, streaming, gaming, e-commerce…) | **Active** | Extension service worker, fully offline | Close tab + OS notification |
| **Layer 2** | YouTube video URLs | **Active** | Extension → FastAPI → Keras ANN | Allow, redirect, or fail open |
| **Layer 3** | Non-YouTube mixed content | **Planned** | Screen OCR / DOM heuristics | Pass-through for now |
| **Layer 4** | Webcam biometrics & posture | **Standby** | MediaPipe FaceMesh service | Not wired |

### Layer 1 — deterministic, zero-latency

- Pure local evaluation against domain sets: no network, no AI, sub-millisecond.
- Hostname boundary checks prevent bypasses such as `notinstagram.com` or `instagram.com.evil.com`.
- A per-tab lock prevents duplicate enforcement when Chrome fires several tab events in a row.

### Layer 2 — content-level YouTube classification

- Only YouTube hosts enter Layer 2. Non-video pages (home, search, subscriptions) are deliberately allowed so students can search for lectures.
- The 11-character video ID is extracted and sent to `POST /analyze/youtube`.
- **EDUCATION_WORK** → tab allowed. **DISTRACTION** → tab redirected back to the previous educational page with the coaching message *"Study from YouTube, not get distracted by it."* **ERROR** → tab allowed (fail-open).
- An SPA safety check re-reads the active tab after inference: if the student already navigated elsewhere, the stale result is discarded.

---

## AI Backend Architecture

The FastAPI backend follows a layered, modular structure:

```mermaid
flowchart LR
    REQ["HTTP request"] --> CORS["CORS"]
    CORS --> RL["Rate limiting"]
    RL --> LOG["Request logging"]
    LOG --> ROUTE["Route handler"]
    ROUTE --> DEP["Auth dependency<br/>Clerk JWT"]
    ROUTE --> SERVICE["Service layer"]
    SERVICE --> REPO["Repository layer"]
    REPO --> DB[("PostgreSQL")]
    SERVICE --> RESP["Pydantic response"]
    DEP --> RESP
```

- **Routers** are grouped by domain: `health`, `analyze_screen`, `analyze_focus`, `analyze_tab`, `analyze_posture`, `analyze_youtube`, `intelligent_assistant`, `session`, `study_plan`, `profile`, plus conditional `metrics` and `debug_layer2`.
- **Middleware** handles CORS (including the extension and local frontend origins), rate limiting, and structured request logging.
- **Auth** verifies Clerk JWTs (RS256, `exp`, optional `iss`/`aud`) against cached JWKS. Invalid presented tokens are always rejected; they never downgrade to guest.
- **Persistence** goes through async SQLAlchemy repositories into PostgreSQL. Schema changes are managed by Alembic.

---

## Data Model

PostgreSQL is the system of record. Sessions are owned by the Clerk subject string; study-plan data hangs off an internal user row. Some links are logical (validated in code) rather than foreign keys.

```mermaid
erDiagram
    USERS ||--o{ DAILY_STUDY_PLANS : owns
    USERS ||--o| STUDY_GOALS : has
    DAILY_STUDY_PLANS ||--o{ DAILY_STUDY_PLAN_ENTRIES : contains
    SESSIONS ||--o{ SESSION_EVENTS : records
    DAILY_STUDY_PLAN_ENTRIES ||--o{ SESSIONS : links

    USERS {
        uuid id PK
        string clerk_user_id UK
    }
    SESSIONS {
        string id PK "session_uuid4hex"
        string user_id "Clerk sub (not FK)"
        string subject
        int goal_minutes "1..480, nullable"
        string status "active / completed"
        timestamptz start_time "authoritative start"
        timestamptz end_time "NULL while active"
        string timetable_entry_id "logical link"
    }
    SESSION_EVENTS {
        bigint id PK
        string session_id FK
        string user_id
        string type
        float distraction_score
        timestamptz timestamp
    }
    DAILY_STUDY_PLANS {
        uuid id PK
        uuid user_id FK
        date plan_date
    }
    DAILY_STUDY_PLAN_ENTRIES {
        uuid id PK
        uuid daily_plan_id FK
        string entry_type "session / break"
        jsonb cells
        bool completed
    }
    STUDY_GOALS {
        uuid id PK
        uuid user_id FK
        int target_daily_minutes
    }
```

Key semantics:

- `sessions.start_time` is the **authoritative start**; the effective deadline is `start_time + COALESCE(goal_minutes, session_default_duration_minutes)`.
- A session is `active` or `completed` only. Breaks are timetable entries, not session statuses.
- Auto-completion of expired sessions happens lazily on server time, with a grace period.
- API sessions use `claims.sub` directly as `sessions.user_id`; timetable/profile flows resolve an internal `users.id` UUID.

---

## Frontend Architecture

The WorkSpace frontend is framework-free: **vanilla HTML5, CSS3 with design tokens, and ES modules**, organized as feature slices instead of technology layers.

```mermaid
flowchart TB
    subgraph Client["Workspace frontend / client"]
        subgraph App["app/ · shell"]
            ROUTER["router"]
            CONFIG["config / feature flags"]
            HTTP["api · httpClient"]
            STORE["storage"]
        end

        subgraph Shared["shared/"]
            TOKENS["design tokens"]
            COMP["reusable components"]
        end

        subgraph Modules["modules/ · feature slices"]
            AUTH["authentication"]
            ONB["onboarding"]
            DASH["dashboard"]
            SESS["session"]
            TIME["timetable"]
            SCHED["schedule"]
            AN["analytics"]
            FOCUS["focus-monitor"]
            PROF["profile"]
            SET["settings"]
        end
    end

    Modules --> App
    Modules --> Shared
    DASH --> HTTP
    AUTH --> HTTP
    HTTP -->|"REST + Bearer token"| BE["FastAPI backend"]
```

- Each module owns its `pages/`, `components/`, `state/`, `services/`, `styles/`, and contracts.
- A singleton state store per module prevents cross-module mutation.
- `local_server.py` serves the client on `:3000` and injects non-secret runtime config (`clerkPublishableKey`, `apiBaseUrl`) from `.env.local`.
- A **Developer Panel** in development mode can toggle auth states, skip onboarding, flip feature flags, and simulate latency or server errors.

---

## The YouTube Educational Classifier

`Youtube-Video-Filter/` is an NLP model that decides whether a YouTube video is educational.

```text
video_id
   │
   ▼
YouTube Data API v3 ──► title, description, tags, category id
youtube-transcript-api ──► subtitles
   │
   ▼
Text cleaning + stemming + NLTK preprocessing
   │
   ▼
Keras ANN (2 dense hidden layers + output layer)
   │
   ▼
"educational content" / "does not seem to be educational content"
   │
   ▼
WorkSpace normalizes to EDUCATION_WORK · DISTRACTION · ERROR
```

- Trained on 2,301 videos (1,200 educational / 1,101 non-educational) using tags, category ID, description excerpts, and subtitle excerpts.
- Training notes report **99.56% accuracy**, ahead of tried logistic regression (99.33%) and XGBoost (98%).
- Supports English and Hindi text.
- The backend loads the model lazily, isolates the working directory for relative model paths, and captures non-ASCII stdout safely on Windows.

---

## Tech Stack

| Area | Technologies |
|---|---|
| **Frontend** | HTML5, CSS3 (design tokens), vanilla JavaScript ES modules, Clerk JS SDK |
| **Browser extension** | Chrome Manifest V3, service worker, tabs/storage/notifications APIs |
| **Backend** | Python 3.11, FastAPI 0.104, Uvicorn, Pydantic v2, python-jose |
| **Database** | PostgreSQL 15/16, SQLAlchemy 2 async, asyncpg, Alembic |
| **Auth** | Clerk (RS256 JWT, JWKS cache) |
| **ML / NLP** | TensorFlow 2.21 / Keras, scikit-learn, NLTK, pandas, joblib, YouTube Data API v3, youtube-transcript-api |
| **Computer vision (standby)** | MediaPipe, OpenCV, NumPy, Pillow |
| **Voice prototype (standby)** | Node.js, Express, Multer, CORS |
| **Dev / tooling** | pytest, Turborepo, VS Code |

---

## Getting Started

### Prerequisites

| Requirement | Notes |
|---|---|
| **Python 3.11** | 3.11.x tested |
| **Node.js 18+** | For the Express server, voice prototype, and extension tests |
| **PostgreSQL 15/16** | Local or reachable instance |
| **Chrome / Edge** | For the Manifest V3 extension |
| **Git** | Windows 11 is the primary documented dev environment |

> Full Windows walkthrough: [`SETUP.md`](SETUP.md) · fresh-machine checklist: [`SETUP_CHECKLIST.md`](SETUP_CHECKLIST.md)

### 1. Clone

```powershell
git clone https://github.com/SAMRATKALKI/Workspace_Backend.git
cd Workspace_Backend
```

### 2. Backend (FastAPI + PostgreSQL)

```powershell
cd ai-backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt

# Environment
Copy-Item .env.example .env
# Edit .env: DATABASE_URL, CLERK_JWKS_URL, YOUTUBE_KEY, ...

# Database (once)
psql -U postgres -h localhost -c "CREATE DATABASE workspace OWNER \"USER\";"

# Schema
alembic upgrade head

# Run
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Minimum required environment for a useful local run:

```dotenv
DATABASE_URL=postgresql+asyncpg://USER:PASSWORD@localhost:5432/workspace
CLERK_JWKS_URL=https://YOUR-CLERK-DOMAIN.clerk.accounts.dev/.well-known/jwks.json
YOUTUBE_KEY=your-youtube-data-api-v3-key
FRONTEND_URL=http://localhost:3000
```

Verify:

```powershell
curl.exe http://localhost:8000/health
curl.exe http://localhost:8000/health/detailed
```

### 3. Frontend

```powershell
cd "Workspace frontend"

# Optional: configure Clerk publishable key + API base URL
Copy-Item .env.example .env.local

python local_server.py
# open http://localhost:3000
```

Alternatively, the Express scaffold in `Workspace frontend/server/`:

```powershell
cd "Workspace frontend/server"
npm install
npm start
```

### 4. Browser extension

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select `browser-extension/`.
4. Pin the extension and open its popup to start/stop a focus session.

The extension expects the backend at `http://localhost:8000` for Layer 2 classification.

---

## Running Everything

| Service | Default URL | Command |
|---|---|---|
| FastAPI backend | `http://localhost:8000` | `python -m uvicorn app.main:app --port 8000` (from `ai-backend`) |
| WorkSpace frontend | `http://localhost:3000` | `python local_server.py` (from `Workspace frontend`) |
| Express scaffold | `http://localhost:3000` | `npm start` (from `Workspace frontend/server`; alternative to `local_server.py`) |
| Voice assistant prototype | `http://localhost:4001` | `npm run dev` (from `backend`) |
| PostgreSQL | `localhost:5432` | local service or Docker |
| Metrics (optional) | configured `METRICS_PORT` | enabled with `ENABLE_METRICS=true` |

Debug mode adds `/docs` and `/redoc`:

```powershell
# in ai-backend/.env
DEBUG=true
```

---

## API Surface

Routers registered by `ai-backend/app/main.py`:

| Domain | Representative endpoints | Purpose |
|---|---|---|
| **Health** | `GET /`, `GET /health`, `GET /health/detailed` | Liveness + real database check |
| **Analysis** | `POST /analyze/screen`, `/analyze/focus`, `/analyze/tab`, `/analyze/posture`, `/analyze/youtube` | Content, attention, posture, and YouTube classification |
| **Sessions** | `POST /session/start`, `GET /session/focus/current`, `GET /session/{id}`, `PUT /session/{id}/end`, `GET /session/user/{user_id}`, `GET /session/analytics/study-capacity-growth` | Session lifecycle and analytics |
| **Study plans** | `/study-plans/timetable`, `/study-plans/daily`, `/study-plans/templates*` | Timetables, daily plans, templates |
| **Profile** | `GET /profile/me`, `GET /profile/status`, `PUT /profile/me`, `POST /profile/sync-local` | User profile and study goals |
| **Assistant** | `POST /intelligent-assistant/voice-command`, `POST /intelligent-assistant/analyze-context`, `GET /intelligent-assistant/motivation` | Coaching responses |
| **Metrics** | `/metrics`, `/metrics/prometheus`, `/metrics/reset`, `/metrics/health` | Conditional on `ENABLE_METRICS` |
| **Debug** | `/debug/layer2` | Conditional on debug settings |

Response envelopes, auth requirements, and error codes per endpoint are documented in [`docs/API_CONTRACTS.md`](docs/API_CONTRACTS.md).

---

## Testing

```powershell
# Backend test suite
cd ai-backend
python -m pytest -q

# Compile check across app, migrations and tests
python -m compileall app migrations tests
```

Extension tests are Node-based:

```powershell
cd browser-extension
node test_youtube_extractor.js
node test_layer2_integration.js
# see tests/layer1 and tests/e2e for the full suites
```

Database-backed tests are meant to run against a dedicated test database (for example `workspace_test`), never a real one.

---

## Documentation

| Document | What it covers |
|---|---|
| [`SETUP.md`](SETUP.md) | Windows 11 backend setup, env vars, migrations, verification |
| [`SETUP_CHECKLIST.md`](SETUP_CHECKLIST.md) | Complete fresh-machine walkthrough |
| [`docs/CODEBASE_ARCHITECTURE.md`](docs/CODEBASE_ARCHITECTURE.md) | Canonical repository architecture, layers, flows |
| [`docs/API_CONTRACTS.md`](docs/API_CONTRACTS.md) | Canonical API contracts |
| [`docs/DASHBOARD_ARCHITECTURE.md`](docs/DASHBOARD_ARCHITECTURE.md) | Dashboard backend integration audit |
| [`docs/FOCUS_MONITORING.md`](docs/FOCUS_MONITORING.md) | Focus monitoring design |
| [`docs/LAYER2_YOUTUBE_CLASSIFIER.md`](docs/LAYER2_YOUTUBE_CLASSIFIER.md) | Layer 2 specification |
| [`ARCHITECTURE_AUDIT.md`](ARCHITECTURE_AUDIT.md) | Historical full architecture audit |
| [`Workspace frontend/docs/`](Workspace%20frontend/docs/README.md) | Product, architecture, and development docs for the UI |

---

## Project Status & Roadmap

| Area | Status |
|---|---|
| Browser extension Layer 1 & Layer 2 | **Active** |
| FastAPI backend (sessions, plans, profile, YouTube) | **Active** |
| YouTube classifier | **Active** |
| WorkSpace frontend (landing, auth, onboarding, dashboard, timetable) | **Active** |
| Standalone biometric CV service | **Standby / not wired** |
| Node voice assistant | **Standby / not wired** |
| Legacy `frontend/` dashboard | **Not wired** |
| Layer 3 (multimodal screen analysis) | **Planned** |
| Layer 4 (webcam fatigue & posture) | **Planned / standby** |

Next milestones:

- Production backend integration for dashboard heatmap, growth, and monitoring (replace mocks with PostgreSQL aggregation).
- Authoritative backend `session_end` / deadline field for the timer.
- Layer 3 screen-content analysis for non-YouTube mixed domains.
- Electron wrapper with system idle detection, overlays, and offline-first sync.
- Voice coaching and biometric fatigue tracking wired into the runtime.

---

## Contributing

1. Read [`docs/CODEBASE_ARCHITECTURE.md`](docs/CODEBASE_ARCHITECTURE.md) and [`Workspace frontend/docs/development/Contributing.md`](Workspace%20frontend/docs/development/Contributing.md).
2. Keep the layering: detection in the backend, enforcement in the extension, UI logic in feature modules.
3. Preserve the invariants: fail-open on errors, backend as timer authority, verified identity only, no fabricated analytics.
4. Follow the existing naming and module conventions, and add tests where behavior changes.
5. Never commit `.env` files, model weights you don't own, or generated caches.

---

## License

MIT License © 2026 WorkSpace — see [`Workspace frontend/LICENSE`](Workspace%20frontend/LICENSE).
