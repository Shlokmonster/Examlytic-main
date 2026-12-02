/**
 * Pure mappers for the Students page and Student Profile (no Supabase imports; unit-tested).
 * Rows come from the RPCs in supabase/migrations/20261129000700_students_profile.sql.
 */
import { alertInfo } from '../../utils/alerts.js';
import { parseCsv } from '../../utils/csv.js';
import { pctChange } from './exams.js';
import { integrityFrom, mapEvents, reviewFromRow, toDuration, toScore } from './reviews.js';

const STATUSES = ['live', 'active', 'inactive', 'pending'];
const LETTERS = ['A', 'B', 'C', 'D'];
const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const count = (v) => Math.max(0, Number(v) || 0);

/* ---------- Students list ---------- */

/** admin_list_students_v1 row -> table row. avg_score is null until the student finishes an exam. */
export function mapStudent(row) {
  const avg = numOrNull(row.avg_score);
  const integrity = numOrNull(row.integrity_score);
  return {
    id: row.id,
    user_name: row.user_name || 'Student',
    email: row.email || '',
    user_avatar: row.user_avatar || null,
    created_at: row.created_at,
    class_name: row.class_name || '',
    roll_no: row.roll_no || '',
    exams_taken: count(row.exams_taken),
    avg_score: avg === null ? null : Math.round(avg),
    integrity_score: integrity === null ? 100 : Math.round(integrity),
    flags_30d: count(row.flags_30d),
    last_active_at: row.last_active_at || row.created_at,
    status: STATUSES.includes(row.status) ? row.status : 'active',
    pending: false,
  };
}

/**
 * admin_list_pending_students_v1 row -> table row for a student who hasn't
 * signed in yet (imported from a CSV). They have no account id, so the id is
 * derived from the email; `pending` marks them.
 */
export function mapPendingStudent(row) {
  const email = String(row.email || '').toLowerCase();
  return {
    id: `pending:${email}`,
    user_name: row.user_name || email.split('@')[0] || 'Student',
    email,
    user_avatar: null,
    created_at: row.created_at,
    class_name: row.class_name || '',
    roll_no: row.roll_no || '',
    exams_taken: 0,
    avg_score: null,
    integrity_score: 100,
    flags_30d: 0,
    last_active_at: row.created_at,
    status: 'pending',
    pending: true,
  };
}

/** Roster row for admin_update_roster_v1: signed-in students by id, pending ones by email. */
export const rosterKey = (s) => (s.pending ? { email: s.email } : { id: s.id });

/** admin_students_overview_v1 -> the four stat cards. Changes compare with 30 days ago. */
export function mapStudentStats(o) {
  const avg = numOrNull(o?.avg_score);
  return {
    total: { value: count(o?.total_students), changePct: pctChange(o?.total_students, o?.total_students_30d_ago) },
    liveNow: count(o?.live_now),
    averageScore: { pct: avg === null ? null : Math.round(avg), changePct: pctChange(o?.avg_score, o?.avg_score_30d_ago) },
    flagged: { value: count(o?.flagged_30d), changePct: pctChange(o?.flagged_30d, o?.flagged_prev_30d) },
  };
}

