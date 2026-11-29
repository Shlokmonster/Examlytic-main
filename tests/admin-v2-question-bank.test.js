import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bankSubjects,
  contentKey,
  examQuestionsToBank,
  mapBankRow,
  questionKey,
  sameSubject,
  subjectName,
  toBankRow,
  uniqueBankRows,
} from '../src/admin-v2/data/mappers/questionBank.js';
import { copyForExam, fromStored, toStored } from '../src/admin-v2/utils/questionFormat.js';

const mcqRow = {
  id: '11111111-1111-4111-8111-111111111111',
  subject: 'physics',
  difficulty: 'easy',
  content: { question: 'Unit of force?', type: 'mcq', optionA: 'Newton', optionB: 'Joule', optionC: 'Watt', optionD: 'Pascal', correct_answer: 'A', marks: 2 },
  used_in: '3',
  updated_at: '2026-11-29T10:00:00Z',
};

describe('question bank rows', () => {
  it('maps a row to the builder format with bank fields', () => {
    const q = mapBankRow(mcqRow);
    assert.equal(q.id, mcqRow.id);
    assert.equal(q.text, 'Unit of force?');
    assert.deepEqual(q.options, ['Newton', 'Joule', 'Watt', 'Pascal']);
    assert.equal(q.correct, 0);
    assert.equal(q.marks, 2);
    assert.equal(q.subject, 'Physics');
    assert.equal(q.used_in, 3);
    assert.equal(mapBankRow({ ...mcqRow, difficulty: 'weird' }).difficulty, 'medium');
  });

  it('round-trips back to table columns without an id', () => {
    const row = toBankRow({ ...mapBankRow(mcqRow), subject: '  Physics ' });
    assert.equal(row.subject, 'Physics');
    assert.equal(row.difficulty, 'easy');
    assert.equal(row.content.id, undefined);
    assert.equal(row.content.source_question_id, undefined);
    assert.deepEqual(row.content, mcqRow.content);
  });

  it('written questions keep the model answer', () => {
    const row = toBankRow(mapBankRow({ ...mcqRow, content: { question: 'Explain inertia', type: 'answerable', correct_answer: 'Resists change', marks: 5 } }));
    assert.deepEqual(row.content, { question: 'Explain inertia', type: 'answerable', correct_answer: 'Resists change', marks: 5 });
  });

  it('subjects: distinct, case-insensitive, sorted', () => {
    const list = [mapBankRow(mcqRow), mapBankRow({ ...mcqRow, subject: 'PHYSICS' }), mapBankRow({ ...mcqRow, subject: '' })];
    // 'physics' and 'PHYSICS' are one subject (first spelling wins); empty subjects are left out.
    assert.deepEqual(bankSubjects(list, ['math', 'Physics']), ['Math', 'Physics']);
    assert.equal(sameSubject(' physics', 'Physics'), true);
    assert.equal(subjectName(''), '');
  });
});

describe('exam copies remember their bank question', () => {
  it('copyForExam gives a fresh id and the bank id as source', () => {
    const bank = mapBankRow(mcqRow);
    const copy = copyForExam(bank);
    assert.notEqual(copy.id, bank.id);
    assert.equal(copy.source_id, bank.id);
    assert.equal(toStored(copy).source_question_id, bank.id);
    assert.equal(fromStored(toStored(copy)).source_id, bank.id);
  });

  it('questions written in the exam have no source', () => {
    const own = fromStored({ id: 'q1', question: 'Mine', type: 'answerable', correct_answer: 'x' });
    assert.equal('source_id' in own, false);
    assert.equal('source_question_id' in toStored(own), false);
  });

  it('import from exam: copies with the exam subject, skips bank copies and empty ones', () => {
    const rows = examQuestionsToBank(
      [
        { id: 'a', question: 'Own question', type: 'mcq', optionA: '1', optionB: '2', optionC: '3', optionD: '4', correct_answer: 'B' },
        { id: 'b', question: 'From bank', type: 'mcq', correct_answer: 'A', source_question_id: mcqRow.id },
        { id: 'c', question: '   ', type: 'answerable' },
      ],
      'chemistry',
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].subject, 'Chemistry');
    assert.equal(rows[0].difficulty, 'medium');
    assert.equal(rows[0].content.correct_answer, 'B');
    assert.deepEqual(examQuestionsToBank(null, 'x'), []);
  });
});

describe('no duplicate questions', () => {
  it('key = type + text, ignoring case and spacing (same as examlytic_question_key)', () => {
    assert.equal(contentKey({ type: 'mcq', question: '  What   is\nJSX? ' }), 'mcq:what is jsx?');
    assert.equal(contentKey({ type: 'answerable', question: 'Explain' }), 'written:explain');
    assert.equal(questionKey(mapBankRow(mcqRow)), 'mcq:unit of force?');
    assert.notEqual(contentKey({ type: 'mcq', question: 'Explain' }), contentKey({ type: 'answerable', question: 'Explain' }));
  });

  it('drops questions already in the bank and repeats inside the batch', () => {
    const rows = ['Unit of force?', 'New one', 'new   ONE', 'Another'].map((question) => ({ subject: '', difficulty: 'medium', content: { type: 'mcq', question } }));
    const { fresh, skipped } = uniqueBankRows(rows, new Set(['mcq:unit of force?']));
    assert.deepEqual(fresh.map((r) => r.content.question), ['New one', 'Another']);
    assert.equal(skipped, 2);
  });
});
