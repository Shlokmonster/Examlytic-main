import { useId, useMemo, useState } from 'react';
import { LuGlobe, LuPlus, LuUndo2, LuUsers, LuX } from 'react-icons/lu';
import Modal from '../../components/Modal';
import Avatar from '../../components/Avatar';
import { Button, ErrorState, Skeleton } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { useData } from '../../data/useData';
import { getExamAccess, saveExamAccess } from '../../data/examAccess';
import { listStudents } from '../../data/students';
import { accessPreview, classesOf } from '../../data/mappers/students';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sameClass = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

const MODES = [
  { value: 'assigned', label: 'Assigned students', desc: 'Only the cohorts and students you choose.', icon: LuUsers },
  { value: 'open', label: 'Open', desc: 'Anyone who signs in and has the exam code.', icon: LuGlobe },
];

/**
 * Exams ⋮ → "Who can join". Draft state is edited here and saved as a whole.
 * The exam's own class (set in the Exam Builder) is always one of its cohorts.
 */
export default function ExamAccessModal({ open, onClose, exam }) {
  const toast = useToast();
  const listId = useId();
  const accessQ = useData(getExamAccess, exam?.id || null);
  const studentsQ = useData(listStudents);
  const access = accessQ.data;
  const students = useMemo(() => studentsQ.data || [], [studentsQ.data]);

  // draft: { mode, classes: [extra cohorts], effects: { email: 'include' | 'exclude' } }
  const [draft, setDraft] = useState(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Fill the draft once per opening, when this exam's settings have loaded.
  const session = open && access ? exam.id : '';
  const [filledFor, setFilledFor] = useState('');
  if (session !== filledFor) {
    setFilledFor(session);
    if (session) {
      setDraft({
        mode: access.mode,
        classes: access.classes,
        effects: Object.fromEntries(access.students.map((s) => [s.email, s.effect])),
      });
      setQuery('');
      setError('');
    }
  }

  const preview = useMemo(() => {
    if (!draft || !access) return null;
    const list = Object.entries(draft.effects).map(([email, effect]) => ({ email, effect }));
    return accessPreview({ exam_class: access.exam_class, classes: draft.classes, students: list }, students);
  }, [draft, access, students]);

  const cohorts = draft ? [access.exam_class, ...draft.classes].filter(Boolean) : [];
  const inCohort = (s) => cohorts.some((c) => sameClass(c, s.class_name || ''));
  const otherClasses = classesOf(students).filter((c) => !cohorts.some((x) => sameClass(x, c)));
  const eligibleEmails = new Set(preview?.eligible.map((s) => s.email.toLowerCase()));
  const addable = students.filter((s) => !eligibleEmails.has(s.email.toLowerCase()));

  const setEffect = (email, effect) =>
    setDraft((d) => {
      const effects = { ...d.effects };
      if (effect) effects[email.toLowerCase()] = effect;
      else delete effects[email.toLowerCase()];
      return { ...d, effects };
    });

  // Cohort members are removed with an "exclude"; others just lose their "include".
  const removeStudent = (s) => setEffect(s.email, inCohort(s) ? 'exclude' : null);
  const putBack = (s) => setEffect(s.email, null);

  const addTyped = () => {
    const value = query.trim().toLowerCase();
    const match = students.find((s) => s.email.toLowerCase() === value || `${s.user_name} — ${s.email}`.toLowerCase() === value);
    const email = match ? match.email : value;
    if (!EMAIL_RE.test(email)) {
      setError('Pick a student from the list or type their full email.');
      return;
    }
    setError('');
    setEffect(email, match && inCohort(match) ? null : 'include');
    setQuery('');
  };

  const publishedEmpty = draft?.mode === 'assigned' && access?.status === 'published' && preview?.count === 0;

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const list = Object.entries(draft.effects).map(([email, effect]) => ({ email, effect }));
      const { eligible } = await saveExamAccess(exam.id, { mode: draft.mode, classes: draft.classes, students: list });
      toast({
        message: draft.mode === 'open' ? `${exam.title} is open to anyone with the code` : `${eligible} student${eligible === 1 ? '' : 's'} can join ${exam.title}`,
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Could not save. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const close = () => !busy && onClose();
  const loadError = accessQ.error || studentsQ.error;

  let body;
  if (loadError) {
    body = (
      <ErrorState
        error={loadError}
        onRetry={() => {
          accessQ.refetch();
          studentsQ.refetch();
        }}
        compact
      />
    );
  } else if (!draft || !preview) {
    body = <Skeleton height={220} />;
  } else {
    body = (
      <>
        <div className="v2-access__modes" role="radiogroup" aria-label="Who can join">
          {MODES.map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={draft.mode === m.value}
                className={`v2-access__mode ${draft.mode === m.value ? 'is-active' : ''}`}
                onClick={() => setDraft((d) => ({ ...d, mode: m.value }))}
              >
                <Icon aria-hidden="true" />
                <span className="v2-access__mode-label">{m.label}</span>
                <span className="v2-access__mode-desc">{m.desc}</span>
              </button>
            );
          })}
        </div>

        {draft.mode === 'open' ? (
          <p className="v2-access__warn" role="note">
            Anyone with a Google account and {exam.code ? <strong>{exam.code}</strong> : 'the exam code'} can join this exam.
          </p>
        ) : (
          <>
            <section className="v2-field">
              <span className="v2-field__label">Cohorts</span>
              <div className="v2-access__chips">
                {access.exam_class ? (
                  <span className="v2-access__chip is-fixed" title="The exam's class, set in the Exam Builder">
                    {access.exam_class} <span className="v2-access__chip-note">exam's class</span>
                  </span>
                ) : (
                  <span className="v2-field__hint v2-access__hint">This exam has no class. Set one in the Exam Builder or add a cohort.</span>
                )}
                {draft.classes.map((c) => (
                  <span key={c} className="v2-access__chip">
                    {c}
                    <button
                      type="button"
                      className="v2-access__chip-x"
                      aria-label={`Remove cohort ${c}`}
                      onClick={() => setDraft((d) => ({ ...d, classes: d.classes.filter((x) => x !== c) }))}
                    >
                      <LuX />
                    </button>
                  </span>
                ))}
                {otherClasses.length > 0 && (
                  <select
                    className="v2-input v2-access__add-cohort"
                    value=""
                    aria-label="Add a cohort"
                    onChange={(e) => e.target.value && setDraft((d) => ({ ...d, classes: [...d.classes, e.target.value] }))}
                  >
                    <option value="">+ Add cohort</option>
                    {otherClasses.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </section>

            <section className="v2-field">
              <span className="v2-field__label">
                Students who can join <span className="v2-field__hint">{preview.count}</span>
              </span>
              <ul className="v2-access__list">
                {preview.eligible.map((s) => (
                  <li key={s.id} className="v2-access__row">
                    <Avatar name={s.user_name} src={s.user_avatar} size={28} />
                    <span className="v2-person__text">
                      <span className="v2-person__name">{s.user_name}</span>
                      <span className="v2-person__email">{s.email}</span>
                    </span>
                    {s.pending && <span className="v2-pill v2-pill--neutral">Not signed in yet</span>}
                    {s.via === 'added' ? (
                      <span className="v2-pill v2-pill--success">Added</span>
                    ) : (
                      s.class_name && <span className="v2-badge">{s.class_name}</span>
                    )}
                    <button type="button" className="v2-linkbtn" onClick={() => removeStudent(s)} aria-label={`Remove ${s.user_name}`}>
                      Remove
                    </button>
                  </li>
                ))}
                {preview.addedUnknown.map((email) => (
                  <li key={email} className="v2-access__row">
                    <Avatar name={email} size={28} />
                    <span className="v2-person__text">
                      <span className="v2-person__name">{email}</span>
                      <span className="v2-person__email">Not on the student list yet</span>
                    </span>
                    <span className="v2-pill v2-pill--success">Added</span>
                    <button type="button" className="v2-linkbtn" onClick={() => setEffect(email, null)} aria-label={`Remove ${email}`}>
                      Remove
                    </button>
                  </li>
                ))}
                {preview.count === 0 && <li className="v2-access__empty">Nobody can join yet. Add a cohort or a student.</li>}
              </ul>
            </section>

            {preview.removed.length > 0 && (
              <section className="v2-field">
                <span className="v2-field__label">
                  Removed from this exam <span className="v2-field__hint">{preview.removed.length}</span>
                </span>
                <ul className="v2-access__list">
                  {preview.removed.map((s) => (
                    <li key={s.id} className="v2-access__row is-removed">
                      <Avatar name={s.user_name} src={s.user_avatar} size={28} />
                      <span className="v2-person__text">
                        <span className="v2-person__name">{s.user_name}</span>
                        <span className="v2-person__email">{s.email}</span>
                      </span>
                      <button type="button" className="v2-linkbtn" onClick={() => putBack(s)}>
                        <LuUndo2 aria-hidden="true" /> Put back
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <div className="v2-field">
              <label className="v2-field__label" htmlFor={`${listId}-add`}>
                Add a student
              </label>
              <div className="v2-access__add">
                <input
                  id={`${listId}-add`}
                  className="v2-input"
                  list={listId}
                  value={query}
                  placeholder="Name or email, e.g. a Class-9 student"
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTyped();
                    }
                  }}
                />
                <datalist id={listId}>
                  {addable.map((s) => (
                    <option key={s.id} value={`${s.user_name} — ${s.email}`} />
                  ))}
                </datalist>
                <Button variant="outline" size="sm" onClick={addTyped} disabled={!query.trim()}>
                  <LuPlus aria-hidden="true" /> Add
                </Button>
              </div>
            </div>
          </>
        )}

        {publishedEmpty && (
          <p className="v2-field__error" role="alert">
            This exam is published, so at least one student must be able to join.
          </p>
        )}
        {error && (
          <p className="v2-field__error" role="alert">
            {error}
          </p>
        )}
      </>
    );
  }

  return (
    <Modal
      open={open}
      onClose={close}
      width={560}
      title="Who can join"
      description={exam?.title}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" onClick={save} disabled={busy || !draft || publishedEmpty}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
