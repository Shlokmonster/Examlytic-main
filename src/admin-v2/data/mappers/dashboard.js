/**
 * Pure numbers for the Dashboard (no Supabase imports; unit-tested).
 * Inputs are the already-mapped lists other pages use:
 *  - exams: mapExamCard rows (admin_list_exams_v1)
 *  - rows:  mapResultRow rows (admin_result_rows_v1, finished attempts)
 *  - stats: mapQuestionStat rows (admin_question_stats_v1)
 */
import { examStatus } from '../../utils/examStatus.js';
import { pctChange, toPercents } from './exams.js';
import { bucketStart, lastPeriods } from './results.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const mean = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
const takenAt = (r) => new Date(r.submitted_at || r.started_at).getTime();
const ms = (iso) => (iso ? new Date(iso).getTime() : null);

/* ---------- Live exams ---------- */

/**
 * Live = published, unlocked, and either its schedule window covers now or
 * students are taking it right now (anytime exams).
 */
export function isLiveExam(e, now = Date.now()) {
  if (e.status !== 'published' || !e.is_active) return false;
  const start = ms(e.start_at);
  const end = ms(e.end_at);
  const inWindow = start !== null && end !== null && start <= now && now < end;
  return inWindow || (examStatus(e, now) === 'open' && e.live_count > 0);
}

/** Cards for "Live Exams Monitoring": windowed exams first (soonest to end), then anytime ones. */
export function liveExamCards(exams, now = Date.now()) {
  return exams
    .filter((e) => isLiveExam(e, now))
    .map((e) => {
      const start = ms(e.start_at);
      const end = ms(e.end_at);
      const windowed = start !== null && end !== null && start <= now && now < end;
      return {
        id: e.id,
        title: e.title,
        subject: e.subject,
        code: e.code,
        start_at: windowed ? e.start_at : null,
        end_at: windowed ? e.end_at : null,
        students: e.live_count,
        minutesLeft: windowed ? Math.max(0, Math.ceil((end - now) / MIN)) : null,
        totalMinutes: windowed ? Math.max(1, Math.round((end - start) / MIN)) : null,
      };
    })
    .sort((a, b) => (a.minutesLeft ?? Infinity) - (b.minutesLeft ?? Infinity));
}

/* ---------- Stat cards ---------- */

/** passed / (passed + failed) over attempts of exams with a pass mark; null when none. */
function passRate(rows) {
  const passed = rows.filter((r) => r.result === 'passed').length;
  const failed = rows.filter((r) => r.result === 'failed').length;
  return passed + failed ? Math.round((passed / (passed + failed)) * 100) : null;
}

/**
 * Ongoing exams, overall enroll (all students, with the Students page's
 * 30-day change) and overall pass rate (with the change vs 30 days ago).
 */
export function dashboardStats(exams, studentStats, rows, now = Date.now()) {
  const rate = passRate(rows);
  const rateBefore = passRate(rows.filter((r) => takenAt(r) < now - 30 * DAY));
  return {
    ongoingExams: exams.filter((e) => isLiveExam(e, now)).length,
    overallEnroll: { candidates: studentStats?.total?.value ?? 0, changePct: studentStats?.total?.changePct ?? null },
    overallPassRate: { passedPct: rate, changePct: pctChange(rate, rateBefore) },
  };
}

/* ---------- Attendance vs pass ---------- */

/**
 * Finished vs passed attempts for the last 12 months / weeks / years, and the
 * pass rate over the whole window (exams with a pass mark).
 */
export function attendanceVsPass(rows, period = 'monthly', now = Date.now(), count = 12) {
  const periods = lastPeriods(period, now, count);
  const index = new Map(periods.map((p, i) => [p.start, i]));
  const buckets = periods.map((p) => ({ label: p.label, attended: 0, passed: 0 }));
  const inWindow = [];
  for (const r of rows) {
    const i = index.get(bucketStart(takenAt(r), period));
    if (i === undefined) continue;
    inWindow.push(r);
    buckets[i].attended += 1;
    if (r.result === 'passed') buckets[i].passed += 1;
  }
  return { avgPassingRate: passRate(inWindow), months: buckets };
}

/** A round axis maximum just above `value` (5, 10, 20, 25, 50, 100, …). */
export function niceMax(value) {
  if (!(value > 0)) return 5;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * magnitude >= value);
  return Math.max(5, step * magnitude);
}

/* ---------- Upcoming exams ---------- */

