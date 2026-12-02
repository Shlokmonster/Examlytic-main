import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RESULT_CSV_COLUMNS,
  attemptGrowth,
  attentionPriority,
  examSummary,
  examsWithResults,
  hardestQuestions,
  mapQuestionStat,
  mapResultRow,
  questionLevels,
  recommendation,
  resultCsvRows,
  resultStats,
  subjectHeatmap,
  subjectLabel,
  subjectsNeedingAttention,
} from '../src/admin-v2/data/mappers/results.js';

const NOW = new Date(2026, 10, 29, 12, 0).getTime(); // 29 Nov 2026, local time
const DAY = 24 * 60 * 60 * 1000;
const at = (daysAgo, minutes = 30) => {
  const start = NOW - daysAgo * DAY;
  return { started_at: new Date(start).toISOString(), submitted_at: new Date(start + minutes * 60000).toISOString() };
};

let seq = 0;
const row = (over) =>
  mapResultRow({
    attempt_id: `a${(seq += 1)}`,
    exam_id: 'e1',
    exam_title: 'Physics Final',
    subject: 'physics',
    student_id: 's1',
    user_name: 'Asha',
    email: 'asha@x.co',
    score: 80,
    pass_percentage: 50,
    grading_status: 'auto',
    ...at(1),
    ...over,
  });

describe('rows', () => {
  it('maps a row with time taken and pass result', () => {
    const r = row({ score: '45.55', ...at(2, 42) });
    assert.equal(r.subject, 'Physics');
    assert.equal(r.score, 45.6);
    assert.equal(r.time_seconds, 42 * 60);
    assert.equal(r.result, 'failed');
    assert.equal(row({ pass_percentage: null }).result, null);
    assert.equal(subjectLabel(''), 'General');
  });

  it('question stats: correct rate leaves out answers still waiting for marks', () => {
    const q = mapQuestionStat({ question_id: 'w1', question_index: 2, question_type: 'written', attempts: 10, answered: 9, correct: 3, pending: 4, max_marks: '5' });
    assert.equal(q.correctRate, 0.5);
    assert.equal(q.type, 'written');
    assert.equal(mapQuestionStat({ attempts: 2, pending: 2 }).correctRate, null);
  });
});

describe('stat cards', () => {
  const rows = [
    row({ student_id: 's1', user_name: 'Asha', score: 90, ...at(2, 60) }),
    row({ student_id: 's1', user_name: 'Asha', score: 70, ...at(40, 30), exam_id: 'e2' }),
    row({ student_id: 's2', user_name: 'Ravi', score: 95, ...at(1, 90) }),
    row({ student_id: 's3', user_name: 'Mia', score: null }),
  ];

  it('average, highest, exams, time, top performer, changes vs 30 days ago', () => {
    const st = resultStats(rows, NOW);
    assert.equal(st.averageScore.pct, 85);
    assert.equal(st.averageScore.changePct, 21.4); // 85 vs 70
    assert.equal(st.highestScore.pct, 95);
    assert.equal(st.highestScore.name, 'Ravi');
    assert.deepEqual(st.examsAnalyzed, { value: 2, changePct: 100 });
    // time counts for every finished attempt (Mia's too): (60 + 30 + 90 + 30) / 4 = 52.5 min
    assert.equal(st.averageTime.hours, 0);
    assert.equal(st.averageTime.minutes, 53);
    assert.equal(st.topPerformer.name, 'Ravi');
    assert.equal(st.topPerformer.score, 95);
  });

  it('nothing finished: every card empty', () => {
    const st = resultStats([], NOW);
    assert.equal(st.averageScore.pct, null);
    assert.equal(st.highestScore.pct, null);
    assert.equal(st.examsAnalyzed.value, 0);
    assert.equal(st.averageTime.hours, null);
    assert.equal(st.topPerformer, null);
  });
});

describe('heatmap', () => {
  const rows = [
    row({ subject: 'physics', score: 80, ...at(0) }),
    row({ subject: 'Physics', score: 60, ...at(0) }),
    row({ subject: 'math', score: 30, ...at(35) }),
    row({ subject: 'math', score: 99, ...at(400) }), // older than 9 months
  ];

  it('monthly: last 9 months, average per cell, null where no exams', () => {
    const h = subjectHeatmap(rows, 'monthly', NOW);
    assert.equal(h.columns.length, 9);
    assert.equal(h.columns[8], 'Nov');
    assert.equal(h.columns[0], 'Mar');
    assert.deepEqual(h.rows.map((r) => r.subject), ['Math', 'Physics']);
    assert.equal(h.rows[1].scores[8], 70);
    assert.equal(h.rows[0].scores[7], 30);
    assert.equal(h.rows[0].scores[8], null);
  });

  it('yearly and weekly buckets', () => {
    const y = subjectHeatmap(rows, 'yearly', NOW);
    assert.equal(y.columns[8], '2026');
    assert.equal(y.rows.find((r) => r.subject === 'Math').scores[7], 99);
    const w = subjectHeatmap(rows, 'weekly', NOW);
    assert.equal(w.columns[8], '23 Nov'); // Monday of the current week
    assert.equal(w.columns[3], '19 Oct');
    assert.equal(w.rows.find((r) => r.subject === 'Math').scores[3], 30); // 35 days ago, inside the 9 weeks
  });
});