/** Violations of the last 30 days, most frequent first, with display labels. */
export function mapViolations(list, limit = 6) {
  return (Array.isArray(list) ? list : [])
    .map((v) => ({ key: v.type, label: alertInfo(v.type).label, count: count(v.count) }))
    .filter((v) => v.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

/** Integrity bands over students who have finished at least one exam. */
export function integrityBands(students) {
  const tested = students.filter((s) => s.exams_taken > 0);
  const high = tested.filter((s) => s.integrity_score >= 90).length;
  const medium = tested.filter((s) => s.integrity_score >= 70 && s.integrity_score < 90).length;
  return { total: tested.length, high, medium, low: tested.length - high - medium };
}

/** Best average score first (ties: more exams, then name). Untested students are left out. */
export function topPerformers(students, limit = 5) {
  return students
    .filter((s) => s.exams_taken > 0 && s.avg_score !== null)
    .sort((a, b) => b.avg_score - a.avg_score || b.exams_taken - a.exams_taken || a.user_name.localeCompare(b.user_name))
    .slice(0, limit);
}

/** Distinct class names, sorted naturally (Class-9 before Class-10). */
export function classesOf(students) {
  return [...new Set(students.map((s) => s.class_name).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
  );
}

/* ---------- Student Profile ---------- */

const ANSWER_KEYS = ['total', 'correct', 'wrong', 'skipped', 'pending'];

/**
 * Passed / not passed against the exam's pass mark.
 * 'pending' while written answers wait for marks; null when the exam has no pass mark.
 */
export function passResult({ score, pass_percentage: pass, grading_status: grading }) {
  if (grading === 'pending') return 'pending';
  if (pass === null || pass === undefined || score === null || score === undefined) return null;
  return score >= pass ? 'passed' : 'failed';
}

/** admin_student_attempts_v1 row -> attempt (review comes from the shared review store). */
export function mapAttempt(row) {
  const events = mapEvents(row.events);
  const answers = Object.fromEntries(ANSWER_KEYS.map((k) => [k, count(row.answers?.[k])]));
  const attempt = {
    id: row.attempt_id,
    exam_id: row.exam_id,
    exam_title: row.exam_title || 'Exam',
    subject: row.subject || '',
    status: row.attempt_status,
    started_at: row.started_at,
    submitted_at: row.submitted_at || null,
    duration_minutes: count(row.duration_minutes),
    score: toScore(row.score),
    marks_obtained: numOrNull(row.marks_obtained),
    marks_total: numOrNull(row.marks_total),
    pass_percentage: numOrNull(row.pass_percentage),
    grading_status: row.grading_status || 'legacy',
    answers,
    recording_url: row.recording_url || null,
    recording_duration: toDuration(row.recording_duration),
    integrity_score: integrityFrom(events.length),
    events,
    review: reviewFromRow(row),
  };
  attempt.result = passResult(attempt);
  return attempt;
}

/** admin_attempt_detail_v1 -> answer sheet. */
export function mapAttemptDetail(d) {
  const questions = (Array.isArray(d?.questions) ? d.questions : []).map((q, i) => {
    const options = q.options
      ? LETTERS.map((letter) => ({ letter, text: q.options[letter] || '' })).filter((o) => o.text)
      : [];
    const studentAnswer = String(q.student_answer ?? '').trim();
    return {
      id: q.id || `q-${i}`,
      index: Number.isInteger(q.index) ? q.index : i,
      type: q.type === 'written' ? 'written' : 'mcq',
      question: q.question || '',
      options,
      correct_answer: String(q.correct_answer ?? '').trim(),
      student_answer: studentAnswer,
      max_marks: numOrNull(q.max_marks) ?? 1,
      awarded: numOrNull(q.awarded),
      answered: q.answered === true || studentAnswer !== '',
      feedback: q.feedback || '',
      graded_by: q.graded_by || null,
    };
  });
  // Attempts graded before results were stored have no saved totals: add them up.
  const sum = (pick) => questions.reduce((s, q) => s + (pick(q) ?? 0), 0);
  return {
    attempt_id: d?.attempt_id,
    grading_status: d?.grading_status || 'legacy',
    score: toScore(d?.score),
    marks_obtained: numOrNull(d?.marks_obtained) ?? sum((q) => q.awarded),
    marks_total: numOrNull(d?.marks_total) ?? sum((q) => q.max_marks),
    questions,
  };
}

/** MCQ letters shown with their option text ("A. Newton"); other answers as written. */
export function answerText(question, value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  const option = question.options.find((o) => o.letter === v.toUpperCase());
  return option ? `${option.letter}. ${option.text}` : v;
}

/** correct | partial | wrong | skipped | pending */
export function questionOutcome(q) {
  if (!q.answered) return 'skipped';
  if (q.awarded === null) return 'pending';
  if (q.awarded >= q.max_marks) return 'correct';
  return q.awarded > 0 ? 'partial' : 'wrong';
}

/* ---------- Roster CSV import ---------- */

const HEADER_ALIASES = {
  email: ['email', 'emailaddress', 'mail', 'studentemail'],
  user_name: ['name', 'fullname', 'studentname', 'username'],
  class_name: ['class', 'classname', 'section', 'grade', 'cohort'],
  roll_no: ['roll', 'rollno', 'rollnumber', 'rollnum'],
};
const ROSTER_FIELDS = ['user_name', 'class_name', 'roll_no'];
const normalizeHeader = (h) => String(h).toLowerCase().replace(/[^a-z]/g, '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * CSV text -> rows for admin_update_roster_v1.
 * Needs an Email column plus a Name, Class and/or Roll No column; other
 * columns are ignored, so a Students export can be edited and imported back.
 * New emails become students who haven't signed in yet.
 * An empty cell keeps the student's current value. A repeated email: the last row wins.
 * Returns { rows: [{ email, user_name?, class_name?, roll_no? }], problems: [string],
 *           columns: { user_name, class_name, roll_no } }.
 */
export function parseRosterCsv(text) {
  const [header = [], ...lines] = parseCsv(text);
  const find = (key) => header.findIndex((h) => HEADER_ALIASES[key].includes(normalizeHeader(h)));
  const col = { email: find('email'), user_name: find('user_name'), class_name: find('class_name'), roll_no: find('roll_no') };
  const columns = { user_name: col.user_name >= 0, class_name: col.class_name >= 0, roll_no: col.roll_no >= 0 };

  if (col.email < 0) return { rows: [], problems: ['No "Email" column found in the first row.'], columns };
  if (!ROSTER_FIELDS.some((key) => columns[key])) {
    return { rows: [], problems: ['Add a "Name", "Class" or "Roll No" column next to "Email".'], columns };
  }

  const problems = [];
  const byEmail = new Map();
  for (const [i, cells] of lines.entries()) {
    const line = i + 2; // 1-based, after the header
    const email = String(cells[col.email] ?? '').trim().toLowerCase();
    if (!email) {
      problems.push(`Row ${line}: no email.`);
      continue;
    }
    if (!EMAIL_RE.test(email)) {
      problems.push(`Row ${line}: "${email}" is not an email address.`);
      continue;
    }

    const row = { email };
    for (const key of ROSTER_FIELDS) {
      const value = columns[key] ? String(cells[col[key]] ?? '').trim() : '';
      if (value) row[key] = value;
    }
    if (Object.keys(row).length === 1) continue; // nothing to change on this row
    if (byEmail.has(email)) problems.push(`Row ${line}: ${email} appears more than once; the last row is used.`);
    byEmail.set(email, row);
  }

  return { rows: [...byEmail.values()], problems, columns };
}

/* ---------- Who can join (exam access) ---------- */

const cohortKey = (c) => String(c || '').trim().toLowerCase();

/**
 * Same rule as examlytic_can_take_exam, for the admin's preview list:
 * removed by email -> no; added by email -> yes; class is a cohort -> yes.
 * access: { mode, exam_class, classes: [], students: [{ email, effect }] }
 * Returns { eligible: [{ ...student, via: 'cohort' | 'added' }], removed: [student], addedUnknown: [email] }
 */
export function accessPreview(access, students) {
  const cohorts = new Set([access.exam_class, ...(access.classes || [])].map(cohortKey).filter(Boolean));
  const effect = new Map((access.students || []).map((s) => [s.email.toLowerCase(), s.effect]));
  const known = new Set();
  const eligible = [];
  const removed = [];

  for (const s of students) {
    const email = s.email.toLowerCase();
    known.add(email);
    const how = effect.get(email);
    const inCohort = cohorts.has(cohortKey(s.class_name));
    if (how === 'exclude') {
      if (inCohort) removed.push(s);
    } else if (how === 'include') {
      eligible.push({ ...s, via: 'added' });
    } else if (inCohort) {
      eligible.push({ ...s, via: 'cohort' });
    }
  }
  const addedUnknown = [...effect].filter(([email, how]) => how === 'include' && !known.has(email)).map(([email]) => email);
  return { eligible, removed, addedUnknown, count: eligible.length + addedUnknown.length };
}

/** admin_exam_access_v1 -> { mode, status, exam_class, classes, students, eligible } */
export function mapExamAccess(d) {
  return {
    mode: d?.mode === 'assigned' ? 'assigned' : 'open',
    status: d?.status || 'draft',
    exam_class: d?.exam_class || '',
    classes: Array.isArray(d?.classes) ? d.classes.filter(Boolean) : [],
    students: (Array.isArray(d?.students) ? d.students : [])
      .filter((s) => s?.email && ['include', 'exclude'].includes(s.effect))
      .map((s) => ({ email: s.email.toLowerCase(), effect: s.effect })),
    eligible: count(d?.eligible),
  };
}
