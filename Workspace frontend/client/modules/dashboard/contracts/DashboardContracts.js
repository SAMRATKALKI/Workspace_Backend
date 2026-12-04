/* ============================================================
   DASHBOARD — Contracts
   JSDoc type definitions for all dashboard data shapes.
   UI, Services, State, and Mock all reference these types.
   ============================================================ */

/**
 * @typedef {Object} HeatmapDay
 * @property {string} date            - ISO date string "YYYY-MM-DD"
 * @property {number} studyHours      - Hours studied that day (0–16)
 * @property {number} targetHours     - Daily target hours for that day
 * @property {0|1|2|3|4} completionLevel - Visual intensity level (0: no study, 1: light, 2: mid, 3: target, 4: exceeded)
 * @property {number} [durationMinutes] - Real PostgreSQL `duration_minutes`; not fabricated
 * @property {number} [durationSeconds] - Real PostgreSQL `duration_seconds`
 * @property {number} [sessionsCount]   - Completed sessions counted that day
 */

/**
 * @typedef {Object} ConsistencyData
 * @property {HeatmapDay[]} heatmap      - Last 365 days of data (contiguous; zero-study days are real level-0)
 * @property {number} [todayHours]
 * @property {number|null} [dailyTarget]
 * @property {number} [streakDays]
 * @property {number|null} [dailyTargetMinutes]
 * @property {string} [timezone]
 * @property {string} [from]
 * @property {string} [to]
 * @property {string|null} [error]      - API failure; NOT genuine zero-study data
 * @property {boolean} [loaded]
 */

/**
 * @typedef {Object} GrowthPoint
 * @property {string} period             - Period label e.g. "DAY 1", "DAY 7"
 * @property {number} studyTime          - Study time in hours (0–8)
 * @property {number} focusScore         - Focus score (0–8)
 * @property {number} productivityIndex  - Productivity index (0–8)
 * @property {number} diff               - Change relative to previous checkpoint
 */

/**
 * @typedef {Object} GrowthData
 * @property {number}       currentScore  - Latest growth score (0–100)
 * @property {number}       weekTrend     - % change vs last week (can be negative)
 * @property {GrowthPoint[]} history      - Trajectory data points across time periods
 */

/**
 * @typedef {Object} MonitoringStatus
 * @property {boolean} faceDetected      - Whether a face is currently visible
 * @property {boolean} monitoringActive  - Whether the monitoring engine is running
 * @property {string}  lastChecked       - ISO timestamp of last status update
 */

/**
 * @typedef {Object} CurrentSession
 * @property {string} subject   - e.g. "Physics" (session.subject / timetable cells.work.value)
 * @property {string} workName  - alias of subject
 * @property {string} topic     - optional topic/description (timetable cells); '' if not present; never invented
 * @property {string} description - alias of topic
 * @property {string} goal      - optional study goal e.g. "45 minutes"; '' if not present
 * @property {string} goalText  - alias of goal
 * @property {number|null} goalMinutes - optional `goal_minutes`; null if not present
 * @property {string} endTime   - ACTUAL session end (backend `session_end`/`end_time`); NOT timetable `scheduled_end`
 * @property {string} sessionEnd - raw ISO actual session end
 * @property {string} actualEndTime - alias of sessionEnd
 * @property {string} scheduledEnd - timetable scheduled end (display only; NOT session timing)
 * @property {string} startTime - actual session start ISO
 * @property {string|null} sessionId
 * @property {string|null} timetableEntryId
 * @property {string} status
 */

/**
 * @typedef {Object} TimerState
 * Read-model only; backend persisted timestamps are the single timer authority.
 * `remainingSeconds` is recomputed from `deadlineMs`; never locally decremented.
 * @property {'loading'|'active'|'completed'|'break'|'idle'|'error'} [status]
 * @property {number}  [remainingSeconds] - recomputed from deadlineMs; not stored decremented
 * @property {number}  totalSeconds     - Total duration in seconds of current session
 * @property {boolean} isRunning        - backend `session_active`, not a local countdown
 * @property {number|null} deadlineMs   - effective session deadline epoch ms (backend `session_end`)
 * @property {number|null} startMs      - actual session start epoch ms (`session_start`)
 * @property {number|null} sessionId
 * @property {number}  [serverOffsetMs] - serverTime - clientNow for clock-skew safety
 * @property {string|null} [message]
 */

/**
 * @typedef {Object} DashboardState
 * @property {ConsistencyData|null}  consistency
 * @property {GrowthData|null}       growth
 * @property {MonitoringStatus|null} monitoring
 * @property {CurrentSession|null}   currentSession
 * @property {TimerState|null}       timer
 * @property {boolean}               isLoading
 * @property {string|null}           error
 */
