import { useId, useMemo, useState } from 'react';
import { LuTrash2 } from 'react-icons/lu';
import Modal from '../../components/Modal';
import { Button } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { removePendingStudent, updatePendingEmail, updateRoster } from '../../data/students';
import { classesOf, rosterKey } from '../../data/mappers/students';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * One student: edit name, class and roll number. For a student who hasn't
 * signed in yet, the email can be fixed and the entry removed.
 * Several students: set their class. An empty class / roll clears it.
 */
export default function RosterEditModal({ open, onClose, students, allStudents }) {
  const toast = useToast();
  const formId = useId();
  const listId = useId();
  const single = students.length === 1 ? students[0] : null;
  const pending = Boolean(single?.pending);
  const classes = useMemo(() => classesOf(allStudents), [allStudents]);

  const [form, setForm] = useState({ user_name: '', email: '', class_name: '', roll_no: '' });
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState('');

  // Refill the form whenever the dialog opens for a different selection.
  const selection = open ? students.map((s) => s.id).join(',') : '';
  const [filledFor, setFilledFor] = useState('');
  if (selection !== filledFor) {
    setFilledFor(selection);
    if (selection) {
      const shared = students.every((s) => s.class_name === students[0].class_name) ? students[0].class_name : '';
      setForm({
        user_name: single?.user_name || '',
        email: single?.email || '',
        class_name: single ? single.class_name : shared,
        roll_no: single?.roll_no || '',
      });
      setConfirmRemove(false);
      setError('');
    }
  }

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const className = form.class_name.trim();
  const rollNo = form.roll_no.trim();
  const email = form.email.trim().toLowerCase();
  const rollTakenBy =
    single && rollNo
      ? allStudents.find((s) => s.id !== single.id && s.roll_no === rollNo && s.class_name === className)
      : null;
  const emailInvalid = pending && !EMAIL_RE.test(email);

  const close = () => !busy && onClose();

  const run = async (work, success) => {
    setBusy(true);
    setError('');
    try {
      await work();
      toast({ message: success });
      onClose();
    } catch (err) {
      setError(err.message || 'Could not save. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const save = (e) => {
    e.preventDefault();
    if (emailInvalid) return;
    if (!single) {
      run(() => updateRoster(students.map((s) => ({ ...rosterKey(s), class_name: className }))), `Class updated for ${students.length} students`);
      return;
    }
    const fields = { user_name: form.user_name.trim(), class_name: className, roll_no: rollNo };
    run(async () => {
      let key = rosterKey(single);
      if (pending && email !== single.email) key = { email: await updatePendingEmail(single.email, email) };
      await updateRoster([{ ...key, ...fields }]);
    }, `Saved ${fields.user_name || single.user_name}`);
  };

  const remove = () => run(() => removePendingStudent(single.email), `Removed ${single.user_name}`);

  let title = 'Set class';
  let description = `For ${students.length} selected students. Leave it empty to remove their class.`;
  if (single) {
    title = pending ? 'Edit student (not signed in yet)' : 'Edit student';
    description = pending ? 'They join with this exact email the first time they sign in with Google.' : single.email;
  }

  return (
    <Modal
      open={open}
      onClose={close}
      width={460}
      title={title}
      description={description}
      footer={
        confirmRemove ? (
          <>
            <span className="v2-roster-form__confirm">Remove {single?.user_name}? They haven't signed in, so nothing else is lost.</span>
            <Button variant="outline" size="sm" onClick={() => setConfirmRemove(false)} disabled={busy}>
              Keep
            </Button>
            <Button size="sm" className="v2-btn--danger" onClick={remove} disabled={busy}>
              {busy ? 'Removing…' : 'Remove'}
            </Button>
          </>
        ) : (
          <>
            {pending && (
              <Button variant="outline" size="sm" className="v2-btn--danger-outline v2-roster-form__remove" onClick={() => setConfirmRemove(true)} disabled={busy}>
                <LuTrash2 aria-hidden="true" /> Remove
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" type="submit" form={formId} disabled={busy || emailInvalid}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </>
        )
      }
    >
      <form id={formId} className="v2-roster-form" onSubmit={save}>
        {single && (
          <label className="v2-field">
            <span className="v2-field__label">Name</span>
            <input className="v2-input" value={form.user_name} maxLength={120} onChange={set('user_name')} />
          </label>
        )}

        {pending && (
          <label className={`v2-field ${emailInvalid ? 'has-error' : ''}`}>
            <span className="v2-field__label">Email</span>
            <input className="v2-input" type="email" value={form.email} onChange={set('email')} />
            {emailInvalid && <span className="v2-field__error">Enter a full email address.</span>}
          </label>
        )}

        <label className="v2-field">
          <span className="v2-field__label">Class</span>
          <input className="v2-input" list={listId} value={form.class_name} maxLength={60} placeholder="e.g. Class-10" onChange={set('class_name')} />
          <datalist id={listId}>
            {classes.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>

        {single && (
          <label className="v2-field">
            <span className="v2-field__label">Roll number</span>
            <input className="v2-input" value={form.roll_no} maxLength={30} placeholder="e.g. 1024" onChange={set('roll_no')} />
            {rollTakenBy && (
              <span className="v2-field__hint v2-roster-form__warn" role="status">
                Roll {rollNo} is already used by {rollTakenBy.user_name}
                {className ? ` in ${className}` : ''}.
              </span>
            )}
          </label>
        )}

        {error && (
          <p className="v2-field__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
