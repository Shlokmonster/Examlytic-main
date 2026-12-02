import { LuArrowRight } from 'react-icons/lu';
import { demoHref } from '../config';
import { scrollToSection } from '../nav';
import './Founding.css';

/**
 * Founding institutes: replaces testimonials (we have none yet, and we don't fake them).
 * Pattern: a big slow marquee of words, then one short offer line. No cards.
 * The perks are offers the owner should confirm (see docs/landing/landing-plan.md).
 */
const WORDS = ['Founding institutes', 'Free pilot', 'Founding pricing', 'Shape the roadmap', 'Set up with us'];

function Strip({ hidden }) {
  return (
    <span className="lp-found__strip" aria-hidden={hidden || undefined}>
      {WORDS.map((w, i) => (
        <span key={w} className={`lp-found__word ${i % 2 ? 'is-outline' : ''}`}>
          {w}
          <span className="lp-found__star" aria-hidden="true">
            ✦
          </span>
        </span>
      ))}
    </span>
  );
}

export default function Founding() {
  const href = demoHref();
  const onCta = (e) => {
    if (href.startsWith('#')) {
      e.preventDefault();
      scrollToSection(href.slice(1));
    }
  };

  return (
    <section id="founding" className="lp-found" aria-labelledby="lp-found-title">
      <h2 id="lp-found-title" className="lp-sr">
        Become a founding institute
      </h2>
      <div className="lp-found__marquee">
        <div className="lp-found__track">
          <Strip />
          <Strip hidden />
        </div>
      </div>

      <div className="lp-container lp-found__offer">
        <p>
          We’re choosing our first institutes now. Founding institutes get a <strong>free pilot</strong>, <strong>founding pricing</strong> and a direct line to
          the people building Examlytic.
        </p>
        <a href={href} onClick={onCta} className="lp-btn lp-btn--primary lp-btn--lg">
          Become a founding institute <LuArrowRight aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
