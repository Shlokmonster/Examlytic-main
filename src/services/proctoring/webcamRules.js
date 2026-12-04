/**
 * Webcam proctoring rules: what counts as each condition in one sample.
 * Pure and unit-tested (tests/proctoring-episodes.test.js).
 *
 * Inputs are plain data from the models:
 *   faceLandmarks: MediaPipe FaceLandmarker result.faceLandmarks (array of faces,
 *                  each an array of { x, y } normalised points; 478 points
 *                  include the irises)
 *   blendshapes:   FaceLandmarker result.faceBlendshapes[i].categories
 *                  ([{ categoryName, score }], e.g. eyeLookDownLeft)
 *   predictions:   [{ class, score, bbox }] (see fromMediaPipeDetections)
 */

// Old head-pose-only thresholds. headPose() still reports them, but the
// looking-away decision now uses gazeScore() (head + eyes, per-student baseline).
export const YAW_LEFT = 0.72;
export const YAW_RIGHT = 0.28;
export const PITCH_DOWN = 1.0;
export const PITCH_UP = 1.9;

// Objects (MediaPipe ObjectDetector, EfficientDet-Lite2, COCO labels).
// A phone is the main target, so it gets the lowest cut-off. The model often
// calls a phone held in the hand a "remote", so that one is low too.
export const OBJECT_MIN_SCORE = {
  'cell phone': 0.4,
  remote: 0.45,
  book: 0.5,
  laptop: 0.5,
  tv: 0.55,
  keyboard: 0.65,
  mouse: 0.65,
};
export const PERSON_MIN_SCORE = 0.5;
// Labels the detector should return at all (everything else is skipped).
export const OBJECT_LABELS = [...Object.keys(OBJECT_MIN_SCORE), 'person'];

/**
 * Head pose from one face's landmarks:
 *   yaw   = |nose - leftEye| / (|nose - leftEye| + |nose - rightEye|) (0.5 = straight)
 *   pitch = |nose - chin| / eye distance
 * Returns null when the needed points are missing.
 */
export function headPose(landmarks) {
  const nose = landmarks?.[4];
  const leftEye = landmarks?.[263];
  const rightEye = landmarks?.[33];
  const chin = landmarks?.[152];
  if (!nose || !leftEye || !rightEye || !chin) return null;

  const distLeft = Math.abs(nose.x - leftEye.x);
  const distRight = Math.abs(nose.x - rightEye.x);
  const total = distLeft + distRight;
  const yaw = total > 0 ? distLeft / total : 0.5;

  const eyeDistance = Math.hypot(leftEye.x - rightEye.x, leftEye.y - rightEye.y);
  const pitch = eyeDistance > 0 ? Math.abs(nose.y - chin.y) / eyeDistance : 1.4;

  let direction = null;
  if (yaw > YAW_LEFT) direction = 'Left';
  else if (yaw < YAW_RIGHT) direction = 'Right';
  else if (pitch < PITCH_DOWN) direction = 'Down';
  else if (pitch > PITCH_UP) direction = 'Up';

  return { yaw: round(yaw), pitch: round(pitch), direction };
}

/**
 * MediaPipe ObjectDetector result -> [{ class, score, bbox: [x, y, w, h] }]
 * (the shape objectFindings() reads). Takes each detection's best category.
 */
export function fromMediaPipeDetections(result) {
  const out = [];
  for (const d of result?.detections || []) {
    const best = (d?.categories || []).reduce((a, c) => (!a || (c?.score ?? 0) > a.score ? c : a), null);
    if (!best) continue;
    const b = d.boundingBox || {};
    out.push({ class: best.categoryName || best.displayName || '', score: best.score ?? 0, bbox: [b.originX ?? 0, b.originY ?? 0, b.width ?? 0, b.height ?? 0] });
  }
  return out;
}

