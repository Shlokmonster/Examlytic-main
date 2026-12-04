/**
 * Webcam proctoring loop for the exam page.
 *
 * Loads two Google MediaPipe models once (both run on the GPU when possible,
 * otherwise the CPU):
 *   - FaceLandmarker: faces, head pose, irises and eye blendshapes (gaze)
 *   - ObjectDetector (EfficientDet-Lite2): phone, book, … + number of people
 * then samples the student's webcam video:
 *   - faces + head/eye gaze every FACE_INTERVAL_MS
 *   - objects about 3 times a second (slower on a slow computer)
 * and turns the samples into episodes (src/services/proctoring/episodes.js):
 *   NO_FACE_DETECTED, MULTIPLE_FACES_DETECTED, LOOKING_AWAY,
 *   SUSPICIOUS_OBJECT_DETECTED, and DETECTION_STALLED when no sample could be
 *   taken for STALL_AFTER_MS (camera off / frozen, models failed, page frozen).
 *
 * Why a hook with refs: the old loop lived in ExamAttempt state + useCallback
 * closures, so it could start with a stale "no detector yet" closure and never
 * run, and its timing depended on requestAnimationFrame, which stops in a
 * hidden tab. Here the loop reads everything from refs and uses setTimeout.
 *
 * Callbacks (both may be async; errors are swallowed and logged):
 *   onEpisodeStart({ type, episodeId, startedAt, details })
 *   onEpisodeEnd({ type, episodeId, startedAt, endedAt, durationMs, details })
 */
import { useEffect, useRef } from 'react';
import { FilesetResolver, FaceLandmarker, ObjectDetector } from '@mediapipe/tasks-vision';
import { createConfirmWindow, createEpisodeTracker, newEpisodeId } from './episodes';
import {
  OBJECT_LABELS,
  createGazeBaseline,
  createLidTracker,
  faceConditions,
  fromMediaPipeDetections,
  objectFindings,
} from './webcamRules';

// Same version as the installed @mediapipe/tasks-vision package.
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const OBJECT_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite';

const FACE_INTERVAL_MS = 350;
// Objects: as often as every 330 ms; a slow computer backs off up to 1.5 s
// (next gap = 4 × how long the last scan took).
const OBJECT_MIN_INTERVAL_MS = 330;
const OBJECT_MAX_INTERVAL_MS = 1500;
const STALL_AFTER_MS = 10000;
const WATCHDOG_MS = 2000;

// openAfterMs: how long the confirmed condition must last before it is a flag.
// closeAfterMs: how long it must be clear before the episode ends.
const RULES = {
  NO_FACE_DETECTED: { window: [5, 3], openAfterMs: 2000, closeAfterMs: 1500 },
  MULTIPLE_FACES_DETECTED: { window: [5, 3], openAfterMs: 800, closeAfterMs: 2000 },
  // One tracker per direction (see GAZE_DIRECTIONS): looking down, then to
  // the side, is two flags, not one. 1.5 s + the confirm window ≈ a 2 s look.
  LOOKING_AWAY: { window: [5, 3], openAfterMs: 1500, closeAfterMs: 1500 },
  // 2 of the last 3 object scans (~1 s), so one missed frame doesn't hide a phone.
  SUSPICIOUS_OBJECT_DETECTED: { window: [3, 2], openAfterMs: 0, closeAfterMs: 3000 },
};

const GAZE_DIRECTIONS = ['Left', 'Right', 'Down', 'Up'];

const maxBy = (key) => (prev, next) => ((next?.[key] ?? 0) > (prev?.[key] ?? 0) ? next : prev);
const furthest = (prev, next) =>
  Math.max(Math.abs(next?.h ?? 0), Math.abs(next?.v ?? 0)) > Math.max(Math.abs(prev?.h ?? 0), Math.abs(prev?.v ?? 0)) ? next : prev;
const MERGE = {
  MULTIPLE_FACES_DETECTED: maxBy('face_count'),
  // Keep the sample where the student looked furthest away.
  LOOKING_AWAY: furthest,
  SUSPICIOUS_OBJECT_DETECTED: (prev, next) => {
    const seen = new Map((prev?.objects || []).map((o) => [o.class, o]));
    for (const o of next?.objects || []) {
      if (!seen.has(o.class) || o.score > seen.get(o.class).score) seen.set(o.class, o);
    }
    return { ...next, objects: [...seen.values()] };
  },
};

// GPU first; some machines / browsers can't, so fall back to the CPU.
async function createTask(Task, vision, modelAssetPath, options) {
  try {
    return await Task.createFromOptions(vision, { baseOptions: { modelAssetPath, delegate: 'GPU' }, ...options });
  } catch (err) {
    console.warn('[Proctoring] GPU not available for a model, using CPU:', err);
    return Task.createFromOptions(vision, { baseOptions: { modelAssetPath, delegate: 'CPU' }, ...options });
  }
}

