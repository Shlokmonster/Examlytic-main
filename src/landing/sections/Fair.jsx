import { useInView, useReducedMotion } from '../motion';
import './Fair.css';

/**
 * "Fair to students": one student's exam as a single timeline (no cards).
 * The line draws itself on scroll, a marker travels along it and each moment
 * lights up as it's reached; the offline stretch turns into a dashed segment.
 * Every claim is real: system check (Diagnostics), server-side timer and
 * auto-saved answers (examService), resume after disconnect, flags reviewed by a human.
 */
const MOMENTS = [
  { time: '09:58', title: 'System check', text: 'Camera, mic, screen and browser are checked before the clock starts.' },
  { time: '10:00', title: 'Exam starts', text: 'The timer runs on our server, the same for every student.' },
  { time: '10:21', title: 'Wi-Fi drops', text: 'Her answers were saved as she went. Nothing is lost.', tone: 'warning' },
  { time: '10:23', title: 'Back in', text: 'She rejoins with the same code and continues the same attempt.' },
  { time: '10:34', title: 'Looked away twice', text: 'Flagged for review. Her score isn’t touched.', tone: 'warning' },
  { time: '11:00', title: 'Submitted & reviewed', text: 'Graded on the server. A teacher looks at the flags and marks them clean.', tone: 'done' },
];
const RUN_S = 3.6; // time for the line to draw end to end

export default function Fair() {
  const reduced = useReducedMotion();
  const [ref, seen] = useInView({ threshold: 0.35, once: true });
  const shown = seen || reduced;

  return (
    <section id="fairness" className="lp-fair" aria-labelledby="lp-fair-title">
      <div className="lp-container">
        <header className="lp-fair__head">
          <p className="lp-eyebrow">Fair to students</p>
          <h2 id="lp-fair-title" className="lp-section-title">
            Strict on cheating. <em>Fair to every student.</em>
          </h2>
          <p className="lp-section-lead">Proctoring shouldn’t punish a bad Wi-Fi day. Here is one student’s exam, start to finish.</p>
        </header>

        <div className="lp-fair__who">
          <span className="lp-fair__avatar" aria-hidden="true">IP</span>
          <span>
            <strong>Isha Patel</strong> · Physics test series, Week 6
          </span>
        </div>

        <div ref={ref} className={`lp-journey ${shown ? 'is-in' : ''}`} style={{ '--run': `${RUN_S}s` }}>
          {/* The line, its progress, the offline stretch and the travelling marker */}
          <div className="lp-journey__line" aria-hidden="true">
            <span className="lp-journey__progress" />
            <span className="lp-journey__offline">
              <span className="lp-journey__offline-label">2 min offline</span>
            </span>
            <span className="lp-journey__rail">
              <span className="lp-journey__marker" />
            </span>
          </div>

          <ol className="lp-journey__list">
            {MOMENTS.map((m, i) => (
              <li
                key={m.title}
                className={`lp-moment ${m.tone ? `is-${m.tone}` : ''}`}
                style={{ '--at': `${(i / (MOMENTS.length - 1)) * RUN_S}s` }}
              >
                <time className="lp-moment__time">{m.time}</time>
                <span className="lp-moment__dot" aria-hidden="true" />
                <span className="lp-moment__body">
                  <strong className="lp-moment__title">{m.title}</strong>
                  <span className="lp-moment__text">{m.text}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>

        <blockquote className="lp-fair__quote">
          Flags start a conversation. <span>They never decide a result on their own.</span>
        </blockquote>
      </div>
    </section>
  );
}
