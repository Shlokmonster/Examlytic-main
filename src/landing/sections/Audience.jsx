import { useState } from 'react';
import { LuCheck } from 'react-icons/lu';
import './Audience.css';

/** "Who it's for": a big typographic switcher (no cards). Click a word, the detail below changes. */
const AUDIENCES = [
  {
    key: 'college',
    label: 'Colleges & universities',
    line: 'Semester exams, internal assessments and entrance tests, across every department.',
    points: ['Watch many exams at once in Live Monitor', 'Results and question analysis for every paper', 'Answer-sheet PDFs ready for re-evaluation requests'],
    exams: ['Internal assessment', 'Semester exam', 'Entrance test'],
  },
  {
    key: 'coaching',
    label: 'Coaching institutes',
    line: 'Weekly test series and full mocks for JEE, NEET and other competitive exams.',
    points: ['Build tests fast with AI and your Question Bank', 'Track each student across the whole test series', 'Spot weak topics week by week'],
    exams: ['Weekly test', 'Chapter test', 'Full mock'],
  },
  {
    key: 'school',
    label: 'Schools',
    line: 'Unit tests and term exams, even when students can’t come in.',
    points: ['Simple for students: one code and a quick system check', 'A Wi-Fi drop doesn’t cost anyone their exam', 'Student reports you can share with parents'],
    exams: ['Unit test', 'Term exam', 'Olympiad practice'],
  },
];

export default function Audience() {
  const [active, setActive] = useState(0);
  const a = AUDIENCES[active];

  return (
    <section id="who" className="lp-aud" aria-labelledby="lp-aud-title">
      <div className="lp-container">
        <p className="lp-eyebrow" id="lp-aud-title">
          Built for
        </p>

        <div className="lp-aud__words" role="tablist" aria-labelledby="lp-aud-title">
          {AUDIENCES.map((x, i) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              id={`lp-aud-tab-${x.key}`}
              aria-selected={active === i}
              aria-controls="lp-aud-panel"
              className={`lp-aud__word ${active === i ? 'is-active' : ''}`}
              onClick={() => setActive(i)}
            >
              {x.label}
            </button>
          ))}
        </div>

        <div id="lp-aud-panel" role="tabpanel" aria-labelledby={`lp-aud-tab-${a.key}`} className="lp-aud__panel" key={a.key}>
          <p className="lp-aud__line">{a.line}</p>
          <ul className="lp-aud__points">
            {a.points.map((p) => (
              <li key={p}>
                <LuCheck aria-hidden="true" /> {p}
              </li>
            ))}
          </ul>
          <p className="lp-aud__exams">
            <span>Typical exams</span>
            {a.exams.map((e) => (
              <i key={e}>{e}</i>
            ))}
          </p>
        </div>
      </div>
    </section>
  );
}
