/**
 * "Who can join" an exam (migration 20261129000900_roster_exam_access.sql).
 *
 *  - open:     anyone signed in with the code
 *  - assigned: students whose class is one of the exam's cohorts (its own
 *              class + extra ones), plus students added by email, minus
 *              students removed by email
 * The database enforces it (code lookup, exam link, attempt start, reads of
 * `exams`); a published assigned exam must have at least one student.
 *
 *  - admin_exam_access_v1(exam)                          read
 *  - admin_set_exam_access_v1(exam, mode, classes, list) save (replaces the list)
 */
import { rpc } from './db';
import { defineQuery, invalidate } from './useData';
import { mapExamAccess } from './mappers/students';

export const getExamAccess = defineQuery(
  async function getExamAccess(examId) {
    if (!examId) return null;
    return mapExamAccess(await rpc('admin_exam_access_v1', { p_exam_id: examId }));
  },
  { tags: ['exam-access', 'exams'] },
);

/** access: { mode, classes: [extra cohorts], students: [{ email, effect: 'include' | 'exclude' }] } */
export async function saveExamAccess(examId, { mode, classes, students }) {
  const result = await rpc('admin_set_exam_access_v1', {
    p_exam_id: examId,
    p_mode: mode,
    p_classes: classes,
    p_students: students,
  });
  invalidate('exam-access', 'exams');
  return { eligible: Number(result?.eligible) || 0 };
}
