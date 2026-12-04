/**
 * Webcam proctoring: turn noisy per-frame detections into "episodes".
 *
 * Pure and unit-tested (tests/proctoring-episodes.test.js); no React, no I/O.
 *
 * Pipeline per condition (e.g. "no face"):
 *   raw sample (true/false per frame)
 *     -> createConfirmWindow: true only when the condition holds in `need`
 *        of the last `size` samples (one bad frame never counts)
 *     -> createEpisodeTracker: an episode starts once the confirmed condition
 *        has lasted `openAfterMs`, and ends once it has been clear for
 *        `closeAfterMs`. Each episode is reported exactly once at its start
 *        (for the live flag) and once at its end (with its duration).
 *
 * This replaces the old fixed 30 s cooldown per flag type, which silently
 * dropped every repeat inside the window.
 */

let fallbackCounter = 0;

/** Random id for an episode (links its start flag to its end log). */
export function newEpisodeId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    /* fall through */
  }
  fallbackCounter += 1;
  return `ep-${Date.now().toString(36)}-${fallbackCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Majority vote over the last `size` samples.
 * push(sample) returns true when at least `need` of them are true.
 */
export function createConfirmWindow({ size = 5, need = 3 } = {}) {
  if (need > size) throw new Error('need must be <= size');
  let samples = [];
  return {
    push(sample) {
      samples.push(Boolean(sample));
      if (samples.length > size) samples = samples.slice(samples.length - size);
      return samples.filter(Boolean).length >= need;
    },
    reset() {
      samples = [];
    },
  };
}

/**
 * Tracks one condition over time.
 *
 * update(active, now, details) -> { started, ended }
 *   started: { episodeId, type, startedAt, details }          when an episode opens
 *   ended:   { episodeId, type, startedAt, endedAt, durationMs, details } when it closes
 * `details` of an open episode are merged with `merge(prev, next)` (default:
 * keep the latest), so the end report can carry e.g. the peak face count.
 *
 * startedAt is the moment the condition began (not the moment it was
 * confirmed), endedAt the moment it stopped, so the times match the video.
 */
export function createEpisodeTracker({ type, openAfterMs = 0, closeAfterMs = 1500, merge = (_prev, next) => next } = {}) {
  let activeSince = null; // condition currently true since
  let inactiveSince = null; // condition currently false since (while an episode is open)
  let open = null; // { episodeId, startedAt, details }

  const close = (endedAt) => {
    const ended = {
      episodeId: open.episodeId,
      type,
      startedAt: open.startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - open.startedAt),
      details: open.details,
    };
    open = null;
    inactiveSince = null;
    return ended;
  };

  return {
    update(active, now, details = {}) {
      let started = null;
      let ended = null;

      if (active) {
        inactiveSince = null;
        if (activeSince === null) activeSince = now;
        if (open) {
          open.details = merge(open.details, details);
        } else if (now - activeSince >= openAfterMs) {
          open = { episodeId: newEpisodeId(), startedAt: activeSince, details };
          started = { episodeId: open.episodeId, type, startedAt: open.startedAt, details };
        }
      } else {
        activeSince = null;
        if (open) {
          if (inactiveSince === null) inactiveSince = now;
          if (now - inactiveSince >= closeAfterMs) ended = close(inactiveSince);
        }
      }
      return { started, ended };
    },

    /** Close an open episode right away (exam ending, camera lost). */
    flush(now) {
      activeSince = null;
      if (!open) return null;
      return close(inactiveSince ?? now);
    },

    isOpen() {
      return Boolean(open);
    },
  };
}