const RANGE_END = {
  today: (now) => new Date(new Date(now).setHours(24, 0, 0, 0)).getTime(),
  week: (now) => now + 7 * DAY,
  month: (now) => now + 30 * DAY,
};

/** { value, unit: 'Minutes' | 'Hours' | 'Days' } until `start`. */
export function timeUntil(start, now = Date.now()) {
  const diff = Math.max(0, start - now);
  if (diff < 60 * MIN) return { value: Math.max(1, Math.round(diff / MIN)), unit: 'Minutes' };
  if (diff < DAY) return { value: Math.round(diff / (60 * MIN)), unit: 'Hours' };
  return { value: Math.round(diff / DAY), unit: 'Days' };
}

/**
 * Published, unlocked exams that start after now and within today / the next
 * 7 days / the next 30 days, soonest first. (Candidates are added by the data
 * layer, which knows who can join each exam.)
 */
export function upcomingExams(exams, range = 'today', now = Date.now()) {
  const end = (RANGE_END[range] || RANGE_END.today)(now);
  return exams
    .filter((e) => e.status === 'published' && e.is_active && e.start_at && ms(e.start_at) > now && ms(e.start_at) < end)
    .sort((a, b) => ms(a.start_at) - ms(b.start_at))
    .map((e) => ({
      id: e.id,
      type: e.type,
      exam: e.title,
      className: e.className || '',
      subject: e.subject ? e.subject.charAt(0).toUpperCase() + e.subject.slice(1) : '',
      start_at: e.start_at,
      duration: e.duration_minutes,
      timeLeft: timeUntil(ms(e.start_at), now),
    }));
}

/* ---------- Insights ---------- */

/**
 * Questions skipped by more than half of the students, the subject with the
 * most of them, and the share of all answers that were skipped.
 */
export function questionInsights(stats) {
  const asked = stats.filter((q) => q.attempts > 0);
  if (!asked.length) return null;
  const skippedOften = asked.filter((q) => (q.attempts - q.answered) / q.attempts > 0.5);
  const bySubject = new Map();
  for (const q of skippedOften) bySubject.set(q.subject, (bySubject.get(q.subject) || 0) + 1);
  const [subject] = [...bySubject.entries()].sort((a, b) => b[1] - a[1])[0] || [''];
  const total = asked.reduce((s, q) => s + q.attempts, 0);
  const skipped = asked.reduce((s, q) => s + (q.attempts - q.answered), 0);
  return {
    mostSkipped: skippedOften.length,
    mostSkippedSubject: subject,
    skipRate: Math.round((skipped / total) * 100),
  };
}

/** Attempts a reviewer marked "Cheating confirmed". */
export const cheatingConfirmed = (cases) => cases.filter((c) => c.review?.status === 'cheating').length;

/* ---------- Result overview ---------- */

/**
 * Per student: their average score. Top = 80%+, Fail = below the pass mark
 * of the exams they took (40% when none has one), Average = the rest.
 * Also the overall average % and its change vs 30 days ago.
 */
export function resultOverview(rows, now = Date.now()) {
  const scored = rows.filter((r) => r.score !== null);
  if (!scored.length) return null;

  const byStudent = new Map();
  for (const r of scored) {
    const s = byStudent.get(r.student_id) || { scores: [], marks: [] };
    s.scores.push(r.score);
    if (r.pass_percentage !== null) s.marks.push(r.pass_percentage);
    byStudent.set(r.student_id, s);
  }

  const counts = { top: 0, average: 0, fail: 0 };
  for (const s of byStudent.values()) {
    const avg = mean(s.scores);
    const passMark = s.marks.length ? mean(s.marks) : 40;
    if (avg >= 80) counts.top += 1;
    else if (avg < passMark) counts.fail += 1;
    else counts.average += 1;
  }

  const total = byStudent.size;
  const [topPct, avgPct, failPct] = toPercents([counts.top, counts.average, counts.fail]); // adds up to 100
  const avgNow = mean(scored.map((r) => r.score));
  const avgBefore = mean(scored.filter((r) => takenAt(r) < now - 30 * DAY).map((r) => r.score));
  return {
    averageScore: Math.round(avgNow * 10) / 10,
    averageChange: pctChange(avgNow, avgBefore),
    totalStudents: total,
    top: { pct: topPct, students: counts.top },
    average: { pct: avgPct, students: counts.average },
    fail: { pct: failPct, students: counts.fail },
  };
}
