import { LuArrowRight, LuCheck } from 'react-icons/lu';
import { scrollToSection } from '../nav';
import HeroDemo from './hero/HeroDemo';
import './Hero.css';

const POINTS = ['No software to install', 'Works in Chrome, Edge, Firefox & Safari', 'Free pilot for your first exam'];

export default function Hero() {
  const go = (e, id) => {
    e.preventDefault();
    scrollToSection(id);
  };

  return (
    <section id="top" data-lp-section className="lp-hero">
      <div className="lp-hero__glow" aria-hidden="true">
        <span className="lp-hero__blob lp-hero__blob--a" />
        <span className="lp-hero__blob lp-hero__blob--b" />
      </div>

      <div className="lp-container lp-hero__inner">
        <p className="lp-hero__eyebrow lp-rise" style={{ '--d': '0ms' }}>
          <span className="lp-hero__eyebrow-dot" aria-hidden="true" />
          AI proctoring for colleges, coaching institutes &amp; schools
        </p>

        <h1 className="lp-hero__title">
          <span className="lp-rise" style={{ '--d': '80ms' }}>
            Online exams
          </span>
          <span className="lp-rise" style={{ '--d': '180ms' }}>
            you can <em>trust.</em>
          </span>
        </h1>

        <p className="lp-hero__lead lp-rise" style={{ '--d': '280ms' }}>
          AI proctoring, a locked-down browser and live monitoring, so every result holds up.
        </p>

        <div className="lp-hero__ctas lp-rise" style={{ '--d': '360ms' }}>
          <a href="#book-demo" className="lp-btn lp-btn--primary lp-btn--lg" onClick={(e) => go(e, 'book-demo')}>
            Book a demo <LuArrowRight aria-hidden="true" />
          </a>
          <a href="#pricing" className="lp-btn lp-btn--outline lp-btn--lg" onClick={(e) => go(e, 'pricing')}>
            Start a free pilot
          </a>
        </div>

        <ul className="lp-hero__points lp-rise" style={{ '--d': '440ms' }}>
          {POINTS.map((p) => (
            <li key={p}>
              <LuCheck aria-hidden="true" /> {p}
            </li>
          ))}
        </ul>

        <div className="lp-hero__stage lp-rise lp-rise--slow" style={{ '--d': '520ms' }}>
          <HeroDemo />
        </div>
      </div>
    </section>
  );
}
