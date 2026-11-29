import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  attendanceVsPass,
  cheatingConfirmed,
  dashboardStats,
  isLiveExam,
  liveExamCards,
  niceMax,
  questionInsights,
  resultOverview,
  timeUntil,
  upcomingExams,
} from '../src/admin-v2/data/mappers/dashboard.js';
import { mapQuestionStat, mapResultRow } from '../src/admin-v2/data/mappers/results.js';
import { buildNotifications, isRead } from '../src/admin-v2/data/mappers/notifications.js';

const NOW = new Date(2026, 10, 29, 12, 0).getTime(); // 29 Nov 2026 12:00 local
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();

const exam = (over) => ({
  id: 'e1', title: 'Physics Quiz', subject: 'physics', className: 'Class-10', code: 'PHY-AAAA', type: 'mcq',
  status: 'published', is_active: true, start_at: null, end_at: null, duration_minutes: 30, live_count: 0, ...over,
});

describe('live exams', () => {
  it('live = published + unlocked + (window covers now, or students inside an anytime exam)', () => {
    assert.equal(isLiveExam(exam({ start_at: iso(-10 * MIN), end_at: iso(50 * MIN) }), NOW), true);
    assert.equal(isLiveExam(exam({ live_count: 2 }), NOW), true);
    assert.equal(isLiveExam(exam({}), NOW), false);
    assert.equal(isLiveExam(exam({ start_at: iso(10 * MIN), end_at: iso(70 * MIN) }), NOW), false);
    assert.equal(isLiveExam(exam({ start_at: iso(-10 * MIN), end_at: iso(50 * MIN), is_active: false }), NOW), false);
    assert.equal(isLiveExam(exam({ start_at: iso(-10 * MIN), end_at: iso(50 * MIN), status: 'draft' }), NOW), false);
    assert.equal(isLiveExam(exam({ start_at: iso(-90 * MIN), end_at: iso(-10 * MIN), live_count: 3 }), NOW), false);
  });

  it('cards: minutes left for windowed exams (soonest to end first), null for anytime ones', () => {
    const cards = liveExamCards(
      [
        exam({ id: 'a', live_count: 4 }),
        exam({ id: 'b', start_at: iso(-60 * MIN), end_at: iso(120 * MIN) }),
        exam({ id: 'c', start_at: iso(-5 * MIN), end_at: iso(25 * MIN), live_count: 1 }),
      ],
      NOW,
    );
    assert.deepEqual(cards.map((c) => [c.id, c.minutesLeft, c.totalMinutes, c.students]), [
      ['c', 25, 30, 1],
      ['b', 120, 180, 0],
      ['a', null, null, 4],
    ]);
  });
});

const row = (over) =>
  mapResultRow({ attempt_id: Math.random().toString(36), exam_id: 'e1', student_id: 's1', score: 70, pass_percentage: 50, grading_status: 'auto', started_at: iso(-DAY), submitted_at: iso(-DAY + 30 * MIN), ...over });

describe('stats + attendance', () => {
  it('ongoing, enroll from the Students stats, pass rate with change vs 30 days ago', () => {
    const rows = [row({ score: 90 }), row({ score: 30 }), row({ score: 80, submitted_at: iso(-40 * DAY) }), row({ score: 70, pass_percentage: null })];
    const s = dashboardStats([exam({ live_count: 1 }), exam({ id: 'e2' })], { total: { value: 14, changePct: 40 } }, rows, NOW);
    assert.equal(s.ongoingExams, 1);
    assert.deepEqual(s.overallEnroll, { candidates: 14, changePct: 40 });
    assert.equal(s.overallPassRate.passedPct, 67); // 2 of 3 with a pass mark
    assert.equal(s.overallPassRate.changePct, -33); // 67 vs 100
    assert.equal(dashboardStats([], null, [], NOW).overallPassRate.passedPct, null);
  });

  it('attended vs passed per month, last 12 months', () => {
    const a = attendanceVsPass([row({ score: 90 }), row({ score: 30 }), row({ score: 60, submitted_at: iso(-400 * DAY) })], 'monthly', NOW);
    assert.equal(a.months.length, 12);
    assert.deepEqual(a.months[11], { label: 'Nov', attended: 2, passed: 1 });
    assert.equal(a.avgPassingRate, 50);
    assert.equal(a.months.reduce((n, m) => n + m.attended, 0), 2); // the 400-day-old one is outside
  });

  it('axis maximum is a round number just above the data', () => {
    assert.deepEqual([0, 2, 7, 12, 61, 180].map(niceMax), [5, 5, 10, 20, 100, 200]);
  });
});

describe('upcoming', () => {
  const list = [
    exam({ id: 'late', start_at: iso(3 * 60 * MIN) }),
    exam({ id: 'soon', start_at: iso(30 * MIN), type: 'written', className: '' }),
    exam({ id: 'week', start_at: iso(3 * DAY) }),
    exam({ id: 'month', start_at: iso(20 * DAY) }),
    exam({ id: 'locked', start_at: iso(DAY), is_active: false }),
    exam({ id: 'past', start_at: iso(-DAY) }),
  ];

  it('today / week / month, soonest first; locked and past ones left out', () => {
    assert.deepEqual(upcomingExams(list, 'today', NOW).map((r) => r.id), ['soon', 'late']);
    assert.deepEqual(upcomingExams(list, 'week', NOW).map((r) => r.id), ['soon', 'late', 'week']);
    assert.deepEqual(upcomingExams(list, 'month', NOW).map((r) => r.id), ['soon', 'late', 'week', 'month']);
    const [first] = upcomingExams(list, 'today', NOW);
    assert.deepEqual([first.type, first.subject, first.duration], ['written', 'Physics', 30]);
  });

  it('time left in minutes, hours or days', () => {
    assert.deepEqual(timeUntil(NOW + 30 * MIN, NOW), { value: 30, unit: 'Minutes' });
    assert.deepEqual(timeUntil(NOW + 5 * 60 * MIN, NOW), { value: 5, unit: 'Hours' });
    assert.deepEqual(timeUntil(NOW + 3 * DAY, NOW), { value: 3, unit: 'Days' });
  });
});

