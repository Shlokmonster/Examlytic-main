import { LuArrowLeft, LuCheck, LuFlag, LuMousePointer2, LuRotateCw } from 'react-icons/lu';
import { useInView } from '../motion';
import './Tricks.css';

/**
 * "Every trick in the book. Caught." A bento of live mini-demos (Gumloop-style):
 * text is always visible; each demo is a CSS keyframe loop that only plays
 * while the section is on screen. With reduced motion, the base styles show the
 * "caught" frame. Every claim matches what ExamAttempt.jsx really does.
 */

const Cursor = ({ className }) => (
  <span className={`lp-cursor ${className}`} aria-hidden="true">
    <LuMousePointer2 />
  </span>
);

const Person = ({ className = '' }) => (
  <span className={`lp-person ${className}`}>
    <span className="lp-person__head" />
    <span className="lp-person__body" />
  </span>
);

function PhoneDemo() {
  return (
    <div className="lp-d lp-d--phone">
      <div className="lp-cam">
        <span className="lp-cam__rec">
          <i /> REC
        </span>
        <span className="lp-cam__ai">AI · on device</span>
        <Person />
        <span className="lp-cam__phone">
          <i />
        </span>
        <span className="lp-cam__box lp-k-phone-box">
          <span className="lp-cam__box-label">cell phone · 94%</span>
        </span>
        <span className="lp-chip lp-chip--danger lp-cam__chip lp-k-phone-chip">
          <LuFlag /> Phone detected
        </span>
      </div>
      <ol className="lp-log">
        <li className="lp-log__row is-old">
          <span className="lp-log__dot is-warning" />
          <span className="lp-log__text">Looking away</span>
          <span className="lp-log__time">10:39:51</span>
        </li>
        <li className="lp-log__row is-old">
          <span className="lp-log__dot is-warning" />
          <span className="lp-log__text">Exited fullscreen</span>
          <span className="lp-log__time">10:41:07</span>
        </li>
        <li className="lp-log__row is-new lp-k-phone-log">
          <span className="lp-log__dot is-danger" />
          <span className="lp-log__text">Phone detected</span>
          <span className="lp-log__time">10:42:18</span>
          <span className="lp-log__tag">Flagged</span>
        </li>
      </ol>
    </div>
  );
}

function TabDemo() {
  return (
    <div className="lp-d lp-d--tab">
      <div className="lp-browser">
        <div className="lp-browser__tabs">
          <span className="lp-browser__tab is-exam">
            <i className="lp-browser__fav" /> Physics Mid-term
          </span>
          <span className="lp-browser__tab is-other">
            <i className="lp-browser__fav is-gray" /> New tab
          </span>
        </div>
        <div className="lp-browser__page">
          <span className="lp-skel" style={{ width: '62%' }} />
          <span className="lp-skel" style={{ width: '88%' }} />
          <span className="lp-skel" style={{ width: '74%' }} />
          <span className="lp-browser__opts">
            <span />
            <span />
            <span />
          </span>
          <span className="lp-browser__blank lp-k-tab-blank" />
        </div>
        <Cursor className="lp-k-tab-cursor" />
      </div>
      <span className="lp-toast lp-k-tab-toast">
        <span className="lp-log__dot is-warning" /> Tab switch · 10:42 <b>Logged</b>
      </span>
    </div>
  );
}

function CopyDemo() {
  return (
    <div className="lp-d lp-d--copy">
      <p className="lp-copy__q">
        <span className="lp-copy__sel">Q4. A ball is thrown up at 20 m/s. How high does it go?</span>
      </p>
      <div className="lp-keys">
        <kbd className="lp-key lp-k-key-a">Ctrl</kbd>
        <span className="lp-keys__plus">+</span>
        <kbd className="lp-key lp-k-key-b">C</kbd>
      </div>
      <span className="lp-chip lp-chip--danger lp-k-copy-blocked">Copy blocked · logged</span>
    </div>
  );
}

function FriendDemo() {
  return (
    <div className="lp-d lp-d--friend">
      <div className="lp-cam lp-cam--small">
        <Person className="lp-friend__a" />
        <Person className="lp-friend__b lp-k-friend-b" />
        <span className="lp-cam__box lp-friend__box-a lp-k-friend-box" />
        <span className="lp-cam__box lp-friend__box-b lp-k-friend-box" />
        <span className="lp-chip lp-chip--danger lp-cam__chip lp-k-friend-chip">
          <LuFlag /> 2 faces detected
        </span>
      </div>
    </div>
  );
}

