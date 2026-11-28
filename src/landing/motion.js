/**
 * Small motion helpers for the landing page's live demos.
 * Rules: demos only run while on screen and the tab is visible, and never for
 * prefers-reduced-motion users (they get a representative still frame).
 */
import { useEffect, useRef, useState } from 'react';

export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return undefined;
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** [ref, inView]. `once` keeps it true after the first time it is seen. */
export function useInView({ threshold = 0.2, once = false } = {}) {
  const ref = useRef(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !('IntersectionObserver' in window)) {
      setInView(true);
      return undefined;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) io.disconnect();
        } else if (!once) {
          setInView(false);
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold, once]);
  return [ref, inView];
}

/** A tick counter that advances every `ms` while `active` and the tab is visible. */
export function useTicker(ms, active) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    let id = null;
    const start = () => {
      if (id === null) id = setInterval(() => setTick((t) => t + 1), ms);
    };
    const stop = () => {
      clearInterval(id);
      id = null;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ms, active]);
  return tick;
}

/** Counts from `from` to `to` once `start` is true (ease-out). Jumps straight to `to` when `instant`. */
export function useCountUp(to, { start = true, from = 0, duration = 1400, instant = false } = {}) {
  const [value, setValue] = useState(instant ? to : from);
  useEffect(() => {
    if (instant) {
      setValue(to);
      return undefined;
    }
    if (!start) return undefined;
    let raf;
    const t0 = performance.now();
    const fromValue = from;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - (1 - p) ** 3;
      setValue(Math.round(fromValue + (to - fromValue) * eased));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, start, from, duration, instant]);
  return value;
}