describe('insights + result overview', () => {
  it('questions skipped by more than half, their subject and the skip rate', () => {
    const stats = [
      { subject: 'math', attempts: 10, answered: 3 },
      { subject: 'math', attempts: 10, answered: 4 },
      { subject: 'physics', attempts: 10, answered: 2 },
      { subject: 'physics', attempts: 10, answered: 10 },
    ].map((q, i) => mapQuestionStat({ ...q, question_id: `q${i}` }));
    assert.deepEqual(questionInsights(stats), { mostSkipped: 3, mostSkippedSubject: 'Math', skipRate: 53 });
    assert.equal(questionInsights([]), null);
  });

  it('cheating confirmed counts verdicts', () => {
    assert.equal(cheatingConfirmed([{ review: { status: 'cheating' } }, { review: { status: 'clean' } }, { review: null }]), 1);
  });

  it('students by average score: top 80+, fail below their pass mark (40 without one)', () => {
    const o = resultOverview(
      [
        row({ student_id: 'a', score: 95 }),
        row({ student_id: 'a', score: 85 }),
        row({ student_id: 'b', score: 45 }), // pass mark 50 -> fail
        row({ student_id: 'c', score: 45, pass_percentage: null }), // no pass mark -> 40 -> average
        row({ student_id: 'd', score: 60 }),
      ],
      NOW,
    );
    assert.equal(o.totalStudents, 4);
    assert.deepEqual([o.top.students, o.average.students, o.fail.students], [1, 2, 1]);
    assert.equal(o.top.pct + o.average.pct + o.fail.pct, 100);
    assert.equal(o.averageScore, 66);
    assert.equal(resultOverview([], NOW), null);
  });
});

describe('notification bell', () => {
  const links = { liveMonitor: (id) => `/lm?exam=${id}`, exams: '/exams', student: (id) => `/s/${id}`, reviews: '/reviews' };
  const alerts = { cooldown_seconds: 30, notify: { ai_flags: true, browser: true, starting: true, submissions: true } };
  const ev = (key, type, secondsAgo, attempt = 't1') => ({
    dedupeKey: key, type, examId: 'e1', examAttemptId: attempt, userName: 'Asha', createdAt: iso(-secondsAgo * 1000),
  });

  it('builds flags (grouped by cooldown), starting soon, submissions and one review summary', () => {
    const items = buildNotifications({
      events: [ev('k1', 'TAB_SWITCH', 10), ev('k2', 'TAB_SWITCH', 20), ev('k3', 'NO_FACE_DETECTED', 5), ev('k4', 'PROCTOR_WARNING', 1), ev('k5', 'BACK_NAVIGATION_BLOCKED', 2)],
      exams: [exam({ id: 'e1', title: 'Physics Quiz' }), exam({ id: 'e2', title: 'Maths', start_at: iso(20 * MIN) }), exam({ id: 'e3', start_at: iso(3 * 60 * MIN) })],
      rows: [row({ attempt_id: 'r1', user_name: 'Ravi', exam_title: 'Physics Quiz', submitted_at: iso(-2 * 60 * MIN) }), row({ submitted_at: iso(-3 * DAY) })],
      cases: [{ review: null, flagged_at: iso(-60 * MIN) }, { review: { status: 'clean' } }],
      alerts,
      links,
      now: NOW,
    });
    const kinds = items.map((n) => n.kind).sort();
    assert.deepEqual(kinds, ['flag', 'flag', 'review', 'starting', 'submitted']);
    const tab = items.find((n) => n.title.startsWith('Switched tab'));
    assert.equal(tab.title, 'Switched tab ×2');
    assert.equal(tab.body, 'Asha · Physics Quiz');
    assert.equal(tab.link, '/lm?exam=e1');
    assert.equal(items.find((n) => n.kind === 'starting').title, 'Maths starts in 20 min');
    assert.equal(items.find((n) => n.kind === 'review').title, '1 attempt needs review');
    assert.ok(new Date(items[0].created_at) >= new Date(items[items.length - 1].created_at)); // newest first
  });

  it('respects Settings → Alerts toggles', () => {
    const items = buildNotifications({
      events: [ev('k1', 'TAB_SWITCH', 10), ev('k3', 'NO_FACE_DETECTED', 5)],
      exams: [exam({ start_at: iso(20 * MIN) })],
      rows: [row({ submitted_at: iso(-MIN) })],
      alerts: { cooldown_seconds: 0, notify: { ai_flags: false, browser: true, starting: false, submissions: false } },
      links,
      now: NOW,
    });
    assert.deepEqual(items.map((n) => n.title), ['Switched tab']);
  });

  it('read state: by id, or everything before "mark all as read"', () => {
    const n = { id: 'x', created_at: iso(-MIN) };
    assert.equal(isRead(n, { ids: ['x'], allBefore: 0 }), true);
    assert.equal(isRead(n, { ids: [], allBefore: NOW }), true);
    assert.equal(isRead(n, { ids: [], allBefore: NOW - DAY }), false);
  });
});
