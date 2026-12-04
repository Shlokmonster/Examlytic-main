import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createConfirmWindow, createEpisodeTracker, newEpisodeId } from '../src/services/proctoring/episodes.js';
import {
  BASELINE_LIMITS,
  DEFAULT_BASELINE,
  createGazeBaseline,
  createLidTracker,
  faceConditions,
  fromMediaPipeDetections,
  gazeScore,
  headPose,
  measureGaze,
  objectFindings,
} from '../src/services/proctoring/webcamRules.js';

// Feed a tracker a list of [timeMs, active] samples; collect what it reports.
function run(tracker, samples, details = () => ({})) {
  const started = [];
  const ended = [];
  for (const [t, active] of samples) {
    const r = tracker.update(active, t, details(t));
    if (r.started) started.push(r.started);
    if (r.ended) ended.push(r.ended);
  }
  return { started, ended };
}

describe('confirm window', () => {
  it('needs `need` of the last `size` samples; one bad frame never counts', () => {
    const w = createConfirmWindow({ size: 5, need: 3 });
    assert.deepEqual([true, false, false, true, false].map((x) => w.push(x)), [false, false, false, false, false]);
    assert.equal(w.push(true), false); // last 5: F F T F T = 2
    assert.equal(w.push(true), true); // last 5: F T F T T = 3
  });

  it('slides: old samples drop out', () => {
    const w = createConfirmWindow({ size: 3, need: 2 });
    assert.deepEqual([true, true, false, false, true, true].map((x) => w.push(x)), [false, true, true, false, false, true]);
    assert.throws(() => createConfirmWindow({ size: 2, need: 3 }));
  });
});

describe('episode tracker', () => {
  it('opens after openAfterMs with the real start time, closes after closeAfterMs with the real end', () => {
    const tr = createEpisodeTracker({ type: 'NO_FACE_DETECTED', openAfterMs: 2000, closeAfterMs: 1500 });
    const { started, ended } = run(tr, [
      [0, false],
      [1000, true],
      [2000, true],
      [3000, true], // lasted 2 s -> opens, started at 1000
      [4000, false], // clear since 4000
      [5000, false],
      [5600, false], // clear for 1.6 s -> ends at 4000
    ]);
    assert.equal(started.length, 1);
    assert.equal(started[0].startedAt, 1000);
    assert.equal(ended.length, 1);
    assert.deepEqual([ended[0].startedAt, ended[0].endedAt, ended[0].durationMs], [1000, 4000, 3000]);
    assert.equal(ended[0].episodeId, started[0].episodeId);
  });

  it('a short blip below openAfterMs is not an episode', () => {
    const tr = createEpisodeTracker({ type: 'LOOKING_AWAY', openAfterMs: 2000 });
    assert.equal(run(tr, [[0, true], [1500, true], [1800, false], [5000, false]]).started.length, 0);
  });

  it('repeats are never dropped: two separate occurrences = two episodes (the old 30 s cooldown lost the second)', () => {
    const tr = createEpisodeTracker({ type: 'SUSPICIOUS_OBJECT_DETECTED', openAfterMs: 0, closeAfterMs: 1000 });
    const { started, ended } = run(tr, [
      [0, true], [1000, true], [2000, false], [3500, false], // first, ended at 2000
      [10000, true], [11000, false], [12500, false], // second, 8 s later
    ]);
    assert.deepEqual(started.map((e) => e.startedAt), [0, 10000]);
    assert.deepEqual(ended.map((e) => e.endedAt), [2000, 11000]);
    assert.notEqual(started[0].episodeId, started[1].episodeId);
  });

  it('a gap shorter than closeAfterMs keeps the same episode', () => {
    const tr = createEpisodeTracker({ type: 'MULTIPLE_FACES_DETECTED', closeAfterMs: 2000 });
    const { started } = run(tr, [[0, true], [500, false], [1000, true], [5000, false], [7500, false]]);
    assert.equal(started.length, 1);
  });

  it('merges details (peak face count) and flush closes an open episode', () => {
    const tr = createEpisodeTracker({
      type: 'MULTIPLE_FACES_DETECTED',
      merge: (a, b) => (b.face_count > a.face_count ? b : a),
    });
    tr.update(true, 0, { face_count: 2 });
    tr.update(true, 500, { face_count: 3 });
    tr.update(true, 1000, { face_count: 2 });
    assert.equal(tr.isOpen(), true);
    const ended = tr.flush(1200);
    assert.deepEqual([ended.durationMs, ended.details.face_count], [1200, 3]);
    assert.equal(tr.isOpen(), false);
    assert.equal(tr.flush(2000), null);
  });

  it('episode ids are unique', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newEpisodeId()));
    assert.equal(ids.size, 200);
  });
});