describe('subjects needing attention', () => {
  it('priority rules', () => {
    assert.equal(attentionPriority({ avg: 35, below50Pct: 10 }), 'Urgent');
    assert.equal(attentionPriority({ avg: 65, below50Pct: 50 }), 'Urgent');
    assert.equal(attentionPriority({ avg: 50, below50Pct: 20 }), 'High');
    assert.equal(attentionPriority({ avg: 60, below50Pct: 20 }), 'Medium');
    assert.equal(attentionPriority({ avg: 85, below50Pct: 0 }), 'Low');
  });

  it('ranks subjects in the range, most urgent first, with pass rate', () => {
    const rows = [
      row({ subject: 'physics', score: 90, ...at(1) }),
      row({ subject: 'physics', score: 40, ...at(2) }),
      row({ subject: 'math', score: 20, pass_percentage: null, ...at(3) }),
      row({ subject: 'english', score: 10, ...at(60) }), // outside 7 days
    ];
    const list = subjectsNeedingAttention(rows, 7, NOW);
    assert.deepEqual(list.map((s) => s.subject), ['Math', 'Physics']);
    assert.equal(list[0].priority, 'Urgent');
    assert.equal(list[0].passRate, null);
    assert.equal(list[1].avg, 65);
    assert.equal(list[1].passRate, 50);
    assert.equal(list[1].below50Pct, 50);
    assert.equal(subjectsNeedingAttention(rows, 120, NOW).length, 3);
  });
});

describe('question levels + recommendation', () => {
  const stats = [
    { attempts: 10, correct: 9, pending: 0, index: 0, question: 'Easy one', subject: 'physics' },
    { attempts: 10, correct: 5, pending: 0, index: 1, question: 'Medium one', subject: 'physics' },
    { attempts: 10, correct: 1, pending: 0, index: 2, question: 'What is the hardest thing in the whole syllabus to explain?', subject: 'physics' },
    { attempts: 4, correct: 0, pending: 4, index: 3, question: 'Pending', subject: 'physics' },
  ].map((q, i) => mapQuestionStat({ ...q, question_id: `q${i}`, question_index: q.index }));

  it('groups questions by correct rate; shares add up to 100', () => {
    const levels = questionLevels(stats);
    assert.deepEqual(levels.map((l) => l.key), ['easy', 'difficult', 'hard']);
    assert.deepEqual(levels.map((l) => l.count), [1, 1, 1]);
    assert.equal(levels.reduce((s, l) => s + l.pct, 0), 100);
    assert.deepEqual(levels.map((l) => l.correctPct), [90, 50, 10]);
    assert.deepEqual(questionLevels([]), []);
  });

  it('hardest questions first', () => {
    assert.deepEqual(hardestQuestions(stats, 2).map((q) => q.id), ['q2', 'q1']);
  });

  it('weakest subject with a rule-based action', () => {
    const rows = [row({ subject: 'physics', score: 40 }), row({ subject: 'physics', score: 50 }), row({ subject: 'math', score: 90 }), row({ subject: 'math', score: 80 })];
    const rec = recommendation(rows, stats);
    assert.equal(rec.subject, 'Physics');
    assert.deepEqual(rec.crisis, { avgScore: 45, studentsBelow50Pct: 50 });
    assert.match(rec.action, /^Review the 3 hardest Physics questions/);
    assert.match(rec.action, /…”$/);
    assert.equal(recommendation([]), null);
  });
});

describe('growth over attempts', () => {
  it("each student's nth exam, averaged; growth % between them", () => {
    const rows = [
      row({ student_id: 's1', score: 50, ...at(10) }),
      row({ student_id: 's1', score: 70, ...at(5) }),
      row({ student_id: 's2', score: 70, ...at(9) }),
      row({ student_id: 's2', score: 90, ...at(4) }),
      row({ student_id: 's2', score: 60, ...at(1) }),
    ];
    const g = attemptGrowth(rows);
    assert.deepEqual(g.curve, [60, 80, 60]);
    assert.deepEqual(g.attempts.map((a) => a.growthPct), [null, 33.3, -25]);
    assert.deepEqual(g.attempts.map((a) => a.students), [2, 2, 1]);
    assert.equal(attemptGrowth([row({ student_id: 's1' })]), null);
  });
});

describe('one exam', () => {
  const rows = [
    row({ score: 100, ...at(1, 20) }),
    row({ score: 45, ...at(1, 40) }),
    row({ score: 55, grading_status: 'pending', ...at(2, 30) }),
    row({ exam_id: 'e2', exam_title: 'Math', score: 70, ...at(0) }),
  ];

  it('summary with distribution and pass rate', () => {
    const s = examSummary(rows.slice(0, 3));
    assert.equal(s.finished, 3);
    assert.equal(s.average, 66.7);
    assert.equal(s.highest, 100);
    assert.deepEqual([s.passed, s.failed, s.pending, s.passRate], [1, 1, 1, 50]);
    assert.equal(s.avgTimeSeconds, 30 * 60);
    assert.equal(s.distribution[9].count, 1); // 100 is in 90–100
    assert.equal(s.distribution[4].count, 1);
    assert.equal(s.distribution.reduce((n, d) => n + d.count, 0), 3);
  });

  it('exams with results, latest first', () => {
    assert.deepEqual(examsWithResults(rows).map((e) => [e.id, e.count]), [['e2', 1], ['e1', 3]]);
  });

  it('CSV rows match the columns', () => {
    const [csv] = resultCsvRows([mapResultRow({ ...rows[0], marks_obtained: 8, marks_total: 10, subject: 'physics', events_count: 2 })]);
    assert.deepEqual(Object.keys(csv).sort(), RESULT_CSV_COLUMNS.map((c) => c.key).sort());
    assert.equal(csv.marks, '8/10');
    assert.equal(csv.result, 'Passed');
  });
});