async function loadModels() {
  const vision = await FilesetResolver.forVisionTasks(WASM_URL);
  const [face, objects] = await Promise.all([
    createTask(FaceLandmarker, vision, FACE_MODEL_URL, {
      runningMode: 'VIDEO',
      numFaces: 4,
      // Lower than the 0.5 defaults so a second, partly visible face still counts.
      minFaceDetectionConfidence: 0.3,
      minFacePresenceConfidence: 0.3,
      minTrackingConfidence: 0.3,
      // Eye scores (eyeLookDown, eyeBlink, …) for gaze.
      outputFaceBlendshapes: true,
    }),
    // A failed object model must not stop the face checks.
    createTask(ObjectDetector, vision, OBJECT_MODEL_URL, {
      runningMode: 'VIDEO',
      scoreThreshold: 0.3,
      maxResults: 10,
      categoryAllowlist: OBJECT_LABELS,
    }).catch((err) => {
      console.error('[Proctoring] object model failed to load; phone checks are off:', err);
      return null;
    }),
  ]);
  return { face, objects };
}

function drawFaceMesh(canvas, video, faces) {
  if (!canvas) return;
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!faces?.length) return;
  ctx.strokeStyle = 'rgba(43, 124, 255, 0.35)';
  ctx.fillStyle = 'rgba(43, 124, 255, 0.5)';
  ctx.lineWidth = 1;
  const contour = (pts, indices, close = false) => {
    ctx.beginPath();
    indices.forEach((idx, i) => {
      const pt = pts[idx];
      if (!pt) return;
      const x = pt.x * canvas.width;
      const y = pt.y * canvas.height;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    if (close) ctx.closePath();
    ctx.stroke();
  };
  for (const pts of faces) {
    for (const pt of pts) {
      ctx.beginPath();
      ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 1.2, 0, 2 * Math.PI);
      ctx.fill();
    }
    contour(pts, [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109], true);
    contour(pts, [70, 63, 105, 66, 107]);
    contour(pts, [300, 293, 334, 296, 336]);
    contour(pts, [33, 7, 163, 144, 145, 153, 154, 155, 133], true);
    contour(pts, [263, 249, 390, 373, 374, 380, 381, 382, 362], true);
    contour(pts, [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291], true);
  }
}

const round3 = (n) => (typeof n === 'number' ? Math.round(n * 1000) / 1000 : null);

function cameraLive(video) {
  const track = video?.srcObject?.getVideoTracks?.()[0];
  return Boolean(track && track.readyState === 'live' && !track.muted && video.readyState >= 2);
}

/**
 * @param {object} opts
 * @param {React.RefObject<HTMLVideoElement>} opts.videoRef
 * @param {React.RefObject<HTMLCanvasElement>} [opts.canvasRef]  face-mesh overlay
 * @param {boolean} opts.enabled  false = no loop (webcam proctoring off / exam over)
 * @param {Function} opts.onEpisodeStart
 * @param {Function} opts.onEpisodeEnd
 */
