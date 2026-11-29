/**
 * The admin's inbox, built from data the app already has (no table of its own;
 * unit-tested). Each kind can be turned off in Settings → Alerts:
 *  - flag       realtime AI (ai_flags) and browser (browser) events, grouped by
 *               the alert cooldown like the Live Monitor
 *  - starting   published exams opening within the next hour (starting)
 *  - submitted  attempts finished in the last 24 hours (submissions)
 *  - review     one summary of Review Queue cases waiting for a decision
 * Disconnects need per-session polling and stay in the Live Monitor for now.
 */
import { ALERT_TYPES, alertInfo } from '../../utils/alerts.js';
import { withCooldown } from '../../pages/live-monitor/helpers.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const ms = (iso) => new Date(iso).getTime();

/**
 * events:  realtime activity (useExamActivity: { dedupeKey, type, examId, examAttemptId, studentId, userName, createdAt })
 * exams:   mapExamCard rows; rows: mapResultRow rows; cases: review cases (with .review)
 * alerts:  Settings → Alerts ({ cooldown_seconds, notify })
 * links:   { liveMonitor(examId), exams, student(id), reviews } -> paths
 * Returns [{ id, kind, title, body, link, created_at }] newest first (max `limit`).
 */
export function buildNotifications({ events = [], exams = [], rows = [], cases = [], alerts, links, now = Date.now(), limit = 50 }) {
  const notify = alerts?.notify || {};
  const examById = new Map(exams.map((e) => [e.id, e]));
  const out = [];

  // Flags: known AI detections and browser violations only (not the admin's own
  // actions, not internal logs such as BACK_NAVIGATION_BLOCKED).
  const flags = events
    .filter((e) => e?.createdAt && ALERT_TYPES[e.type])
    .map((e) => ({ e, info: alertInfo(e.type) }))
    .filter(({ info }) => (info.category === 'ai' && notify.ai_flags !== false) || (info.category === 'browser' && notify.browser !== false))
    .map(({ e }) => ({ id: e.dedupeKey, attempt_id: e.examAttemptId || e.studentId, type: e.type, created_at: e.createdAt, e }))
    .sort((a, b) => ms(b.created_at) - ms(a.created_at));
  for (const f of withCooldown(flags, alerts?.cooldown_seconds || 0)) {
    const exam = examById.get(f.e.examId);
    const times = f.repeats ? ` ×${f.repeats + 1}` : '';
    out.push({
      id: `flag:${f.id}`,
      kind: 'flag',
      title: `${alertInfo(f.type).label}${times}`,
      body: [f.e.userName || 'A student', exam?.title].filter(Boolean).join(' · '),
      link: f.e.examId ? links.liveMonitor(f.e.examId) : links.liveMonitor(''),
      created_at: f.created_at,
    });
  }

  // Exams opening within the next hour.
  if (notify.starting !== false) {
    for (const e of exams) {
      if (e.status !== 'published' || !e.is_active || !e.start_at) continue;
      const start = ms(e.start_at);
      if (start <= now || start - now > HOUR) continue;
      const mins = Math.max(1, Math.round((start - now) / MIN));
      out.push({
        id: `starting:${e.id}:${e.start_at}`,
        kind: 'starting',
        title: `${e.title} starts in ${mins} min`,
        body: [e.className, e.code && `code ${e.code}`].filter(Boolean).join(' · '),
        link: links.exams,
        created_at: new Date(start - HOUR).toISOString(),
      });
    }
  }

  // Submissions in the last 24 hours.
  if (notify.submissions) {
    for (const r of rows) {
      if (!r.submitted_at || now - ms(r.submitted_at) > 24 * HOUR) continue;
      out.push({
        id: `submitted:${r.attempt_id}`,
        kind: 'submitted',
        title: `${r.user_name} submitted`,
        body: [r.exam_title, r.score !== null && `${r.score}%`].filter(Boolean).join(' · '),
        link: links.student(r.student_id),
        created_at: r.submitted_at,
      });
    }
  }

  // One summary for the Review Queue (a new id whenever a new case arrives).
  const pending = cases.filter((c) => !c.review);
  if (pending.length) {
    const newest = pending.reduce((m, c) => Math.max(m, ms(c.flagged_at || 0)), 0);
    out.push({
      id: `review:${pending.length}:${newest}`,
      kind: 'review',
      title: `${pending.length} ${pending.length === 1 ? 'attempt needs' : 'attempts need'} review`,
      body: 'Open the Review Queue to decide',
      link: links.reviews,
      created_at: new Date(newest || now).toISOString(),
    });
  }

  return out.sort((a, b) => ms(b.created_at) - ms(a.created_at)).slice(0, limit);
}

/**
 * Read state kept per browser: ids read one by one, plus "everything up to
 * this moment" from Mark all as read.
 */
export const isRead = (n, state) => state.ids.includes(n.id) || ms(n.created_at) <= (state.allBefore || 0);
