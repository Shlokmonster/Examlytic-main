/**
 * Pure analytics for the Results page (no Supabase imports; unit-tested).
 * Input rows come from admin_result_rows_v1 (one per finished attempt) and
 * admin_question_stats_v1 (one per question), migration 20261129001000.
 * Every widget is computed here so the rules have one source.
 */
import { pctChange, toPercents } from './exams.js';
import { toScore } from './reviews.js';
import { passResult } from './students.js';
import { formatDateTime } from '../../utils/time.js';

const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const numOrNull = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const round1 = (v) => Math.round(v * 10) / 10;
const mean = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);

/** "physics" -> "Physics"; no subject -> "General". */
export const subjectLabel = (s) => {
  const t = String(s || '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'General';
};
const subjectKey = (s) => subjectLabel(s).toLowerCase();

/** When the attempt counts as taken: submission time, else start. */
const takenAt = (r) => new Date(r.submitted_at || r.started_at).getTime();

/* ---------- Rows ---------- */

export function mapResultRow(row) {
  const started = row.started_at ? new Date(row.started_at).getTime() : null;
  const submitted = row.submitted_at ? new Date(row.submitted_at).getTime() : null;
  const seconds = started && submitted && submitted > started ? Math.round((submitted - started) / 1000) : null;
  const r = {
    attempt_id: row.attempt_id,
    exam_id: row.exam_id,
    exam_title: row.exam_title || 'Exam',
    subject: subjectLabel(row.subject),
    exam_class: row.exam_class || '',
    student_id: row.student_id,
    user_name: row.user_name || 'Student',
    email: row.email || '',
    class_name: row.class_name || '',
    roll_no: row.roll_no || '',
    started_at: row.started_at,
    submitted_at: row.submitted_at || null,
    duration_minutes: Number(row.duration_minutes) || 0,
    score: toScore(row.score),
    marks_obtained: numOrNull(row.marks_obtained),
    marks_total: numOrNull(row.marks_total),
    pass_percentage: numOrNull(row.pass_percentage),
    grading_status: row.grading_status || 'legacy',
    results_visibility: row.results_visibility || 'immediate',
    results_released_at: row.results_released_at || null,
    events_count: Math.max(0, Number(row.events_count) || 0),
    review_status: row.review_status || null,
    time_seconds: seconds,
  };
  r.result = passResult(r);
  return r;
}

/** admin_question_stats_v1 row. correctRate: share of graded answers with full marks (null if none). */
export function mapQuestionStat(row) {
  const attempts = Math.max(0, Number(row.attempts) || 0);
  const pending = Math.max(0, Number(row.pending) || 0);
  const correct = Math.max(0, Number(row.correct) || 0);
  const graded = attempts - pending;
  return {
    exam_id: row.exam_id,
    exam_title: row.exam_title || 'Exam',
    subject: subjectLabel(row.subject),
    id: row.question_id,
    index: Number(row.question_index) || 0,
    question: row.question || '',
    type: row.question_type === 'written' ? 'written' : 'mcq',
    max_marks: numOrNull(row.max_marks) ?? 1,
    attempts,
    answered: Math.max(0, Number(row.answered) || 0),
    correct,
    pending,
    avg_awarded: numOrNull(row.avg_awarded),
    correctRate: graded > 0 ? correct / graded : null,
  };
}

/* ---------- Stat cards ---------- */

/** Five stat cards; each value is null when there is no data. Changes compare with 30 days ago. */
export function resultStats(rows, now = Date.now()) {
  const scored = rows.filter((r) => r.score !== null);
  const before = scored.filter((r) => takenAt(r) < now - 30 * DAY);
  const avg = mean(scored.map((r) => r.score));
  const avgBefore = mean(before.map((r) => r.score));
  const best = scored.reduce((b, r) => (!b || r.score > b.score ? r : b), null);
  const bestBefore = before.reduce((m, r) => Math.max(m, r.score), -Infinity);
  const exams = new Set(rows.map((r) => r.exam_id)).size;
  const examsBefore = new Set(rows.filter((r) => takenAt(r) < now - 30 * DAY).map((r) => r.exam_id)).size;
  const times = rows.map((r) => r.time_seconds).filter((t) => t !== null);
  const timesBefore = rows.filter((r) => takenAt(r) < now - 30 * DAY && r.time_seconds !== null).map((r) => r.time_seconds);
  const avgTime = mean(times);

  // Top performer: best average over their finished exams (ties: more exams).
  const byStudent = new Map();
  for (const r of scored) {
    const s = byStudent.get(r.student_id) || { name: r.user_name, scores: [] };
    s.scores.push(r.score);
    byStudent.set(r.student_id, s);
  }
  const top = [...byStudent.entries()]
    .map(([id, s]) => ({ id, name: s.name, avg: mean(s.scores), exams: s.scores.length }))
    .sort((a, b) => b.avg - a.avg || b.exams - a.exams)[0];

  return {
    averageScore: { pct: avg === null ? null : round1(avg), changePct: pctChange(avg, avgBefore) },
    highestScore: {
      pct: best ? best.score : null,
      changePct: pctChange(best?.score, bestBefore === -Infinity ? null : bestBefore),
      name: best?.user_name || '',
      exam: best?.exam_title || '',
    },
    examsAnalyzed: { value: exams, changePct: pctChange(exams, examsBefore) },
    averageTime:
      avgTime === null
        ? { hours: null, minutes: null, changePct: null }
        : {
            hours: Math.floor(avgTime / 3600),
            minutes: Math.round((avgTime % 3600) / 60),
            changePct: pctChange(avgTime, mean(timesBefore)),
          },
    topPerformer: top ? { id: top.id, score: Math.round(top.avg), outOf: 100, name: top.name } : null,
  };
}

/* ---------- Heatmap ---------- */

/** Start of the bucket (local time) that `t` falls in. period: weekly | monthly | yearly */
export function bucketStart(t, period) {
  const d = new Date(t);
  if (period === 'yearly') return new Date(d.getFullYear(), 0, 1).getTime();
  if (period === 'weekly') {
    const day = (d.getDay() + 6) % 7; // Monday = 0
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - day).getTime();
  }
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

function previousBucket(start, period) {
  const d = new Date(start);
  if (period === 'yearly') return new Date(d.getFullYear() - 1, 0, 1).getTime();
  if (period === 'weekly') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7).getTime();
  return new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime();
}

