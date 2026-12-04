# server/database/

Database connection and migration management for WorkSpace.

**Target:** PostgreSQL via `pg` or `pg-promise`.

## Planned Files

| File | Purpose |
|---|---|
| `connection.js` | PostgreSQL connection pool |
| `migrations/` | SQL migration files (ordered by timestamp) |
| `seeds/` | Development seed data |

## Convention

```js
// database/connection.js
const { Pool } = require('pg');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production'
        ? { rejectUnauthorized: false }
        : false,
});

module.exports = { query: (text, params) => pool.query(text, params) };
```

## Schema Overview (Planned)

| Table | Purpose |
|---|---|
| `users` | User accounts, Google OAuth IDs |
| `profiles` | Onboarding data, study preferences |
| `sessions` | Study session records |
| `reflections` | Post-session reflection entries |

Storage keys currently used by the frontend (localStorage/sessionStorage `ws_*` prefix) will map to these tables when the backend is live.
