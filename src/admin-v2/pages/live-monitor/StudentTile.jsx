import { useEffect, useRef, useState } from 'react';
import { LuMonitor, LuVideo, LuWifiOff } from 'react-icons/lu';
import Avatar from '../../components/Avatar';
import { formatDuration } from '../../components/useNow';
import { connectionOf } from './helpers';

/** A LiveKit video track rendered into a <video> element. */
function TrackVideo({ track }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!track || !el) return undefined;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <video ref={ref} className="v2-feed__video" autoPlay playsInline muted />;
}

/** Camera feed: the student's live camera, or their initials while there's no video. */
export function CameraFeed({ name, track = null, large = false }) {
  return (
    <div className={`v2-feed v2-feed--camera ${large ? 'v2-feed--large' : ''}`}>
      {track ? <TrackVideo track={track} /> : <Avatar name={name} size={large ? 88 : 56} />}
      <span className="v2-feed__label">
        <LuVideo aria-hidden="true" /> Camera
      </span>
    </div>
  );
}

/** Screen feed: the student's shared screen, or a placeholder while there's no video. */
export function ScreenFeed({ track = null, large = false }) {
  return (
    <div className={`v2-feed v2-feed--screen ${large ? 'v2-feed--large' : ''}`}>
      {track ? (
        <TrackVideo track={track} />
      ) : (
        <span className="v2-feed__doc" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </span>
      )}
      <span className="v2-feed__label">
        <LuMonitor aria-hidden="true" /> Screen
      </span>
    </div>
  );
}

const CONNECTION_LABEL = {
  live: 'Live',
  reconnecting: 'Reconnecting',
  lost: 'Connection lost',
  submitted: 'Submitted',
  ended: 'Ended by proctor',
  expired: 'Time over',
};

export default function StudentTile({ session, secondsLeft, pulse, onOpen, feeds = {} }) {
  const [swapped, setSwapped] = useState(false);
  const conn = connectionOf(session);
  const finished = ['submitted', 'ended', 'expired'].includes(conn);
  const flagged = session.flags_count > 0 && !finished;

  return (
    <article
      className={`v2-tile v2-tile--${conn} ${flagged ? 'is-flagged' : ''}`}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      aria-label={`${session.user_name}, ${CONNECTION_LABEL[conn]}${flagged ? `, ${session.flags_count} flags` : ''}. Open details.`}
    >
      <div className="v2-tile__video">
        {swapped ? <ScreenFeed track={feeds.screen} /> : <CameraFeed name={session.user_name} track={feeds.camera} />}

        <span className={`v2-tile__chip v2-tile__chip--${conn}`}>
          <span className="v2-tile__chip-dot" aria-hidden="true" />
          {CONNECTION_LABEL[conn]}
        </span>

        {!finished && (
          <button
            type="button"
            className="v2-tile__pip"
            aria-label={swapped ? 'Show camera as main view' : 'Show screen as main view'}
            onClick={(e) => {
              e.stopPropagation();
              setSwapped((s) => !s);
            }}
          >
            {swapped ? <CameraFeed name={session.user_name} track={feeds.camera} /> : <ScreenFeed track={feeds.screen} />}
          </button>
        )}

        {conn === 'reconnecting' && (
          <span className="v2-tile__overlay">
            <LuWifiOff aria-hidden="true" /> Reconnecting…
          </span>
        )}
        {finished && <span className="v2-tile__overlay">{CONNECTION_LABEL[conn]}</span>}

        {pulse > 0 && <span key={pulse} className="v2-tile__pulse" aria-hidden="true" />}
      </div>

      <div className="v2-tile__footer">
        <span className="v2-tile__name">{session.user_name}</span>
        <span className="v2-tile__meta">
          {!finished && <span className="v2-tile__time">{formatDuration(secondsLeft)}</span>}
          {flagged && <span className="v2-pill v2-pill--danger v2-tile__flags">{session.flags_count}</span>}
        </span>
      </div>
    </article>
  );
}
