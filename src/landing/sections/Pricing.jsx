import { LuArrowRight, LuCheck } from 'react-icons/lu';
import { demoHref } from '../config';
import { scrollToSection } from '../nav';
import './Pricing.css';

/**
 * Pricing as ONE comparison table (no cards). No prices are invented: the owner
 * hasn't chosen the model yet, so the paid plan says "per student, quote after a demo".
 * Edit PLANS once pricing is decided.
 */
const PLANS = [
  { key: 'pilot', name: 'Free pilot', price: '₹0', note: 'Your first exam, set up with us', cta: 'Start a free pilot' },
  { key: 'institute', name: 'Institute', price: 'Per student', note: 'Billed yearly · quote after a demo', cta: 'Book a demo', featured: true },
];

const ROWS = [
  { label: 'Exams', values: ['1 exam', 'Unlimited'] },
  { label: 'AI webcam proctoring', values: [true, true] },
  { label: 'Browser lock and tab tracking', values: [true, true] },
  { label: 'Live Monitor', values: [true, true] },
  { label: 'Review Queue with recordings', values: [true, true] },
  { label: 'Results, analytics and PDF / CSV reports', values: [true, true] },
  { label: 'AI question generator and Question Bank', values: [true, true] },
  { label: 'Help setting up your first exam', values: [true, true] },
];

const Cell = ({ v }) =>
  v === true ? (
    <span className="lp-price__yes">
      <LuCheck aria-hidden="true" />
      <span className="lp-sr">Included</span>
    </span>
  ) : (
    <span className="lp-price__val">{v}</span>
  );

export default function Pricing() {
  const href = demoHref();
  const onCta = (e) => {
    if (href.startsWith('#')) {
      e.preventDefault();
      scrollToSection(href.slice(1));
    }
  };

  return (
    <section id="pricing" data-lp-section className="lp-pricing" aria-labelledby="lp-pricing-title">
      <div className="lp-container">
        <header className="lp-pricing__head">
          <p className="lp-eyebrow">Pricing</p>
          <h2 id="lp-pricing-title" className="lp-section-title">
            Try it on a real exam. <em>Free.</em>
          </h2>
          <p className="lp-section-lead">Run your first exam with everything switched on. If it works for you, move to simple per-student pricing.</p>
        </header>

        <div className="lp-price" role="table" aria-label="Plans compared">
          <div className="lp-price__row lp-price__row--head" role="row">
            <span role="columnheader" className="lp-price__label" />
            {PLANS.map((p) => (
              <div key={p.key} role="columnheader" className={`lp-price__plan ${p.featured ? 'is-featured' : ''}`}>
                <span className="lp-price__name">{p.name}</span>
                <span className="lp-price__amount">{p.price}</span>
                <span className="lp-price__note">{p.note}</span>
                <a href={href} onClick={onCta} className={`lp-btn ${p.featured ? 'lp-btn--primary' : 'lp-btn--outline'} lp-price__cta`}>
                  {p.cta} {p.featured && <LuArrowRight aria-hidden="true" />}
                </a>
              </div>
            ))}
          </div>

          {ROWS.map((r) => (
            <div key={r.label} className="lp-price__row" role="row">
              <span role="rowheader" className="lp-price__label">
                {r.label}
              </span>
              {r.values.map((v, i) => (
                <span key={PLANS[i].key} role="cell" className={`lp-price__cell ${PLANS[i].featured ? 'is-featured' : ''}`}>
                  <Cell v={v} />
                </span>
              ))}
            </div>
          ))}
        </div>

        <p className="lp-pricing__foot">
          A university, exam board or large coaching network? We’ll set up a custom plan.{' '}
          <a href={href} onClick={onCta}>
            Talk to us
          </a>
        </p>
      </div>
    </section>
  );
}
