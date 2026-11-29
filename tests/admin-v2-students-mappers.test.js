import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerText,
  classesOf,
  accessPreview,
  integrityBands,
  mapAttempt,
  mapAttemptDetail,
  mapExamAccess,
  mapPendingStudent,
  mapStudent,
  mapStudentStats,
  mapViolations,
  parseRosterCsv,
  passResult,
  questionOutcome,
  rosterKey,
  topPerformers,
} from '../src/admin-v2/data/mappers/students.js';
import { parseCsv } from '../src/admin-v2/utils/csv.js';
import { rosterLabel } from '../src/admin-v2/utils/roster.js';

const studentRow = {
  id: 's1', user_name: 'Asha', email: 'asha@school.edu', user_avatar: null, created_at: '2026-10-01T00:00:00Z',
  class_name: '', roll_no: '', exams_taken: 3, avg_score: '71.6', integrity_score: 94, flags_30d: 4,
  last_active_at: '2026-11-28T10:00:00Z', status: 'active',
};

describe('admin_list_students_v1 row -> student', () => {
  it('rounds the average and keeps strings non-null', () => {
    const s = mapStudent(studentRow);
    assert.equal(s.avg_score, 72);
    assert.equal(s.class_name, '');
    assert.equal(s.roll_no, '');
    assert.equal(s.status, 'active');
  });

  it('a student without exams has no average (not 0)', () => {
    const s = mapStudent({ ...studentRow, exams_taken: 0, avg_score: null, integrity_score: 100 });
    assert.equal(s.avg_score, null);
    assert.equal(s.integrity_score, 100);
  });

  it('unknown status falls back to active', () => {
    assert.equal(mapStudent({ ...studentRow, status: 'weird' }).status, 'active');
  });
});

describe('students overview', () => {
  it('stat cards with 30-day changes (null without a baseline)', () => {
    const st = mapStudentStats({
      total_students: 12, total_students_30d_ago: 10, live_now: 1, avg_score: '55', avg_score_30d_ago: null,
      flagged_30d: 3, flagged_prev_30d: 6,
    });
    assert.deepEqual(st.total, { value: 12, changePct: 20 });
    assert.equal(st.liveNow, 1);
    assert.deepEqual(st.averageScore, { pct: 55, changePct: null });
    assert.deepEqual(st.flagged, { value: 3, changePct: -50 });
  });

  it('violations get labels and are sorted', () => {
    const v = mapViolations([{ type: 'LOOKING_AWAY', count: 2 }, { type: 'TAB_SWITCH', count: 9 }, { type: 'X', count: 0 }]);
    assert.deepEqual(v.map((x) => x.key), ['TAB_SWITCH', 'LOOKING_AWAY']);
    assert.equal(v[0].label, 'Switched tab');
  });

  it('integrity bands and top performers only count tested students', () => {
    const list = [
      mapStudent({ ...studentRow, id: 'a', integrity_score: 95, avg_score: 80 }),
      mapStudent({ ...studentRow, id: 'b', integrity_score: 75, avg_score: 90 }),
      mapStudent({ ...studentRow, id: 'c', integrity_score: 61, avg_score: 40 }),
      mapStudent({ ...studentRow, id: 'd', exams_taken: 0, avg_score: null, integrity_score: 100 }),
    ];
    assert.deepEqual(integrityBands(list), { total: 3, high: 1, medium: 1, low: 1 });
    assert.deepEqual(topPerformers(list, 2).map((s) => s.id), ['b', 'a']);
  });

  it('classes are distinct and naturally sorted', () => {
    const list = ['Class-10', 'Class-9', '', 'Class-10'].map((c, i) => ({ ...studentRow, id: String(i), class_name: c }));
    assert.deepEqual(classesOf(list), ['Class-9', 'Class-10']);
  });
});

