import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gradeAnswers, isAnswerCorrect, isMissingFunctionError } from '../src/services/grading.js';

// Stored question format used by exams.questions (old admin + admin v2 toStored)
const RAW = [
  { question: 'Unit of force?', type: 'mcq', optionA: 'Joule', optionB: 'Newton', optionC: 'Watt', optionD: 'Pascal', correct_answer: 'B' },
  { question: 'Speed of light (approx)?', type: 'mcq', optionA: '3e8 m/s', optionB: '3e6 m/s', optionC: '340 m/s', optionD: '1 m/s', correct_answer: 'A' },
  { question: 'Gravity on Earth?', type: 'mcq', optionA: '1', optionB: '9.8', optionC: '20', optionD: '0', correct_answer: 'B' },
  { question: 'Define inertia', type: 'answerable', correct_answer: 'resistance to change in motion' },
];

describe('Client grading fallback (mirrors submit_student_exam_attempt_v1)', () => {
  it('grades by q-<index> keys like the exam page stores them', () => {
    const r = gradeAnswers(RAW, { 'q-0': 'B', 'q-1': 'A', 'q-2': 'C', 'q-3': 'something else' });
    assert.equal(r.correctCount, 2);
    assert.equal(r.totalQuestions, 4);
    assert.equal(r.score, 50);
    assert.equal(r.gradable, true);
  });

  it('is case/whitespace insensitive and accepts the full option text for MCQ', () => {
    assert.equal(isAnswerCorrect(RAW[0], 0, { 'q-0': '  b ' }), true);
    assert.equal(isAnswerCorrect(RAW[0], 0, { 'q-0': 'newton' }), true);
    assert.equal(isAnswerCorrect(RAW[0], 0, { 'q-0': 'Joule' }), false);
  });

  it('prefers an explicit question id over the index key', () => {
    const q = [{ id: 'abc', type: 'mcq', optionA: 'x', optionB: 'y', correct_answer: 'A' }];
    assert.equal(gradeAnswers(q, { abc: 'A' }).score, 100);
    assert.equal(gradeAnswers(q, { 'q-0': 'A' }).score, 100); // index fallback, as on the server
  });

  it('written answers count only on an exact (normalized) match', () => {
    assert.equal(isAnswerCorrect(RAW[3], 3, { 'q-3': 'Resistance to change in motion' }), true);
    assert.equal(isAnswerCorrect(RAW[3], 3, { 'q-3': 'resistance' }), false);
  });

  it('returns score null (never a fake 0) when the questions carry no answer keys', () => {
    const sanitized = RAW.map((q) => { const copy = { ...q }; delete copy.correct_answer; return copy; });
    const r = gradeAnswers(sanitized, { 'q-0': 'B' });
    assert.equal(r.score, null);
    assert.equal(r.gradable, false);
  });

  it('handles empty input', () => {
    assert.equal(gradeAnswers([], {}).score, null);
    assert.equal(gradeAnswers(null, null).score, null);
  });

  it('only treats "function missing" errors as safe to fall back on', () => {
    assert.equal(isMissingFunctionError({ code: 'PGRST202' }), true);
    assert.equal(isMissingFunctionError({ code: '42883' }), true);
    assert.equal(isMissingFunctionError({ code: '42501', message: 'Permission denied' }), false);
    assert.equal(isMissingFunctionError({ message: 'Failed to fetch' }), false);
    assert.equal(isMissingFunctionError(null), false);
  });
});
