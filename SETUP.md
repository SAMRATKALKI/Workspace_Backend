# WorkSpace Backend — Windows 11 Setup

No credentials are committed. Create local `ai-backend/.env`; never commit `.env`, keys, generated venvs, or caches. No history rewrite/commit/push is implied by setup.

## Prerequisites
Git; Python 3.11 (3.11.4 tested); PostgreSQL 15/16 local or reachable; PowerShell `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`; network for pip/Clerk/YouTube.

## Clone
```powershell
git clone https://github.com/SAMRATKALKI/Workspace_Backend.git
cd Workspace_Backend
```
`Youtube-Video-Filter` is a regular tracked directory, not a submodule; no `.gitmodules`. `git submodule update` not needed for it.

## Virtual environment
```powershell
cd ai-backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
$env:PYTHONDONTWRITEBYTECODE = "1"
```
`app.main` sets `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8:replace`, UTF-8 stdout/stderr. Pinned `tensorflow==2.21.0`, `numpy==1.26.4`, `opencv-python==4.8.1.78`, `mediapipe==0.10.32`. `mediapipe==0.10.9` conflicts with `tensorflow==2.21.0` protobuf. No `pip freeze`. Run `pip check`. Do not commit `ai-backend/venv`. Optional `python -m pip install -r ..\Youtube-Video-Filter\requirements.txt`. `tensorflow==2.21.0` remains required. `libclang` is transitive package inside generated venv, not app source and not committed.

## Environment
```powershell
Copy-Item .env.example .env
notepad .env
```
`app.core.config.Settings` reads `.env` from current working directory; run from `ai-backend`. No `.env` committed. `.env.example` preserved. `.env`, `.env.*`, `!.env.example` gitignore.

Required:
- `DATABASE_URL=postgresql+asyncpg://USER:PASSWORD@localhost:5432/workspace`. `app.core.database` requires it. DB name is in URL, not `POSTGRES_DB_NAME`. `postgresql+asyncpg` required.
- `CLERK_JWKS_URL=https://YOUR-CLERK-DOMAIN.clerk.accounts.dev/.well-known/jwks.json`.
- `CLERK_JWT_AUDIENCE=your-audience` if required; `CLERK_JWT_ISSUER=https://YOUR-CLERK-DOMAIN.clerk.accounts.dev` if required.
- `YOUTUBE_KEY=...` for Layer 2 `/analyze/youtube`; YouTube Data API v3. `Youtube-Video-Filter/model.py` reads `YOUTUBE_KEY`.
- `ENABLE_AUTH=true`. Current `app.core.auth.get_current_user` checks `CLERK_JWKS_URL`, not `ENABLE_AUTH`. Protected routes require Clerk Bearer JWT. `ENABLE_AUTH=false` is not a general public-route switch. `get_optional_user` no-token returns None; invalid tokens reject.
- `PYTHON_PORT=8000`, `DEBUG=false`, `LOG_LEVEL=INFO`, `APP_NAME`, `APP_VERSION`, `FRONTEND_URL=http://localhost:3000`, `FRONTEND_VERCEL_URL`, `PRODUCTION_FRONTEND_URL`, `ALLOWED_ORIGINS`, `CHROME_EXTENSION_ORIGINS`, `ENABLE_CORS=true`, `ENABLE_RATE_LIMITING`, `RATE_LIMIT_REQUESTS_PER_MINUTE`, `ANALYSIS_RATE_LIMIT_PER_MINUTE`, `AUTH_RATE_LIMIT_PER_5MIN`, `ENABLE_REQUEST_LOGGING`, `MAX_CONCURRENT_ANALYSES`, `ANALYSIS_TIMEOUT_SECONDS`, `ENABLE_METRICS`, `METRICS_PORT`, `ENABLE_DEBUG_LAYER2_ENDPOINT`, `SESSION_EXPIRY_GRACE_MINUTES`, `SESSION_DEFAULT_DURATION_MINUTES`, `URL_CACHE_TTL=60`, `JWKS_CACHE_TTL=300`, `DEFAULT_EDU_URL`, `POSTGRES_DB_NAME=workspace`, `PYTHONUTF8`, `PYTHONIOENCODING`, `PYTHONDONTWRITEBYTECODE`.
- `REDIS_URL` optional placeholder; current app does not use Redis. PostgreSQL `url_cache` used. `SENTRY_DSN`, `PROMETHEUS_PORT`, `ENVIRONMENT`, `AI_MODEL_PATH`, `SCREEN_ANALYSIS_MODEL`, `FOCUS_DETECTION_MODEL`, `POSTURE_ANALYSIS_MODEL` placeholders not read by current `Settings`. Feature flags `ENABLE_POSTURE_ANALYSIS`, `ENABLE_SCREEN_ANALYSIS`, `ENABLE_FOCUS_ANALYSIS`, `ENABLE_TAB_ANALYSIS` in example not read by `app.main`. `ENABLE_AUTH` `ENABLE_CORS` `ENABLE_RATE_LIMITING` `ENABLE_METRICS` read.

