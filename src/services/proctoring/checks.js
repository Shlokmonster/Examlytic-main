/**
 * Device / environment checks before and during an exam (build plan Phase 4).
 * Pure and unit-tested (tests/proctoring-checks.test.js): every function takes
 * plain values (user agent, device list, screen object, …) so it runs in Node.
 *
 * Each exam chooses per check (Exam Builder → Device checks, stored in the
 * ---CONFIG--- payload as `device_checks`, see src/utils/examConfig.js):
 *   'block' - the student can't start / the questions are hidden until fixed
 *   'flag'  - allowed, but logged for the reviewer
 *
 * A web page can only see what the browser shows it. These checks catch the
 * common set-ups; a determined student with their own tools is caught by the
 * desktop app (plan Phase 8), not here.
 */

export const DEVICE_CHECKS = {
  browser: {
    label: 'Desktop Chrome or Edge',
    description: 'Other browsers and phones miss the lock and screen checks.',
    default: 'flag',
    event: 'UNSUPPORTED_BROWSER',
    fix: 'Open the exam in Google Chrome or Microsoft Edge on a computer.',
  },
  second_monitor: {
    label: 'Only one screen',
    description: 'A second monitor connected to the computer.',
    default: 'block',
    event: 'SECOND_MONITOR',
    fix: 'Disconnect the second monitor (or turn off extended display), then click Check again.',
  },
  share_surface: {
    label: 'Whole screen shared',
    description: 'Sharing one window or tab hides everything else on the screen.',
    default: 'block',
    event: 'SCREEN_SHARE_NOT_FULL',
    fix: 'Share again and choose "Entire screen", not a window or a tab.',
  },
  virtual_camera: {
    label: 'Real camera and microphone',
    description: 'Virtual cameras / audio (OBS, ManyCam, VB-Cable, …) can show a fake video.',
    default: 'block',
    event: 'VIRTUAL_DEVICE',
    fix: 'Quit virtual camera / audio apps (OBS, ManyCam, …) and use your real camera and microphone.',
  },
  automation: {
    label: 'No automation tools',
    description: 'The browser is being driven by a script (Selenium, Puppeteer, Playwright).',
    default: 'flag',
    event: 'AUTOMATION_DETECTED',
    fix: 'Close automation tools and open the exam in a normal browser window.',
  },
  virtual_machine: {
    label: 'Not a virtual machine',
    description: 'The exam runs inside a virtual machine or remote desktop.',
    default: 'flag',
    event: 'VIRTUAL_MACHINE',
    fix: 'Take the exam on your own computer, not in a virtual machine or remote desktop.',
  },
};

export const CHECK_KEYS = Object.keys(DEVICE_CHECKS);
export const CHECK_MODES = ['block', 'flag'];

/** Exam config `device_checks` -> a full { key: 'block' | 'flag' } policy (defaults filled in). */
export function resolveDeviceChecks(config) {
  const raw = config?.device_checks && typeof config.device_checks === 'object' ? config.device_checks : {};
  const out = {};
  for (const key of CHECK_KEYS) out[key] = CHECK_MODES.includes(raw[key]) ? raw[key] : DEVICE_CHECKS[key].default;
  return out;
}

/* ---------------------------------------------------------------- browser */

/**
 * Which browser this is, from the user agent (+ Client Hints when present).
 * ok = desktop Chrome or Edge (Chromium), where fullscreen keyboard lock,
 * screen.isExtended and displaySurface all work.
 */
