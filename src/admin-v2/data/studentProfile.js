/**
 * Admin v2 Student Profile data layer (Supabase).
 *
 *  - profile   the student's row from the Students list (shared cache)
 *  - attempts  admin_student_attempts_v1(student, types): finished attempts with
 *              score, marks, pass mark, answer counts, events (offset from the
 *              recording start, else the attempt start; duration;
 *              migration 20261206000100), recording, verdict
 *  - detail    admin_attempt_detail_v1(attempt): per-question answer sheet
 *  - marks     admin_grade_written_v1(attempt, awards): teacher marks for written
 *              answers (the AI never overrides them)
 * Verdicts are shared with the Review Queue through ./reviewStore.
 * Migration: supabase/migrations/20261129000700_students_profile.sql
 */
import { ALERT_TYPES } from '../utils/alerts';
import { isUuid, rpc } from './db';
import { primeReviews } from './reviewStore';
import { listStudents } from './students';
import { defineQuery, fetchCached, invalidate } from './useData';
import { mapAttempt, mapAttemptDetail } from './mappers/students';

const ALERT_KEYS = Object.keys(ALERT_TYPES);

export const getStudentProfile = defineQuery(
  async function getStudentProfile(id) {
    if (!isUuid(id)) return null;
    const students = await fetchCached(listStudents);
    return students.find((s) => s.id === id) || null;
  },
  { tags: ['students', 'attempts'] },
);

/** Finished attempts, oldest first. Their verdicts are loaded into the review store. */
export const listStudentAttempts = defineQuery(
  async function listStudentAttempts(id) {
    if (!isUuid(id)) return [];
    const rows = await rpc('admin_student_attempts_v1', { p_student_id: id, p_types: ALERT_KEYS });
    const attempts = (rows || []).map(mapAttempt);
    primeReviews(attempts);
    return attempts;
  },
  { tags: ['attempts', 'reviews', 'students'] },
);

export const getAttemptDetail = defineQuery(
  async function getAttemptDetail(attemptId) {
    if (!isUuid(attemptId)) return null;
    return mapAttemptDetail(await rpc('admin_attempt_detail_v1', { p_attempt_id: attemptId }));
  },
  { tags: ['attempts'] },
);

/** awards: { [questionId]: { awarded: number, feedback: string } } */
export async function gradeWrittenAnswers(attemptId, awards) {
  const result = await rpc('admin_grade_written_v1', { p_attempt_id: attemptId, p_awards: awards });
  invalidate('attempts');
  return result;
}