describe('attempts', () => {
  const row = {
    attempt_id: 'a1', exam_id: 'e1', exam_title: 'Physics', subject: 'physics', attempt_status: 'completed',
    started_at: '2026-11-29T10:00:00Z', submitted_at: '2026-11-29T10:20:00Z', duration_minutes: 30,
    score: '40.00', marks_obtained: '2', marks_total: '5', pass_percentage: '50', grading_status: 'pending',
    answers: { total: 2, correct: 1, wrong: 0, skipped: 0, pending: 1 },
    recording_url: null, recording_duration: '0', events: [{ id: 'x', type: 'TAB_SWITCH', offset_seconds: 12, created_at: 'z' }],
    review_status: null,
  };

  it('maps marks, answers, integrity and pass result', () => {
    const a = mapAttempt(row);
    assert.equal(a.score, 40);
    assert.equal(a.marks_total, 5);
    assert.deepEqual(a.answers, { total: 2, correct: 1, wrong: 0, skipped: 0, pending: 1 });
    assert.equal(a.recording_duration, null);
    assert.equal(a.integrity_score, 99);
    assert.equal(a.result, 'pending');
    assert.equal(a.review, null);
  });

  it('pass / fail against the pass mark; none without one', () => {
    assert.equal(passResult({ score: 50, pass_percentage: 50, grading_status: 'auto' }), 'passed');
    assert.equal(passResult({ score: 49.9, pass_percentage: 50, grading_status: 'graded' }), 'failed');
    assert.equal(passResult({ score: 90, pass_percentage: null, grading_status: 'auto' }), null);
    assert.equal(passResult({ score: 90, pass_percentage: 50, grading_status: 'pending' }), 'pending');
  });
});

describe('answer sheet', () => {
  const detail = mapAttemptDetail({
    attempt_id: 'a1', grading_status: 'legacy', score: 0, marks_obtained: null, marks_total: null,
    questions: [
      { id: 'm1', index: 0, type: 'mcq', question: 'Unit of force?', options: { A: 'Newton', B: 'Joule', C: null, D: null },
        correct_answer: 'A', student_answer: 'B', max_marks: 2, awarded: 0, answered: true },
      { id: 'w1', index: 1, type: 'written', question: 'Explain', options: null, correct_answer: 'Model',
        student_answer: 'text', max_marks: 3, awarded: null, answered: true },
      { id: 'w2', index: 2, type: 'written', question: 'Skip me', correct_answer: '', student_answer: '', max_marks: 1, awarded: 0, answered: false },
    ],
  });

  it('adds up missing totals for older attempts', () => {
    assert.equal(detail.marks_total, 6);
    assert.equal(detail.marks_obtained, 0);
  });

  it('shows MCQ letters with their option text', () => {
    const [mcq, written] = detail.questions;
    assert.deepEqual(mcq.options.map((o) => o.letter), ['A', 'B']);
    assert.equal(answerText(mcq, 'b'), 'B. Joule');
    assert.equal(answerText(written, 'free text'), 'free text');
    assert.equal(answerText(mcq, ''), '');
  });

  it('outcome per question', () => {
    assert.deepEqual(detail.questions.map(questionOutcome), ['wrong', 'pending', 'skipped']);
    assert.equal(questionOutcome({ answered: true, awarded: 1.5, max_marks: 3 }), 'partial');
    assert.equal(questionOutcome({ answered: true, awarded: 3, max_marks: 3 }), 'correct');
  });
});

