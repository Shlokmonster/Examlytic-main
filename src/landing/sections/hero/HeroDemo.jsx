import { LuArrowRight, LuShieldCheck, LuTriangleAlert } from 'react-icons/lu';
import MacTitlebar from '../../MacTitlebar';
import { useElementWidth } from '../../../admin-v2/components/useElementWidth';
import { useCountUp, useInView, useReducedMotion, useTicker } from '../../motion';

/**
 * The hero's "live product" visual: layered windows built from our real UI
 * ideas (Live Monitor wall, alerts feed, integrity card). It's HTML, not video:
 * a ticker drives a scripted loop while the demo is on screen.
 */

const ARTBOARD = { w: 1152, h: 600 };
const COMPACT = { w: 800, h: 600 }; // phones: only the monitor window
const TICK_MS = 2800;
const FEED_ROWS = 5;
const ROW_H = 52;

const STUDENTS = [
  { name: 'Aarav Sharma', tint: 'mint' },
  { name: 'Priya Nair', tint: 'sand' },
  { name: 'Rohan Mehta', tint: 'gray' },
  { name: 'Ananya Iyer', tint: 'teal' },
  { name: 'Kabir Singh', tint: 'sand' },
  { name: 'Isha Patel', tint: 'gray' },
  { name: 'Arjun Reddy', tint: 'mint' },
  { name: 'Meera Joshi', tint: 'teal' },
];

// The loop: one proctoring event every tick (labels match the app's alert types).
const SCRIPT = [
  { s: 2, label: 'Phone detected', sev: 'danger' },
  { s: 5, label: 'Switched tab', sev: 'warning' },
  { s: 0, label: 'Looking away', sev: 'warning' },
  { s: 6, label: 'Multiple faces', sev: 'danger' },
  { s: 3, label: 'Exited fullscreen', sev: 'warning' },
  { s: 7, label: 'No face detected', sev: 'danger' },
];

const at = (i) => SCRIPT[((i % SCRIPT.length) + SCRIPT.length) % SCRIPT.length];
const firstName = (n) => n.split(' ')[0];

function Tile({ student, flag, eventKey }) {
  return (
    <div className={`lp-tile lp-tile--${student.tint} ${flag ? `is-flagged is-${flag.sev}` : ''}`}>
      <div className="lp-tile__feed">
        <span className="lp-tile__person" aria-hidden="true">
          <span className="lp-tile__head" />
          <span className="lp-tile__body" />
        </span>
        <span className="lp-tile__rec" aria-hidden="true" />
        {flag && (
          <span key={eventKey} className={`lp-tile__chip lp-tile__chip--${flag.sev}`}>
            <LuTriangleAlert aria-hidden="true" /> {flag.label}
          </span>
        )}
      </div>
      <div className="lp-tile__meta">
        <span className="lp-tile__name">{student.name}</span>
        <span className={`lp-tile__dot ${flag ? 'is-alert' : ''}`} />
      </div>
    </div>
  );
}

export default function HeroDemo() {
  const reduced = useReducedMotion();
  const [viewRef, inView] = useInView({ threshold: 0.15 });
  const [sizeRef, width] = useElementWidth();
  const tick = useTicker(TICK_MS, inView && !reduced);

  // Start a few events in so the feed is full on first paint.
  const t = tick + 3;
  const current = at(t - 1);
  const feed = Array.from({ length: FEED_ROWS }, (_, i) => ({ id: t - 1 - i, ...at(t - 1 - i), age: i }));

  const integrity = useCountUp(94, { start: inView, from: 61, duration: 1600, instant: reduced });
  const flagsToday = 9 + t;

  const compact = width > 0 && width < 700;
  const board = compact ? COMPACT : ARTBOARD;
  const scale = width ? width / board.w : 1;

  return (
    <div
      ref={(el) => {
        viewRef.current = el;
        sizeRef.current = el;
      }}
      className={`lp-demo ${compact ? 'is-compact' : ''}`}
      style={{ height: width ? board.h * scale : undefined }}
      role="img"
      aria-label="Examlytic Live Monitor: students' cameras in a grid, with proctoring alerts such as 'Phone detected' appearing as they happen."
    >
      <div className="lp-demo__board" style={{ width: board.w, height: board.h, transform: `scale(${scale})` }} aria-hidden="true">
        {/* ---- Main window: Live Monitor (macOS window chrome) ---- */}
        <div className="lp-win lp-win--monitor">
          <MacTitlebar title="Live Monitor" />
          <div className="lp-monitor__head">
            <div>
              <strong className="lp-monitor__exam">Physics Mid-term</strong>
              <span className="lp-monitor__sub">B.Sc. Year 2 · 10:00 – 11:30 am</span>
            </div>
            <div className="lp-monitor__right">
              <span className="lp-live">
                <span className="lp-live__dot" /> LIVE
              </span>
              <span className="lp-monitor__count">128 students</span>
            </div>
          </div>
          <div className="lp-monitor__grid">
            {STUDENTS.map((s, i) => (
              <Tile key={s.name} student={s} flag={current.s === i ? current : null} eventKey={t} />
            ))}
          </div>
        </div>

        {/* ---- Alerts feed ---- */}
        <div className="lp-win lp-win--alerts">
          <div className="lp-card-head">
            <strong>Live alerts</strong>
            <span className="lp-card-head__live">
              <span className="lp-live__dot" /> realtime
            </span>
          </div>
          <ol className="lp-feed" style={{ height: FEED_ROWS * ROW_H }}>
            {feed.map((e) => (
              <li key={e.id} className={`lp-feed__row lp-feed__row--age${e.age}`} style={{ transform: `translateY(${e.age * ROW_H}px)` }}>
                <span className={`lp-feed__dot lp-feed__dot--${e.sev}`} />
                <span className="lp-feed__text">
                  <strong>{e.label}</strong>
                  <span>{firstName(STUDENTS[e.s].name)} · Physics Mid-term</span>
                </span>
                <span className="lp-feed__time">{e.age === 0 ? 'now' : `${e.age * 3}s`}</span>
              </li>
            ))}
          </ol>
          <div className="lp-card-foot">
            Flagged attempts go to the Review Queue <LuArrowRight />
          </div>
        </div>

        {/* ---- Integrity card ---- */}
        <div className="lp-win lp-win--score">
          <div className="lp-card-head">
            <strong>Class integrity</strong>
            <LuShieldCheck className="lp-card-head__icon" />
          </div>
          <div className="lp-score">
            <svg className="lp-score__ring" viewBox="0 0 64 64">
              <circle cx="32" cy="32" r="27" className="lp-score__track" />
              <circle cx="32" cy="32" r="27" className="lp-score__value" style={{ strokeDashoffset: 169.6 * (1 - integrity / 100) }} />
            </svg>
            <span className="lp-score__num">{integrity}</span>
            <div className="lp-score__stats">
              <span>
                <b>128</b> live now
              </span>
              <span>
                <b key={flagsToday} className="lp-bump">
                  {flagsToday}
                </b>{' '}
                flags today
              </span>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