function bucketLabel(start, period) {
  const d = new Date(start);
  if (period === 'yearly') return String(d.getFullYear());
  if (period === 'weekly') return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return MONTHS[d.getMonth()];
}

/** The last `count` periods up to now, oldest first: [{ start, label }]. */
export function lastPeriods(period, now = Date.now(), count = 9) {
  const starts = [bucketStart(now, period)];
  while (starts.length < count) starts.unshift(previousBucket(starts[0], period));
  return starts.map((start) => ({ start, label: bucketLabel(start, period) }));
}

/**
 * Average score per subject for the last `count` weeks / months / years.
 * Cells without exams are null. Only subjects with an exam in the window are listed.
 */
export function subjectHeatmap(rows, period = 'monthly', now = Date.now(), count = 9) {
  const periods = lastPeriods(period, now, count);
  const starts = periods.map((p) => p.start);
  const index = new Map(starts.map((s, i) => [s, i]));

  const subjects = new Map();
  for (const r of rows) {
    if (r.score === null) continue;
    const i = index.get(bucketStart(takenAt(r), period));
    if (i === undefined) continue;
    const key = subjectKey(r.subject);
    if (!subjects.has(key)) subjects.set(key, { subject: r.subject, cells: starts.map(() => []) });
    subjects.get(key).cells[i].push(r.score);
  }

  return {
    columns: periods.map((p) => p.label),
    rows: [...subjects.values()]
      .sort((a, b) => a.subject.localeCompare(b.subject))
      .map((s) => ({ subject: s.subject, scores: s.cells.map((c) => (c.length ? Math.round(mean(c)) : null)) })),
  };
}

/* ---------- Subjects needing attention ---------- */

export const ATTENTION_PRIORITY = ['Urgent', 'High', 'Medium', 'Low'];

const ACTIONS = {
  Urgent: 'Re-teach the core topics, then run a short practice test',
  High: 'Go through the hardest questions with the class',
  Medium: 'Give extra practice to students below 50%',
  Low: 'On track: keep the current plan',
};

