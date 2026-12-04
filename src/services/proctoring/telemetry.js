/**
 * Exam telemetry (build plan Phase 6): what is collected for the reviewer,
 * besides the camera and the browser events.
 *
 *   - deviceSnapshot()      once at the start: browser, screens, GPU, CPU /
 *                           memory hints, timezone, languages, media devices,
 *                           permissions, a persistent device id
 *   - createTypingTracker() per question: keys, inserted / deleted chars, time
 *                           on the question, fast bursts, machine-like typing
 *   - tamperSignals()       browser functions the exam relies on that were
 *                           replaced (an extension or a console script turning
 *                           the checks off)
 *
 * Sent with every heartbeat tick (record_attempt_telemetry_v1, migration
 * 20261208000100). If the ticks stop while the page still sends other events,
 * the reviewer sees a "checks blocked" gap.
 *
 * The pure parts take plain values so tests/proctoring-telemetry.test.js runs
 * them in Node. Nothing here may throw into the exam page.
 */

/** Shown on the intro page; saved with the consent. Bump when the list changes. */
export const CONSENT_VERSION = '2026-12-04';
export const CONSENT_ITEMS = [
  'Your camera, microphone and screen are watched and recorded during the exam.',
  'Your device is checked: browser, screens, camera and microphone names, and your IP address.',
  'How you answer is recorded: typing speed and pauses, text you try to paste, and time per question.',
  'Leaving the exam (other tabs, apps, DevTools) and attempts to switch these checks off are recorded.',
  'A proctor reviews this information; nothing is decided automatically.',
];

const DEVICE_ID_KEY = 'examlytic.deviceId.v1';

/** A random id kept in this browser, so the same device is recognised across accounts. */
export function getDeviceId(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const existing = storage?.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const id =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    storage?.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return null;
  }
}

/** Short stable hash (FNV-1a, hex). */
export function hashText(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/* ---------------------------------------------------------------- typing */

const BURST_WINDOW_MS = 5000;
const BURST_CHARS = 40; // > 8 characters a second for 5 s: faster than composing
const ROBOTIC_MIN_INTERVALS = 30;
const ROBOTIC_MAX_CV = 0.15; // people type unevenly (CV ~0.5+); auto-typers don't
const PAUSE_MS = 60000;
const DUMP_AFTER_PAUSE_CHARS = 150; // a long pause, then a lot of text at once

/**
 * Per-question typing statistics.
 *   question(id, now)   the student moved to a question (time on question)
 *   input({ questionId, inputType, length, at })   one InputEvent
 *   summary(now)  -> { [questionId]: { keys, inserted, deleted, pasted_blocked,
 *                     time_ms, longest_pause_ms, bursts, dumps_after_pause,
 *                     robotic } }
 */
export function createTypingTracker() {
  const qs = new Map();
  let current = null; // { id, since }

  const get = (id) => {
    if (!qs.has(id)) {
      qs.set(id, {
        keys: 0,
        inserted: 0,
        deleted: 0,
        pasted_blocked: 0,
        time_ms: 0,
        longest_pause_ms: 0,
        bursts: 0,
        dumps_after_pause: 0,
        robotic: false,
        // internal
        lastAt: null,
        recent: [], // [at, chars] inside BURST_WINDOW_MS
        inBurst: false,
        intervals: [],
        pauseEndedAt: null,
        sincePause: 0,
        dumpCounted: false,
      });
    }
    return qs.get(id);
  };

  return {
    question(id, now) {
      if (current && current.id !== id) get(current.id).time_ms += Math.max(0, now - current.since);
      if (!current || current.id !== id) current = { id, since: now };
    },

    input({ questionId, inputType = 'insertText', length = 0, at }) {
      if (!questionId) return;
      const q = get(questionId);
      q.keys += 1;
      if (/^delete/.test(inputType)) {
        q.deleted += Math.max(1, length);
      } else if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop') {
        q.pasted_blocked += 1;
        return;
      } else {
        q.inserted += length;
      }

      if (q.lastAt !== null) {
        const gap = at - q.lastAt;
        if (gap > q.longest_pause_ms) q.longest_pause_ms = gap;
        if (gap >= PAUSE_MS) {
          q.pauseEndedAt = at;
          q.sincePause = 0;
          q.dumpCounted = false;
        }
        if (gap > 0 && gap < 2000 && !/^delete/.test(inputType)) {
          q.intervals.push(gap);
          if (q.intervals.length > 200) q.intervals.shift();
        }
      }
      q.lastAt = at;

      if (!/^delete/.test(inputType)) {
        // Fast bursts: chars in the last 5 s.
        q.recent.push([at, length]);
        while (q.recent.length && at - q.recent[0][0] > BURST_WINDOW_MS) q.recent.shift();
        const inWindow = q.recent.reduce((n, [, c]) => n + c, 0);
        if (inWindow >= BURST_CHARS && !q.inBurst) {
          q.inBurst = true;
          q.bursts += 1;
        } else if (inWindow < BURST_CHARS / 2) {
          q.inBurst = false;
        }
        // A lot of text in the 30 s after a long pause.
        if (q.pauseEndedAt !== null && at - q.pauseEndedAt <= 30000) {
          q.sincePause += length;
          if (q.sincePause >= DUMP_AFTER_PAUSE_CHARS && !q.dumpCounted) {
            q.dumps_after_pause += 1;
            q.dumpCounted = true;
          }
        }
      }

      // Machine-like: very even gaps between keys.
      if (q.intervals.length >= ROBOTIC_MIN_INTERVALS) {
        const xs = q.intervals.slice(-ROBOTIC_MIN_INTERVALS);
        const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
        const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
        if (mean > 0 && sd / mean < ROBOTIC_MAX_CV) q.robotic = true;
      }
    },

    summary(now) {
      const out = {};
      for (const [id, q] of qs) {
        out[id] = {
          keys: q.keys,
          inserted: q.inserted,
          deleted: q.deleted,
          pasted_blocked: q.pasted_blocked,
          time_ms: q.time_ms + (current?.id === id ? Math.max(0, now - current.since) : 0),
          longest_pause_ms: q.longest_pause_ms,
          bursts: q.bursts,
          dumps_after_pause: q.dumps_after_pause,
          robotic: q.robotic,
        };
      }
      if (current && !out[current.id]) {
        out[current.id] = {
          keys: 0, inserted: 0, deleted: 0, pasted_blocked: 0, time_ms: Math.max(0, now - current.since),
          longest_pause_ms: 0, bursts: 0, dumps_after_pause: 0, robotic: false,
        };
      }
      return out;
    },
  };
}

