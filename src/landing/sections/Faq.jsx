import { LuPlus } from 'react-icons/lu';
import { demoHref } from '../config';
import { scrollToSection } from '../nav';
import './Faq.css';

/** FAQ: two-column accordion. Answers match how the app actually behaves. */
const FAQ = [
  {
    q: 'What do students need?',
    a: 'A laptop or desktop with a webcam and microphone, and an up-to-date Chrome, Edge, Firefox or Safari. Nothing to install. A system check runs before every exam.',
  },
  {
    q: 'What happens if a student’s internet drops?',
    a: 'Their answers are saved as they go. They rejoin with the same code and continue the same attempt. The timer runs on our server, so it stays fair for everyone.',
  },
  {
    q: 'Can students cheat with a phone or another tab?',
    a: 'Webcam AI flags phones, books and extra faces in the frame, and every tab switch, copy-paste attempt and exit from fullscreen is logged. Your team sees all of it in the Review Queue.',
  },
  {
    q: 'Does a flag mean the student cheated?',
    a: 'No. A flag is evidence, not a verdict. Scores are never changed automatically. Your team reviews the recording and timeline and makes the call.',
  },
  {
    q: 'How do we create exams?',
    a: 'Generate questions with AI from a topic, reuse them from your Question Bank, or import a file. Set the time limit and proctoring rules, then share the exam code.',
  },
  {
    q: 'Who can see results and monitoring?',
    a: 'Only admin accounts from your institute. Students only see their own exam.',
  },
  {
    q: 'Do students need an account?',
    a: 'They sign in with Google, so there are no new passwords to remember.',
  },
  {
    q: 'How do we get started?',
    a: 'Book a demo and we’ll set up a free pilot for your first exam with you.',
  },
];

export default function Faq() {
  const href = demoHref();
  const onCta = (e) => {
    if (href.startsWith('#')) {
      e.preventDefault();
      scrollToSection(href.slice(1));
    }
  };

  return (
    <section id="faq" data-lp-section className="lp-faq" aria-labelledby="lp-faq-title">
      <div className="lp-container">
        <header className="lp-section-head">
          <p className="lp-eyebrow">FAQ</p>
          <h2 id="lp-faq-title" className="lp-section-title">
            Questions institutes <em>ask us.</em>
          </h2>
        </header>

        <div className="lp-faq__cols">
          {[FAQ.slice(0, 4), FAQ.slice(4)].map((col, c) => (
            <div key={c} className="lp-faq__list">
              {col.map((f, i) => (
                <details key={f.q} className="lp-faq__item">
                  <summary>
                    <span className="lp-faq__num">{String(c * 4 + i + 1).padStart(2, '0')}</span>
                    <span className="lp-faq__q">{f.q}</span>
                    <span className="lp-faq__icon" aria-hidden="true">
                      <LuPlus />
                    </span>
                  </summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          ))}
        </div>

        <p className="lp-faq__more">
          Something else on your mind?{' '}
          <a href={href} onClick={onCta}>
            Ask us in a demo
          </a>
        </p>
      </div>
    </section>
  );
}
