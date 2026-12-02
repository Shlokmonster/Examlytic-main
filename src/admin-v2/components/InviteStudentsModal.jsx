import { useMemo, useState } from 'react';
import { LuCopy } from 'react-icons/lu';
import Modal from './Modal';
import { Button } from './ui';
import { useToast } from './toast/toastContext';
import { examStatus } from '../utils/examStatus';

/**
 * "Invite Students": students join by opening the join page and typing the
 * exam code. No email is sent; the admin shares the link + code themselves.
 */
export default function InviteStudentsModal({ open, onClose, exams }) {
  const toast = useToast();
  const joinLink = `${window.location.origin}/examcode`;

  // Exams a student could join now or later (published, with a code).
  const joinable = useMemo(
    () => (exams || []).filter((e) => e.code && ['open', 'scheduled'].includes(examStatus(e))),
    [exams],
  );
  const [examId, setExamId] = useState('');
  const selected = joinable.find((e) => e.id === examId) || joinable[0] || null;

  const copy = async (text, what) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: `${what} copied` });
    } catch {
      toast({ message: `Couldn't copy. ${what}: ${text}`, tone: 'neutral' });
    }
  };

  const message = selected
    ? `Join the exam "${selected.title}" on Examlytic:\n1. Open ${joinLink}\n2. Sign in with Google\n3. Enter the exam code: ${selected.code}`
    : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={500}
      title="Invite students"
      description="Share the join link and the exam code. Students sign in with Google and enter the code."
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button size="sm" disabled={!selected} onClick={() => copy(message, 'Invite message')}>
            <LuCopy aria-hidden="true" /> Copy invite message
          </Button>
        </>
      }
    >
      <div className="v2-field">
        <span className="v2-field__label">Join link</span>
        <div className="v2-invite__row">
          <code className="v2-invite__value">{joinLink}</code>
          <Button variant="outline" size="sm" onClick={() => copy(joinLink, 'Join link')}>
            <LuCopy aria-hidden="true" /> Copy
          </Button>
        </div>
      </div>

      {joinable.length === 0 ? (
        <p className="v2-field__hint">No published exams yet. Publish an exam to get a code students can use.</p>
      ) : (
        <>
          <label className="v2-field">
            <span className="v2-field__label">Exam</span>
            <select className="v2-input" value={selected?.id || ''} onChange={(e) => setExamId(e.target.value)}>
              {joinable.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                  {e.className ? ` · ${e.className}` : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="v2-field">
            <span className="v2-field__label">Exam code</span>
            <div className="v2-invite__row">
              <code className="v2-invite__value v2-invite__code">{selected?.code}</code>
              <Button variant="outline" size="sm" onClick={() => copy(selected.code, 'Exam code')}>
                <LuCopy aria-hidden="true" /> Copy
              </Button>
            </div>
          </div>
          {selected?.access_mode === 'assigned' && (
            <p className="v2-field__hint v2-invite__note">
              Only students assigned to this exam can join with this code. Change it in Exams ⋮ → Who can join.
            </p>
          )}
        </>
      )}
    </Modal>
  );
}
