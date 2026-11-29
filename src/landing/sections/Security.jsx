import { LuArrowRight } from 'react-icons/lu';
import { useInView, useReducedMotion } from '../motion';
import { scrollToSection } from '../nav';
import './Security.css';

/**
 * Security & privacy as a spec sheet (no cards): grouped hairline rows with
 * small technical tags. ONLY claims the code guarantees today:
 *  - supabase/migrations/20261123000100_exam_security_reliability_hardening.sql
 *    (server grading + deadline + no double submit, stripped answer keys,
 *     locked attempt fields, role protection, immutable logs/flags)
 *  - Google OAuth only (Login.jsx), AI checks in the browser (TF.js), browser permissions.
 * Not claimed on purpose: RLS policies (not in the repo), private recordings,
 * compliance certifications. Add them only once they're real.
 */
const GROUPS = [
  {
    title: 'Exam integrity',
    rows: [
      { name: 'Server-side timer', text: 'Time is counted from the server’s start time. Changing the device clock does nothing.', tag: 'Server' },
      { name: 'Server-side grading', text: 'Answers are marked on the server after submission, with the deadline enforced and no double submits.', tag: 'Server' },
      { name: 'Hidden answer keys', text: 'Students receive the questions without the correct answers.', tag: 'Stripped' },
      { name: 'Locked results', text: 'Score, status and start or submit times can’t be changed from the browser. The database rejects it.', tag: 'Locked' },
    ],
  },
  {
    title: 'Data & access',
    rows: [
      { name: 'No self-promotion', text: 'Nobody can raise their own account to admin. The database blocks it.', tag: 'Enforced' },
      { name: 'Tamper-proof audit trail', text: 'Proctoring events and flags can’t be edited or deleted once they’re written.', tag: 'Read-only' },
      { name: 'Google sign-in', text: 'Staff and students sign in with Google. No Examlytic passwords to leak.', tag: 'OAuth' },
    ],
  },
  {
    title: 'Student privacy',
    rows: [
      { name: 'AI runs on the device', text: 'Webcam checks run inside the student’s browser, not on a remote AI server.', tag: 'On device' },
      { name: 'Clear permission', text: 'Camera, mic and screen sharing start only after the student allows them in the system check.', tag: 'Opt-in' },
      { name: 'A human decides', text: 'A flag never changes a score on its own. Your team reviews the evidence.', tag: 'Reviewed' },
    ],
  },
];

export default function Security() {
  const reduced = useReducedMotion();
  const [ref, seen] = useInView({ threshold: 0.15, once: true });
  const shown = seen || reduced;
  let n = 0; // running row index for the stagger

  return (
    <section id="security" data-lp-section className="lp-sec" aria-labelledby="lp-sec-title">
      <div className="lp-container lp-sec__grid">
        <div className="lp-sec__intro">
          <p className="lp-eyebrow">Security &amp; privacy</p>
          <h2 id="lp-sec-title" className="lp-section-title">
            Results that can’t be <em>quietly changed.</em>
          </h2>
          <p className="lp-section-lead">
            The rules that matter are enforced by the server and the database, not just the screen. Here is exactly what that covers.
          </p>
          <a
            href="#book-demo"
            className="lp-sec__link"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('book-demo');
            }}
          >
            Walk your IT team through it in a demo <LuArrowRight aria-hidden="true" />
          </a>
        </div>

        <div ref={ref} className={`lp-spec ${shown ? 'is-in' : ''}`}>
          {GROUPS.map((g) => (
            <div key={g.title} className="lp-spec__group">
              <h3 className="lp-spec__group-title">
                {g.title}
                <span>{String(g.rows.length).padStart(2, '0')}</span>
              </h3>
              <dl className="lp-spec__rows">
                {g.rows.map((r) => {
                  n += 1;
                  return (
                    <div key={r.name} className="lp-spec__row" style={{ '--d': `${n * 60}ms` }}>
                      <dt className="lp-spec__name">{r.name}</dt>
                      <dd className="lp-spec__text">{r.text}</dd>
                      <dd className="lp-spec__tag">{r.tag}</dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
