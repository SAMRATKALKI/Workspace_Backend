# server/services/

Business logic layer for the WorkSpace API.

Services are pure functions (or class instances) that contain all domain logic. They are called by controllers and call the database layer — never the other way around. They have no knowledge of HTTP (no `req`, `res`).

## Convention

```js
// services/authService.js
const db = require('../database/connection');
const jwt = require('jsonwebtoken');

async function loginWithGoogle(idToken) {
    // 1. Verify idToken with Google
    // 2. Find or create user in DB
    // 3. Issue JWT
    // 4. Return { user, accessToken, isNewUser, expiresIn }
}

module.exports = { loginWithGoogle };
```

## Planned Services

| File | Responsibility |
|---|---|
| `authService.js` | Google token verification, user lookup, JWT issuance |
| `analyticsService.js` | Focus score calculation, study hour aggregation |
| `sessionService.js` | Session create, read, complete |
| `profileService.js` | Profile read, update — replaces `mock/mockProfile.js` |

## Note on Mock Replacement

The frontend's `client/modules/[feature]/mock/` files are the current source of truth for service behavior. When implementing a real service here, match the response shapes defined in [`docs/architecture/ApiContracts.md`](../../docs/architecture/ApiContracts.md) exactly. Only the service layer in the client changes — components are unaffected (ADR-004).
