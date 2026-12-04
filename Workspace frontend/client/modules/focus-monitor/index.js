/* ============================================================
   FOCUS MONITORING — Public Module Surface
   Isolated subsystem. Integrates with existing session lifecycle.
   ============================================================ */

export { FocusMonitor, MonitoringStatus } from './focus-monitor.js';
export { FocusAnalyzer, estimateHeadPose, estimateGaze, eyeAspectRatio, landmarkConfidence, LM } from './focus-analyzer.js';
export { FocusMetricsTracker, computeFocusScore } from './focus-metrics.js';
export { FocusStates, FaceStates, GazeDirections, DEFAULT_FOCUS_CONFIG, createFocusConfig } from './focus-config.js';
export { focusApi } from './focus-api.js';
export { appConsent, browserCameraPermission, enableFocusMonitoring, releaseStreamTracks, cameraStreamAvailable } from './focus-consent.js';
export { FocusMonitorService, focusMonitorService } from './focus-monitor-service.js';
