/**
 * Pure mappers for the Question Bank (no Supabase imports; unit-tested).
 * Bank rows (table question_bank, migration 20261129001100) hold the question
 * in the same stored format as exams.questions, so the builder's
 * fromStored / toStored convert both.
 */
import { fromStored, toStored } from '../../utils/questionFormat.js';

export const DIFFICULTIES = [
  { value: 'easy', label: 'Easy', tone: 'success' },
  { value: 'medium', label: 'Medium', tone: 'warning' },
  { value: 'hard', label: 'Hard', tone: 'danger' },
];
const DIFFICULTY_VALUES = DIFFICULTIES.map((d) => d.value);

/** "physics" -> "Physics" (subjects are free text; show them consistently). */
export const subjectName = (s) => {
  const t = String(s || '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
};

/** admin_list_question_bank_v1 row (or a table row) -> bank question in builder format. */
export function mapBankRow(row) {
  return {
    ...fromStored(row.content || {}),
    id: row.id,
    subject: subjectName(row.subject),
    difficulty: DIFFICULTY_VALUES.includes(row.difficulty) ? row.difficulty : 'medium',
    used_in: Math.max(0, Number(row.used_in) || 0),
    created_at: row.created_at || null,
    updated_at: row.updated_at || row.created_at || null,
  };
}

/** Bank question (builder format) -> table columns. The id and exam links are not part of the content. */
export function toBankRow(q) {
  const content = toStored({ ...q, source_id: undefined });
  delete content.id;
  return {
    subject: String(q.subject || '').trim().slice(0, 60),
    difficulty: DIFFICULTY_VALUES.includes(q.difficulty) ? q.difficulty : 'medium',
    content,
  };
}

/**
 * Identity of a question for "no duplicates": type + text, lowercased, with
 * whitespace collapsed. Same rule as examlytic_question_key() in the database
 * (migration 20261129001200), which enforces it with a unique index.
 * Takes the stored content ({ type, question }).
 */
export function contentKey(content) {
  const type = (content?.type || 'mcq') === 'mcq' ? 'mcq' : 'written';
  return `${type}:${String(content?.question || '').replace(/\s+/g, ' ').trim().toLowerCase()}`;
}

/** contentKey for a question in builder format. */
export const questionKey = (q) => contentKey({ type: q.type === 'mcq' ? 'mcq' : 'answerable', question: q.text });

/**
 * Bank rows to insert, without duplicates: drops rows whose question is
 * already in the bank (`existingKeys`) or appears earlier in the same batch.
 * Returns { fresh, skipped }.
 */
export function uniqueBankRows(rows, existingKeys = new Set()) {
  const seen = new Set(existingKeys);
  const fresh = [];
  for (const row of rows) {
    const key = contentKey(row.content);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(row);
  }
  return { fresh, skipped: rows.length - fresh.length };
}

/** Distinct subjects, sorted. `extra` adds subjects that should be offered too (e.g. exam subjects). */
export function bankSubjects(questions, extra = []) {
  const map = new Map();
  for (const s of [...questions.map((q) => q.subject), ...extra]) {
    const name = subjectName(s);
    if (name && !map.has(name.toLowerCase())) map.set(name.toLowerCase(), name);
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b));
}

/** Same subject, ignoring case and spaces. */
export const sameSubject = (a, b) => subjectName(a).toLowerCase() === subjectName(b).toLowerCase();

/**
 * Questions of an exam (stored format) -> bank rows to insert.
 * Questions that already came from the bank are skipped (they are in it);
 * duplicates of other bank questions are removed later by uniqueBankRows.
 */
export function examQuestionsToBank(questions, subject) {
  return (Array.isArray(questions) ? questions : [])
    .filter((q) => q && String(q.question || '').trim() && !q.source_question_id)
    .map((q) => toBankRow({ ...fromStored(q), subject: subjectName(subject), difficulty: 'medium' }));
}
