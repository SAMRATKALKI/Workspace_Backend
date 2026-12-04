# server/controllers/

Request handler functions for the WorkSpace API.

Controllers receive `(req, res, next)` from the router and delegate all business logic to the services layer. They are responsible only for:
- Extracting and validating request input
- Calling the appropriate service
- Formatting and sending the HTTP response

## Convention

```js
// controllers/authController.js
const authService = require('../services/authService');

exports.googleLogin = async (req, res, next) => {
    try {
        const { idToken } = req.body;
        if (!idToken) return res.status(400).json({ error: 'idToken is required' });

        const result = await authService.loginWithGoogle(idToken);
        return res.json(result);
    } catch (err) {
        next(err);
    }
};
```

## Planned Controllers

| File | Responsibility |
|---|---|
| `authController.js` | Google OAuth token validation, JWT issuance |
| `analyticsController.js` | Growth metrics, study hour aggregation |
| `sessionController.js` | Session CRUD operations |
| `profileController.js` | User profile read/write |