/** Suspicious objects and the number of people in one detector result. */
export function objectFindings(predictions = []) {
  const objects = [];
  let people = 0;
  for (const p of predictions || []) {
    const cls = String(p?.class || '').toLowerCase();
    const score = Number(p?.score) || 0;
    if (cls === 'person' && score >= PERSON_MIN_SCORE) people += 1;
    const min = OBJECT_MIN_SCORE[cls];
    if (min !== undefined && score >= min) {
      objects.push({ class: cls, score: round(score), bbox: (p.bbox || []).map((n) => Math.round(n)) });
    }
  }
  return { objects, people };
}

/* ------------------------------------------------------------------ gaze */

/*
 * "Looking away" = where the head points + where the eyes point, measured
 * against the student's own normal "looking at the screen" values (baseline),
 * so a camera below / beside the screen or a slouch is fair.
 *
 * Every value is in camera-image terms, so head and eyes share one sign:
 *   headX  nose position between the eyes, -0.5..0.5 (0 = straight; + = image right)
 *   pitch  nose-to-chin length / eye distance (smaller = head tilted down)
 *   eyeX   iris position between the eye corners, 0..1 (0.5 = centre; + = image right)
 *   eyeY   blendshapes: mean(eyeLookDown) - mean(eyeLookUp) (+ = eyes down)
 *
 * Each term is divided by the amount that alone means "away", then head and
 * eyes are added per axis: a small head dip plus eyes rolled down (notes on the
 * desk) adds up to 1 and counts; head turned but eyes back on the screen
 * cancels out and doesn't. A very large head turn counts on its own.
 */
export const GAZE = {
  HEAD_X: 0.22, // = the old yaw rule (0.28 / 0.72)
  HEAD_DOWN: 0.25,
  HEAD_UP: 0.6,
  // Iris shift. Real data: a far look to the side (with the head) was ~0.18,
  // so eyes alone rarely reach more; the edge of a laptop screen is ~0.07.
  EYE_X: 0.14,
  EYE_DOWN: 0.35,
  EYE_UP: 0.35,
  HEAD_ONLY_MAX: 1.6, // head term this big = away even if the eyes look back
  BLINK: 0.6, // both lids this closed = a blink, eyes are not read
  // Lids that stay that low for this long aren't a blink (~0.1-0.4 s): the
  // student is looking down (at a phone or notes on the desk) or has the eyes
  // closed. That counts as looking Down.
  LIDS_LOWERED_MS: 800,
};

// Used until the student's own baseline is learned. pitch is the typical
// straight-ahead value seen in real exam data (1.1-1.3).
export const DEFAULT_BASELINE = { headX: 0, pitch: 1.25, eyeX: 0.5, eyeY: 0 };
// A learned baseline can't drift further than this (so a student can't
// "teach" it that looking at the desk is normal).
export const BASELINE_LIMITS = { headX: [-0.12, 0.12], pitch: [1.0, 1.6], eyeX: [0.4, 0.6], eyeY: [-0.1, 0.4] };

// MediaPipe face mesh points.
const IRIS_RIGHT = 468; // the student's right eye (corners 33 / 133)
const IRIS_LEFT = 473; // the student's left eye (corners 362 / 263)

function irisRatio(pts, iris, a, b) {
  const p = pts?.[iris];
  const c1 = pts?.[a];
  const c2 = pts?.[b];
  if (!p || !c1 || !c2) return null;
  const lo = Math.min(c1.x, c2.x);
  const width = Math.abs(c1.x - c2.x);
  if (width <= 0) return null;
  return (p.x - lo) / width;
}

function blendshapeMap(categories) {
  const m = {};
  for (const c of categories || []) if (c?.categoryName) m[c.categoryName] = Number(c.score) || 0;
  return m;
}

/**
 * Raw gaze values of one face (see the block comment above).
 * eyesValid is false when the irises aren't there or the eyes are closed in
 * a blink (closed lids read like eyes looking down).
 */
