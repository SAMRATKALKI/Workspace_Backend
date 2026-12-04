/* ============================================================
   WORKSPACE SERVER — Express Application Entry
   ============================================================

   STATUS: Scaffolded — implementation in progress.

   This file bootstraps the Express server for the WorkSpace
   backend API. Currently no business logic is wired — this
   scaffold establishes the correct architecture contract:

     app.js                ← This file (entry point)
     routes/               ← Route declarations
     controllers/          ← Request handlers
     services/             ← Business logic
     config/               ← Server configuration
     database/             ← DB connection + migrations

   When implementing a route:
   1. Define the route in routes/
   2. Wire the controller in controllers/
   3. Put business logic in services/
   4. See docs/architecture/ApiContracts.md for contract shapes

   ============================================================ */

const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ---- Middleware ----------------------------------------------
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ---- Static Client ------------------------------------------
// Serves the client/ folder when the backend handles routing.
app.use(express.static(path.join(__dirname, '..', 'client')));

// ---- Health Check -------------------------------------------
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        environment: process.env.NODE_ENV || 'development',
        timestamp: new Date().toISOString(),
    });
});

// ---- Routes -------------------------------------------------
// Uncomment as routes are implemented:
//
// const authRoutes = require('./routes/auth');
// const analyticsRoutes = require('./routes/analytics');
//
// app.use('/api/auth', authRoutes);
// app.use('/api/analytics', analyticsRoutes);

// ---- Catch-all: Serve Client SPA ----------------------------
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'client', 'index.html'));
});

// ---- Start --------------------------------------------------
app.listen(PORT, () => {
    console.log(`[WorkSpace] Server running on http://localhost:${PORT}`);
    console.log(`[WorkSpace] Environment: ${process.env.NODE_ENV || 'development'}`);
});

module.exports = app;
