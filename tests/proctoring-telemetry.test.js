import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTypingTracker, getDeviceId, hashText, tamperSignals, workerMismatch } from '../src/services/proctoring/telemetry.js';

// Type `text` into a question, one char every `gapMs` (with optional jitter).
function type(t, questionId, chars, start, gapMs, jitter = () => 0) {
  let at = start;
  for (let i = 0; i < chars; i++) {
    t.input({ questionId, inputType: 'insertText', length: 1, at });
    at += gapMs + jitter(i);
  }
  return at;
}
const human = (i) => [90, -60, 140, -30, 220, -80, 10, 300][i % 8];
const quick = (i) => [10, -10, 20, -15, 5, -5, 15, -20][i % 8]; // fast but still uneven

describe('typing tracker', () => {
  it('normal typing: counts, no bursts, not robotic', () => {
    const t = createTypingTracker();
    t.question('w1', 0);
    const end = type(t, 'w1', 60, 1000, 250, human);
    t.input({ questionId: 'w1', inputType: 'deleteContentBackward', length: 1, at: end });
    const s = t.summary(end + 1000).w1;
    assert.deepEqual([s.keys, s.inserted, s.deleted, s.bursts, s.robotic], [61, 60, 1, 0, false]);
    assert.equal(s.time_ms, end + 1000);
  });

  it('a fast burst (copying from somewhere) is counted once per burst', () => {
    const t = createTypingTracker();
    let at = type(t, 'w1', 60, 0, 80, quick); // ~12 chars/s
    at = type(t, 'w1', 10, at + 20000, 400, human); // slow again
    type(t, 'w1', 60, at + 20000, 70, quick); // another burst
    assert.equal(t.summary(0).w1.bursts, 2);
  });

  it('machine-like even typing is flagged robotic; uneven human typing is not', () => {
    const bot = createTypingTracker();
    type(bot, 'w1', 40, 0, 120, (i) => (i % 2 ? 3 : -3));
    assert.equal(bot.summary(0).w1.robotic, true);
    const person = createTypingTracker();
    type(person, 'w1', 40, 0, 200, human);
    assert.equal(person.summary(0).w1.robotic, false);
  });

  it('a lot of text right after a long pause is a "dump after pause"', () => {
    const t = createTypingTracker();
    const at = type(t, 'w1', 5, 0, 300, human);
    type(t, 'w1', 160, at + 90000, 120, quick); // 90 s pause, then 160 chars in ~19 s
    const s = t.summary(0).w1;
    assert.equal(s.dumps_after_pause, 1);
    assert.ok(s.longest_pause_ms >= 90000);
  });

  it('paste attempts are counted, not as typed text; time per question adds up', () => {
    const t = createTypingTracker();
    t.question('q1', 0);
    t.question('q2', 5000);
    t.input({ questionId: 'q2', inputType: 'insertFromPaste', length: 300, at: 6000 });
    t.question('q1', 9000);
    const s = t.summary(10000);
    assert.equal(s.q2.pasted_blocked, 1);
    assert.equal(s.q2.inserted, 0);
    assert.deepEqual([s.q1.time_ms, s.q2.time_ms], [6000, 4000]);
  });
});

describe('tamper signals', () => {
  // A fake window whose functions "look native" unless replaced.
  function fakeWin(overrides = {}) {
    const native = () => {};
    const nativeToString = function toString() {
      return this.__fake ? 'function () { return 1 }' : 'function x() { [native code] }';
    };
    const fn = () => native;
    const mk = (extra = {}) => ({ prototype: { ...extra } });
    const win = {
      Function: { prototype: { toString: nativeToString } },
      Date: { now: fn() },
      setTimeout: fn(),
      setInterval: fn(),
      fetch: fn(),
      XMLHttpRequest: mk({ send: fn() }),
      EventTarget: mk({ addEventListener: fn() }),
      Document: mk({ hasFocus: fn() }),
      MediaDevices: mk({ getUserMedia: fn() }),
      Navigator: mk(),
      document: {},
      ...overrides,
    };
    return win;
  }
  const patchedFn = Object.assign(() => 1, { __fake: true });

  it('nothing replaced -> nothing reported', () => {
    const r = tamperSignals(fakeWin());
    assert.deepEqual(r.patched, []);
    assert.ok(r.checked > 5);
  });

  it('a replaced function or an own "hidden" on document is reported', () => {
    const r = tamperSignals(fakeWin({ fetch: patchedFn, document: { hidden: false } }));
    assert.deepEqual(r.patched, ['fetch', 'document.hidden (own)']);
  });

  it('a faked Function.prototype.toString is reported first', () => {
    const fake = Object.assign(function toString() { return 'function x() { [native code] }'; }, { __fake: true });
    const win = fakeWin();
    win.Function.prototype.toString = fake;
    // the fake answers "native" for itself via call(); our check uses call on the fake too,
    // so make the fake fail its own check like a real JS function would
    fake.call = () => 'function toString() { return "native" }';
    assert.equal(tamperSignals(win).patched[0], 'Function.prototype.toString');
  });
});

describe('small helpers', () => {
  it('hashText is stable and short', () => {
    assert.equal(hashText('abc'), hashText('abc'));
    assert.notEqual(hashText('abc'), hashText('abd'));
    assert.match(hashText('x'), /^[0-9a-f]{8}$/);
  });

  it('worker vs page: differences are listed', () => {
    assert.deepEqual(workerMismatch({ ua: 'A', tz: 'Asia/Kolkata', cores: 8 }, { ua: 'B', tz: 'Asia/Kolkata', cores: 8 }), ['ua']);
    assert.deepEqual(workerMismatch({ ua: 'A' }, null), []);
  });

  it('device id is created once and then reused', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const a = getDeviceId(storage);
    assert.ok(a);
    assert.equal(getDeviceId(storage), a);
  });
});
