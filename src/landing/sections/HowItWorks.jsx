import { useEffect, useState } from 'react';
import { useElementWidth } from '../../admin-v2/components/useElementWidth';
import { useInView, useReducedMotion } from '../motion';
import { CreateScene, ProctorScene, ReviewScene } from './how/Scenes';
import MacTitlebar from '../MacTitlebar';
import './HowItWorks.css';

const STEP_MS = 7000;
const BOARD = { w: 720, h: 490 };

const STEPS = [
  {
    key: 'create',
    label: 'Create',
    title: 'Build the paper in minutes',
    text: 'Generate questions with AI, pull them from your Question Bank or import a file. Set the time limit, webcam and browser rules.',
    window: 'Exam Builder',
    Scene: CreateScene,
  },
  {
    key: 'proctor',
    label: 'Proctor',
    title: 'Students join with a code',
    text: 'A quick system check covers the camera, mic, screen sharing and browser. The exam then opens in fullscreen with AI proctoring running.',
    window: 'Student view',
    Scene: ProctorScene,
  },
  {
    key: 'review',
    label: 'Review',
    title: 'Check the evidence, then decide',
    text: 'Flagged attempts arrive with the recording and a timeline of events. Your team makes the call, so every result can be defended.',
    window: 'Review Queue',
    Scene: ReviewScene,
  },
];

/** Step player: auto-advances while on screen; click any step to jump to it. */
export default function HowItWorks() {
  const reduced = useReducedMotion();
  const [viewRef, inView] = useInView({ threshold: 0.35 });
  const [sizeRef, width] = useElementWidth();
  const [step, setStep] = useState(0);
  const [run, setRun] = useState(0); // remounts the scene + progress bar so both restart together

  const playing = inView && !reduced;

  // Restart the current step whenever it comes back into view.
  useEffect(() => {
    if (playing) setRun((r) => r + 1);
  }, [playing]);

  useEffect(() => {
    if (!playing) return undefined;
    const id = setTimeout(() => setStep((s) => (s + 1) % STEPS.length), STEP_MS);
    return () => clearTimeout(id);
  }, [playing, step, run]);

  const choose = (i) => {
    setStep(i);
    setRun((r) => r + 1);
  };

  const current = STEPS[step];
  const Scene = current.Scene;
  // Never upscale past the designed size, so the window fits on one screen with the steps.
  const scale = width ? Math.min(1, width / BOARD.w) : 1;
  const offsetX = width ? Math.max(0, (width - BOARD.w * scale) / 2) : 0;

  return (
    <section id="how-it-works" data-lp-section className="lp-how" aria-labelledby="lp-how-title">
      <div className="lp-container">
        <header className="lp-section-head">
          <p className="lp-eyebrow">How it works</p>
          <h2 id="lp-how-title" className="lp-section-title">
            From question paper to <em>trusted results</em>, in three steps.
          </h2>
        </header>

        <div ref={viewRef} className={`lp-how__body ${playing ? 'is-playing' : ''}`} style={{ '--step-ms': `${STEP_MS}ms` }}>
          <ol className="lp-how__steps" role="tablist" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s.key}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={step === i}
                  aria-controls="lp-how-panel"
                  className={`lp-step ${step === i ? 'is-active' : ''}`}
                  onClick={() => choose(i)}
                >
                  <span className="lp-step__num">{String(i + 1).padStart(2, '0')}</span>
                  <span className="lp-step__main">
                    <span className="lp-step__label">{s.label}</span>
                    <span className="lp-step__title">{s.title}</span>
                    <span className="lp-step__text">{s.text}</span>
                  </span>
                  <span className="lp-step__progress" aria-hidden="true">
                    {step === i && <i key={run} />}
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <div id="lp-how-panel" role="tabpanel" aria-label={`${current.label}: ${current.title}`} className="lp-how__window lp-mac-window">
            <MacTitlebar title={current.window} titleKey={current.key} />
            <div ref={sizeRef} className="lp-how__stage" style={{ height: width ? BOARD.h * scale : undefined }} aria-hidden="true">
              <div className="lp-how__board" style={{ width: BOARD.w, height: BOARD.h, transform: `translateX(${offsetX}px) scale(${scale})` }}>
                <Scene key={`${current.key}-${run}`} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