export function useWebcamProctoring({ videoRef, canvasRef, enabled, onEpisodeStart, onEpisodeEnd }) {
  const callbacks = useRef({ onEpisodeStart, onEpisodeEnd });
  useEffect(() => {
    callbacks.current = { onEpisodeStart, onEpisodeEnd };
  });

  useEffect(() => {
    if (!enabled) return undefined;

    let disposed = false;
    let models = null;
    let timer = null;
    let watchdog = null;
    // detectForVideo needs strictly increasing timestamps, per model.
    let lastFaceTs = 0;
    let lastObjectTs = 0;
    let lastObjectScan = 0;
    let objectInterval = OBJECT_MIN_INTERVAL_MS;
    let lastPeople = null;
    const baseline = createGazeBaseline();
    const lids = createLidTracker();
    const lastAway = {}; // direction -> details of the latest sample looking that way
    let lastSampleAt = Date.now();

    const emit = (kind, payload) => {
      if (!payload) return;
      const fn = kind === 'start' ? callbacks.current.onEpisodeStart : callbacks.current.onEpisodeEnd;
      try {
        Promise.resolve(fn?.(payload)).catch((err) => console.warn('[Proctoring] episode callback failed:', err));
      } catch (err) {
        console.warn('[Proctoring] episode callback failed:', err);
      }
    };

    // key -> { window, tracker }. LOOKING_AWAY has one per direction
    // ("LOOKING_AWAY:Down", …); all of them report flag type LOOKING_AWAY.
    const makeCondition = (type) => {
      const r = RULES[type];
      return {
        window: createConfirmWindow({ size: r.window[0], need: r.window[1] }),
        tracker: createEpisodeTracker({ type, openAfterMs: r.openAfterMs, closeAfterMs: r.closeAfterMs, merge: MERGE[type] }),
      };
    };
    const conditions = {};
    for (const type of Object.keys(RULES)) {
      if (type === 'LOOKING_AWAY') for (const d of GAZE_DIRECTIONS) conditions[`${type}:${d}`] = makeCondition(type);
      else conditions[type] = makeCondition(type);
    }
    let stallOpen = null; // { episodeId, type, startedAt, details }

    const feed = (key, raw, now, details) => {
      const c = conditions[key];
      const confirmed = c.window.push(raw);
      const { started, ended } = c.tracker.update(confirmed, now, details);
      emit('end', ended);
      emit('start', started);
    };

    const sample = async () => {
      const video = videoRef.current;
      if (!models || !video || !cameraLive(video)) return false;
      const now = Date.now();

      const faceTs = Math.max(performance.now(), lastFaceTs + 1);
      lastFaceTs = faceTs;
      const result = models.face.detectForVideo(video, faceTs);
      const faces = result?.faceLandmarks || [];
      drawFaceMesh(canvasRef?.current, video, faces);

      // Objects + people, on their own cadence.
      if (models.objects && now - lastObjectScan >= objectInterval) {
        lastObjectScan = now;
        const t0 = performance.now();
        const objTs = Math.max(t0, lastObjectTs + 1);
        lastObjectTs = objTs;
        const { objects, people } = objectFindings(fromMediaPipeDetections(models.objects.detectForVideo(video, objTs)));
        const took = performance.now() - t0;
        objectInterval = Math.min(OBJECT_MAX_INTERVAL_MS, Math.max(OBJECT_MIN_INTERVAL_MS, took * 4));
        lastPeople = people;
        feed('SUSPICIOUS_OBJECT_DETECTED', objects.length > 0, now, { objects, detected_at: new Date(now).toISOString() });
      }

      const c = faceConditions(faces, lastPeople, {
        blendshapes: faces.length === 1 ? result?.faceBlendshapes?.[0]?.categories : null,
        baseline: baseline.get(),
        lids,
        now,
      });
      baseline.update(c.measure, c.gaze);
      feed('NO_FACE_DETECTED', c.noFace, now, { face_count: c.faceCount });
      feed('MULTIPLE_FACES_DETECTED', c.multipleFaces, now, {
        face_count: c.faceCount,
        people_count: lastPeople,
        source: c.faceCount >= 2 ? 'faces' : 'people',
      });
      // The flag shows where the student looked: details come from the latest
      // sample that was really away that way (the confirm window can open an
      // episode on a sample that wasn't), and the merge keeps the furthest one.
      const away = new Set(c.gaze.directions);
      if (away.size) {
        const details = {
          source: c.gaze.source,
          h: c.gaze.h,
          v: c.gaze.v,
          yaw: c.pose?.yaw,
          pitch: c.pose?.pitch,
          eye_x: round3(c.measure?.eyeX),
          eye_y: round3(c.measure?.eyeY),
          blink: c.measure?.blink ?? null,
          baseline_ready: baseline.isReady(),
        };
        for (const d of away) lastAway[d] = { direction: d, ...details };
      }
      for (const d of GAZE_DIRECTIONS) feed(`LOOKING_AWAY:${d}`, away.has(d), now, lastAway[d] || { direction: d });
      return true;
    };

    const tick = async () => {
      if (disposed) return;
      try {
        if (await sample()) lastSampleAt = Date.now();
      } catch (err) {
        console.warn('[Proctoring] detection sample failed:', err);
      }
      // setTimeout (not requestAnimationFrame) keeps running in a hidden tab;
      // the browser slows it to ~1/s there, which is still enough.
      if (!disposed) timer = setTimeout(tick, FACE_INTERVAL_MS);
    };

    // A stall runs from the last good sample to the next one.
    const endStall = (endedAt) => {
      if (!stallOpen) return;
      emit('end', { ...stallOpen, endedAt, durationMs: Math.max(0, endedAt - stallOpen.startedAt) });
      stallOpen = null;
    };
    const checkStall = () => {
      if (disposed) return;
      const now = Date.now();
      if (now - lastSampleAt <= STALL_AFTER_MS) {
        endStall(lastSampleAt);
        return;
      }
      if (stallOpen) return;
      const video = videoRef.current;
      const reason = !models ? 'models_not_loaded' : !video ? 'no_video' : !cameraLive(video) ? 'camera_off' : 'not_sampling';
      stallOpen = { episodeId: newEpisodeId(), type: 'DETECTION_STALLED', startedAt: lastSampleAt, details: { reason } };
      emit('start', stallOpen);
    };

    loadModels()
      .then((m) => {
        if (disposed) {
          m.face?.close?.();
          m.objects?.close?.();
          return;
        }
        models = m;
        lastSampleAt = Date.now();
        tick();
      })
      .catch((err) => console.error('[Proctoring] could not load webcam models:', err));
    watchdog = setInterval(checkStall, WATCHDOG_MS);

    return () => {
      disposed = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      const now = Date.now();
      for (const { tracker } of Object.values(conditions)) emit('end', tracker.flush(now));
      endStall(now);
      try {
        models?.face?.close?.();
        models?.objects?.close?.();
      } catch {
        /* already closed */
      }
    };
  }, [enabled, videoRef, canvasRef]);
}