function BackDemo() {
  return (
    <div className="lp-d lp-d--back">
      <div className="lp-browser lp-browser--bar">
        <div className="lp-browser__bar">
          <span className="lp-browser__nav">
            <LuArrowLeft />
          </span>
          <span className="lp-browser__nav is-dim">
            <LuRotateCw />
          </span>
          <span className="lp-browser__url">Physics Mid-term · Q12 of 40</span>
        </div>
        <div className="lp-browser__page">
          <span className="lp-skel" style={{ width: '70%' }} />
          <span className="lp-skel" style={{ width: '50%' }} />
        </div>
        <Cursor className="lp-k-back-cursor" />
        <div className="lp-submit lp-k-back-modal">
          <span className="lp-submit__icon">
            <LuCheck />
          </span>
          <strong>Exam submitted</strong>
          <small>Back was pressed, so it auto-submitted</small>
          <span className="lp-submit__bar">
            <i className="lp-k-back-bar" />
          </span>
        </div>
      </div>
    </div>
  );
}

const CARDS = [
  {
    key: 'phone',
    size: 'wide',
    Demo: PhoneDemo,
    title: 'A phone under the desk',
    text: 'Webcam AI spots phones, books and a second laptop in the frame and flags them on the spot.',
    tag: 'Flagged',
  },
  { key: 'tab', size: 'side', Demo: TabDemo, title: 'Answers in another tab', text: 'Every tab or window switch is logged with the exact time.', tag: 'Logged' },
  { key: 'copy', size: 'third', Demo: CopyDemo, title: 'Copy and paste', text: 'Copy, cut, paste and right-click are blocked, and every try is logged.', tag: 'Blocked' },
  { key: 'friend', size: 'third', Demo: FriendDemo, title: 'A friend in the room', text: 'A second face on camera is flagged the moment it appears.', tag: 'Flagged' },
  { key: 'back', size: 'third', Demo: BackDemo, title: 'Back button, fresh start', text: 'Pressing Back submits the exam automatically. No second attempt.', tag: 'Auto-submitted' },
];

const ALSO = ['Leaving fullscreen', 'Stopping screen share', 'Empty seat', 'Looking away', 'Keyboard shortcuts', 'Right-click'];

export default function Tricks() {
  const [ref, playing] = useInView({ threshold: 0.1 });

  return (
    <section id="why" ref={ref} className={`lp-tricks ${playing ? 'is-playing' : ''}`} aria-labelledby="lp-tricks-title">
      <div className="lp-container">
        <header className="lp-section-head">
          <p className="lp-eyebrow">Why Examlytic</p>
          <h2 id="lp-tricks-title" className="lp-section-title">
            Every trick in the book. <em>Caught.</em>
          </h2>
          <p className="lp-section-lead">
            Students get creative. Examlytic watches the camera, the screen and the browser at the same time, so you see what actually happened.
          </p>
        </header>

        <div className="lp-bento">
          {CARDS.map((card) => {
            const Demo = card.Demo;
            return (
              <article key={card.key} className={`lp-bento__card lp-bento__card--${card.size}`}>
                <div className="lp-bento__demo" aria-hidden="true">
                  <Demo />
                </div>
                <div className="lp-bento__text">
                  <div className="lp-bento__title-row">
                    <h3 className="lp-bento__title">{card.title}</h3>
                    <span className="lp-bento__tag">{card.tag}</span>
                  </div>
                  <p className="lp-bento__body">{card.text}</p>
                </div>
              </article>
            );
          })}
        </div>

        <div className="lp-also">
          <span className="lp-also__label">Also caught</span>
          {ALSO.map((a) => (
            <span key={a} className="lp-also__chip">
              <LuCheck aria-hidden="true" /> {a}
            </span>
          ))}
        </div>

        <p className="lp-tricks__note">
          Everything runs in the browser, with nothing to install. A flag never changes a score: your team reviews the evidence and decides.
        </p>
      </div>
    </section>
  );
}
