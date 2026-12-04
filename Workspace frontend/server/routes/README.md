# server/routes/

Route declarations for the WorkSpace Express API.

Each file in this directory maps to an API resource and delegates to controllers.

## Convention

```js
// routes/auth.js
const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');

router.post('/google', authController.googleLogin);

module.exports = router;
```

Wire routes into `app.js`:
```js
const authRoutes = require('./routes/auth');
app.use('/api/auth', authRoutes);
```

## Planned Routes

| File | Prefix | Description |
|---|---|---|
| `auth.js` | `/api/auth` | Authentication (Google OAuth, JWT) |
| `analytics.js` | `/api/analytics` | Focus metrics, growth data |
| `sessions.js` | `/api/sessions` | Session records |
| `profile.js` | `/api/profile` | User profile management |

See [`docs/architecture/ApiContracts.md`](../../docs/architecture/ApiContracts.md) for request/response shapes.
