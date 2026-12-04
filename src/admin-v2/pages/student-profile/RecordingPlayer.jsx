import { useEffect, useRef, useState } from 'react';
import { LuDownload, LuGauge, LuPause, LuPlay, LuRotateCcw, LuRotateCw, LuVideoOff } from 'react-icons/lu';
import { formatDuration } from '../../components/useNow';
import { ScreenFeed } from '../live-monitor/StudentTile';
import { alertInfo } from '../../utils/alerts';
import { downloadUrl, formatLasted } from '../../data/mappers/reviews';

const SPEEDS = [1, 2, 4, 8];
const TICK_MS = 250;

/**
 * Controlled recording player. With `recordingUrl` (the attempt's Cloudinary
 * recording) a real <video> is the clock: its time drives the markers and the
 * controls drive it. Without a URL it falls back to a simulated clock.
 */
export default function RecordingPlayer({ recordingUrl = null, duration: durationProp, events, time, playing, speed, onTime, onPlaying, onSpeed }) {
  const trackRef = useRef(null);
  const videoRef = useRef(null);
  const timeRef = useRef(time);
  const [metaDuration, setMetaDuration] = useState(null);
  const [videoError, setVideoError] = useState(false);
  const duration = durationProp || metaDuration;
  const hasVideo = Boolean(recordingUrl) && !videoError;
  useEffect(() => {
    timeRef.current = time;
  }, [time]);

  // Real video: follow play/pause, speed and seeks coming from the controls.
  useEffect(() => {
    const v = videoRef.current;
    if (!hasVideo || !v) return;
    if (playing) v.play().catch(() => onPlaying(false));
    else v.pause();
  }, [playing, hasVideo, onPlaying]);
  useEffect(() => {
    if (hasVideo && videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, hasVideo]);
  useEffect(() => {
    const v = videoRef.current;
    if (hasVideo && v && Math.abs(v.currentTime - time) > 1) v.currentTime = time;
  }, [time, hasVideo]);

  // Simulated playback clock (no recording URL)
  useEffect(() => {
    if (hasVideo || !playing || !duration) return undefined;
    const id = setInterval(() => {
      const next = Math.min(duration, timeRef.current + (TICK_MS / 1000) * speed);
      onTime(next);
      if (next >= duration) onPlaying(false);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [hasVideo, playing, speed, duration, onTime, onPlaying]);

  if (!duration && !recordingUrl) {
    return (
      <div className="v2-player v2-player--empty">
        <LuVideoOff aria-hidden="true" />
        <p>No recording was saved for this attempt.</p>
      </div>
    );
  }

  const safeDuration = duration || 1;
  const pct = Math.min(100, (time / safeDuration) * 100);
  const seek = (t) => onTime(Math.min(safeDuration, Math.max(0, t)));
  // The banner stays up for the whole episode (or 6 s for a single event).
  const current = [...events]
    .reverse()
    .find((e) => e.offset_seconds <= time && time - e.offset_seconds < Math.max(6, e.duration_seconds || 0));
  const describe = (e, label) =>
    `${formatDuration(e.offset_seconds)} · ${label}` +
    (e.duration_seconds ? ` · lasted ${formatLasted(e.duration_seconds)}` : '') +
    (e.before_recording ? ' · before the recording started' : '');

  const onTrackClick = (e) => {
    const rect = trackRef.current.getBoundingClientRect();
    seek(((e.clientX - rect.left) / rect.width) * safeDuration);
  };

  const onKeyDown = (e) => {
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      onPlaying(!playing);
    } else if (e.key === 'ArrowRight') {
      seek(time + 10);
    } else if (e.key === 'ArrowLeft') {
      seek(time - 10);
    }
  };

  return (
    <div className="v2-player" tabIndex={0} onKeyDown={onKeyDown} aria-label="Screen recording player. Space to play or pause, arrows to skip 10 seconds.">
      <div className="v2-player__screen" onClick={() => onPlaying(!playing)}>
        {hasVideo ? (
          <video
            ref={videoRef}
            className="v2-player__video"
            src={recordingUrl}
            preload="metadata"
            playsInline
            onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)}
            onEnded={() => onPlaying(false)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setMetaDuration(d);
              e.currentTarget.playbackRate = speed;
            }}
            onError={() => {
              setVideoError(true);
              onPlaying(false);
            }}
          />
        ) : (
          <>
            <ScreenFeed large />
            <span className="v2-player__mock">{recordingUrl ? "Couldn't load the recording" : 'Recording preview'}</span>
          </>
        )}
        {current && (
          <span key={current.id} className={`v2-player__event v2-player__event--${alertInfo(current.type).severity}`}>
            {alertInfo(current.type).label}
          </span>
        )}
        <span className={`v2-player__bigplay ${playing ? 'is-hidden' : ''}`} aria-hidden="true">
          <LuPlay />
        </span>
      </div>

      <div className="v2-player__timeline">
        <div ref={trackRef} className="v2-player__track" onClick={onTrackClick}>
          <span className="v2-player__progress" style={{ transform: `scaleX(${pct / 100})` }} />
          {/* How long each episode / tab switch lasted, as a bar under its marker. */}
          {events
            .filter((e) => e.duration_seconds)
            .map((e) => (
              <span
                key={`range-${e.id}`}
                className={`v2-player__range v2-player__range--${alertInfo(e.type).severity}`}
                style={{
                  left: `${Math.min(100, (e.offset_seconds / safeDuration) * 100)}%`,
                  width: `${Math.max(0.4, Math.min(100 - (e.offset_seconds / safeDuration) * 100, (e.duration_seconds / safeDuration) * 100))}%`,
                }}
                aria-hidden="true"
              />
            ))}
          {events.map((e) => {
            const info = alertInfo(e.type);
            return (
              <button
                key={e.id}
                type="button"
                className={`v2-player__marker v2-player__marker--${info.severity}`}
                style={{ left: `${Math.min(100, (e.offset_seconds / safeDuration) * 100)}%` }}
                title={describe(e, info.label)}
                aria-label={`Jump to ${describe(e, info.label)}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  seek(e.offset_seconds - 3);
                }}
              />
            );
          })}
          <span className="v2-player__head-rail" style={{ transform: `translateX(${pct}%)` }} aria-hidden="true">
            <span className="v2-player__head" />
          </span>
        </div>
      </div>

      <div className="v2-player__controls">
        <button type="button" className="v2-player__btn v2-player__btn--play" onClick={() => onPlaying(!playing)} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <LuPause /> : <LuPlay />}
        </button>
        <button type="button" className="v2-player__btn" onClick={() => seek(time - 10)} aria-label="Back 10 seconds">
          <LuRotateCcw />
        </button>
        <button type="button" className="v2-player__btn" onClick={() => seek(time + 10)} aria-label="Forward 10 seconds">
          <LuRotateCw />
        </button>
        <span className="v2-player__time">
          {formatDuration(time)} / {formatDuration(duration || 0)}
        </span>
        {recordingUrl && (
          <a className="v2-player__speed" href={downloadUrl(recordingUrl)} target="_blank" rel="noreferrer" aria-label="Download recording">
            <LuDownload aria-hidden="true" /> Download
          </a>
        )}
        <button
          type="button"
          className="v2-player__speed"
          onClick={() => onSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
          aria-label={`Playback speed ${speed}x`}
        >
          <LuGauge aria-hidden="true" /> {speed}x
        </button>
      </div>
    </div>
  );
}