## Assets
Keep `ai-backend/face_landmarker.task`, `ai-backend/calibration.json`, `Youtube-Video-Filter/model.py`, `video_filter.keras`, `column_transformer.joblib`, `count_vectorizer.joblib`, `nltk_data`. `calibrate.py` uses `ai-backend/face_landmarker.task`. `app.services.face_analysis_service` pre-existing `face_detection_confidence`, `app.utils.image_utils`, non-app imports issues not fixed; not imported by `app.main`. `app.services.screen_service` `ai_modules.analyzers` optional mock. `screen_analysis_service` `cv2` satisfied. `app.services.youtube_service` uses repo-root `Youtube-Video-Filter`, `parents[3]`. `app.services.youtube_service` may return `ERROR` fail-open; not claiming full Layer 2 verification. `app.core.config.Settings` no `settings` object. `app.main` `app.main:app`. No `ai_modules` added. No schema changes. No migration changes. No `MONGODB`. `REDIS` no. `ENABLE_AUTH` no. `CLERK_JWKS_URL` no. `YOUTUBE_KEY` no.

## PostgreSQL
```powershell
psql -U postgres -h localhost -c "CREATE USER \"USER\" WITH PASSWORD 'PASSWORD';"
psql -U postgres -h localhost -c "CREATE DATABASE workspace OWNER \"USER\";"
```
Replace placeholders; do not commit passwords. No PostgreSQL service in `ai-backend/docker-compose.yml`.

## Migrations
```powershell
alembic upgrade head
alembic current
alembic history -r base:head
alembic heads
```
No schema/migration history changes. `migrations/env.py` uses `DATABASE_URL` via `app.core.database.get_async_engine`; `alembic.ini` `script_location=%(here)s\migrations`. Head `g1a2b3c4d5e6`. `alembic current` `h1a2b3c4d5e6` `alembic_version` no matching migration issue not fixed. `alembic history` plain may no output; `-r base:head` works.

## Start
```powershell
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```
or `python app\main.py` from `ai-backend`. `app.main.__main__` `uvicorn.run("app.main:app", host="0.0.0.0", port=..., reload=..., log_level=...)`. Original `uvicorn.run("main:app")` incorrect. `app.main` inserts `ai-backend` in `sys.path`. `DEBUG=true` enables `/docs`, `/redoc`, reload.

## Verify
```powershell
curl.exe http://localhost:8000/health
curl.exe http://localhost:8000/health/detailed
curl.exe http://localhost:8000/
curl.exe -X POST http://localhost:8000/session/start -H "Content-Type: application/json" -d "{\"user_id\":\"local-test\",\"goal_minutes\":25}"
curl.exe -X POST http://localhost:8000/analyze/youtube -H "Content-Type: application/json" -d "{\"video_id\":\"dMG_ROukJ0w\"}"
python -m pytest -q
python -m compileall app migrations tests
```
`/health`; `/health/detailed` real PostgreSQL `SELECT 1`; `GET /`; `POST /analyze/youtube` 200 `ERROR` fail-open; `POST /analyze/screen`, `/analyze/focus`, `/analyze/tab`, `/analyze/posture`; `POST /session/start`, `GET /session/focus/current`, `GET /session/{session_id}`, `PUT /session/{session_id}/end`, `GET /session/user/{user_id}`, `GET /session/analytics/study-capacity-growth`, `/session-focus`, `/study-plans`, `/profile`; `/debug/layer2` only debug/enable; `/metrics` only enable. Clerk Bearer required where `get_current_user`. `/docs` only debug. `python .\test_l2_youtube.py`; `python .\test_backend.py` server; `python .\test_postgres.py` PostgreSQL. No `pytest.ini`/`requirements-dev`. Tests not modified. `session.py` `get_study_capacity_growth` user uncommitted preserved.

## Generated files
`.gitignore` ignores `venv/`, `.venv/`, `env/`, `__pycache__`, `*.py[cod]`, `.pytest_cache`, `.turbo`, `.kilo`, `.env`, `.env.*`, `!.env.example`, logs/temp, key/cert, `*.tfstate`, `.DS_Store`, etc. Preserve source, migrations, requirements, `face_landmarker.task`, `calibration.json`, `Youtube-Video-Filter` model assets. No commit/push/history rewrite.