export function measureGaze(landmarks, blendshapes) {
  const pose = headPose(landmarks);
  if (!pose) return null;
  const right = irisRatio(landmarks, IRIS_RIGHT, 33, 133);
  const left = irisRatio(landmarks, IRIS_LEFT, 362, 263);
  const eyeX = right !== null && left !== null ? (right + left) / 2 : null;

  const bs = blendshapeMap(blendshapes);
  const hasBs = 'eyeLookDownLeft' in bs || 'eyeBlinkLeft' in bs;
  const down = ((bs.eyeLookDownLeft || 0) + (bs.eyeLookDownRight || 0)) / 2;
  const up = ((bs.eyeLookUpLeft || 0) + (bs.eyeLookUpRight || 0)) / 2;
  const blink = Math.min(bs.eyeBlinkLeft || 0, bs.eyeBlinkRight || 0);
  // Eyes looking far down also lower the lids, so "closed" + strongly down is
  // still looking down, not a blink.
  const blinking = blink >= GAZE.BLINK && down < 0.5;

  return {
    headX: 0.5 - pose.yaw,
    pitch: pose.pitch,
    eyeX,
    eyeY: hasBs ? down - up : null,
    blink: round(blink),
    lidsClosed: hasBs && blinking,
    eyesValid: !blinking && (eyeX !== null || hasBs),
  };
}

/**
 * Score one gaze measurement against a baseline.
 * h / v: combined head + eye score per axis (|1| = away). Returns
 * { away, direction, directions, h, v, source } where direction is the main
 * one of Left / Right (camera view, as before) / Down / Up, directions every
 * axis that is away (a diagonal look is both), and source what moved: head,
 * eyes, head+eyes, or lids (lids lowered for longer than a blink).
 * opts.lidsLowered: the lids have been down for LIDS_LOWERED_MS (see
 * createLidTracker).
 */
export function gazeScore(m, baseline = DEFAULT_BASELINE, opts = {}) {
  if (!m) return { away: false, direction: null, directions: [], h: 0, v: 0, source: null };
  const b = baseline || DEFAULT_BASELINE;
  const headH = (m.headX - b.headX) / GAZE.HEAD_X;
  const drop = b.pitch - m.pitch;
  const headV = drop > 0 ? drop / GAZE.HEAD_DOWN : drop / GAZE.HEAD_UP;

  let eyeH = 0;
  let eyeV = 0;
  if (m.eyesValid) {
    if (m.eyeX !== null && m.eyeX !== undefined) eyeH = (m.eyeX - b.eyeX) / GAZE.EYE_X;
    if (m.eyeY !== null && m.eyeY !== undefined) {
      const dy = m.eyeY - b.eyeY;
      eyeV = dy > 0 ? dy / GAZE.EYE_DOWN : dy / GAZE.EYE_UP;
    }
  }

  const lids = Boolean(opts.lidsLowered && m.lidsClosed);
  if (lids) eyeV = Math.max(eyeV, 1);

  const h = headH + eyeH;
  const v = headV + eyeV;
  const awayH = Math.abs(h) >= 1 || Math.abs(headH) >= GAZE.HEAD_ONLY_MAX;
  const awayV = Math.abs(v) >= 1 || Math.abs(headV) >= GAZE.HEAD_ONLY_MAX;
  const away = awayH || awayV;
  // A big head turn with the eyes looking back still points the head's way.
  const hSign = Math.abs(h) >= 1 ? h : headH;
  const vSign = Math.abs(v) >= 1 ? v : headV;
  const directions = [];
  if (awayH) directions.push(hSign < 0 ? 'Left' : 'Right');
  if (awayV) directions.push(vSign > 0 ? 'Down' : 'Up');

  let direction = null;
  let source = null;
  if (away) {
    // The axis that is further out names the direction.
    const useH = awayH && (!awayV || Math.abs(h) >= Math.abs(v));
    const head = useH ? headH : headV;
    const eyes = useH ? eyeH : eyeV;
    direction = useH ? directions[0] : directions[directions.length - 1];
    const headShare = Math.abs(head) / (Math.abs(head) + Math.abs(eyes) || 1);
    source = headShare >= 0.7 ? 'head' : headShare <= 0.3 ? 'eyes' : 'head+eyes';
    if (!useH && lids && headShare < 0.7) source = 'lids';
  }
  return { away, direction, directions, h: round(h), v: round(v), source };
}