export function browserInfo(ua = '', uaData = null) {
  const s = String(ua);
  const mobile = Boolean(uaData?.mobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(s);
  let name = 'Unknown';
  if (/Firefox\//.test(s)) name = 'Firefox';
  else if (/Edg\//.test(s)) name = 'Edge';
  else if (/OPR\/|Opera/.test(s)) name = 'Opera';
  else if (/SamsungBrowser/.test(s)) name = 'Samsung Internet';
  else if (/Chrome\//.test(s)) name = 'Chrome';
  else if (/Safari\//.test(s)) name = 'Safari';
  const ok = !mobile && (name === 'Chrome' || name === 'Edge');
  return { name, mobile, ok };
}

/* ---------------------------------------------------------- virtual devices */

// Camera / microphone names of common virtual devices. Phone-as-webcam apps
// (DroidCam, Iriun, EpocCam, Camo) are listed too: they can feed any video.
const VIRTUAL_DEVICE_RE =
  /\b(OBS|ManyCam|Snap Camera|XSplit|CamTwist|mmhmm|SplitCam|e2eSoft|VCam|Virtual|NVIDIA Broadcast|Camo|DroidCam|Iriun|EpocCam|iVCam|YouCam|ChromaCam|Logi Capture|Streamlabs|Loopback|BlackHole|Soundflower|VB-?Audio|VB-?Cable|Voicemeeter|CABLE (Input|Output)|Krisp)\b/i;

/** enumerateDevices() output -> the virtual cameras / microphones found. */
export function virtualDevices(devices = []) {
  const out = [];
  for (const d of devices || []) {
    if (d?.kind !== 'videoinput' && d?.kind !== 'audioinput') continue;
    const m = VIRTUAL_DEVICE_RE.exec(String(d.label || ''));
    if (m) out.push({ kind: d.kind, label: String(d.label).slice(0, 120), match: m[0] });
  }
  return out;
}

/* -------------------------------------------------------------- automation */

/**
 * Signs that the browser is driven by an automation tool.
 * `nav` / `win` are navigator / window (or test doubles).
 */
export function automationSignals(nav = {}, win = {}) {
  const found = [];
  if (nav?.webdriver === true) found.push('navigator.webdriver');
  const keys = win ? Object.keys(win) : [];
  if (keys.some((k) => /^cdc_|^\$cdc_|^\$wdc_/.test(k))) found.push('chromedriver');
  for (const k of ['__playwright', '__pwInitScripts', '__puppeteer_evaluation_script__', 'callPhantom', '_phantom', '__nightmare', 'domAutomation', 'domAutomationController', '_selenium', '__webdriver_evaluate', '__selenium_unwrapped']) {
    if (win && k in win) found.push(k);
  }
  if (/HeadlessChrome/.test(String(nav?.userAgent || ''))) found.push('headless');
  return [...new Set(found)];
}

/* ---------------------------------------------------------- virtual machine */

// WebGL renderer strings of software / virtual GPUs.
const VM_RENDERER_RE =
  /(SwiftShader|llvmpipe|softpipe|VMware|VirtualBox|Parallels|Microsoft Basic Render|QEMU|virgl|Red Hat|Hyper-V|Apple Paravirtual|Citrix|Mesa OffScreen)/i;

/** WebGL renderer string -> the virtual GPU name it matches, or null. */
export function vmSignal(renderer = '') {
  const m = VM_RENDERER_RE.exec(String(renderer || ''));
  return m ? m[0] : null;
}

/** The unmasked WebGL renderer of this browser ('' when unavailable). Browser only. */
export function webglRenderer() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(r || '');
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------ screens/share */

/** true = a second monitor, false = one screen, null = the browser can't tell. */
export function secondMonitor(scr) {
  return typeof scr?.isExtended === 'boolean' ? scr.isExtended : null;
}

/**
 * Screen-share track settings -> true (whole screen), false (a window or a
 * tab), null (the browser doesn't report it).
 */
export function wholeScreenShared(settings) {
  const s = settings?.displaySurface;
  if (!s) return null;
  return s === 'monitor';
}

/* ---------------------------------------------------------------- evaluate */

/**
 * Turn raw results into what to do.
 * results: { key: { ok: true | false | null, detail } }  (null = unknown -> passes)
 * policy:  resolveDeviceChecks(config)
 * -> { checks: { key: { status: 'pass' | 'flag' | 'block', detail } }, blocking: [keys], flagged: [keys] }
 */
export function evaluateChecks(results = {}, policy = resolveDeviceChecks(null)) {
  const checks = {};
  const blocking = [];
  const flagged = [];
  for (const key of CHECK_KEYS) {
    const r = results[key];
    if (!r || r.ok !== false) {
      checks[key] = { status: 'pass', detail: r?.detail ?? null };
      continue;
    }
    const status = policy[key] === 'block' ? 'block' : 'flag';
    checks[key] = { status, detail: r.detail ?? null };
    (status === 'block' ? blocking : flagged).push(key);
  }
  return { checks, blocking, flagged };
}

/**
 * Everything that can be checked without a screen share, in the browser.
 * (The share surface is checked when the share starts.)
 */
export async function runEnvironmentChecks() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const browser = browserInfo(nav.userAgent, nav.userAgentData);
  let devices = [];
  try {
    devices = (await nav.mediaDevices?.enumerateDevices?.()) || [];
  } catch {
    devices = [];
  }
  const virtual = virtualDevices(devices);
  const automation = automationSignals(nav, typeof window !== 'undefined' ? window : {});
  const renderer = webglRenderer();
  const vm = vmSignal(renderer);
  const extended = secondMonitor(typeof screen !== 'undefined' ? screen : null);
  return {
    browser: { ok: browser.ok, detail: { name: browser.name, mobile: browser.mobile } },
    second_monitor: { ok: extended === null ? null : !extended, detail: { is_extended: extended } },
    virtual_camera: { ok: virtual.length === 0, detail: virtual.length ? { devices: virtual } : null },
    automation: { ok: automation.length === 0, detail: automation.length ? { signals: automation } : null },
    virtual_machine: { ok: !vm, detail: vm ? { renderer: renderer.slice(0, 160), match: vm } : null },
  };
}

/* ---------------------------------------------------------------- devtools */

/**
 * DevTools docked inside the window shrinks the page but not the window.
 * The gap is compared with the one measured at the start (zoom, toolbars and
 * side panels are already in it), and the start value is re-measured whenever
 * the zoom level changes. Undocked DevTools can't be seen this way.
 * -> { open, gap: { w, h } }
 */
export function createDevtoolsWatch({ threshold = 160 } = {}) {
  let base = null; // { w, h, dpr }
  return {
    update({ outerWidth, innerWidth, outerHeight, innerHeight, devicePixelRatio = 1 }) {
      const w = Math.max(0, outerWidth - innerWidth);
      const h = Math.max(0, outerHeight - innerHeight);
      if (!base || base.dpr !== devicePixelRatio) base = { w, h, dpr: devicePixelRatio };
      const open = w - base.w > threshold || h - base.h > threshold;
      return { open, gap: { w: w - base.w, h: h - base.h } };
    },
    reset() {
      base = null;
    },
  };
}

/* --------------------------------------------------------------- extensions */

/**
 * A node added to the page -> a short description if it looks like it came
 * from a browser extension or a page translator (not from the exam app),
 * else null. `appRoot` is the React root element (nodes inside it are ours).
 */
export function foreignNode(node, appRoot = null) {
  if (!node || node.nodeType !== 1) return null;
  if (appRoot && (appRoot === node || appRoot.contains?.(node))) return null;
  const tag = String(node.tagName || '').toLowerCase();
  const id = String(node.id || '');
  const cls = typeof node.className === 'string' ? node.className : '';
  // Our own portals / libraries outside the root.
  if (/^(react-|livekit|Toastify)/i.test(id) || /Toastify|v2-|livekit/i.test(cls)) return null;
  const custom = tag.includes('-');
  const looksExt = /grammarly|extension|chrome-extension|moz-extension|translate|goog-te|copilot|monica|merlin|sider|maxai|chatgpt|gemini|claude|perplexity/i.test(
    `${tag} ${id} ${cls}`,
  );
  const injected = ['iframe', 'script', 'style', 'link'].includes(tag);
  if (!custom && !looksExt && !injected) return null;
  return { tag, id: id.slice(0, 60), class: cls.slice(0, 80) };
}

/** <html> attributes that page translators / extensions set. */
export function pageMarks(htmlEl) {
  const out = [];
  if (!htmlEl) return out;
  const cls = String(htmlEl.className || '');
  if (/translated-(ltr|rtl)/.test(cls)) out.push('page_translated');
  for (const a of htmlEl.getAttributeNames?.() || []) {
    if (/^data-(gr-|grammarly|lt-installed|new-gr|extension|darkreader)/i.test(a)) out.push(a);
  }
  return out;
}
