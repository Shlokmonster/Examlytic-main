export { alertInfo } from '../../utils/alerts.js';

export function clockTime(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Seconds left for a session given its own start time and the exam duration. */
export function secondsLeft(session, exam, now) {
  if (!exam) return 0;
  const end = new Date(session.started_at).getTime() + exam.duration_minutes * 60 * 1000;
  return Math.max(0, (end - now) / 1000);
}

/**
 * live | reconnecting | lost | submitted | ended (by proctor) | expired (time ran out, not submitted)
 * `interrupted` comes from the server when no heartbeat arrived for 45s.
 */
export function connectionOf(session) {
  if (session.status === 'completed') return 'submitted';
  if (session.status === 'terminated') return 'ended';
  if (session.status === 'expired') return 'expired';
  if (session.status === 'interrupted' || session.stream_status === 'STREAM_RECONNECTING') return 'reconnecting';
  if (session.stream_status === 'STREAM_DISCONNECTED') return 'lost';
  return 'live';
}

export const isFinished = (session) => ['submitted', 'ended', 'expired'].includes(connectionOf(session));

/**
 * Alert cooldown (Settings → Alerts): repeats of the same alert type for the
 * same attempt within `seconds` of the group's first alert are grouped.
 * The group shows the NEWEST alert (its id and time) and moves to the top, so
 * a repeat never looks late or missing; `repeats` counts the extra ones and
 * `first_at` is when the group began. Input and output are newest first; 0 = off.
 */
export function withCooldown(alerts, seconds) {
  if (!seconds) return alerts;
  const windowMs = seconds * 1000;
  const groups = new Map(); // attempt + type -> { first: ms, alert: shown copy }
  const shown = [];
  for (const a of [...alerts].reverse()) {
    const key = `${a.attempt_id}:${a.type}`;
    const t = new Date(a.created_at).getTime();
    const g = groups.get(key);
    if (g && t - g.first < windowMs) {
      Object.assign(g.alert, { ...a, repeats: g.alert.repeats + 1, first_at: g.alert.first_at });
      continue;
    }
    const copy = { ...a, repeats: 0, first_at: a.created_at };
    groups.set(key, { first: t, alert: copy });
    shown.push(copy);
  }
  return shown.sort((x, y) => new Date(y.created_at) - new Date(x.created_at));
}
