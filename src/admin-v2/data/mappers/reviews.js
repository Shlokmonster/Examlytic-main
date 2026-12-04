/**
 * Pure mappers for the Review Queue (no Supabase imports; unit-tested).
 * Rules match the page's original behaviour:
 *  - a case needs review with 3+ events or any danger-severity event
 *  - weight: danger events x3, others x1; >=12 high, >=6 medium, else low
 *  - integrity = max(60, 100 - 1.5 x events) (same as the old dashboard)
 */
import { alertInfo } from '../../utils/alerts.js';

export const PRIORITY = {
  high: { label: 'High', tone: 'danger', rank: 0 },
  medium: { label: 'Medium', tone: 'warning', rank: 1 },
  low: { label: 'Low', tone: 'neutral', rank: 2 },
};

/** High-severity events count 3x. Same severities as the Live Monitor alerts. */
export function weigh(events) {
  return events.reduce((sum, e) => sum + (alertInfo(e.type).severity === 'danger' ? 3 : 1), 0);
}

export const needsReview = (events) => events.length >= 3 || events.some((e) => alertInfo(e.type).severity === 'danger');

export function priorityOf(events) {
  const w = weigh(events);
  if (w >= 12) return 'high';
  if (w >= 6) return 'medium';
  return 'low';
}

/** Flag types with counts, danger first, then most frequent. */
export function flagBreakdown(events) {
  const counts = {};
  events.forEach((e) => (counts[e.type] = (counts[e.type] || 0) + 1));
  return Object.entries(counts)
    .map(([type, count]) => ({ type, count, ...alertInfo(type) }))
    .sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'danger' ? -1 : 1));
}

export const integrityFrom = (n) => Math.max(60, Math.round(100 - n * 1.5));

/** Verdict from a case row, in the reviewStore shape ({status, note, by, reviewer_id, at}) or null. */
export function reviewFromRow(row) {
  if (!row?.review_status) return null;
  return {
    status: row.review_status,
    note: row.review_note || '',
    by: row.reviewer_name || 'Admin',
    reviewer_id: row.reviewer_id || null,
    at: row.decided_at,
  };
}

/** Verdict that a new admin report reopened: { status, note, by, at } or null. */
function previousReview(p) {
  if (!p?.status) return null;
  return { status: p.status, note: p.note || '', by: p.by || 'Admin', at: p.decided_at || null };
}

/**
 * examlytic_attempt_events JSON -> [{ id, type, offset_seconds, created_at }].
 * offset_seconds is measured from the recording start (when the attempt has a
 * RECORDING_STARTED log; migration 20261206000100), else from the attempt start.
 * duration_seconds: how long a webcam episode / tab switch lasted (or null).
 * before_recording: it happened before the recording started (shown at 0:00).
 * Admin reports (PROCTOR_FLAGGED) also carry { note, reported_by, previous_review }.
 */
export function mapEvents(list) {
  return (Array.isArray(list) ? list : []).map((e) => ({
    id: e.id,
    type: e.type,
    offset_seconds: Math.max(0, Number(e.offset_seconds) || 0),
    duration_seconds: Number(e.duration_seconds) > 0 ? Number(e.duration_seconds) : null,
    before_recording: e.before_recording === true,
    created_at: e.created_at,
    note: e.note || '',
    reported_by: e.reported_by || null,
    previous_review: previousReview(e.previous_review),
  }));
}

/** 4.2 -> "4.2 s", 95 -> "1:35". */
export function formatLasted(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return '';
  if (s < 60) return `${Math.round(s * 10) / 10} s`;
  const r = Math.round(s);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
}

/** Short extra text for an event in the lists: "lasted 4.2 s", "before recording". */
export function eventExtra(e) {
  const parts = [];
  if (e?.duration_seconds) parts.push(`lasted ${formatLasted(e.duration_seconds)}`);
  if (e?.before_recording) parts.push('before recording');
  return parts.join(' · ');
}

/** Admin reports of an attempt, oldest first. */
export const adminReports = (events) =>
  events.filter((e) => e.type === 'PROCTOR_FLAGGED').sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

/** Score % rounded to one decimal, or null when there is none. */
export const toScore = (v) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 10) / 10);

/** Recording length in seconds, or null when nothing was recorded. */
export function toDuration(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * admin_review_cases_v1 row -> the case shape the Review Queue components use.
 * `roster` ({ class_name, roll_no } of the student) wins over the exam's class.
 */
export function mapCase(row, roster = null) {
  const events = mapEvents(row.events);
  return {
    id: row.attempt_id,
    student: {
      id: row.student_id,
      user_name: row.user_name || 'Student',
      email: row.email || '',
      user_avatar: row.user_avatar || null,
      class_name: roster?.class_name || row.class_name || '',
      roll_no: roster?.roll_no || row.roll_no || '',
    },
    attempt: {
      id: row.attempt_id,
      exam_id: row.exam_id,
      exam_title: row.exam_title || 'Exam',
      subject: row.subject || '',
      status: row.attempt_status,
      started_at: row.started_at,
      submitted_at: row.submitted_at,
      duration_minutes: Number(row.duration_minutes) || 0,
      recording_url: row.recording_url || null,
      recording_duration: toDuration(row.recording_duration),
      score: toScore(row.score),
      integrity_score: integrityFrom(events.length),
      events,
    },
    priority: priorityOf(events),
    flagged_at: row.submitted_at || row.started_at,
    review: reviewFromRow(row),
  };
}

/** Cloudinary: force a download instead of opening the video in the browser. */
export function downloadUrl(url) {
  if (!url) return null;
  return url.includes('/upload/') && !url.includes('/fl_attachment') ? url.replace('/upload/', '/upload/fl_attachment/') : url;
}