describe('CSV', () => {
  it('parses quotes, escaped quotes, commas and CRLF', () => {
    assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\n\n"multi\nline",z'), [
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['multi\nline', 'z'],
    ]);
  });

  it('roster import: matches headers loosely and ignores other columns', () => {
    const { rows, problems, columns } = parseRosterCsv(
      'Name,Email,Class,Roll No,Exams Taken\nAsha,ASHA@school.edu ,Class-10,12,3\nRavi,ravi@school.edu,,7,1\nNo One,,Class-9,1,0\nBad,not-an-email,Class-9,2,0\nEmpty,empty@school.edu,,,0\nAsha again,asha@school.edu,Class-11,,0',
    );
    assert.deepEqual(columns, { user_name: true, class_name: true, roll_no: true });
    assert.deepEqual(rows, [
      { email: 'asha@school.edu', user_name: 'Asha again', class_name: 'Class-11' },
      { email: 'ravi@school.edu', user_name: 'Ravi', roll_no: '7' },
      { email: 'empty@school.edu', user_name: 'Empty' },
    ]);
    assert.equal(problems.length, 3);
    assert.match(problems[0], /Row 4: no email/);
    assert.match(problems[1], /not an email/);
    assert.match(problems[2], /more than once/);
  });

  it('roster import: needs an email column and a name, class or roll column', () => {
    assert.match(parseRosterCsv('Name,Class\nA,B').problems[0], /Email/);
    assert.match(parseRosterCsv('Email,Exams\na@b.co,3').problems[0], /Name/);
    assert.deepEqual(parseRosterCsv('Name,Email\nAnshuman Atrey,anshuman.atrey@example.com').rows, [
      { email: 'anshuman.atrey@example.com', user_name: 'Anshuman Atrey' },
    ]);
  });

  it('roster label leaves out what is not set', () => {
    assert.equal(rosterLabel({ class_name: 'Class-10', roll_no: '4' }), 'Class-10 · Roll 4');
    assert.equal(rosterLabel({ class_name: '', roll_no: '4' }), 'Roll 4');
    assert.equal(rosterLabel({}, 'x@y.z'), 'x@y.z');
  });
});

describe('roster + who can join', () => {
  const signedIn = (id, email, cls) => mapStudent({ ...studentRow, id, email, class_name: cls });
  const pending = mapPendingStudent({ email: 'Anshuman.Atrey@Example.com', user_name: 'Anshuman Atrey', class_name: 'Class-10', roll_no: '1001', created_at: 'x' });

  it('pending students: id from the email, flagged, saved by email', () => {
    assert.equal(pending.id, 'pending:anshuman.atrey@example.com');
    assert.equal(pending.pending, true);
    assert.equal(pending.status, 'pending');
    assert.deepEqual(rosterKey(pending), { email: 'anshuman.atrey@example.com' });
    assert.deepEqual(rosterKey(signedIn('u1', 'a@b.co', '')), { id: 'u1' });
  });

  it('preview follows the database rule: removed > added > cohort', () => {
    const list = [signedIn('u1', 'a@x.co', 'Class-10'), signedIn('u2', 'b@x.co', 'class-10 '), signedIn('u3', 'c@x.co', 'Class-9'), pending];
    const access = {
      mode: 'assigned', exam_class: 'Class-10', classes: [],
      students: [{ email: 'b@x.co', effect: 'exclude' }, { email: 'c@x.co', effect: 'include' }, { email: 'new@x.co', effect: 'include' }],
    };
    const p = accessPreview(access, list);
    assert.deepEqual(p.eligible.map((s) => [s.id, s.via]), [['u1', 'cohort'], ['u3', 'added'], [pending.id, 'cohort']]);
    assert.deepEqual(p.removed.map((s) => s.id), ['u2']);
    assert.deepEqual(p.addedUnknown, ['new@x.co']);
    assert.equal(p.count, 4);
  });

  it('extra cohorts count too', () => {
    const p = accessPreview({ exam_class: '', classes: ['Class-9'], students: [] }, [signedIn('u3', 'c@x.co', 'Class-9')]);
    assert.equal(p.count, 1);
  });

  it('maps admin_exam_access_v1', () => {
    assert.deepEqual(
      mapExamAccess({ mode: 'assigned', status: 'published', exam_class: 'Class-10', classes: ['Class-9'],
        students: [{ email: 'A@X.co', effect: 'include' }, { email: 'b@x.co', effect: 'weird' }], eligible: 3 }),
      { mode: 'assigned', status: 'published', exam_class: 'Class-10', classes: ['Class-9'], students: [{ email: 'a@x.co', effect: 'include' }], eligible: 3 },
    );
    assert.equal(mapExamAccess(null).mode, 'open');
  });
});
