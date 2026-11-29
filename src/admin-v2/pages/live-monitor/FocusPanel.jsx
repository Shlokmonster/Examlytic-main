import { useState } from 'react';
import { LuBan, LuChevronLeft, LuChevronRight, LuFlag, LuMessageSquare, LuTriangleAlert, LuX } from 'react-icons/lu';
import Avatar from '../../components/Avatar';
import { Button, IconButton } from '../../components/ui';
import { formatDuration } from '../../components/useNow';
import { CameraFeed, ScreenFeed } from './StudentTile';
import { alertInfo, clockTime, connectionOf, isFinished } from './helpers';
import { flagAttempt, sendProctorMessage, terminateAttempt } from '../../data/liveMonitor';
import { rosterLabel } from '../../utils/roster';

const CONNECTION_LABEL = {
  live: 'Connected',
  reconnecting: 'Reconnecting',
  lost: 'Connection lost',
  submitted: 'Submitted',
  ended: 'Ended by proctor',
  expired: 'Time over',
};

export default function FocusPanel({ session, alerts, feeds = {}, secondsLeft, onClose, onPrev, onNextFlagged, hasNextFlagged, onChanged }) {
  const [tab, setTab] = useState('timeline');
  const [confirmTerminate, setConfirmTerminate] = useState(false);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null); // { text, tone }

  if (!session) return null;

  const conn = connectionOf(session);
  const finished = isFinished(session);
  const own = alerts.filter((a) => a.attempt_id === session.id);
  const list = tab === 'flags' ? own.filter((a) => alertInfo(a.type).category === 'ai') : own;

  const run = async (fn, success) => {
    setBusy(true);
    setNote(null);
    try {
      await fn();
      setNote({ text: success, tone: 'success' });
      setConfirmTerminate(false);
      setComposing(false);
      setDraft('');
      onChanged?.();
    } catch (err) {
      setNote({ text: err.message || 'Something went wrong.', tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="v2-focus">
      <header className="v2-focus__head">
        <div className="v2-person">
          <Avatar name={session.user_name} size={44} />
          <div className="v2-person__text">
            <span className="v2-focus__name">{session.user_name}</span>
            <span className="v2-person__email">
              {rosterLabel(session, session.email)}
            </span>
          </div>
        </div>
        <IconButton label="Close" variant="ghost" onClick={onClose}>
          <LuX />
        </IconButton>
      </header>

      <div className="v2-focus__body">
        <div className="v2-focus__feeds">
          <CameraFeed name={session.user_name} track={feeds.camera} large />
          <ScreenFeed track={feeds.screen} large />
        </div>

        <dl className="v2-focus__facts">
          <div>
            <dt>Time left</dt>
            <dd>{finished ? '—' : formatDuration(secondsLeft)}</dd>
          </div>
          <div>
            <dt>Connection</dt>
            <dd>
              <span className={`v2-status v2-status--${conn === 'live' ? 'live' : finished ? 'inactive' : 'active'}`}>
                <span className="v2-status__dot" aria-hidden="true" />
                {CONNECTION_LABEL[conn]}
              </span>
            </dd>
          </div>
          <div>
            <dt>Flags</dt>
            <dd>
              <span className={`v2-pill ${session.flags_count ? 'v2-pill--danger' : 'v2-pill--success'}`}>{session.flags_count}</span>
            </dd>
          </div>
        </dl>

        <div className="v2-focus__actions">
          <Button
            variant="outline"
            size="sm"
            disabled={busy || finished}
            onClick={() => run(() => sendProctorMessage(session.id, 'warning'), `Warning shown to ${session.user_name}.`)}
          >
            <LuTriangleAlert aria-hidden="true" /> Warn
          </Button>
          <Button variant="outline" size="sm" disabled={busy || finished} onClick={() => setComposing((c) => !c)}>
            <LuMessageSquare aria-hidden="true" /> Message
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => run(() => flagAttempt(session.id), `${session.user_name} flagged. Their attempt goes to the Review Queue when they finish.`)}
          >
            <LuFlag aria-hidden="true" /> Flag for review
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="v2-btn--danger-outline"
            onClick={() => setConfirmTerminate(true)}
            disabled={busy || finished}
          >
            <LuBan aria-hidden="true" /> End exam
          </Button>
        </div>

        {composing && (
          <div className="v2-focus__confirm">
            <textarea
              className="v2-input"
              rows={3}
              maxLength={500}
              placeholder={`Message to ${session.user_name}. It appears on their exam screen.`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div>
              <Button variant="outline" size="sm" onClick={() => setComposing(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={busy || !draft.trim()}
                onClick={() => run(() => sendProctorMessage(session.id, 'message', draft), `Message sent to ${session.user_name}.`)}
              >
                Send message
              </Button>
            </div>
          </div>
        )}

        {confirmTerminate && (
          <div className="v2-focus__confirm" role="alertdialog" aria-label="Confirm terminate">
            <p>
              End the exam for <strong>{session.user_name}</strong>? Their saved answers are submitted and graded as they are, and their screen shows that the proctor ended the exam.
            </p>
            <div>
              <Button variant="outline" size="sm" onClick={() => setConfirmTerminate(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                className="v2-btn--danger"
                disabled={busy}
                onClick={() => run(() => terminateAttempt(session.id), `Exam ended for ${session.user_name}.`)}
              >
                End exam
              </Button>
            </div>
          </div>
        )}

        {note && (
          <p className={`v2-focus__note ${note.tone === 'danger' ? 'v2-field__error' : ''}`} role="status">
            {note.text}
          </p>
        )}

        <div className="v2-tabs v2-focus__tabs" role="tablist" aria-label="Activity">
          {[
            { value: 'timeline', label: `Timeline (${own.length})` },
            { value: 'flags', label: 'AI flags' },
          ].map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              className={`v2-tab ${tab === t.value ? 'is-active' : ''}`}
              onClick={() => setTab(t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <ol className="v2-timeline">
          {list.map((a) => {
            const info = alertInfo(a.type);
            return (
              <li key={a.id} className="v2-timeline__item">
                <span className={`v2-alert__dot v2-alert__dot--${info.severity}`} aria-hidden="true" />
                <span className="v2-timeline__label">{info.label}</span>
                <time className="v2-timeline__time" dateTime={a.created_at}>
                  {clockTime(a.created_at)}
                </time>
              </li>
            );
          })}
          {list.length === 0 && <li className="v2-timeline__empty">No activity recorded yet.</li>}
        </ol>
      </div>

      <footer className="v2-focus__foot">
        <Button variant="outline" size="sm" onClick={onPrev}>
          <LuChevronLeft aria-hidden="true" /> Previous
        </Button>
        <Button size="sm" onClick={onNextFlagged} disabled={!hasNextFlagged}>
          Next flagged <LuChevronRight aria-hidden="true" />
        </Button>
      </footer>
    </div>
  );
}
