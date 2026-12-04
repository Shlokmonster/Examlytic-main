import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_KEYS,
  automationSignals,
  browserInfo,
  createDevtoolsWatch,
  evaluateChecks,
  foreignNode,
  resolveDeviceChecks,
  secondMonitor,
  virtualDevices,
  vmSignal,
  wholeScreenShared,
} from '../src/services/proctoring/checks.js';

const UA = {
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
};

describe('exam policy', () => {
  it('fills defaults and ignores unknown values', () => {
    assert.deepEqual(resolveDeviceChecks(null), {
      browser: 'flag', second_monitor: 'block', share_surface: 'block', virtual_camera: 'block', automation: 'flag', virtual_machine: 'flag',
    });
    const p = resolveDeviceChecks({ device_checks: { browser: 'block', second_monitor: 'flag', automation: 'nonsense' } });
    assert.deepEqual([p.browser, p.second_monitor, p.automation], ['block', 'flag', 'flag']);
  });

  it('evaluate: failed checks follow the policy, unknown (null) passes', () => {
    const r = evaluateChecks(
      {
        browser: { ok: false, detail: { name: 'Firefox' } },
        second_monitor: { ok: false },
        virtual_camera: { ok: null },
        automation: { ok: true },
      },
      resolveDeviceChecks(null),
    );
    assert.deepEqual(r.blocking, ['second_monitor']);
    assert.deepEqual(r.flagged, ['browser']);
    assert.equal(r.checks.virtual_camera.status, 'pass');
    assert.equal(r.checks.share_surface.status, 'pass'); // not checked yet
    assert.deepEqual(Object.keys(r.checks), CHECK_KEYS);
  });
});

describe('browser', () => {
  it('desktop Chrome / Edge pass; Firefox, Safari and phones do not', () => {
    assert.deepEqual(browserInfo(UA.chromeMac), { name: 'Chrome', mobile: false, ok: true });
    assert.equal(browserInfo(UA.edgeWin).name, 'Edge');
    assert.equal(browserInfo(UA.edgeWin).ok, true);
    assert.equal(browserInfo(UA.firefox).ok, false);
    assert.equal(browserInfo(UA.safari).name, 'Safari');
    assert.equal(browserInfo(UA.safari).ok, false);
    assert.equal(browserInfo(UA.androidChrome).ok, false);
    assert.equal(browserInfo(UA.chromeMac, { mobile: true }).ok, false);
  });
});

describe('virtual devices', () => {
  it('finds virtual cameras and audio, ignores real ones and speakers', () => {
    const found = virtualDevices([
      { kind: 'videoinput', label: 'FaceTime HD Camera' },
      { kind: 'videoinput', label: 'OBS Virtual Camera' },
      { kind: 'audioinput', label: 'BlackHole 2ch (Virtual)' },
      { kind: 'audioinput', label: 'MacBook Pro Microphone' },
      { kind: 'audiooutput', label: 'VB-Cable' },
      { kind: 'videoinput', label: 'ManyCam Virtual Webcam' },
    ]);
    assert.deepEqual(found.map((d) => d.label), ['OBS Virtual Camera', 'BlackHole 2ch (Virtual)', 'ManyCam Virtual Webcam']);
    assert.deepEqual(virtualDevices([{ kind: 'videoinput', label: '' }]), []); // no permission yet = no names
  });
});

describe('automation and virtual machines', () => {
  it('automation: webdriver flag, chromedriver keys, Playwright/Puppeteer globals, headless', () => {
    assert.deepEqual(automationSignals({ webdriver: false, userAgent: UA.chromeMac }, { foo: 1 }), []);
    assert.deepEqual(automationSignals({ webdriver: true }, {}), ['navigator.webdriver']);
    assert.deepEqual(automationSignals({}, { cdc_adoQpoasnfa76pfcZLmcfl_Array: [] }), ['chromedriver']);
    assert.deepEqual(automationSignals({}, { __playwright: {} }), ['__playwright']);
    assert.deepEqual(automationSignals({ userAgent: UA.headless }, {}), ['headless']);
  });

  it('virtual machine: software / virtual GPUs only', () => {
    assert.equal(vmSignal('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'), 'SwiftShader');
    assert.equal(vmSignal('VMware SVGA 3D'), 'VMware');
    assert.equal(vmSignal('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'), null);
    assert.equal(vmSignal('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'), null);
    assert.equal(vmSignal(''), null);
  });
});

describe('screens and screen share', () => {
  it('second monitor from screen.isExtended; unknown when the browser has no such field', () => {
    assert.equal(secondMonitor({ isExtended: true }), true);
    assert.equal(secondMonitor({ isExtended: false }), false);
    assert.equal(secondMonitor({}), null);
  });

  it('whole screen = displaySurface monitor; window / tab are not', () => {
    assert.equal(wholeScreenShared({ displaySurface: 'monitor' }), true);
    assert.equal(wholeScreenShared({ displaySurface: 'window' }), false);
    assert.equal(wholeScreenShared({ displaySurface: 'browser' }), false);
    assert.equal(wholeScreenShared({}), null);
  });
});

describe('devtools watch', () => {
  const win = (o = {}) => ({ outerWidth: 1440, innerWidth: 1440, outerHeight: 900, innerHeight: 820, devicePixelRatio: 2, ...o });
  it('opens when the page shrinks inside the window, relative to the start', () => {
    const w = createDevtoolsWatch({ threshold: 160 });
    assert.equal(w.update(win()).open, false); // toolbar height is part of the start gap
    assert.equal(w.update(win({ innerWidth: 1000 })).open, true); // docked right
    assert.equal(w.update(win({ innerHeight: 500 })).open, true); // docked bottom
    assert.equal(w.update(win()).open, false);
  });
  it('a zoom change (devicePixelRatio) re-measures instead of flagging', () => {
    const w = createDevtoolsWatch();
    w.update(win());
    assert.equal(w.update(win({ innerWidth: 1152, devicePixelRatio: 2.5 })).open, false);
  });
});

describe('extension watcher', () => {
  const el = (tag, o = {}) => ({ nodeType: 1, tagName: tag.toUpperCase(), id: '', className: '', ...o });
  const root = { contains: (n) => n.inRoot === true };
  it('flags extension elements and injected frames outside the app', () => {
    assert.deepEqual(foreignNode(el('grammarly-desktop-integration'), root), { tag: 'grammarly-desktop-integration', id: '', class: '' });
    assert.ok(foreignNode(el('div', { id: 'monica-content-root' }), root));
    assert.ok(foreignNode(el('iframe'), root));
  });
  it('ignores the app, plain elements, toasts and text nodes', () => {
    assert.equal(foreignNode(el('iframe', { inRoot: true }), root), null);
    assert.equal(foreignNode(el('div'), root), null);
    assert.equal(foreignNode(el('div', { className: 'Toastify__toast-container' }), root), null);
    assert.equal(foreignNode({ nodeType: 3 }, root), null);
  });
});
