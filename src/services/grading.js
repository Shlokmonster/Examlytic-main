/**
 * Client-side mirror of the server grading in submit_student_exam_attempt_v1
 * (supabase/migrations/20261123000100_exam_security_reliability_hardening.sql).
 *
 * Only used as a LAST-RESORT fallback when the submit RPC does not exist on the
 * database. It must be given the RAW exam questions (with answer keys). When no
 * question carries a key (e.g. the questions came from the sanitized RPC), it
 * returns score: null so we never store a fake 0.
 *
 * Rules (same as the server):
 *  - answer key: correct_answer | correctAnswer | answer | expected_answer
 *  - student answer looked up by question id, then 'q-<index>', then '<index>'
 *  - compare case-insensitively after trimming
 *  - MCQ also accepts the full text of the correct option
 *  - every question counts equally; score = correct / total * 100, 2 decimals
 */

const norm = (v) => (v === null || v === undefined ? '' : String(v)).trim().toUpperCase();

export function answerKeyOf(q) {
  if (!q || typeof q !== 'object') return '';
  return norm(q.correct_answer ?? q.correctAnswer ?? q.answer ?? q.expected_answer ?? '');
}

function studentAnswerFor(q, index, answers) {
  const byId = q?.id !== undefined && q?.id !== null ? answers[q.id] : undefined;
  const value = byId ?? answers[`q-${index}`] ?? answers[String(index)] ?? '';
  return norm(value);
}

function mcqOptionText(q, letter) {
  const fromLetters = { A: q.optionA, B: q.optionB, C: q.optionC, D: q.optionD }[letter];
  if (fromLetters !== undefined) return norm(fromLetters);
  if (Array.isArray(q.options)) {
    const i = 'ABCD'.indexOf(letter);
    return i >= 0 ? norm(q.options[i]) : '';
  }
  return '';
}

export function isAnswerCorrect(q, index, answers) {
  const key = answerKeyOf(q);
  const given = studentAnswerFor(q, index, answers || {});
  if (!key || !given) return false;
  if (given === key) return true;
  if (q.type === 'mcq') {
    const text = mcqOptionText(q, key);
    return text !== '' && text === given;
  }
  return false;
}

/**
 * @param {object[]} questions raw exam questions (with answer keys)
 * @param {object} answers map of question id / 'q-<i>' -> answer
 * @returns {{ score: number|null, correctCount: number, totalQuestions: number, gradable: boolean }}
 */
export function gradeAnswers(questions, answers) {
  const list = Array.isArray(questions) ? questions : [];
  const total = list.length;
  const gradable = list.some((q) => answerKeyOf(q) !== '');
  if (!total || !gradable) {
    return { score: null, correctCount: 0, totalQuestions: total, gradable: false };
  }
  let correct = 0;
  list.forEach((q, i) => {
    if (isAnswerCorrect(q, i, answers || {})) correct += 1;
  });
  const score = Math.round((correct / total) * 100 * 100) / 100;
  return { score, correctCount: correct, totalQuestions: total, gradable: true };
}

/** Errors that mean "this RPC is not deployed", so falling back is safe. */
export function isMissingFunctionError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  if (code === 'PGRST202' || code === '42883') return true;
  const msg = String(error.message || '').toLowerCase();
  return msg.includes('could not find the function') || (msg.includes('function') && msg.includes('does not exist'));
}
