import { Link } from 'react-router-dom';
import { LuArrowRight, LuKeyRound } from 'react-icons/lu';
import Logo from '../../admin-v2/components/Logo';
import { demoHref } from '../config';
import { NAV_LINKS, scrollToSection } from '../nav';
import './FinalCta.css';

/**
 * Closing band + footer. The background is a quiet echo of the hero's Live Monitor:
 * a dotted grid of "seats" with a few that softly flash red/yellow (CSS only).
 */
// [column %, row %, severity, delay s]
const PINGS = [
  [8, 22, 'danger', 0], [19, 70, 'warning', 1.6], [31, 30, 'warning', 3.1], [24, 88, 'danger', 2.2],
  [74, 10, 'warning', 0.8], [68, 64, 'danger', 3.8], [79, 26, 'warning', 2.7], [91, 74, 'danger', 1.1],
  [13, 48, 'warning', 4.4], [86, 46, 'warning', 0.3],
];

export default function FinalCta() {
  const href = demoHref();
  const onAnchor = (e, id) => {
    e.preventDefault();
    scrollToSection(id);
  };
  const onCta = (e) => {
    if (href.startsWith('#')) onAnchor(e, href.slice(1));
  };

  return (
    <>
      <section id="book-demo" data-lp-section className="lp-final" aria-labelledby="lp-final-title">
        <div className="lp-final__bg" aria-hidden="true">
          {PINGS.map(([x, y, sev, d]) => (
            <span key={`${x}-${y}`} className={`lp-final__ping is-${sev}`} style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${d}s` }} />
          ))}
        </div>

        <div className="lp-container lp-final__inner">
          <h2 id="lp-final-title" className="lp-final__title">
            Run your next exam
            <br />
            on <em>Examlytic.</em>
          </h2>
          <p className="lp-final__lead">Book a 30-minute demo and we’ll set up your first exam with you, free.</p>
          <div className="lp-final__ctas">
            <a href={href} onClick={onCta} className="lp-btn lp-btn--primary lp-btn--lg">
              Book a demo <LuArrowRight aria-hidden="true" />
            </a>
            <a href={href} onClick={onCta} className="lp-btn lp-btn--outline lp-btn--lg">
              Start a free pilot
            </a>
          </div>
          <Link to="/examcode" className="lp-final__student">
            <LuKeyRound aria-hidden="true" /> Taking an exam? Enter your exam code
          </Link>
        </div>
      </section>

      <footer className="lp-footer">
        <div className="lp-container lp-footer__top">
          <div className="lp-footer__brand">
            <Logo size={28} />
            <p>Online exams you can trust. AI proctoring, live monitoring and results for colleges, coaching institutes and schools.</p>
          </div>
          <nav className="lp-footer__col" aria-label="Product">
            <span>Product</span>
            {NAV_LINKS.map((l) => (
              <a key={l.id} href={`#${l.id}`} onClick={(e) => onAnchor(e, l.id)}>
                {l.label}
              </a>
            ))}
          </nav>
          <nav className="lp-footer__col" aria-label="Get started">
            <span>Get started</span>
            <a href={href} onClick={onCta}>
              Book a demo
            </a>
            <a href={href} onClick={onCta}>
              Free pilot
            </a>
            <Link to="/login">Sign in</Link>
          </nav>
          <nav className="lp-footer__col" aria-label="Students">
            <span>Students</span>
            <Link to="/examcode">Enter exam code</Link>
          </nav>
        </div>
        <div className="lp-container lp-footer__bottom">
          <span>© {new Date().getFullYear()} Examlytic</span>
          <a href="#top" onClick={(e) => onAnchor(e, 'top')}>
            Back to top ↑
          </a>
        </div>
      </footer>
    </>
  );
}
