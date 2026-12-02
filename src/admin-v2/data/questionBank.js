/**
 * Admin v2 Question Bank data layer (Supabase).
 *
 *  - admin_list_question_bank_v1()   the bank with "Used in N exams"
 *  - question_bank (direct, admin RLS)  insert / update / delete
 * Questions added to an exam are copies that keep `source_question_id`, so
 * the bank shows where they are used; editing the bank never changes exams.
 * No duplicates: the same question (type + text, any case / spacing) is
 * refused by a unique index; imports skip duplicates and report them.
 * Migrations: 20261129001100_question_bank.sql, 20261129001200_question_bank_unique.sql
 */
import { DataError, db, isUuid, rpc, run } from './db';
import { defineQuery, fetchCached, invalidate } from './useData';
import { examQuestionsToBank, mapBankRow, questionKey, toBankRow, uniqueBankRows } from './mappers/questionBank';

export { DIFFICULTIES, bankSubjects, questionKey, sameSubject } from './mappers/questionBank';

const DUPLICATE_MESSAGE = 'This question is already in the bank.';

const COLUMNS = 'id, subject, difficulty, content, created_at, updated_at';

/** Usage counts depend on exams, so exam saves refresh the bank too. */
export const listBankQuestions = defineQuery(
  async function listBankQuestions() {
    return ((await rpc('admin_list_question_bank_v1')) || []).map(mapBankRow);
  },
  { tags: ['bank', 'exams'] },
);

/** Insert (no saved id yet) or update one question. Resolves the saved question; a duplicate rejects with kind 'conflict'. */
export async function saveBankQuestion(q) {
  const row = toBankRow(q);
  try {
    const saved = isUuid(q.id)
      ? await run(db.from('question_bank').update(row).eq('id', q.id).select(COLUMNS).single())
      : await run(db.from('question_bank').insert(row).select(COLUMNS).single());
    invalidate('bank');
    return mapBankRow({ ...saved, used_in: q.used_in });
  } catch (err) {
    if (err?.kind === 'conflict') throw new DataError('conflict', DUPLICATE_MESSAGE, err);
    throw err;
  }
}

/**
 * Insert bank rows, skipping questions already in the bank or repeated in the
 * batch. The database skips any it still finds (ON CONFLICT DO NOTHING), so
 * two imports at the same time can't double up. Resolves { added, skipped }.
 */
async function insertUnique(rows) {
  const existing = new Set((await fetchCached(listBankQuestions)).map(questionKey));
  const { fresh } = uniqueBankRows(rows, existing);
  let added = 0;
  if (fresh.length) {
    const inserted = await run(
      db.from('question_bank').upsert(fresh, { onConflict: 'question_key', ignoreDuplicates: true }).select('id'),
    );
    added = inserted?.length || 0;
    invalidate('bank');
  }
  return { added, skipped: rows.length - added };
}

/** Add many questions (builder format), e.g. a JSON import. Resolves { added, skipped }. */
export function addBankQuestions(questions) {
  return insertUnique(questions.map(toBankRow));
}

export async function deleteBankQuestions(ids) {
  await run(db.from('question_bank').delete().in('id', ids));
  invalidate('bank');
}

/**
 * Copy an exam's questions into the bank (subject from the exam, difficulty
 * medium). Questions from the bank and questions already in it are skipped.
 * Resolves { added, skipped }.
 */
export async function importExamQuestions(examId) {
  // admin_get_exam_v1: the questions column can't be read from the table.
  const exam = await rpc('admin_get_exam_v1', { p_exam_id: examId });
  const total = Array.isArray(exam?.questions) ? exam.questions.length : 0;
  const { added } = await insertUnique(examQuestionsToBank(exam?.questions, exam?.subject));
  return { added, skipped: total - added };
}
