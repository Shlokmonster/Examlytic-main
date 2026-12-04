/**
 * Lockdown checks while the exam is running (build plan Phase 4):
 *   - device checks (src/services/proctoring/checks.js) re-run every 15 s and
 *     whenever the screens or the media devices change
 *   - DevTools / a browser side panel opened inside the window
 *   - extension / translator content injected into the page
 *   - keyboard lock while in fullscreen (Chrome / Edge), so Esc must be held
 *     and system shortcuts like Alt+Tab, Ctrl+W, Ctrl+T reach the page instead
 *
 * Logging (through `log(eventType, details)`, i.e. logExamEvent):
 *   - ENVIRONMENT_CHECKED once at the start with every result
 *   - <check event> (SECOND_MONITOR, VIRTUAL_DEVICE, …) when a check starts failing,
 *     DEVTOOLS_OPEN, EXTENSION_ACTIVITY
 *   - ENVIRONMENT_RESOLVED { check, event, duration_ms } when it is fixed
 *
 * Returns { blockers, recheck }: blockers are the failing checks whose exam
 * setting is "Block" (DevTools counts as one when `strict`). The page hides
 * the questions while there are any.
 *
 * The share surface is checked by the page itself when the share starts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEVICE_CHECKS, createDevtoolsWatch, evaluateChecks, foreignNode, pageMarks, runEnvironmentChecks } from './checks.js';

const RECHECK_MS = 15000;
const DEVTOOLS_POLL_MS = 1000;
const MAX_EXTENSION_LOGS = 20;

export function useExamLockdown({ enabled, policy, strict, log }) {
  const [blocking, setBlocking] = useState([]); // device check keys failing with "Block"
  const [devtoolsOpen, setDevtoolsOpen] = useState(false);
  const logRef = useRef(log);
  const policyRef = useRef(policy);
  useEffect(() => {
    logRef.current = log;
    policyRef.current = policy;
  });
  const failingSince = useRef({}); // key -> ms
  const firstRun = useRef(true);
  const runRef = useRef(null);

  const emit = useCallback((type, details) => {
    try {
      Promise.resolve(logRef.current?.(type, details)).catch(() => {});
    } catch {
      /* logging must never break the exam */
    }
  }, []);

  /* ---------------- device checks ---------------- */
  useEffect(() => {
    if (!enabled) return undefined;
    let disposed = false;
    let running = false;

    const run = async (reason) => {
      if (running) return;
      running = true;
      try {
        const results = await runEnvironmentChecks();
        if (disposed) return;
        const { checks, blocking: blockKeys } = evaluateChecks(results, policyRef.current);
        const now = Date.now();
        if (firstRun.current) {
          firstRun.current = false;
          emit('ENVIRONMENT_CHECKED', { reason, policy: policyRef.current, checks });
        }
        for (const [key, c] of Object.entries(checks)) {
          if (key === 'share_surface') continue; // checked by the page
          const def = DEVICE_CHECKS[key];
          const failing = c.status !== 'pass';
          const since = failingSince.current[key];
          if (failing && since === undefined) {
            failingSince.current[key] = now;
            emit(def.event, { check: key, mode: c.status, enforced: c.status === 'block', detail: c.detail, reason });
          } else if (!failing && since !== undefined) {
            delete failingSince.current[key];
            emit('ENVIRONMENT_RESOLVED', { check: key, event: def.event, duration_ms: now - since });
          }
        }
        setBlocking(blockKeys.filter((k) => k !== 'share_surface'));
      } catch (err) {
        console.warn('[Lockdown] environment check failed:', err);
      } finally {
        running = false;
      }
    };
    runRef.current = run;

    run('start');
    const timer = setInterval(() => run('interval'), RECHECK_MS);
    const onScreen = () => run('screen_change');
    const onDevices = () => run('device_change');
    const scr = typeof screen !== 'undefined' ? screen : null;
    scr?.addEventListener?.('change', onScreen);
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevices);
    return () => {
      disposed = true;
      clearInterval(timer);
      scr?.removeEventListener?.('change', onScreen);
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDevices);
      runRef.current = null;
    };
  }, [enabled, emit]);

  /* ---------------- DevTools / side panel ---------------- */
  useEffect(() => {
    if (!enabled) return undefined;
    const watch = createDevtoolsWatch();
    let openSince = null;
    let streak = 0;
    const tick = () => {
      const { open, gap } = watch.update(window);
      streak = open ? streak + 1 : 0;
      const now = Date.now();
      // Two readings in a row, so a resize mid-animation doesn't count.
      if (streak >= 2 && openSince === null) {
        openSince = now;
        setDevtoolsOpen(true);
        emit('DEVTOOLS_OPEN', { message: 'DevTools or a browser side panel opened', gap });
      } else if (!open && openSince !== null) {
        emit('ENVIRONMENT_RESOLVED', { check: 'devtools', event: 'DEVTOOLS_OPEN', duration_ms: now - openSince });
        openSince = null;
        setDevtoolsOpen(false);
      }
    };
    const timer = setInterval(tick, DEVTOOLS_POLL_MS);
    // Fullscreen changes the window chrome: measure the start gap again.
    const onFs = () => watch.reset();
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      clearInterval(timer);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, [enabled, emit]);

  /* ---------------- extensions / translators ---------------- */
  useEffect(() => {
    if (!enabled || typeof MutationObserver === 'undefined') return undefined;
    const appRoot = document.getElementById('root');
    const seen = new Set();
    let count = 0;
    const report = (kind, info) => {
      const key = `${kind}:${info.tag || info.mark}:${info.id || ''}`;
      if (seen.has(key) || count >= MAX_EXTENSION_LOGS) return;
      seen.add(key);
      count += 1;
      emit('EXTENSION_ACTIVITY', { kind, ...info });
    };
    for (const mark of pageMarks(document.documentElement)) report('page_mark', { mark });

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes') {
          for (const mark of pageMarks(document.documentElement)) report('page_mark', { mark });
          continue;
        }
        for (const node of m.addedNodes) {
          const info = foreignNode(node, appRoot);
          if (info) report('injected_element', info);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    observer.observe(document.documentElement, { attributes: true });
    return () => observer.disconnect();
  }, [enabled, emit]);

  /* ---------------- keyboard lock in fullscreen ---------------- */
  useEffect(() => {
    if (!enabled || !strict || !navigator.keyboard?.lock) return undefined;
    const apply = () => {
      if (document.fullscreenElement) navigator.keyboard.lock().catch(() => {});
      else navigator.keyboard.unlock?.();
    };
    apply();
    document.addEventListener('fullscreenchange', apply);
    return () => {
      document.removeEventListener('fullscreenchange', apply);
      navigator.keyboard.unlock?.();
    };
  }, [enabled, strict]);

  const recheck = useCallback(() => runRef.current?.('recheck'), []);

  const blockers = [
    ...blocking.map((key) => ({ key, ...DEVICE_CHECKS[key] })),
    ...(strict && devtoolsOpen
      ? [{ key: 'devtools', label: 'DevTools or a side panel is open', fix: 'Close DevTools and any browser side panel (AI assistant, reading list, …).' }]
      : []),
  ];
  return { blockers, recheck };
}
