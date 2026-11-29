import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { examType, mapExamCard, mapOverview, pctChange, questionStats, toPercents } from '../src/admin-v2/data/mappers/exams.js';

const row = {
  id: 'e1', title: 'Physics Final', subject: 'Physics ', class_name: null, status: 'published', code: 'PHY-7K2Q',
  start_at: null, end_at: null, is_active: true, duration_minutes: 90, created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-02T00:00:00Z', question_count: 10, mcq_count: 10, written_count: 0, total_marks: 10,
  attempt_count: 4, live_count: 1,
};

describe('Exams page mappers', () => {
  it('maps a list row to the card shape with no null strings', () => {
    const c = mapExamCard(row);
    assert.equal(c.subject, 'physics');
    assert.equal(c.className, '');
    assert.equal(c.durationHours, 1.5);
    assert.equal(c.code, 'PHY-7K2Q');
    assert.equal(c.date, row.created_at);
    assert.equal(c.questionCount, 10);
    assert.equal(c.attempt_count, 4);
  });

  it('exam type: written if any written question, mcq otherwise, never viva', () => {
    assert.equal(examType({ written_count: 0 }), 'mcq');
    assert.equal(examType({ written_count: 2 }), 'written');
    assert.equal(examType({}), 'mcq');
  });

  it('hides the join code for drafts', () => {
    assert.equal(mapExamCard({ ...row, status: 'draft' }).code, null);
  });

  it('counts question types and marks from stored questions', () => {
    const s = questionStats([{ type: 'mcq' }, { type: 'answerable', marks: 5 }, { type: 'mcq', marks: '2' }]);
    assert.deepEqual(s, { question_count: 3, mcq_count: 2, written_count: 1, total_marks: 8 });
  });

  it('pctChange returns null without a baseline', () => {
    assert.equal(pctChange(5, 0), null);
    assert.equal(pctChange(6, 5), 20);
  });

  it('toPercents always adds up to 100', () => {
    const p = toPercents([1, 1, 1]);
    assert.equal(p.reduce((a, b) => a + b, 0), 100);
    assert.deepEqual(toPercents([0, 0]), [0, 0]);
  });

  it('maps the overview into the widget shapes', () => {
    const o = mapOverview({
      total_exams: 6, total_exams_30d_ago: 2, students_tested: 8, students_tested_30d_ago: 6, upcoming_exams: 1,
      finished_attempts: 50, flagged_attempts: 5, question_types: { mcq: 3, written: 1 },
      subjects: [{ label: 'Dsa', students: 6, avg_score: 41.5 }, { label: 'C++', students: 2, avg_score: null }],
    });
    assert.equal(o.stats.totalExams.changePct, 200);
    assert.equal(o.stats.reviewsPct, 10);
    assert.deepEqual(o.pattern.map((p) => p.pct), [75, 25, 0]);
    assert.equal(o.interest.subjects.reduce((s, x) => s + x.pct, 0), 100);
    assert.deepEqual(o.scores, [{ label: 'Dsa', score: 42 }]);
  });
});