/** Per-subject numbers, used by the attention table and the recommendation. */
function subjectSummaries(rows) {
  const map = new Map();
  for (const r of rows) {
    if (r.score === null) continue;
    const key = subjectKey(r.subject);
    if (!map.has(key)) map.set(key, { subject: r.subject, scores: [], passed: 0, failed: 0 });
    const s = map.get(key);
    s.scores.push(r.score);
    if (r.result === 'passed') s.passed += 1;
    if (r.result === 'failed') s.failed += 1;
  }
  return [...map.values()].map((s) => ({
    subject: s.subject,
    attempts: s.scores.length,
    avg: mean(s.scores),
    below50Pct: Math.round((s.scores.filter((v) => v < 50).length / s.scores.length) * 100),
    passRate: s.passed + s.failed ? Math.round((s.passed / (s.passed + s.failed)) * 100) : null,
  }));
}

export function attentionPriority({ avg, below50Pct }) {
  if (avg < 40 || below50Pct >= 50) return 'Urgent';
  if (avg < 55) return 'High';
  if (avg < 70) return 'Medium';
  return 'Low';
}

/** Subjects in the last `rangeDays`, most urgent first (then lowest average). */
export function subjectsNeedingAttention(rows, rangeDays = 7, now = Date.now()) {
  const recent = rows.filter((r) => takenAt(r) >= now - rangeDays * DAY);
  return subjectSummaries(recent)
    .map((s) => {
      const priority = attentionPriority(s);
      return { id: subjectKey(s.subject), ...s, avg: Math.round(s.avg), priority, action: ACTIONS[priority] };
    })
    .sort((a, b) => ATTENTION_PRIORITY.indexOf(a.priority) - ATTENTION_PRIORITY.indexOf(b.priority) || a.avg - b.avg);
}

/* ---------- Question-level analysis ---------- */

const LEVELS = [
  { key: 'easy', label: 'Easy to answer', test: (r) => r >= 0.7 },
  { key: 'difficult', label: 'Difficult to answer', test: (r) => r >= 0.4 && r < 0.7 },
  { key: 'hard', label: 'Hard to answer', test: (r) => r < 0.4 },
];

/**
 * Questions grouped by how many students got full marks: easy >= 70%,
 * difficult 40–70%, hard < 40%. pct = share of questions (adds up to 100),
 * correctPct = average correct rate in the group. [] when nothing is graded.
 */
export function questionLevels(stats) {
  const rated = stats.filter((q) => q.correctRate !== null);
  if (!rated.length) return [];
  const groups = LEVELS.map((l) => rated.filter((q) => l.test(q.correctRate)));
  const shares = toPercents(groups.map((g) => g.length));
  return LEVELS.map((l, i) => ({
    key: l.key,
    label: l.label,
    pct: shares[i],
    count: groups[i].length,
    correctPct: groups[i].length ? Math.round(mean(groups[i].map((q) => q.correctRate)) * 100) : null,
  }));
}

/** Hardest questions first (lowest correct rate), graded ones only. */
export const hardestQuestions = (stats, limit = Infinity) =>
  stats
    .filter((q) => q.correctRate !== null)
    .sort((a, b) => a.correctRate - b.correctRate || a.index - b.index)
    .slice(0, limit);

/* ---------- Recommendation ---------- */

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

/**
 * The weakest subject (lowest average; subjects with 2+ attempts preferred),
 * with a rule-based action. null when there are no scores.
 */
export function recommendation(rows, stats = []) {
  const subjects = subjectSummaries(rows);
  if (!subjects.length) return null;
  const pool = subjects.some((s) => s.attempts >= 2) ? subjects.filter((s) => s.attempts >= 2) : subjects;
  const weakest = [...pool].sort((a, b) => a.avg - b.avg)[0];
  const hardest = hardestQuestions(stats.filter((q) => q.subject.toLowerCase() === weakest.subject.toLowerCase()), 3);

  let action;
  if (weakest.avg >= 70) action = `Scores look healthy. Keep up the regular practice in ${weakest.subject}.`;
  else if (hardest.length && hardest[0].question) {
    action = `Review the ${hardest.length} hardest ${weakest.subject} question${hardest.length === 1 ? '' : 's'} with the class, starting with “${clip(hardest[0].question, 48)}”`;
  } else action = `Run a short ${weakest.subject} practice test and go through it together`;

  return {
    subject: weakest.subject,
    crisis: { avgScore: Math.round(weakest.avg), studentsBelow50Pct: weakest.below50Pct },
    action,
  };
}

/* ---------- Growth over attempts ---------- */

/**
 * Each student's 1st, 2nd, 3rd... finished exam (by time). Average score per
 * attempt number, up to `max`, stopping at the first number nobody reached.
 * Shape for the chart: { curve: [avg...], attempts: [{ label, index, growthPct, students }] }.
 * null when fewer than 2 attempt numbers have data.
 */
