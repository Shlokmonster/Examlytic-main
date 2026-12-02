import { fetchCached } from '../../data/useData';
import { getAttemptDetail, listStudentAttempts } from '../../data/studentProfile';
import { downloadAnswerSheet } from '../../utils/pdf';

/** Answer sheet PDF of one attempt (loads the per-question detail first). */
export async function downloadAttemptAnswerSheet(student, attempt) {
  const detail = await fetchCached(getAttemptDetail, attempt.id);
  await downloadAnswerSheet(student, attempt, detail);
}

/** Answer sheet of the student's latest finished exam. Resolves false when there is none. */
export async function downloadLatestAnswerSheet(student) {
  const attempts = await fetchCached(listStudentAttempts, student.id);
  const latest = attempts[attempts.length - 1];
  if (!latest) return false;
  await downloadAttemptAnswerSheet(student, latest);
  return true;
}
