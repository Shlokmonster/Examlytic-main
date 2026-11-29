import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LuShieldAlert } from 'react-icons/lu';
import Modal from '../../components/Modal';
import { Button, ErrorState, Skeleton } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { useData } from '../../data/useData';
import { listStudentAttempts } from '../../data/studentProfile';
import { reportIncident } from '../../data/reviews';
import { ADMIN_V2_BASE } from '../../layout/navItems';
import { parseClock } from '../../utils/time';
import { formatDuration } from '../../components/useNow';
import { REVIEW_LABEL } from './summary';

// Date + start time, so two attempts of the same exam on one day can be told apart.
const fmtStart = (iso) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * "Report incident": flags one of the student's finished attempts, which puts
 * it in the Review Queue (same as "Flag for review" in the Live Monitor).
 * An attempt that already has a verdict goes back to Pending.
 */
export default function ReportIncidentModal({ open, onClose, student }) {
  const toast = useToast();
  const navigate = useNavigate();
  const formId = useId();
  // Shares the profile's cached attempts; nothing loads until a student is chosen.
  const attemptsQ = useData(listStudentAttempts, student?.id || null);
  const attempts = [...(attemptsQ.data || [])].reverse(); // newest first

  const [attemptId, setAttemptId] = useState('');
  const [note, setNote] = useState('');
  const [at, setAt] = useState(''); // time in the recording, "mm:ss"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Start clean each time the dialog opens for a student.
  const session = open ? student?.id || '' : '';
  const [openedFor, setOpenedFor] = useState('');
  if (session !== openedFor) {
    setOpenedFor(session);
    setAttemptId('');
    setNote('');
    setAt('');
    setError('');
  }

  const selected = attempts.find((a) => a.id === attemptId) || attempts[0] || null;
  const atSeconds = parseClock(at);
  const maxSeconds = selected ? selected.recording_duration || selected.duration_minutes * 60 : 0;
  const atError = Number.isNaN(atSeconds)
    ? 'Use minutes:seconds, e.g. 13:43'
    : atSeconds !== null && atSeconds > maxSeconds
      ? `This attempt is only ${formatDuration(maxSeconds)} long.`
      : '';
  const close = () => !busy && onClose();

  const submit = async (e) => {
    e.preventDefault();
    if (!selected || atError) return;
    setBusy(true);
    setError('');
    try {
      const { reopened, previousReview } = await reportIncident(selected.id, note.trim(), atSeconds);
      const was = previousReview ? REVIEW_LABEL[previousReview.status] || previousReview.status : '';
      toast({
        message: reopened
          ? `${selected.exam_title} reopened in the Review Queue (was ${was})`
          : `${selected.exam_title} sent to the Review Queue`,
        action: { label: 'Open queue', onClick: () => navigate(`${ADMIN_V2_BASE}/reviews`) },
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Could not report the incident. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (attemptsQ.error) {
    body = <ErrorState error={attemptsQ.error} onRetry={attemptsQ.refetch} compact />;
  } else if (attemptsQ.loading) {
    body = <Skeleton height={96} />;
  } else if (!attempts.length) {
    body = <p className="v2-field__hint">{student?.user_name || 'This student'} has no finished exams yet, so there is nothing to report.</p>;
  } else {
    body = (
      <form id={formId} className="v2-roster-form" onSubmit={submit}>
        <label className="v2-field">
          <span className="v2-field__label">Exam attempt</span>
          <select className="v2-input" value={selected?.id || ''} onChange={(e) => setAttemptId(e.target.value)}>
            {attempts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.exam_title} · {fmtStart(a.started_at)}
                {a.events.length ? ` · ${a.events.length} flags` : ''}
                {a.review?.status ? ` · ${REVIEW_LABEL[a.review.status]}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="v2-field">
          <span className="v2-field__label">What happened?</span>
          <textarea
            className="v2-input"
            rows={3}
            maxLength={500}
            value={note}
            placeholder="e.g. Seen using a phone"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <label className={`v2-field ${atError ? 'has-error' : ''}`}>
          <span className="v2-field__label">
            Time in recording <span className="v2-field__hint">optional</span>
          </span>
          <input
            className="v2-input v2-report__time"
            value={at}
            inputMode="numeric"
            placeholder="mm:ss, e.g. 13:43"
            onChange={(e) => setAt(e.target.value)}
          />
          {atError ? (
            <span className="v2-field__error">{atError}</span>
          ) : (
            <span className="v2-roster-form__hint">The reviewer can jump straight to this moment.</span>
          )}
        </label>
        {error && (
          <p className="v2-field__error" role="alert">
            {error}
          </p>
        )}
      </form>
    );
  }

  return (
    <Modal
      open={open}
      onClose={close}
      width={500}
      title="Report incident"
      description="The attempt goes to the Review Queue for a reviewer to decide. If it already has a verdict, it is reopened."
      footer={
        <>
          <Button variant="outline" size="sm" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" type="submit" form={formId} disabled={busy || !selected || Boolean(atError)}>
            <LuShieldAlert aria-hidden="true" /> {busy ? 'Sending…' : 'Send to Review Queue'}
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
