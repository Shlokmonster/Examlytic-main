import { useState } from 'react';
import { LuChevronDown } from 'react-icons/lu';
import { Button, ErrorState, Skeleton } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { useData } from '../../data/useData';
import { getAttemptDetail, gradeWrittenAnswers } from '../../data/studentProfile';
import { answerText, questionOutcome } from '../../data/mappers/students';

const OUTCOME = {
  correct: { label: 'Correct', tone: 'success' },
  partial: { label: 'Partial', tone: 'warning' },
  wrong: { label: 'Wrong', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  pending: { label: 'Needs marks', tone: 'neutral' },
};
const GRADER = { teacher: 'Marked by a teacher', ai: 'Marked by AI' };
const fmt = (n) => String(Math.round(Number(n) * 100) / 100);

/** Written answers a teacher can mark: answered ones. */
const isGradable = (q) => q.type === 'written' && q.answered;

/**
 * Every question with the student's answer, the key and the marks.
 * Teachers can set marks (and feedback) for written answers; the score updates everywhere.
 */
export default function AnswersPanel({ attempt }) {
  const [open, setOpen] = useState(attempt.answers.pending > 0);
  const detailQ = useData(getAttemptDetail, open ? attempt.id : null);
  const detail = detailQ.data;

  return (
    <section className="v2-answers">
      <button type="button" className="v2-answers__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="v2-side-title">Answers & marks</span>
        <span className="v2-answers__count">{attempt.answers.total} questions</span>
        <LuChevronDown aria-hidden="true" className="v2-answers__chevron" />
      </button>

      {open &&
        (detailQ.error ? (
          <ErrorState error={detailQ.error} onRetry={detailQ.refetch} compact />
        ) : !detail ? (
          <Skeleton height={160} />
        ) : (
          // Remount the editor when saved marks come back, so it starts from them.
          <AnswerList
            key={detail.questions.map((q) => `${q.id}:${q.awarded}:${q.feedback}`).join('|')}
            attemptId={attempt.id}
            detail={detail}
          />
        ))}
    </section>
  );
}

function AnswerList({ attemptId, detail }) {
  const toast = useToast();
  const initial = Object.fromEntries(
    detail.questions.filter(isGradable).map((q) => [q.id, { awarded: q.awarded === null ? '' : fmt(q.awarded), feedback: q.feedback }]),
  );
  const [marks, setMarks] = useState(initial);
  const [busy, setBusy] = useState(false);

  const byId = new Map(detail.questions.map((q) => [q.id, q]));
  const changed = Object.keys(marks).filter(
    (id) => marks[id].awarded !== initial[id].awarded || marks[id].feedback !== initial[id].feedback,
  );
  const invalid = changed.filter((id) => {
    const v = marks[id].awarded;
    return v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > byId.get(id).max_marks;
  });

  const set = (id, patch) => setMarks((m) => ({ ...m, [id]: { ...m[id], ...patch } }));

  const save = async () => {
    setBusy(true);
    const awards = Object.fromEntries(changed.map((id) => [id, { awarded: Number(marks[id].awarded), feedback: marks[id].feedback.trim() }]));
    try {
      const res = await gradeWrittenAnswers(attemptId, awards);
      const total = Number(res?.marks_total) || 0;
      const pct = total ? Math.round((Number(res.marks_obtained) / total) * 1000) / 10 : 0;
      toast({ message: `Marks saved. Score is now ${pct}%${Number(res?.pending_count) ? ' (some answers still need marks)' : ''}` });
    } catch (err) {
      toast({ message: `Couldn't save the marks. ${err?.message || 'Please try again.'}`, tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {detail.grading_status === 'legacy' && (
        <p className="v2-field__hint">
          This attempt was marked before per-question results were saved, so this breakdown comes from its saved answers. Saving marks
          recalculates its score.
        </p>
      )}

      <ol className="v2-answers__list">
        {detail.questions.map((q) => {
          const outcome = OUTCOME[questionOutcome(q)];
          const edit = marks[q.id];
          const badMarks = invalid.includes(q.id);
          return (
            <li key={q.id} className="v2-answer">
              <div className="v2-answer__head">
                <span className="v2-answer__num">Q{q.index + 1}</span>
                <span className="v2-answer__type">{q.type === 'mcq' ? 'MCQ' : 'Written'}</span>
                <span className={`v2-pill v2-pill--${outcome.tone}`}>{outcome.label}</span>
                <span className="v2-answer__marks">
                  {q.awarded === null ? '–' : fmt(q.awarded)} / {fmt(q.max_marks)}
                </span>
              </div>
              {q.question && <p className="v2-answer__question">{q.question}</p>}
              <dl className="v2-answer__rows">
                <div>
                  <dt>Student</dt>
                  <dd className={q.answered ? '' : 'is-empty'}>{answerText(q, q.student_answer) || 'Not answered'}</dd>
                </div>
                <div>
                  <dt>{q.type === 'mcq' ? 'Correct' : 'Model answer'}</dt>
                  <dd>{answerText(q, q.correct_answer) || '—'}</dd>
                </div>
                {q.feedback && !edit && (
                  <div>
                    <dt>Feedback</dt>
                    <dd>{q.feedback}</dd>
                  </div>
                )}
              </dl>

              {edit && (
                <div className={`v2-answer__grade ${badMarks ? 'has-error' : ''}`}>
                  <label className="v2-input-suffix">
                    <span className="v2-sr-only">Marks for question {q.index + 1}</span>
                    <input
                      type="number"
                      className="v2-input"
                      min={0}
                      max={q.max_marks}
                      step="0.5"
                      value={edit.awarded}
                      placeholder="Marks"
                      onChange={(e) => set(q.id, { awarded: e.target.value })}
                    />
                    / {fmt(q.max_marks)}
                  </label>
                  <input
                    className="v2-input"
                    value={edit.feedback}
                    maxLength={500}
                    placeholder="Feedback for this answer (optional)"
                    aria-label={`Feedback for question ${q.index + 1}`}
                    onChange={(e) => set(q.id, { feedback: e.target.value })}
                  />
                  {q.graded_by && <span className="v2-field__hint">{GRADER[q.graded_by] || 'Marked'}</span>}
                </div>
              )}
              {badMarks && <p className="v2-field__error">Enter marks from 0 to {fmt(q.max_marks)}.</p>}
            </li>
          );
        })}
      </ol>

      {Object.keys(initial).length > 0 && (
        <div className="v2-answers__save">
          <span className="v2-field__hint">
            {changed.length ? `${changed.length} unsaved change${changed.length === 1 ? '' : 's'}` : 'Written answers can be re-marked here.'}
          </span>
          <Button size="sm" onClick={save} disabled={busy || !changed.length || invalid.length > 0}>
            {busy ? 'Saving…' : 'Save marks'}
          </Button>
        </div>
      )}
    </>
  );
}
