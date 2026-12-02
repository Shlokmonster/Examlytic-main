import { useCountUp, useInView, useReducedMotion } from '../motion';
import './Product.css';

/**
 * Product: "Every result, explained." Deliberately NOT cards: an editorial report
 * spread drawn straight on the section background, with one large annotated
 * score distribution and a row of insights split by hairlines.
 * The numbers are one sample exam (Physics Mid-term, 128 students), consistent
 * with each other and with the admin-v2 Results screens.
 */

const STUDENTS = 128;
const AVG = 72;
const BINS = 20; // 5-point buckets, 0–100

// A smooth, slightly left-skewed distribution around the average, scaled to 128 students.
const counts = (() => {
  const raw = Array.from({ length: BINS }, (_, i) => {
    const mid = i * 5 + 2.5;
    const sd = mid < AVG ? 19 : 11;
    return Math.exp(-((mid - AVG) ** 2) / (2 * sd * sd));
  });
  const sum = raw.reduce((a, b) => a + b, 0);
  const out = raw.map((v) => Math.round((v / sum) * STUDENTS));
  out[14] += STUDENTS - out.reduce((a, b) => a + b, 0); // keep the total exact
  return out;
})();
const MAX = Math.max(...counts);
const below40 = counts.slice(0, 8).reduce((a, b) => a + b, 0);
const top90 = counts.slice(18).reduce((a, b) => a + b, 0);

const tone = (i) => (i < 8 ? 'low' : i >= 18 ? 'top' : 'mid');

function Insight({ value, suffix = '', prefix = '', label, text, start, reduced, delay = 0 }) {
  const n = useCountUp(value, { start, instant: reduced, duration: 1200 + delay });
  return (
    <div className="lp-insight">
      <span className="lp-insight__num">
        {prefix}
        {n}
        {suffix}
      </span>
      <span className="lp-insight__label">{label}</span>
      <p className="lp-insight__text">{text}</p>
    </div>
  );
}

export default function Product() {
  const reduced = useReducedMotion();
  const [chartRef, seen] = useInView({ threshold: 0.35, once: true });
  const shown = seen || reduced;

  return (
    <section id="product" data-lp-section className="lp-product" aria-labelledby="lp-product-title">
      <div className="lp-container">
        <header className="lp-product__head">
          <div>
            <p className="lp-eyebrow">Product</p>
            <h2 id="lp-product-title" className="lp-section-title lp-product__title">
              Every result, <em>explained.</em>
            </h2>
          </div>
          <p className="lp-product__lead">
            The moment an exam closes, you see how the class did, which questions failed them and who needs a closer look. No spreadsheets.
          </p>
        </header>

        <figure ref={chartRef} className={`lp-dist ${shown ? 'is-in' : ''}`}>
          <figcaption className="lp-dist__caption">
            <strong>Physics Mid-term</strong> · score distribution · {STUDENTS} students
          </figcaption>

          <div className="lp-dist__plot" role="img" aria-label={`Score distribution: class average ${AVG}%, ${below40} students below 40%, ${top90} students scored 90% or more.`}>
            <div className="lp-dist__bars" aria-hidden="true">
              {counts.map((c, i) => (
                <span key={i} className={`lp-dist__bar is-${tone(i)}`} style={{ '--h': c / MAX, '--d': `${i * 35}ms` }} />
              ))}
            </div>

            {/* Annotations */}
            <div className="lp-dist__avg" style={{ left: `${AVG}%` }} aria-hidden="true">
              <span className="lp-dist__avg-label">Class average {AVG}%</span>
            </div>
            <div className="lp-dist__note lp-dist__note--low" aria-hidden="true">
              <span className="lp-dist__note-line" />
              <span className="lp-dist__note-text">
                <span>
                  <b>{below40} students</b> below 40%
                </span>
                <small>flagged for extra support</small>
              </span>
            </div>
            <div className="lp-dist__note lp-dist__note--top" aria-hidden="true">
              <span className="lp-dist__note-line" />
              <span className="lp-dist__note-text">
                <span>
                  <b>{top90} students</b> scored 90%+
                </span>
                <small>ready for the next level</small>
              </span>
            </div>
          </div>

          <div className="lp-dist__axis" aria-hidden="true">
            {[0, 20, 40, 60, 80, 100].map((v) => (
              <span key={v} style={{ left: `${v}%` }}>
                {v}%
              </span>
            ))}
          </div>
        </figure>

        <div className="lp-insights">
          <Insight prefix="Q" value={4} label="Hardest question" text="Only 25% answered it correctly. Worth re-teaching." start={shown} reduced={reduced} />
          <Insight value={86} suffix="%" label="Clean attempts" text="The rest wait in the Review Queue with evidence." start={shown} reduced={reduced} delay={150} />
          <Insight value={3} label="Weak topics" text="Spotted by the subject heatmap, week by week." start={shown} reduced={reduced} delay={300} />
          <Insight value={1} suffix="-click" label="Reports" text="Answer-sheet PDFs, student reports and a results CSV." start={shown} reduced={reduced} delay={450} />
        </div>
      </div>
    </section>
  );
}