/**
 * Lids down for longer than a blink. update(closed, now) -> true once they
 * have stayed closed for `minMs`; any open sample resets it.
 */
export function createLidTracker({ minMs = GAZE.LIDS_LOWERED_MS } = {}) {
  let since = null;
  return {
    update(closed, now) {
      if (!closed) {
        since = null;
        return false;
      }
      if (since === null) since = now;
      return now - since >= minMs;
    },
  };
}

const clamp = (n, [lo, hi]) => Math.min(hi, Math.max(lo, n));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Learns the student's own "looking at the screen" values.
 * - Warm-up: the median of the first `warmup` good samples (one face, eyes open).
 * - After that: a slow moving average, only from samples that are clearly on
 *   the screen (|h| and |v| < `onScreen`), so looking away never moves it.
 * Every value is clamped to BASELINE_LIMITS.
 */
// alpha / onScreen are small on purpose: with a loose gate the baseline crept
// toward near-limit looks and the check got less sensitive over the exam.
export function createGazeBaseline({ warmup = 15, alpha = 0.005, onScreen = 0.35 } = {}) {
  let base = { ...DEFAULT_BASELINE };
  let ready = false;
  const early = [];
  const fields = ['headX', 'pitch', 'eyeX', 'eyeY'];

  return {
    get: () => base,
    isReady: () => ready,
    /** Feed one measurement (and its score against the current baseline). */
    update(m, score) {
      if (!m || !m.eyesValid) return;
      if (!ready) {
        early.push(m);
        if (early.length < warmup) return;
        const next = { ...base };
        for (const f of fields) {
          const vals = early.map((x) => x[f]).filter((x) => typeof x === 'number');
          if (vals.length) next[f] = clamp(median(vals), BASELINE_LIMITS[f]);
        }
        base = next;
        ready = true;
        return;
      }
      if (!score || Math.abs(score.h) >= onScreen || Math.abs(score.v) >= onScreen) return;
      const next = { ...base };
      for (const f of fields) {
        if (typeof m[f] === 'number') next[f] = clamp(base[f] + alpha * (m[f] - base[f]), BASELINE_LIMITS[f]);
      }
      base = next;
    },
  };
}

/**
 * One face sample -> which face conditions hold.
 * `people` (from the latest object scan, may be null) adds a second source
 * for "more than one person", e.g. someone behind the student whose face
 * isn't visible. `gaze` ({ blendshapes, baseline, lids, now }) is optional;
 * `lids` is a createLidTracker() fed with this sample. Without it the head
 * alone is scored against the default baseline.
 */
export function faceConditions(faceLandmarks = [], people = null, gaze = {}) {
  const faceCount = Array.isArray(faceLandmarks) ? faceLandmarks.length : 0;
  const pose = faceCount === 1 ? headPose(faceLandmarks[0]) : null;
  const measure = faceCount === 1 ? measureGaze(faceLandmarks[0], gaze?.blendshapes) : null;
  const lidsLowered = gaze?.lids ? gaze.lids.update(Boolean(measure?.lidsClosed), gaze.now ?? Date.now()) : false;
  const score = gazeScore(measure, gaze?.baseline, { lidsLowered });
  return {
    faceCount,
    pose,
    measure,
    gaze: score,
    noFace: faceCount === 0,
    multipleFaces: faceCount >= 2 || (people !== null && people >= 2),
    lookingAway: score.away,
  };
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}
