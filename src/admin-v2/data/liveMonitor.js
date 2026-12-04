/**
 * Admin v2 Live Monitor data layer (Supabase).
 *
 * Reads (admin-only RPCs, migration 20261129000400_live_monitor.sql):
 *  - admin_live_exams_v1(include)   exams with sessions in the last 24h / open now
 *  - admin_live_sessions_v1(exam)   one row per attempt with live status + flag count
 *  - admin_exam_alerts_v1(exam)     AI flags + browser events history
 * Live alerts come from the shared Realtime channel (useExamActivity), and the
 * sessions list is re-polled every few seconds by the page.
 * Actions: warn / message, flag for review, end exam (admin RPCs) and
 * AI grading of written answers after an end (edge function grade-written).
 */
import supabase from '../../SupabaseClient';
import { ALERT_TYPES } from '../utils/alerts';
import { rpc } from './db';
import { getRoster } from './students';
import { fetchCached, invalidate } from './useData';

export { ALERT_TYPES };

const ALERT_KEYS = Object.keys(ALERT_TYPES);

export async function listLiveExams(includeExamId = null) {
  const rows = await rpc('admin_live_exams_v1', { p_include_exam_id: includeExamId || null });
  return (rows || []).map((r) => ({
    id: r.id,
    title: r.title,
    class_name: r.class_name || '',
    code: r.code,
    started_at: r.started_at,
    duration_minutes: Number(r.duration_minutes) || 90,
    students: Number(r.students) || 0,
    active: Number(r.active) || 0,
  }));
}

/** className: the exam's class, used when the student has no class of their own. */
export async function listSessions(examId, className = '') {
  if (!examId) return [];
  const [rows, roster] = await Promise.all([
    rpc('admin_live_sessions_v1', { p_exam_id: examId }),
    fetchCached(getRoster).catch(() => new Map()),
  ]);
  return (rows || []).map((r) => ({
    id: r.id,
    exam_id: r.exam_id,
    student_id: r.student_id,
    user_name: r.user_name || 'Student',
    email: r.email || '',
    user_avatar: r.user_avatar || null,
    class_name: roster.get(r.student_id)?.class_name || className,
    roll_no: roster.get(r.student_id)?.roll_no || '',
    status: r.status,
    stream_status: r.stream_status || 'STREAM_NOT_STARTED',
    started_at: r.started_at,
    last_heartbeat_at: r.last_heartbeat_at,
    submitted_at: r.submitted_at,
    flags_count: (Number(r.flags_count) || 0) + (Number(r.events_count) || 0),
  }));
}

export async function listAlerts(examId) {
  if (!examId) return [];
  const rows = await rpc('admin_exam_alerts_v1', { p_exam_id: examId, p_types: ALERT_KEYS, p_limit: 200 });
  return (rows || []).map((r) => ({
    id: r.id,
    exam_id: r.exam_id,
    attempt_id: r.attempt_id,
    student_id: r.student_id,
    user_name: r.user_name || 'Student',
    type: r.type,
    created_at: r.created_at,
  }));
}

/** Realtime activity event (useExamActivity) -> alert row for this exam, or null. */
export function toLiveAlert(event, examId, sessionsByAttempt) {
  if (!event || !ALERT_TYPES[event.type]) return null;
  const session = event.examAttemptId ? sessionsByAttempt.get(event.examAttemptId) : null;
  const eventExam = event.examId || session?.exam_id || null;
  // A student who just started may not be in the (polled) sessions list yet.
  // Show the alert right away; the page refetches sessions for the name.
  if (eventExam !== examId || !event.examAttemptId) return null;
  return {
    id: event.dedupeKey || `${event.source}:${event.id}`,
    exam_id: examId,
    attempt_id: event.examAttemptId,
    student_id: event.studentId,
    user_name: session?.user_name || event.userName || 'Student',
    unknown_session: !session,
    type: event.type,
    created_at: event.createdAt,
    isNew: true,
  };
}

/* ---- Proctor actions ---- */

export async function sendProctorMessage(attemptId, kind, body = '') {
  await rpc('admin_send_proctor_message_v1', { p_attempt_id: attemptId, p_kind: kind, p_body: body });
}

/** Flag for review: the attempt goes to the Review Queue once the student finishes. */
export async function flagAttempt(attemptId, note = '') {
  await rpc('admin_flag_attempt_v1', { p_attempt_id: attemptId, p_note: note });
  invalidate('reviews');
}

/** Ends the exam for one student. Written answers are then graded by AI. */
export async function terminateAttempt(attemptId, reason = '') {
  const result = await rpc('admin_terminate_attempt_v1', { p_attempt_id: attemptId, p_reason: reason });
  if (result?.success === false) {
    throw new Error(result.error === 'ALREADY_FINISHED' ? 'This student has already finished.' : 'Could not end the exam.');
  }
  if (Number(result?.pending_count) > 0) {
    supabase.functions.invoke('grade-written', { body: { attempt_id: attemptId } }).catch(() => {});
  }
  invalidate('attempts', 'exams', 'reviews');
  return result;
}