/* ---------------------------------------------------------------- tamper */

const isNative = (fn, toString) => {
  try {
    return typeof fn === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(toString.call(fn));
  } catch {
    return false;
  }
};

/**
 * Browser functions the exam's checks rely on that are no longer the
 * browser's own (replaced by an extension or a console script).
 * `win` is window (or a test double). -> { patched: [names], checked: n }
 */
export function tamperSignals(win) {
  const patched = [];
  if (!win) return { patched, checked: 0 };
  const fnToString = win.Function?.prototype?.toString;
  if (!fnToString) return { patched: ['Function.prototype.toString'], checked: 1 };
  // toString itself must be native, or every other answer can be faked.
  if (!isNative(fnToString, fnToString)) patched.push('Function.prototype.toString');

  const proto = (ctor) => win[ctor]?.prototype;
  const getter = (obj, prop) => {
    try {
      return Object.getOwnPropertyDescriptor(obj, prop)?.get;
    } catch {
      return undefined;
    }
  };
  const checks = [
    ['Date.now', win.Date?.now],
    ['performance.now', win.performance && Object.getPrototypeOf(win.performance)?.now],
    ['setTimeout', win.setTimeout],
    ['setInterval', win.setInterval],
    ['requestAnimationFrame', win.requestAnimationFrame],
    ['fetch', win.fetch],
    ['XMLHttpRequest.send', proto('XMLHttpRequest')?.send],
    ['EventTarget.addEventListener', proto('EventTarget')?.addEventListener],
    ['Document.hasFocus', proto('Document')?.hasFocus],
    ['Document.hidden', getter(proto('Document'), 'hidden')],
    ['Document.visibilityState', getter(proto('Document'), 'visibilityState')],
    ['Document.fullscreenElement', getter(proto('Document'), 'fullscreenElement')],
    ['MediaDevices.getUserMedia', proto('MediaDevices')?.getUserMedia],
    ['MediaDevices.getDisplayMedia', proto('MediaDevices')?.getDisplayMedia],
    ['MediaDevices.enumerateDevices', proto('MediaDevices')?.enumerateDevices],
    ['Navigator.webdriver', getter(proto('Navigator'), 'webdriver')],
  ];
  let checked = 1;
  for (const [name, fn] of checks) {
    if (fn === undefined) continue; // not in this browser
    checked += 1;
    if (!isNative(fn, fnToString)) patched.push(name);
  }
  // Values set directly on the object hide the real getters.
  const doc = win.document;
  if (doc) {
    for (const prop of ['hidden', 'visibilityState', 'hasFocus']) {
      checked += 1;
      if (Object.prototype.hasOwnProperty.call(doc, prop)) patched.push(`document.${prop} (own)`);
    }
  }
  return { patched, checked };
}