export function attemptGrowth(rows, max = 6) {
  const byStudent = new Map();
  for (const r of [...rows].filter((x) => x.score !== null).sort((a, b) => takenAt(a) - takenAt(b))) {
    if (!byStudent.has(r.student_id)) byStudent.set(r.student_id, []);
    byStudent.get(r.student_id).push(r.score);
  }
  const curve = [];
  const students = [];
  for (let n = 0; n < max; n += 1) {
    const scores = [...byStudent.values()].filter((list) => list.length > n).map((list) => list[n]);
    if (!scores.length) break;
    curve.push(round1(mean(scores)));
    students.push(scores.length);
  }
  if (curve.length < 2) return null;
  return {
    curve,
    attempts: curve.map((v, i) => ({
      label: `Attempt(${i + 1})`,
      index: i,
      students: students[i],
      growthPct: i === 0 || !curve[i - 1] ? null : round1(((v - curve[i - 1]) / curve[i - 1]) * 100),
    })),
  };
}

/* ---------- One exam ---------- */

/** Exams that have results, latest activity first: [{ id, title, subject, visibility, released_at, count }]. */
export function examsWithResults(rows) {
  const map = new Map();
  for (const r of rows) {
    const e = map.get(r.exam_id) || {
      id: r.exam_id,
      title: r.exam_title,
      subject: r.subject,
      visibility: r.results_visibility,
      released_at: r.results_released_at,
      count: 0,
      last: 0,
    };
    e.count += 1;
    e.last = Math.max(e.last, takenAt(r));
    map.set(r.exam_id, e);
  }
  return [...map.values()].sort((a, b) => b.last - a.last);
}

/** Summary of one exam's rows, with a 10-point score distribution (0–9 … 90–100). */
export function examSummary(rows) {
  const scores = rows.map((r) => r.score).filter((s) => s !== null);
  const passed = rows.filter((r) => r.result === 'passed').length;
  const failed = rows.filter((r) => r.result === 'failed').length;
  const pending = rows.filter((r) => r.result === 'pending').length;
  const times = rows.map((r) => r.time_seconds).filter((t) => t !== null);
  const distribution = Array.from({ length: 10 }, (_, i) => ({ from: i * 10, to: i === 9 ? 100 : i * 10 + 9, count: 0 }));
  for (const s of scores) distribution[Math.min(9, Math.floor(s / 10))].count += 1;
  return {
    finished: rows.length,
    average: scores.length ? round1(mean(scores)) : null,
    highest: scores.length ? Math.max(...scores) : null,
    lowest: scores.length ? Math.min(...scores) : null,
    passed,
    failed,
    pending,
    passRate: passed + failed ? Math.round((passed / (passed + failed)) * 100) : null,
    avgTimeSeconds: times.length ? Math.round(mean(times)) : null,
    distribution,
  };
}

/* ---------- CSV ---------- */

const RESULT_TEXT = { passed: 'Passed', failed: 'Not passed', pending: 'Grading' };

export const RESULT_CSV_COLUMNS = [
  { key: 'user_name', label: 'Student' },
  { key: 'email', label: 'Email' },
  { key: 'class_name', label: 'Class' },
  { key: 'roll_no', label: 'Roll No' },
  { key: 'exam_title', label: 'Exam' },
  { key: 'subject', label: 'Subject' },
  { key: 'date', label: 'Submitted' },
  { key: 'score', label: 'Score (%)' },
  { key: 'marks', label: 'Marks' },
  { key: 'result', label: 'Result' },
  { key: 'flags', label: 'Flags' },
  { key: 'review', label: 'Review' },
];

const fmtMarks = (n) => String(Math.round(n * 100) / 100);

/** Rows for downloadCsv(…, RESULT_CSV_COLUMNS, …); dates in `timeZone` (Settings → Timezone). */
export const resultCsvRows = (rows, timeZone) =>
  rows.map((r) => ({
    user_name: r.user_name,
    email: r.email,
    class_name: r.class_name,
    roll_no: r.roll_no,
    exam_title: r.exam_title,
    subject: r.subject,
    date: formatDateTime(r.submitted_at, timeZone),
    score: r.score ?? '',
    marks: r.marks_total !== null ? `${fmtMarks(r.marks_obtained ?? 0)}/${fmtMarks(r.marks_total)}` : '',
    result: RESULT_TEXT[r.result] || '',
    flags: r.events_count,
    review: r.review_status || '',
  }));
