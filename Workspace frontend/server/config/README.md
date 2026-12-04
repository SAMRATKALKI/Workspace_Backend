# server/config/

Server configuration modules.

## Files

| File | Purpose |
|---|---|
| `env.js` | Validates and exports all environment variables |
| `cors.js` | CORS policy for allowed origins |
| `jwt.js` | JWT signing options |

## Convention

```js
// config/env.js
require('dotenv').config({ path: '../.env' });

module.exports = {
    port: parseInt(process.env.PORT) || 3000,
    nodeEnv: process.env.NODE_ENV || 'development',
    databaseUrl: process.env.DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
};
```

All environment variables must be documented in the root [`.env.example`](../../.env.example).