// A face with nose / eyes / chin at given normalised points.
function face({ nose = [0.5, 0.5], left = [0.6, 0.4], right = [0.4, 0.4], chin = [0.5, 0.75] } = {}) {
  const pts = [];
  pts[4] = { x: nose[0], y: nose[1] };
  pts[263] = { x: left[0], y: left[1] };
  pts[33] = { x: right[0], y: right[1] };
  pts[152] = { x: chin[0], y: chin[1] };
  return pts;
}

describe('webcam rules', () => {
  it('head pose: straight, left, right, down', () => {
    assert.equal(headPose(face()).direction, null);
    assert.equal(headPose(face({ nose: [0.43, 0.5] })).direction, 'Left'); // far from the left eye
    assert.equal(headPose(face({ nose: [0.57, 0.5] })).direction, 'Right');
    assert.equal(headPose(face({ chin: [0.5, 0.65] })).direction, 'Down'); // short nose-chin vs eyes
    assert.equal(headPose([]), null);
  });

  it('objects: phone at 0.4+, other items at their own cut-off, people counted', () => {
    const { objects, people } = objectFindings([
      { class: 'cell phone', score: 0.42, bbox: [1.4, 2, 3, 4] },
      { class: 'book', score: 0.45 },
      { class: 'person', score: 0.9 },
      { class: 'person', score: 0.6 },
      { class: 'cup', score: 0.99 },
    ]);
    assert.deepEqual(objects.map((o) => o.class), ['cell phone']);
    assert.deepEqual(objects[0].bbox, [1, 2, 3, 4]);
    assert.equal(people, 2);
  });

  it('face conditions: none, one looking away, two faces, or two people with one face', () => {
    assert.equal(faceConditions([]).noFace, true);
    assert.equal(faceConditions([face({ nose: [0.43, 0.5] })]).lookingAway, true);
    assert.equal(faceConditions([face(), face()]).multipleFaces, true);
    assert.equal(faceConditions([face()], 2).multipleFaces, true); // second person, face not visible
    assert.equal(faceConditions([face()], 1).multipleFaces, false);
  });
});

// A face with irises: eyes at x 0.35-0.45 (right) and 0.55-0.65 (left), iris
// shift `eye` (0 = centred) in image x. Chin 0.875 = pitch 1.25 (the default).
function gazeFace({ nose = [0.5, 0.5], chin = [0.5, 0.875], eye = 0 } = {}) {
  const pts = face({ nose, chin, left: [0.65, 0.4], right: [0.35, 0.4] });
  pts[133] = { x: 0.45, y: 0.4 };
  pts[362] = { x: 0.55, y: 0.4 };
  pts[468] = { x: 0.4 + eye * 0.1, y: 0.4 };
  pts[473] = { x: 0.6 + eye * 0.1, y: 0.4 };
  return pts;
}
const bs = (o) => Object.entries(o).map(([categoryName, score]) => ({ categoryName, score }));

