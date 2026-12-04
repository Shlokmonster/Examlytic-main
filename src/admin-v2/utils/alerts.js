/**
 * Shared labels / categories / severities for proctoring events.
 * Keys are the real exam_flags.flag_type and exam_logs.event_type values.
 */
export const ALERT_TYPES = {
  NO_FACE_DETECTED: { label: 'No face detected', category: 'ai', severity: 'danger' },
  MULTIPLE_FACES_DETECTED: { label: 'Multiple faces detected', category: 'ai', severity: 'danger' },
  SUSPICIOUS_OBJECT_DETECTED: { label: 'Phone or book detected', category: 'ai', severity: 'danger' },
  LOOKING_AWAY: { label: 'Looking away', category: 'ai', severity: 'warning' },
  TAB_SWITCH: { label: 'Switched tab', category: 'browser', severity: 'warning' },
  FULLSCREEN_EXIT: { label: 'Exited fullscreen', category: 'browser', severity: 'warning' },
  SCREEN_SHARE_STOPPED: { label: 'Stopped screen share', category: 'browser', severity: 'danger' },
  SCREEN_SHARE_DECLINED: { label: 'Refused screen share', category: 'browser', severity: 'danger' },
  SCREEN_SHARE_PAUSED: { label: 'Screen share paused', category: 'browser', severity: 'warning' },
  // The webcam checks couldn't run (camera off or frozen, models not loaded).
  DETECTION_STALLED: { label: 'Camera checks paused', category: 'ai', severity: 'warning' },
  COPY_CUT_PASTE: { label: 'Copy / paste attempt', category: 'browser', severity: 'warning' },
  // Device checks / lockdown (src/services/proctoring/checks.js, useExamLockdown.js)
  SECOND_MONITOR: { label: 'Second monitor connected', category: 'browser', severity: 'danger' },
  SCREEN_SHARE_NOT_FULL: { label: 'Shared only part of the screen', category: 'browser', severity: 'danger' },
  VIRTUAL_DEVICE: { label: 'Virtual camera or audio', category: 'browser', severity: 'danger' },
  AUTOMATION_DETECTED: { label: 'Automation tool detected', category: 'browser', severity: 'danger' },
  DEVTOOLS_OPEN: { label: 'DevTools or side panel opened', category: 'browser', severity: 'danger' },
  VIRTUAL_MACHINE: { label: 'Virtual machine', category: 'browser', severity: 'warning' },
  UNSUPPORTED_BROWSER: { label: 'Unsupported browser', category: 'browser', severity: 'warning' },
  EXTENSION_ACTIVITY: { label: 'Browser extension activity', category: 'browser', severity: 'warning' },
  // Written by the proctor from Live Monitor (admin RPCs)
  PROCTOR_FLAGGED: { label: 'Flagged by proctor', category: 'proctor', severity: 'danger' },
  PROCTOR_WARNING: { label: 'Warning sent', category: 'proctor', severity: 'warning' },
  PROCTOR_TERMINATED: { label: 'Exam ended by proctor', category: 'proctor', severity: 'danger' },
};

export const alertInfo = (type) => ALERT_TYPES[type] || { label: type, category: 'browser', severity: 'warning' };
