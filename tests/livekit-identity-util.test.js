import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { feedKind, parseParticipantIdentity } from '../src/utils/livekitIdentity.js';

const A = '23781fdb-b7b6-4dd0-a5a1-adf7a027db08';
const S = 'fa544fd6-1111-4222-8333-944455556666';

describe('LiveKit identity parsing (admin v2 viewer)', () => {
  it('parses student___<attempt>___<student>', () => {
    assert.deepEqual(parseParticipantIdentity(`student___${A}___${S}`), { attemptId: A, studentId: S });
  });
  it("handles the old 'attempt' placeholder", () => {
    assert.deepEqual(parseParticipantIdentity(`student___attempt___${S}`), { attemptId: null, studentId: S });
  });
  it('parses the legacy student-<uuid>-<ms> format', () => {
    assert.deepEqual(parseParticipantIdentity(`student-${S}-1700000000000`), { attemptId: null, studentId: S });
  });
  it('ignores admins and garbage', () => {
    assert.deepEqual(parseParticipantIdentity(`admin___${S}___1`), { attemptId: null, studentId: null });
    assert.deepEqual(parseParticipantIdentity('hacker'), { attemptId: null, studentId: null });
    assert.deepEqual(parseParticipantIdentity(''), { attemptId: null, studentId: null });
  });
  it('tells camera and screen apart by the publication name (not the track)', () => {
    // A remote video track has no name; both used to map to 'camera'.
    const track = { kind: 'video', source: 'unknown' };
    assert.equal(feedKind({ trackName: 'camera' }, track), 'camera');
    assert.equal(feedKind({ trackName: 'screen-share' }, track), 'screen');
    assert.equal(feedKind({ source: 'screen_share' }, track), 'screen');
    assert.equal(feedKind(null, { source: 'screen_share' }), 'screen');
  });
});
