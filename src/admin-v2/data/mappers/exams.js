/**
 * Pure mappers: database rows -> the shapes the Exams page components use.
 * No Supabase imports here, so they can be unit-tested with node --test.
 */

const round1 = (n) => Math.round(n * 10) / 10;

/** Count question types / marks from a stored `exams.questions` array. */
export function questionStats(questions) {
  const list = Array.isArray(questions) ? questions : [];
  let mcq = 0;
  let marks = 0;
  for (const q of list) {
    if ((q?.type || 'mcq') === 'mcq') mcq += 1;
    const m = Number(q?.marks);
    marks += Number.isFinite(m) && m > 0 ? m : 1;
  }
  return { question_count: list.length, mcq_count: mcq, written_count: list.length - mcq, total_marks: marks };
}

/**
 * Exam type shown on the Exams page (user rule, 2026-11-29):
 *  - 'written' if the exam has any written question
 *  - 'mcq' otherwise (including empty drafts)
 *  - 'viva' is reserved for a future feature (never produced here)
 */
export function examType(row) {
  return Number(row?.written_count) > 0 ? 'written' : 'mcq';
}

/** admin_list_exams_v1 row (or an exams row + questionStats) -> exam card. */
export function mapExamCard(row) {
  const status = row.status || 'published';
  const minutes = Number(row.duration_minutes) || 0;
  return {
    id: row.id,
    type: examType(row),
    title: row.title || 'Untitled exam',
    subject: String(row.subject || '').trim().toLowerCase(),
    className: row.class_name || '',
    date: row.start_at || row.created_at || null,
    durationHours: round1(minutes / 60),
    duration_minutes: minutes,
    marks: Number(row.total_marks) || 0,
    status,
    start_at: row.start_at || null,
    end_at: row.end_at || null,
    // Drafts can't be joined, so the join code is only shown once published.
    code: status === 'draft' ? null : row.code || null,
    is_active: row.is_active !== false,
    questionCount: Number(row.question_count) || 0,
    live_count: Number(row.live_count) || 0,
    attempt_count: Number(row.attempt_count) || 0,
    access_mode: row.access_mode === 'assigned' ? 'assigned' : 'open',
    coverUrl: null,
    updated_at: row.updated_at || row.created_at || null,
  };
}

/** % change between now and 30 days ago; null when there is no baseline. */
export function pctChange(now, before) {
  const a = Number(now) || 0;
  const b = Number(before) || 0;
  if (b <= 0) return null;
  return round1(((a - b) / b) * 100);
}

/** Split 100% across items by weight with whole numbers that add up to 100. */
export function toPercents(weights) {
  const total = weights.reduce((s, w) => s + (Number(w) || 0), 0);
  if (!total) return weights.map(() => 0);
  const raw = weights.map((w) => ((Number(w) || 0) / total) * 100);
  const floors = raw.map(Math.floor);
  let left = 100 - floors.reduce((s, v) => s + v, 0);
  const order = raw.map((v, i) => [v - floors[i], i]).sort((x, y) => y[0] - x[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    floors[i] += 1;
    left -= 1;
  }
  return floors;
}

/** admin_exams_overview_v1 -> the 4 widgets' shapes. */
export function mapOverview(o) {
  const subjects = Array.isArray(o?.subjects) ? o.subjects : [];

  const top = subjects.slice(0, 4);
  const interestPcts = toPercents(top.map((s) => s.students));
  const [mcqPct, writtenPct] = toPercents([o?.question_types?.mcq, o?.question_types?.written]);

  return {
    stats: {
      totalExams: { value: Number(o?.total_exams) || 0, changePct: pctChange(o?.total_exams, o?.total_exams_30d_ago) },
      totalStudents: { value: Number(o?.students_tested) || 0, changePct: pctChange(o?.students_tested, o?.students_tested_30d_ago) },
      upcomingExams: Number(o?.upcoming_exams) || 0,
      reviewsPct: o?.finished_attempts ? Math.round((Number(o.flagged_attempts) / Number(o.finished_attempts)) * 100) : 0,
    },
    interest: {
      totalEnroll: Number(o?.students_tested) || 0,
      subjects: top.map((s, i) => ({ label: s.label, pct: interestPcts[i] })),
    },
    pattern: [
      { label: 'MCQ', pct: mcqPct },
      { label: 'Written', pct: writtenPct },
      { label: 'Viva', pct: 0 },
    ],
    scores: subjects
      .filter((s) => s.avg_score !== null && s.avg_score !== undefined)
      .map((s) => ({ label: s.label, score: Math.round(Number(s.avg_score)) })),
  };
}
