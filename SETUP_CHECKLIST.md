# WorkSpace Backend — Setup Checklist

## Prerequisites

- **Python 3.11+** — https://www.python.org/downloads/
- **Node.js 18+** — https://nodejs.org/
- **MongoDB 5.0+** — `docker run -d -p 27017:27017 --name mongodb mongo:5.0`
- **Redis 7+** (optional) — `docker run -d -p 6379:6379 --name redis redis:7-alpine`

## Numbered Setup Steps

### 1. Clone the repository
```bash
git clone <your-repo-url>
cd "Workspace backend/Workspace-new"
```

### 2. Set up the Python AI Backend
```bash
cd ai-backend
python -m venv venv
source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

### 3. Configure environment
```bash
cp .env.example .env
```
Edit `.env`:
- `DEBUG=true`
- `ENABLE_AUTH=false` (for local dev without Clerk)
- `MONGODB_URL=mongodb://localhost:27017`
- `MONGODB_DB_NAME=workspace_ai`

**For production**, provide:
- `MONGODB_URL=<your MongoDB Atlas connection string>`
- `CLERK_JWKS_URL=<your Clerk JWKS URL>`
- `CLERK_JWT_AUDIENCE=<your Clerk audience>`
- `CLERK_JWT_ISSUER=<your Clerk issuer URL>`
- `FRONTEND_URL=<your frontend URL>`
- `DEBUG=false`
- `ENABLE_AUTH=true`

### 4. Start MongoDB
```bash
# If using Docker:
docker start workspace-mongodb 2>/dev/null || docker run -d -p 27017:27017 --name workspace-mongodb mongo:5.0
```

### 5. Start the AI Backend
```bash
cd ai-backend
# Use working_main.py to avoid the broken hardcoded path in main.py
python working_main.py
```
The API will be available at `http://localhost:8000`

### 6. Database indexes (auto-created)
Indexes are created automatically on startup via the FastAPI lifespan handler. No separate migration command is needed.

### 7. (Optional) Start the Node.js Voice Backend
```bash
cd backend
npm install
npm run dev
# Listens on port 4001
```

### 8. (Optional) Start Redis
```bash
docker run -d -p 6379:6379 --name workspace-redis redis:7-alpine
# Note: Redis is NOT used by application code currently — MongoDB is used for caching
```

### 9. (Optional) Run tests
```bash
cd ai-backend
python test_backend.py
# Requires server running on localhost:8000
```

### 10. Verify setup
```bash
curl http://localhost:8000/health
# Expected: {"status": "ok", "python": true, "time": "..."}

curl http://localhost:8000/
# Expected: {"name": "WorkSpace AI Backend", "version": "1.0.0", ...}
```

## Docker Deployment (Alternative)

```bash
cd ai-backend
docker-compose up -d              # MongoDB, Redis, Backend
docker-compose --profile monitoring up -d  # + Prometheus + Grafana
```

Ports exposed:
- `8000` — AI Backend
- `27017` — MongoDB
- `6379` — Redis (optional)
- `9090` — Prometheus (monitoring profile)
- `3000` — Grafana (monitoring profile)

## Known Issues (FIXED during audit)

1. **main.py broken path** — FIXED. Replaced hardcoded macOS path with dynamic path.
2. **rate_limiting.py missing** — FIXED. Created with proper implementation.
3. **Hardcoded MongoDB credentials** — FIXED. Replaced with local default.
4. **Extension backend integration was disabled** — FIXED. `background_simple.js` now calls backend API with local fallback.

## Remaining Issues for Production

1. Add `cv2`, `mediapipe`, `numpy`, `structlog` to `requirements.txt` (used by `screen_analysis_service.py` and `face_analysis_service.py`) or remove those services.
2. Configure Clerk authentication by setting `CLERK_JWKS_URL`, `CLERK_JWT_AUDIENCE`, `CLERK_JWT_ISSUER` in `.env`.
3. Set `ENABLE_AUTH=true` and `ENABLE_RATE_LIMITING=true` in production `.env`.
4. Set production `MONGODB_URL` in `.env`.
5. Set `FRONTEND_URL` to your production frontend domain.
