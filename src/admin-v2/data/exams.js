/**
 * Admin v2 Exams page data layer (Supabase).
 *
 * Reads:
 *  - admin_list_exams_v1()      exam list with question/marks/attempt/live counts
 *  - admin_exams_overview_v1()  numbers for the stats + subject widgets
 * Writes (direct, allowed by the admin RLS policies on `exams`):
 *  - lock / unlock  -> exams.is_active
 *  - duplicate      -> insert a Draft copy (the DB trigger makes a new code)
 *  - delete         -> archive (exams.archived_at); a real delete only when
 *                      nobody has attempted the exam (the FK would cascade and
 *                      remove students' attempts otherwise)
 * Migration: supabase/migrations/20261129000200_exams_lifecycle_and_codes.sql
 */
import { DataError, currentUserId, db, rpc, run } from './db';
import { defineQuery, fetchCached, invalidate } from './useData';
import { mapExamCard, mapOverview, questionStats } from './mappers/exams';

export const listExams = defineQuery(
  async function listExams() {
    const rows = await rpc('admin_list_exams_v1');
    return (rows || []).map(mapExamCard);
  },
  { tags: ['exams'] },
);

const getExamsOverview = defineQuery(
  async function getExamsOverview() {
    return mapOverview(await rpc('admin_exams_overview_v1'));
  },
  { tags: ['exams', 'attempts'], ttlMs: 60_000 },
);

// The four widgets share one overview request through the cache.
export const getExamStats = defineQuery(async () => (await fetchCached(getExamsOverview)).stats, { tags: ['exams', 'attempts'] });
export const getSubjectInterest = defineQuery(async () => (await fetchCached(getExamsOverview)).interest, { tags: ['exams', 'attempts'] });
export const getQuestionPattern = defineQuery(async () => (await fetchCached(getExamsOverview)).pattern, { tags: ['exams'] });
export const getSubjectScores = defineQuery(async () => (await fetchCached(getExamsOverview)).scores, { tags: ['exams', 'attempts'] });

/* ---- Mutations ---- */

export async function setExamLocked(id, locked) {
  await run(db.from('exams').update({ is_active: !locked }).eq('id', id));
  invalidate('exams');
}

/** Archive (or delete if never attempted). Returns 'archived' | 'deleted'. */
export async function deleteExam(id) {
  const { count, error } = await db.from('exam_attempts').select('id', { count: 'exact', head: true }).eq('exam_id', id);
  if (error) throw error;

  if (count === 0) {
    await run(db.from('exams').delete().eq('id', id));
    invalidate('exams');
    return 'deleted';
  }
  await run(db.from('exams').update({ archived_at: new Date().toISOString(), is_active: false }).eq('id', id));
  invalidate('exams');
  return 'archived';
}

/** Copy of an exam as a new Draft (no schedule). Returns the new exam card. */
export async function duplicateExam(id) {
  // admin_get_exam_v1: the questions column can't be read from the table.
  const exam = await rpc('admin_get_exam_v1', { p_exam_id: id });
  if (!exam) throw new DataError('not_found', 'That exam no longer exists.');
  const src = {
    title: exam.title,
    subject: exam.subject,
    class_name: exam.class_name,
    duration_minutes: exam.duration_minutes,
    support_email: exam.support_email,
    instructions: exam.instructions,
    questions: exam.questions,
    pass_percentage: exam.pass_percentage,
    results_visibility: exam.results_visibility,
    access_mode: exam.access_mode,
    access_classes: exam.access_classes,
  };
  const createdBy = await currentUserId();
  const inserted = await run(
    db
      .from('exams')
      .insert({
        ...src,
        title: `Copy of ${src.title}`,
        status: 'draft',
        is_active: true,
        start_at: null,
        end_at: null,
        created_by: createdBy,
      })
      .select('id, title, subject, class_name, status, code, start_at, end_at, is_active, duration_minutes, created_at, updated_at, access_mode')
      .single(),
  );
  invalidate('exams');
  return mapExamCard({ ...inserted, ...questionStats(src.questions) });
}
