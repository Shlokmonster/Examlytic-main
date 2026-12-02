import { useId, useState } from 'react';
import { LuX } from 'react-icons/lu';
import Drawer from '../../components/Drawer';
import { Button, IconButton } from '../../components/ui';
import QuestionEditor from '../exam-builder/QuestionEditor';
import { DIFFICULTIES } from '../../data/questionBank';
import { questionIssues } from '../../utils/questionFormat';

function Form({ initial, isNew, title, subjects, findDuplicate, onCancel, onSave }) {
  const listId = useId();
  const [q, setQ] = useState(initial);
  const [showIssues, setShowIssues] = useState(false);
  const [saving, setSaving] = useState(false);
  // The bank holds each question once (same type + text); warn while typing.
  const duplicate = q.text.trim() ? findDuplicate(q) : null;

  const save = async () => {
    setShowIssues(true);
    if (questionIssues(q).length || duplicate) return;
    setSaving(true);
    try {
      await onSave(q);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="v2-bank-editor">
      <header className="v2-focus__head">
        <span className="v2-focus__name">{title || (isNew ? 'New question' : 'Edit question')}</span>
        <IconButton label="Close" variant="ghost" onClick={onCancel}>
          <LuX />
        </IconButton>
      </header>

      <div className="v2-focus__body">
        <div className="v2-field-row v2-bank-editor__meta">
          <label className="v2-field">
            <span className="v2-field__label">Subject</span>
            <input
              className="v2-input"
              list={listId}
              value={q.subject}
              maxLength={60}
              placeholder="e.g. Physics"
              onChange={(e) => setQ({ ...q, subject: e.target.value })}
            />
            <datalist id={listId}>
              {subjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <div className="v2-field">
            <span className="v2-field__label">Difficulty</span>
            <div className="v2-tabs" role="radiogroup" aria-label="Difficulty">
              {DIFFICULTIES.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  role="radio"
                  aria-checked={q.difficulty === d.value}
                  className={`v2-tab ${q.difficulty === d.value ? 'is-active' : ''}`}
                  onClick={() => setQ({ ...q, difficulty: d.value })}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <QuestionEditor
          question={q}
          index={0}
          total={1}
          hideTools
          showIssues={showIssues}
          onChange={(_id, patch) => setQ((prev) => ({ ...prev, ...patch }))}
        />

        {duplicate && (
          <p className="v2-field__error v2-bank-editor__dup" role="alert">
            This question is already in the bank{duplicate.subject ? ` (${duplicate.subject})` : ''}. Change the question text to save it.
          </p>
        )}
      </div>

      <footer className="v2-focus__foot v2-bank-editor__foot">
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={saving || Boolean(duplicate)}>
          {saving ? 'Saving…' : 'Save question'}
        </Button>
      </footer>
    </div>
  );
}

/** Slide-over editor for one bank question (reuses the exam builder's QuestionEditor). */
/**
 * findDuplicate(question) returns the bank question with the same type + text
 * (other than this one), or null.
 */
export default function BankEditorDrawer({ question, isNew, title, subjects = [], findDuplicate = () => null, onClose, onSave }) {
  return (
    <Drawer open={Boolean(question)} onClose={onClose} label={title || (isNew ? 'New question' : 'Edit question')} width={720}>
      {question && (
        <Form
          key={question.id}
          initial={question}
          isNew={isNew}
          title={title}
          subjects={subjects}
          findDuplicate={findDuplicate}
          onCancel={onClose}
          onSave={onSave}
        />
      )}
    </Drawer>
  );
}
