import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  adminReports,
  downloadUrl,
  flagBreakdown,
  integrityFrom,
  mapCase,
  mapEvents,
  needsReview,
  priorityOf,
} from '../src/admin-v2/data/mappers/reviews.js';
import { parseClock } from '../src/admin-v2/utils/time.js';

const ev = (type, offset = 0, id = `${type}-${offset}`) => ({ id, type, offset_seconds: offset, created_at: '2026-11-29T10:00:00Z' });

describe('Review Queue rules (kept from the original page)', () => {
  it('needs review with 3+ events or any danger event', () => {
    assert.equal(needsReview([ev('TAB_SWITCH'), ev('TAB_SWITCH', 1)]), false);
    assert.equal(needsReview([ev('TAB_SWITCH'), ev('TAB_SWITCH', 1), ev('LOOKING_AWAY', 2)]), true);
    assert.equal(needsReview([ev('SUSPICIOUS_OBJECT_DETECTED')]), true);
    assert.equal(needsReview([ev('PROCTOR_FLAGGED')]), true);
  });

  it('priority: danger x3, others x1; >=12 high, >=6 medium', () => {
    assert.equal(priorityOf([ev('TAB_SWITCH')]), 'low');
    assert.equal(priorityOf([ev('NO_FACE_DETECTED'), ev('TAB_SWITCH', 1), ev('TAB_SWITCH', 2), ev('TAB_SWITCH', 3)]), 'medium');
    assert.equal(priorityOf(Array.from({ length: 4 }, (_, i) => ev('MULTIPLE_FACES_DETECTED', i))), 'high');
  });

  it('flag breakdown groups by type, danger first', () => {
    const b = flagBreakdown([ev('TAB_SWITCH'), ev('TAB_SWITCH', 1), ev('NO_FACE_DETECTED', 2)]);
    assert.equal(b[0].type, 'NO_FACE_DETECTED');
    assert.deepEqual(b.map((x) => x.count), [1, 2]);
  });

  it('integrity = max(60, 100 - 1.5 x events)', () => {
    assert.equal(integrityFrom(0), 100);
    assert.equal(integrityFrom(4), 94);
    assert.equal(integrityFrom(100), 60);
  });
});

describe('admin_review_cases_v1 row -> case', () => {
  const row = {
    attempt_id: 'a1', student_id: 's1', user_name: null, email: 'x@y.z', user_avatar: null, class_name: null,
    exam_id: 'e1', exam_title: 'React JS', subject: 'React', attempt_status: 'completed',
    started_at: '2026-11-29T10:00:00Z', submitted_at: '2026-11-29T10:20:00Z', duration_minutes: 30, score: '46.666',
    recording_url: 'https://res.cloudinary.com/demo/video/upload/v1/examlytic/rec.webm', recording_duration: '67',
    events: [{ id: 'exam_flags:1', type: 'PROCTOR_FLAGGED', offset_seconds: 30, created_at: '2026-11-29T10:00:30Z' }],
    review_status: 'suspicious', review_note: 'phone', reviewer_id: 'r1', reviewer_name: 'Chaitanya', decided_at: '2026-11-29T11:00:00Z',
  };

  it('keeps the exact shape the components read, with no null strings', () => {
    const c = mapCase(row);
    assert.equal(c.id, 'a1');
    assert.equal(c.student.user_name, 'Student');
    assert.equal(c.student.class_name, '');
    assert.equal(c.student.roll_no, '');
    assert.equal(c.attempt.exam_title, 'React JS');
    assert.equal(c.attempt.recording_duration, 67);
    assert.equal(c.attempt.score, 46.7);
    assert.equal(c.attempt.integrity_score, 99);
    assert.equal(c.priority, 'low');
    assert.equal(c.flagged_at, row.submitted_at);
    assert.deepEqual(c.review, { status: 'suspicious', note: 'phone', by: 'Chaitanya', reviewer_id: 'r1', at: row.decided_at });
  });

  it("the student's own class and roll number win over the exam's class", () => {
    const c = mapCase({ ...row, class_name: 'Exam class' }, { class_name: 'Class-10', roll_no: '12' });
    assert.equal(c.student.class_name, 'Class-10');
    assert.equal(c.student.roll_no, '12');
    assert.equal(mapCase({ ...row, class_name: 'Exam class' }, { class_name: '', roll_no: '' }).student.class_name, 'Exam class');
  });

  it('no review -> null; no recording -> null duration', () => {
    const c = mapCase({ ...row, review_status: null, recording_url: null, recording_duration: null });
    assert.equal(c.review, null);
    assert.equal(c.attempt.recording_url, null);
    assert.equal(c.attempt.recording_duration, null);
  });

  it('download link forces a Cloudinary attachment', () => {
    assert.equal(downloadUrl(row.recording_url), 'https://res.cloudinary.com/demo/video/upload/fl_attachment/v1/examlytic/rec.webm');
    assert.equal(downloadUrl(null), null);
  });
});

describe('admin reports', () => {
  it('events keep the note, reporter and the reopened verdict', () => {
    const events = mapEvents([
      { id: 'l1', type: 'TAB_SWITCH', offset_seconds: 5, created_at: '2026-11-29T10:00:05Z' },
      {
        id: 'f2', type: 'PROCTOR_FLAGGED', offset_seconds: 823, created_at: '2026-11-29T12:20:00Z', note: 'friend beside',
        reported_by: 'Chaitanya', previous_review: { status: 'clean', note: 'ok', by: 'Priya', decided_at: '2026-11-29T12:11:49Z' },
      },
      { id: 'f1', type: 'PROCTOR_FLAGGED', offset_seconds: 60, created_at: '2026-11-29T12:10:00Z' },
    ]);
    assert.equal(events[0].note, '');
    assert.equal(events[0].previous_review, null);
    const reports = adminReports(events);
    assert.deepEqual(reports.map((r) => r.id), ['f1', 'f2']);
    assert.deepEqual(reports[1].previous_review, { status: 'clean', note: 'ok', by: 'Priya', at: '2026-11-29T12:11:49Z' });
    assert.equal(reports[1].reported_by, 'Chaitanya');
  });

  it('time in recording: mm:ss, h:mm:ss or seconds', () => {
    assert.equal(parseClock('13:43'), 823);
    assert.equal(parseClock('1:02:05'), 3725);
    assert.equal(parseClock('95'), 95);
    assert.equal(parseClock('  '), null);
    assert.ok(Number.isNaN(parseClock('12:75')));
    assert.ok(Number.isNaN(parseClock('abc')));
  });
});

describe('recording-aligned events (Phase 2)', () => {
  it('maps duration and before_recording, and words them for the lists', async () => {
    const { eventExtra, formatLasted } = await import('../src/admin-v2/data/mappers/reviews.js');
    const [a, b, c] = mapEvents([
      { id: 'a', type: 'TAB_SWITCH', offset_seconds: 30, duration_seconds: 4.2 },
      { id: 'b', type: 'TAB_SWITCH', offset_seconds: 0, before_recording: true },
      { id: 'c', type: 'LOOKING_AWAY', offset_seconds: 60, duration_seconds: 95 },
    ]);
    assert.deepEqual([a.duration_seconds, a.before_recording, b.duration_seconds, b.before_recording], [4.2, false, null, true]);
    assert.deepEqual([eventExtra(a), eventExtra(b), eventExtra(c)], ['lasted 4.2 s', 'before recording', 'lasted 1:35']);
    assert.equal(formatLasted(0), '');
  });
});
