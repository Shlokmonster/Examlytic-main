import { LuCamera, LuCheck, LuFileJson, LuGlobe, LuLibrary, LuLoaderCircle, LuMic, LuMonitorUp, LuMousePointer2, LuSparkles } from 'react-icons/lu';

/**
 * The three scenes of "How it works". Each plays once per activation (the parent
 * remounts it with a key). Base styles are the finished frame, so reduced-motion
 * users and paused states still show a complete picture.
 */

export function CreateScene() {
  return (
    <div className="lp-scene lp-scene--create">
      <div className="lp-scene__head">
        <div>
          <strong>Physics · Thermodynamics</strong>
          <small>B.Sc. Year 2 · 60 min</small>
        </div>
        <span className="lp-pill">Draft</span>
      </div>

      <div className="lp-prompt">
        <LuSparkles className="lp-prompt__icon" />
        <span className="lp-prompt__text">
          <span className="lp-s-type">10 MCQs on the laws of thermodynamics, medium</span>
        </span>
        <span className="lp-prompt__btn lp-s-press">Generate</span>
      </div>
      <div className="lp-prompt__alt">
        <span>
          <LuLibrary /> From Question Bank
        </span>
        <span>
          <LuFileJson /> Import JSON
        </span>
      </div>

      <div className="lp-gen">
        <span className="lp-gen__shine lp-s-shine" />
        <span className="lp-gen__msg lp-gen__msg--busy lp-s-busy">
          <LuLoaderCircle className="lp-gen__spin" /> Generating questions…
        </span>
        <span className="lp-gen__msg lp-s-done">
          <LuCheck /> 10 questions generated
        </span>
      </div>

      <ol className="lp-qs">
        <li className="lp-q lp-s-q1">
          <span className="lp-q__meta">Q1 · MCQ · 1 mark</span>
          <span className="lp-q__text">Which law says energy can’t be created or destroyed?</span>
          <span className="lp-q__opts">
            <i>Zeroth</i>
            <i className="is-correct">First</i>
            <i>Second</i>
            <i>Third</i>
          </span>
        </li>
        <li className="lp-q lp-s-q2">
          <span className="lp-q__meta">Q2 · MCQ · 1 mark</span>
          <span className="lp-q__text">In an adiabatic process, heat exchanged is…</span>
        </li>
        <li className="lp-q lp-s-q3">
          <span className="lp-q__meta">Q3 · MCQ · 1 mark</span>
          <span className="lp-q__text">The efficiency of a Carnot engine depends on…</span>
        </li>
      </ol>

      <div className="lp-scene__foot lp-s-foot">
        <span>10 questions · 10 marks</span>
        <span className="lp-btn-mini">Publish exam</span>
      </div>
    </div>
  );
}

const CHECKS = [
  { icon: LuCamera, label: 'Camera' },
  { icon: LuMic, label: 'Microphone' },
  { icon: LuMonitorUp, label: 'Screen sharing' },
  { icon: LuGlobe, label: 'Browser' },
];

export function ProctorScene() {
  return (
    <div className="lp-scene lp-scene--proctor">
      <div className="lp-join">
        <span className="lp-join__label">Enter your exam code</span>
        <span className="lp-join__input">
          <span className="lp-s-type lp-s-type--code">PHY-7K2Q</span>
          <span className="lp-caret" />
        </span>
        <span className="lp-btn-mini lp-btn-mini--block lp-s-press-code">Continue</span>
        <small>Physics Mid-term · 60 min</small>
      </div>

      <div className="lp-checks">
        <span className="lp-checks__title">System check</span>
        {CHECKS.map((c, i) => {
          const Icon = c.icon;
          return (
            <div key={c.label} className={`lp-check lp-s-check lp-s-check--${i}`}>
              <span className="lp-check__icon">
                <Icon />
              </span>
              <span className="lp-check__label">{c.label}</span>
              <span className="lp-check__state">
                <LuLoaderCircle className="lp-check__spin" />
                <span className="lp-check__ok">
                  <LuCheck />
                </span>
              </span>
            </div>
          );
        })}
        <div className="lp-started lp-s-started">
          <span className="lp-started__dot" /> Exam started in fullscreen · <b>59:59</b>
        </div>
      </div>
    </div>
  );
}

export function ReviewScene() {
  return (
    <div className="lp-scene lp-scene--review">
      <div className="lp-scene__head">
        <div>
          <strong>Rohan Mehta · Physics Mid-term</strong>
          <small>Score 78% · 3 events</small>
        </div>
        <span className="lp-pill lp-pill--warning">Needs review</span>
      </div>

      <div className="lp-rec">
        <span className="lp-rec__screen">
          <span className="lp-skel" style={{ width: '58%' }} />
          <span className="lp-skel" style={{ width: '82%' }} />
          <span className="lp-skel" style={{ width: '40%' }} />
        </span>
        <div className="lp-rec__track">
          <span className="lp-rec__fill lp-s-fill" />
          <i className="lp-rec__mark is-warning" style={{ left: '22%' }} />
          <i className="lp-rec__mark is-warning" style={{ left: '47%' }} />
          <i className="lp-rec__mark is-warning" style={{ left: '63%' }} />
        </div>
      </div>

      <ol className="lp-events">
        <li className="lp-s-ev lp-s-ev--0">
          <i className="lp-log__dot is-warning" /> Looking away <span>13:12</span>
        </li>
        <li className="lp-s-ev lp-s-ev--1">
          <i className="lp-log__dot is-warning" /> Looking away <span>28:40</span>
        </li>
        <li className="lp-s-ev lp-s-ev--2">
          <i className="lp-log__dot is-warning" /> Looking away <span>37:55</span>
        </li>
      </ol>

      <div className="lp-verdicts">
        <span className="lp-verdict lp-verdict--clean lp-s-clean">
          <LuCheck /> Clean
        </span>
        <span className="lp-verdict">Suspicious</span>
        <span className="lp-verdict">Cheating</span>
        <span className="lp-cursor lp-s-cursor" aria-hidden="true">
          <LuMousePointer2 />
        </span>
      </div>

      <div className="lp-saved lp-s-saved">
        <LuCheck /> Marked clean by Priya · “Reading the question aloud, eyes back on screen.”
      </div>
    </div>
  );
}
