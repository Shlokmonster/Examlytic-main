import { useEffect, useState } from 'react';
import { Room, RoomEvent } from 'livekit-client';
import { fetchLiveKitToken } from '../../../services/examService';
import { feedKind, parseParticipantIdentity } from '../../../utils/livekitIdentity';
import supabase from '../../../SupabaseClient';

/**
 * Joins the exam's LiveKit room as a viewer (admins only; enforced by the
 * rapid-task edge function) and exposes students' video tracks.
 *
 * Returns { status, error, feedsFor(session) -> { camera, screen } }.
 * Tracks are keyed by attempt id, with the student id as a fallback for
 * older student clients.
 */
export function useLiveKitViewer(examId) {
  const [state, setState] = useState({ status: 'idle', error: null, feeds: {} });

  useEffect(() => {
    if (!examId) return undefined;
    let room = null;
    let cancelled = false;

    const keysFor = (participant) => {
      const { attemptId, studentId } = parseParticipantIdentity(participant?.identity);
      return [attemptId, studentId].filter(Boolean);
    };

    const setFeed = (participant, publication, track, value) => {
      const kind = feedKind(publication, track);
      setState((s) => {
        const feeds = { ...s.feeds };
        for (const key of keysFor(participant)) {
          feeds[key] = { ...(feeds[key] || {}), [kind]: value };
        }
        return { ...s, feeds };
      });
    };

    const removeParticipant = (participant) => {
      setState((s) => {
        const feeds = { ...s.feeds };
        for (const key of keysFor(participant)) delete feeds[key];
        return { ...s, feeds };
      });
    };

    (async () => {
      try {
        setState({ status: 'connecting', error: null, feeds: {} });
        const { data } = await supabase.auth.getUser();
        const { token, url } = await fetchLiveKitToken({
          roomName: `exam-${examId}`,
          participantName: `admin___${data?.user?.id || 'proctor'}___${Date.now()}`,
          isPublisher: false,
        });
        if (cancelled) return;
        if (!url) throw new Error('Video server URL is missing.');

        room = new Room({ adaptiveStream: true, dynacast: true });
        room
          .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
            if (track.kind === 'video') setFeed(participant, publication, track, track);
          })
          .on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
            if (track.kind === 'video') setFeed(participant, publication, track, null);
          })
          .on(RoomEvent.ParticipantDisconnected, removeParticipant)
          .on(RoomEvent.Reconnecting, () => setState((s) => ({ ...s, status: 'reconnecting' })))
          .on(RoomEvent.Reconnected, () => setState((s) => ({ ...s, status: 'connected' })))
          .on(RoomEvent.Disconnected, () => !cancelled && setState((s) => ({ ...s, status: 'disconnected' })));

        await room.connect(url, token);
        if (cancelled) {
          room.disconnect();
          return;
        }
        setState((s) => ({ ...s, status: 'connected' }));
      } catch (err) {
        console.warn('[LiveMonitor] video connection failed:', err);
        if (!cancelled) setState({ status: 'error', error: err.message || 'Video unavailable', feeds: {} });
      }
    })();

    return () => {
      cancelled = true;
      if (room) room.disconnect();
    };
  }, [examId]);

  const feedsFor = (session) =>
    (session && (state.feeds[session.id] || state.feeds[String(session.student_id || '').toLowerCase()])) || {};

  return { status: state.status, error: state.error, feedsFor };
}
