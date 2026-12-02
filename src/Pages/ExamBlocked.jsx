import { useContext } from 'react';
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { FaLock, FaThLarge, FaInfoCircle, FaUserCircle } from 'react-icons/fa';
import '../ExamBlocked.css';
import Navbar from '../Components/common/Navbar';
import AuthContext from '../context/AuthContext';

const formatWhen = (iso) => (iso ? new Date(iso).toLocaleString() : '');

/** What the student sees for each reason the exam can't be entered. */
function messageFor(reason, exam, email) {
  switch (reason) {
    case 'not_assigned':
      return {
        title: 'This exam is not assigned to you',
        body: `This exam is only for the students your institute registered. You are signed in as ${email || 'a different account'}.`,
        hint: 'Sign in with the email your institute registered, or ask your teacher to add you.',
      };
    case 'scheduled':
      return {
        title: 'This exam has not started yet',
        body: exam?.start_at
          ? `It opens on ${formatWhen(exam.start_at)}. Come back then and enter the same code.`
          : 'It opens later. Come back at the scheduled time and enter the same code.',
        hint: 'You can close this page; nothing has started.',
      };
    case 'ended':
      return {
        title: 'This exam has ended',
        body: exam?.end_at ? `The exam window closed on ${formatWhen(exam.end_at)}.` : 'The exam window has closed.',
        hint: 'Contact your institute if you think this is a mistake.',
      };
    case 'closed':
      return {
        title: 'This exam is closed',
        body: 'Your institute has closed this exam, so it no longer accepts attempts.',
        hint: 'Contact your institute if you think this is a mistake.',
      };
    case 'draft':
      return {
        title: 'This exam is not published yet',
        body: 'Your institute is still preparing this exam. Check the code with your instructor.',
        hint: 'Try again once your instructor confirms it is published.',
      };
    case 'archived':
    case 'missing':
      return {
        title: 'This exam is no longer available',
        body: 'The exam was removed by your institute.',
        hint: 'Check the code with your instructor.',
      };
    default:
      return {
        title: 'Exam Session Locked',
        body: 'Your administrator has temporarily suspended access to this examination session. This may be due to a scheduled maintenance window, an institutional hold, or a proctoring update.',
        hint: 'Try again once your proctor unlocks the exam.',
      };
  }
}

function ExamBlocked() {
  const navigate = useNavigate();
  const location = useLocation();
  const { exam, availability } = useOutletContext() || {};
  const { user, signOut } = useContext(AuthContext);
  const reason = location.state?.reason || availability || 'locked';
  const msg = messageFor(reason, exam, user?.email);

  // Sign out, then come back to the code page with the account the student picks.
  const switchAccount = async () => {
    await signOut();
    navigate('/login', { replace: true, state: { from: { pathname: '/examcode' } } });
  };

  return (
    <div className="exam-blocked-page">
      <Navbar />

      <div className="blocked-main-wrapper">
        <div className="blocked-info-col">
          <div className="restriction-badge">
            <span className="badge-dot"></span>
            <span>SYSTEM RESTRICTION</span>
          </div>

          <h1>{msg.title}</h1>

          <p className="restriction-description">{msg.body}</p>

          <div className="blocked-actions">
            {reason === 'not_assigned' && (
              <button className="btn-return-code" onClick={switchAccount}>
                <FaUserCircle className="btn-grid-icon" />
                <span>Switch account</span>
              </button>
            )}
            <button
              className={reason === 'not_assigned' ? 'btn-return-code btn-return-code--secondary' : 'btn-return-code'}
              onClick={() => navigate('/examcode')}
            >
              <FaThLarge className="btn-grid-icon" />
              <span>Return to Examcode Page</span>
            </button>
          </div>

          <div className="refresh-hint">
            <FaInfoCircle className="hint-info-icon" />
            <span>{msg.hint}</span>
          </div>
        </div>

        <div className="blocked-graphic-col">
          <div className="lock-outer-circle">
            <div className="lock-inner-circle">
              <FaLock className="lock-center-icon" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ExamBlocked;