/* -------------------------------------------------------------- snapshot */

async function safe(fn, fallback = null) {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

/** The same values read inside a Web Worker: spoofing extensions usually patch only the page. */
function workerValues(timeoutMs = 1500) {
  return new Promise((resolve) => {
    let worker = null;
    let url = null;
    const done = (v) => {
      try {
        worker?.terminate();
        if (url) URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
      resolve(v);
    };
    try {
      const src = `postMessage({ua: navigator.userAgent, cores: navigator.hardwareConcurrency, lang: navigator.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, platform: navigator.platform})`;
      url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = (e) => done(e.data);
      worker.onerror = () => done(null);
      setTimeout(() => done(null), timeoutMs);
    } catch {
      done(null);
    }
  });
}

/** Page vs worker values -> the names that differ. */
export function workerMismatch(page, worker) {
  if (!page || !worker) return [];
  return ['ua', 'cores', 'lang', 'tz', 'platform'].filter((k) => worker[k] !== undefined && page[k] !== worker[k]);
}

/** Everything about the device, once at the start. Browser only; never throws. */
export async function deviceSnapshot({ webglRenderer } = {}) {
  const nav = navigator;
  const scr = window.screen || {};
  const tz = safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const hints = await safe(
    () => nav.userAgentData?.getHighEntropyValues?.(['platform', 'platformVersion', 'architecture', 'model', 'fullVersionList', 'bitness']),
  );
  const devices = await safe(async () =>
    ((await nav.mediaDevices?.enumerateDevices?.()) || []).map((d) => ({
      kind: d.kind,
      label: String(d.label || '').slice(0, 120),
      id: d.deviceId ? hashText(d.deviceId) : null,
    })),
  [],
  );
  const permission = async (name) => safe(async () => (await nav.permissions.query({ name })).state);
  const page = {
    ua: nav.userAgent,
    cores: nav.hardwareConcurrency,
    lang: nav.language,
    tz: await tz,
    platform: nav.platform,
  };
  const worker = await workerValues();

  return {
    device_id: getDeviceId(),
    user_agent: nav.userAgent,
    client_hints: hints,
    platform: nav.platform,
    languages: nav.languages ? [...nav.languages] : [nav.language],
    timezone: page.tz,
    tz_offset_min: new Date().getTimezoneOffset(),
    cpu_cores: nav.hardwareConcurrency ?? null,
    memory_gb: nav.deviceMemory ?? null,
    touch_points: nav.maxTouchPoints ?? 0,
    screen: {
      width: scr.width, height: scr.height, avail_width: scr.availWidth, avail_height: scr.availHeight,
      color_depth: scr.colorDepth, pixel_ratio: window.devicePixelRatio, is_extended: typeof scr.isExtended === 'boolean' ? scr.isExtended : null,
    },
    window: { inner: [window.innerWidth, window.innerHeight], outer: [window.outerWidth, window.outerHeight] },
    gpu: webglRenderer ? String(webglRenderer()).slice(0, 200) : null,
    connection: nav.connection ? { type: nav.connection.effectiveType, downlink: nav.connection.downlink, rtt: nav.connection.rtt } : null,
    media_devices: devices,
    permissions: {
      camera: await permission('camera'),
      microphone: await permission('microphone'),
      notifications: await permission('notifications'),
    },
    cookies: nav.cookieEnabled,
    do_not_track: nav.doNotTrack ?? null,
    worker_mismatch: workerMismatch(page, worker),
    collector: hashText(tamperSignals.toString() + createTypingTracker.toString()),
  };
}
