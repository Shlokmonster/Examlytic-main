/**
 * Admin v2 Results & Analytics data layer (Supabase).
 *
 * Reads (admin-only RPCs, migration 20261129001000_results_analytics.sql):
 *  - admin_result_rows_v1(exam?, types)  one row per finished attempt
 *  - admin_question_stats_v1(exam?)      one row per question (correct rate, average marks)
 * Write:
 *  - admin_release_results_v1(exam, released)  for "after release" exams
 * Every widget is computed from those rows in ./mappers/results (unit-tested),
 * and the widgets share the two requests through the cache.
 *
 * The "Upgrade Conversion at a Glance" card keeps its mock data (getConversion)
 * on purpose: the user asked for it to stay as it is.
 */
import { ALERT_TYPES } from '../utils/alerts';
import { rpc } from './db';
import { defineQuery, fetchCached, invalidate } from './useData';
import {
  attemptGrowth,
  examsWithResults,
  mapQuestionStat,
  mapResultRow,
  questionLevels,
  recommendation,
  resultStats,
  subjectHeatmap,
  subjectsNeedingAttention,
} from './mappers/results';

const ALERT_KEYS = Object.keys(ALERT_TYPES);
const TAGS = ['results', 'attempts', 'exams'];

/** Finished attempts, all exams (examId null) or one. */
export const listResultRows = defineQuery(
  async function listResultRows(examId = null) {
    const rows = await rpc('admin_result_rows_v1', { p_exam_id: examId || null, p_types: ALERT_KEYS });
    return (rows || []).map(mapResultRow);
  },
  { tags: TAGS },
);

/** Per-question stats, all exams (examId null) or one. */
export const listQuestionStats = defineQuery(
  async function listQuestionStats(examId = null) {
    const rows = await rpc('admin_question_stats_v1', { p_exam_id: examId || null });
    return (rows || []).map(mapQuestionStat);
  },
  { tags: TAGS, ttlMs: 60_000 },
);

const allRows = () => fetchCached(listResultRows, null);
const allStats = () => fetchCached(listQuestionStats, null);

export const getResultStats = defineQuery(async () => resultStats(await allRows()), { tags: TAGS });
export const getSubjectHeatmap = defineQuery(async (period = 'monthly') => subjectHeatmap(await allRows(), period), { tags: TAGS });
export const getSubjectsNeedingAttention = defineQuery(
  async (rangeDays = 7) => subjectsNeedingAttention(await allRows(), rangeDays),
  { tags: TAGS },
);
export const getQuestionLevels = defineQuery(async () => questionLevels(await allStats()), { tags: TAGS });
export const getRecommendation = defineQuery(
  async () => {
    const [rows, stats] = await Promise.all([allRows(), allStats()]);
    return recommendation(rows, stats);
  },
  { tags: TAGS },
);
export const getAttemptGrowth = defineQuery(async () => attemptGrowth(await allRows()), { tags: TAGS });
export const getExamsWithResults = defineQuery(async () => examsWithResults(await allRows()), { tags: TAGS });

/** Make an "after release" exam's results visible to students (or hide them again). */
export async function releaseResults(examId, released) {
  const result = await rpc('admin_release_results_v1', { p_exam_id: examId, p_released: released });
  invalidate('results', 'exams');
  return { released: Boolean(result?.released), releasedAt: result?.released_at || null };
}

/* ---- Mock, kept as it is (see header) ---- */

const delay = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

export async function getConversion() {
  await delay();
  return { totalSignUps: 3212, changePct: 4.7, enrolled: 521, premium: 79 };
}
