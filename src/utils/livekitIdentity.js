/**
 * LiveKit participant identities used by Examlytic.
 *   student: student___<attemptId>___<studentId>   (attemptId may be 'attempt' on old clients)
 *   legacy:  student-<studentUuid>-<epochMs>
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseParticipantIdentity(identity) {
  if (!identity) return { attemptId: null, studentId: null };
  if (identity.startsWith('student___')) {
    const [, attempt, student] = identity.split('___');
    return {
      attemptId: UUID.test(attempt || '') ? attempt.toLowerCase() : null,
      studentId: UUID.test(student || '') ? student.toLowerCase() : null,
    };
  }
  const legacy = identity.match(/^student-([0-9a-fA-F-]{36})(?:-\d+)?$/);
  if (legacy && UUID.test(legacy[1])) return { attemptId: null, studentId: legacy[1].toLowerCase() };
  return { attemptId: null, studentId: null };
}

/**
 * Which feed a track is. The student page publishes two videos named
 * 'camera' and 'screen-share'. In LiveKit the name lives on the track
 * PUBLICATION (publication.trackName), not on the track, so pass the
 * publication (the track's own `source` is used as a fallback).
 */
export function feedKind(publication, track) {
  const name = String(publication?.trackName || publication?.name || track?.name || '').toLowerCase();
  const source = String(publication?.source || track?.source || '').toLowerCase();
  if (name.includes('screen') || source === 'screen_share') return 'screen';
  return 'camera';
}