describe('gaze (head + eyes)', () => {
  it('measures head and iris position in the same image direction', () => {
    const m = measureGaze(gazeFace({ eye: 0.1 }), bs({ eyeLookDownLeft: 0.4, eyeLookDownRight: 0.2, eyeLookUpLeft: 0, eyeLookUpRight: 0 }));
    assert.equal(Math.round(m.headX * 1000), 0);
    assert.equal(Math.round(m.eyeX * 100), 60); // iris moved to image right
    assert.equal(Math.round(m.eyeY * 100), 30);
    assert.equal(m.eyesValid, true);
    // nose moved to image right = head turned the same way as eyes moving right
    assert.ok(measureGaze(gazeFace({ nose: [0.55, 0.5] })).headX > 0);
  });

  it('straight at the screen is not away', () => {
    const s = gazeScore(measureGaze(gazeFace(), bs({ eyeLookDownLeft: 0.1, eyeLookDownRight: 0.1 })), { ...DEFAULT_BASELINE, pitch: 1.25 });
    assert.equal(s.away, false);
  });

  it('eyes alone far to the side = away (head still), source "eyes"', () => {
    const s = gazeScore(measureGaze(gazeFace({ eye: 0.25 })));
    assert.deepEqual([s.away, s.direction, s.source], [true, 'Right', 'eyes']);
  });

  it('a small head turn + eyes the same way add up; neither alone is enough', () => {
    const headOnly = gazeScore(measureGaze(gazeFace({ nose: [0.53, 0.5] })));
    const eyesOnly = gazeScore(measureGaze(gazeFace({ eye: 0.12 })));
    const both = gazeScore(measureGaze(gazeFace({ nose: [0.53, 0.5], eye: 0.12 })));
    assert.deepEqual([headOnly.away, eyesOnly.away, both.away], [false, false, true]);
    assert.equal(both.source, 'head+eyes');
  });

  it('head turned but eyes back on the screen cancel out; a very large turn still counts', () => {
    assert.equal(gazeScore(measureGaze(gazeFace({ nose: [0.58, 0.5], eye: -0.2 }))).away, false);
    assert.equal(gazeScore(measureGaze(gazeFace({ nose: [0.62, 0.5], eye: -0.4 }))).away, true);
  });

  it('eyes rolled down (notes on the desk) with a slight head dip = Down', () => {
    const m = measureGaze(gazeFace({ chin: [0.5, 0.86] }), bs({ eyeLookDownLeft: 0.3, eyeLookDownRight: 0.3 }));
    const s = gazeScore(m);
    assert.equal(gazeScore(measureGaze(gazeFace(), bs({ eyeLookDownLeft: 0.3, eyeLookDownRight: 0.3 }))).away, false); // eyes alone: not yet
    assert.deepEqual([s.away, s.direction], [true, 'Down']);
  });

  it('a blink is not read as looking down; strongly down with low lids still is', () => {
    const blink = measureGaze(gazeFace(), bs({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9, eyeLookDownLeft: 0.3, eyeLookDownRight: 0.3 }));
    assert.equal(blink.eyesValid, false);
    const down = measureGaze(gazeFace(), bs({ eyeBlinkLeft: 0.7, eyeBlinkRight: 0.7, eyeLookDownLeft: 0.8, eyeLookDownRight: 0.8 }));
    assert.equal(down.eyesValid, true);
    assert.equal(gazeScore(down).direction, 'Down');
  });

  it('a diagonal look is away in both directions (each gets its own flag)', () => {
    const s = gazeScore(measureGaze(gazeFace({ eye: 0.2 }), bs({ eyeLookDownLeft: 0.45, eyeLookDownRight: 0.45 })));
    assert.deepEqual(s.directions.sort(), ['Down', 'Right']);
  });

  it('lids kept low past a blink = looking Down (phone in the lap), a quick blink is not', () => {
    const closed = bs({ eyeBlinkLeft: 0.8, eyeBlinkRight: 0.8, eyeLookDownLeft: 0.2, eyeLookDownRight: 0.2 });
    const lids = createLidTracker({ minMs: 800 });
    const at = (t) => faceConditions([gazeFace()], null, { blendshapes: closed, lids, now: t });
    assert.equal(at(0).lookingAway, false); // a blink
    assert.equal(at(400).lookingAway, false);
    const held = at(900);
    assert.deepEqual([held.lookingAway, held.gaze.direction, held.gaze.source], [true, 'Down', 'lids']);
    // eyes open again -> reset
    assert.equal(faceConditions([gazeFace()], null, { blendshapes: bs({ eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 }), lids, now: 1000 }).lookingAway, false);
    assert.equal(at(1100).lookingAway, false);
  });

  it('faceConditions uses the gaze score', () => {
    assert.equal(faceConditions([gazeFace({ eye: 0.25 })]).lookingAway, true);
    assert.equal(faceConditions([gazeFace()]).lookingAway, false);
  });
});

describe('gaze baseline', () => {
  const m = (o) => ({ headX: 0, pitch: 1.25, eyeX: 0.5, eyeY: 0, eyesValid: true, ...o });

  it('learns the student\'s own straight-ahead values (camera below the screen)', () => {
    const b = createGazeBaseline({ warmup: 5 });
    for (let i = 0; i < 5; i++) b.update(m({ pitch: 1.45, eyeY: 0.2 }));
    assert.equal(b.isReady(), true);
    assert.deepEqual([b.get().pitch, b.get().eyeY], [1.45, 0.2]);
    // the same pose is now "on screen"
    assert.equal(gazeScore(m({ pitch: 1.45, eyeY: 0.2 }), b.get()).away, false);
  });

  it('is clamped, skips blinks, and never learns from looking away', () => {
    const b = createGazeBaseline({ warmup: 3 });
    b.update(m({ eyesValid: false, pitch: 0.2 }));
    for (let i = 0; i < 3; i++) b.update(m({ pitch: 0.5, eyeX: 0.9 }));
    assert.deepEqual([b.get().pitch, b.get().eyeX], [BASELINE_LIMITS.pitch[0], BASELINE_LIMITS.eyeX[1]]);
    const before = b.get();
    b.update(m({ eyeX: 0.2 }), { h: -2, v: 0 });
    assert.deepEqual(b.get(), before);
    b.update(m({ eyeX: 0.58 }), { h: 0.1, v: 0 });
    assert.ok(b.get().eyeX < before.eyeX);
  });
});

describe('MediaPipe object detections', () => {
  it('maps detections to { class, score, bbox } with the best category', () => {
    const out = fromMediaPipeDetections({
      detections: [
        { categories: [{ categoryName: 'remote', score: 0.3 }, { categoryName: 'cell phone', score: 0.6 }], boundingBox: { originX: 10, originY: 20, width: 30, height: 40 } },
        { categories: [] },
      ],
    });
    assert.deepEqual(out, [{ class: 'cell phone', score: 0.6, bbox: [10, 20, 30, 40] }]);
    assert.deepEqual(fromMediaPipeDetections(null), []);
  });
});
