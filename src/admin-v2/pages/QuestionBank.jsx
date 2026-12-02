import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LuCheck,
  LuCopyPlus,
  LuFileInput,
  LuFileJson,
  LuLibrary,
  LuListChecks,
  LuPencil,
  LuPenLine,
  LuPlus,
  LuTrash2,
  LuX,
} from 'react-icons/lu';
import './question-bank/QuestionBank.css';
import PageHeader from '../components/PageHeader';
import NotificationBell from '../components/notifications/NotificationBell';
import { Button, Card, ErrorState, SelectPill, Skeleton } from '../components/ui';
import Checkbox from '../components/Checkbox';
import Pagination from '../components/Pagination';
import RowMenu from '../components/RowMenu';
import Modal from '../components/Modal';
import { useToast } from '../components/toast/toastContext';
import { useData } from '../data/useData';
import {
  DIFFICULTIES,
  addBankQuestions,
  bankSubjects,
  deleteBankQuestions,
  importExamQuestions,
  listBankQuestions,
  questionKey,
  sameSubject,
  saveBankQuestion,
} from '../data/questionBank';
import { listExams } from '../data/exams';
import { LETTERS, copyForExam, newId, newQuestion } from '../utils/questionFormat';
import { relativeTime } from '../utils/time';
import { ADMIN_V2_BASE } from '../layout/navItems';
import JsonImportModal from './exam-builder/JsonImportModal';
import BankEditorDrawer from './question-bank/BankEditorDrawer';

const PAGE_SIZE = 10;
const DIFF = Object.fromEntries(DIFFICULTIES.map((d) => [d.value, d]));
const SORTS = [
  { value: 'recent', label: 'Recently updated' },
  { value: 'used', label: 'Most used' },
  { value: 'az', label: 'A–Z' },
];

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;
const examLabel = (e) => [e.title, e.className, e.status === 'draft' ? 'draft' : ''].filter(Boolean).join(' · ');

function FilterGroup({ title, options, value, onChange }) {
  return (
    <div className="v2-bank-filter">
      <span className="v2-bank-filter__title">{title}</span>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`v2-bank-filter__opt ${value === o.value ? 'is-active' : ''}`}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          <span>{o.label}</span>
          {o.count != null && <span className="v2-bank-filter__count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export default function QuestionBank() {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, refetch } = useData(listBankQuestions);
  const examsQ = useData(listExams);
  const [search, setSearch] = useState('');
  const [subject, setSubject] = useState('all');
  const [type, setType] = useState('all');
  const [difficulty, setDifficulty] = useState('all');
  const [sort, setSort] = useState('recent');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(() => new Set());
  const [editing, setEditing] = useState(null); // { question, isNew, title? }
  const [jsonOpen, setJsonOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [targetExam, setTargetExam] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [sourceExam, setSourceExam] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null); // array of ids

  const all = useMemo(() => data || [], [data]);
  const exams = useMemo(() => examsQ.data || [], [examsQ.data]);
  const subjects = useMemo(() => bankSubjects(all, exams.map((e) => e.subject)), [all, exams]);
  const filterSubjects = useMemo(() => bankSubjects(all), [all]);
  const examsWithQuestions = exams.filter((e) => e.questionCount > 0);
  const findDuplicate = (q) => {
    const key = questionKey(q);
    return all.find((x) => x.id !== q.id && questionKey(x) === key) || null;
  };

  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((x) => !q || x.text.toLowerCase().includes(q) || x.subject.toLowerCase().includes(q));
  }, [all, search]);

  const rows = useMemo(() => {
    const list = searched.filter(
      (x) =>
        (subject === 'all' || sameSubject(x.subject, subject)) &&
        (type === 'all' || x.type === type) &&
        (difficulty === 'all' || x.difficulty === difficulty),
    );
    return list.sort((a, b) => {
      if (sort === 'used') return b.used_in - a.used_in;
      if (sort === 'az') return a.text.localeCompare(b.text);
      return new Date(b.updated_at) - new Date(a.updated_at);
    });
  }, [searched, subject, type, difficulty, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const pageIds = pageRows.map((r) => r.id);
  const selectedOnPage = pageIds.filter((id) => selected.has(id)).length;

  const resetPage = (setter) => (v) => {
    setter(v);
    setPage(1);
  };

  const toggle = (id, on) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const togglePage = (on) =>
    setSelected((prev) => {
      const next = new Set(prev);
      pageIds.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  const showError = (what, err) => toast({ message: `Couldn't ${what}. ${err?.message || 'Please try again.'}`, tone: 'danger' });
  const currentSubject = subject === 'all' ? '' : subject;

  /* ---- Actions ---- */
  const startNew = () =>
    setEditing({
      isNew: true,
      // Not a database id yet: saving inserts a new row.
      question: { ...newQuestion('mcq'), id: `new-${newId()}`, subject: currentSubject, difficulty: 'medium', used_in: 0 },
    });

  const saveQuestion = async (q) => {
    try {
      await saveBankQuestion(q);
      toast({ message: editing?.isNew ? 'Question added to the bank' : 'Question saved' });
      setEditing(null);
    } catch (err) {
      showError('save the question', err);
    }
  };

  // The bank holds each question once, so a duplicate opens as an unsaved copy to change first.
  const duplicate = (q) =>
    setEditing({
      isNew: true,
      title: 'Duplicate question',
      question: { ...q, id: `new-${newId()}`, options: [...q.options], used_in: 0 },
    });

  const doDelete = async () => {
    const ids = confirmDelete;
    setConfirmDelete(null);
    try {
      await deleteBankQuestions(ids);
      setSelected((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      toast({ message: `${plural(ids.length, 'question')} deleted`, tone: 'neutral' });
    } catch (err) {
      showError('delete', err);
    }
  };

  const importJson = async (questions) => {
    try {
      const { added, skipped } = await addBankQuestions(questions.map((q) => ({ ...q, subject: currentSubject, difficulty: 'medium' })));
      setJsonOpen(false);
      toast({
        message: added
          ? `${plural(added, 'question')} imported${skipped ? ` (${skipped} already in the bank, skipped)` : ''}`
          : 'All of these questions are already in the bank',
        tone: added ? 'success' : 'neutral',
      });
    } catch (err) {
      showError('import the questions', err);
    }
  };

  const importFromExam = async () => {
    const exam = exams.find((e) => e.id === sourceExam);
    if (!exam) return;
    setBusy(true);
    try {
      const { added, skipped } = await importExamQuestions(exam.id);
      setImportOpen(false);
      setSourceExam('');
      toast({
        message: added
          ? `${plural(added, 'question')} added from ${exam.title}${skipped ? ` (${skipped} already in the bank, skipped)` : ''}`
          : `All questions of ${exam.title} are already in the bank`,
        tone: added ? 'success' : 'neutral',
      });
    } catch (err) {
      showError('import from the exam', err);
    } finally {
      setBusy(false);
    }
  };

  /** Copy the selected questions into an exam and open it in the builder. */
  const addToExam = () => {
    const exam = exams.find((e) => e.id === targetExam);
    if (!exam) return;
    const picked = all.filter((q) => selected.has(q.id)).map(copyForExam);
    setAddOpen(false);
    setSelected(new Set());
    navigate(`${ADMIN_V2_BASE}/exams/${exam.id}/edit`, { state: { addQuestions: picked } });
  };

  const count = (pred) => searched.filter(pred).length;

  let list;
  if (error && !data) {
    list = <ErrorState error={error} onRetry={refetch} style={{ marginTop: 16 }} />;
  } else if (loading) {
    list = <Skeleton height={420} style={{ marginTop: 16 }} />;
  } else if (all.length === 0) {
    list = (
      <div className="v2-bank__empty v2-bank__empty--first">
        <p className="v2-bank__empty-title">Your question bank is empty</p>
        <p>Save questions once and reuse them in any exam. Start from an exam you already made, or add new ones.</p>
        <div className="v2-bank__empty-actions">
          <Button size="sm" onClick={() => setImportOpen(true)} disabled={!examsWithQuestions.length}>
            <LuFileInput aria-hidden="true" /> Import from exam
          </Button>
          <Button variant="outline" size="sm" onClick={startNew}>
            <LuPlus aria-hidden="true" /> New question
          </Button>
          <Button variant="outline" size="sm" onClick={() => setJsonOpen(true)}>
            <LuFileJson aria-hidden="true" /> Import JSON
          </Button>
        </div>
      </div>
    );
  } else {
    list = (
      <ul className="v2-bank__list">
        {pageRows.map((q) => {
          const Icon = q.type === 'mcq' ? LuListChecks : LuPenLine;
          return (
            <li
              key={q.id}
              className={`v2-bank__row ${selected.has(q.id) ? 'is-selected' : ''}`}
              tabIndex={0}
              onClick={() => setEditing({ question: q, isNew: false })}
              onKeyDown={(e) => e.key === 'Enter' && setEditing({ question: q, isNew: false })}
            >
              <Checkbox label={`Select: ${q.text}`} checked={selected.has(q.id)} onChange={(on) => toggle(q.id, on)} />
              <span className="v2-bank__type" title={q.type === 'mcq' ? 'Multiple choice' : 'Written'}>
                <Icon aria-hidden="true" />
              </span>
              <div className="v2-bank__main">
                <p className="v2-bank__text">{q.text}</p>
                <div className="v2-bank__meta">
                  {q.subject && <span className="v2-badge">{q.subject}</span>}
                  <span className={`v2-pill v2-pill--${DIFF[q.difficulty].tone}`}>{DIFF[q.difficulty].label}</span>
                  <span>{plural(q.marks, 'mark')}</span>
                  <span>· Used in {plural(q.used_in, 'exam')}</span>
                  {q.updated_at && <span>· Updated {relativeTime(q.updated_at)}</span>}
                </div>
                {q.type === 'mcq' && (
                  <span className="v2-bank__answer">
                    <LuCheck aria-hidden="true" /> {LETTERS[q.correct]}. {q.options[q.correct]}
                  </span>
                )}
              </div>
              <RowMenu
                label="Actions for question"
                items={[
                  { label: 'Edit', icon: LuPencil, onSelect: () => setEditing({ question: q, isNew: false }) },
                  { label: 'Duplicate', icon: LuCopyPlus, onSelect: () => duplicate(q) },
                  { label: 'Delete', icon: LuTrash2, tone: 'danger', onSelect: () => setConfirmDelete([q.id]) },
                ]}
              />
            </li>
          );
        })}
        {pageRows.length === 0 && (
          <li className="v2-bank__empty">
            <p>No questions match your filters.</p>
            <Button size="sm" onClick={startNew}>
              <LuPlus aria-hidden="true" /> New question
            </Button>
          </li>
        )}
      </ul>
    );
  }

  return (
    <div className="v2-bank-page">
      <PageHeader title="Question Bank" search={search} onSearch={resetPage(setSearch)} searchPlaceholder="Search questions…">
        <NotificationBell />
        <Button variant="outline" onClick={() => setImportOpen(true)} disabled={!examsWithQuestions.length}>
          <LuFileInput aria-hidden="true" /> Import from exam
        </Button>
        <Button variant="outline" onClick={() => setJsonOpen(true)}>
          <LuFileJson aria-hidden="true" /> Import JSON
        </Button>
        <Button onClick={startNew}>
          <LuPlus aria-hidden="true" /> New question
        </Button>
      </PageHeader>

      <div className="v2-bank-page__grid">
        <Card className="v2-bank-filters">
          <FilterGroup
            title="Subject"
            value={subject}
            onChange={resetPage(setSubject)}
            options={[
              { value: 'all', label: 'All subjects', count: searched.length },
              ...filterSubjects.map((s) => ({ value: s, label: s, count: count((x) => sameSubject(x.subject, s)) })),
            ]}
          />
          <FilterGroup
            title="Type"
            value={type}
            onChange={resetPage(setType)}
            options={[
              { value: 'all', label: 'All types' },
              { value: 'mcq', label: 'Multiple choice', count: count((x) => x.type === 'mcq') },
              { value: 'written', label: 'Written', count: count((x) => x.type === 'written') },
            ]}
          />
          <FilterGroup
            title="Difficulty"
            value={difficulty}
            onChange={resetPage(setDifficulty)}
            options={[
              { value: 'all', label: 'Any difficulty' },
              ...DIFFICULTIES.map((d) => ({ value: d.value, label: d.label, count: count((x) => x.difficulty === d.value) })),
            ]}
          />
        </Card>

        <Card className="v2-bank">
          <div className="v2-bank__toolbar">
            <div className="v2-bank__toolbar-left">
              <Checkbox
                label="Select all on this page"
                checked={pageIds.length > 0 && selectedOnPage === pageIds.length}
                indeterminate={selectedOnPage > 0 && selectedOnPage < pageIds.length}
                onChange={togglePage}
              />
              <span className="v2-bank__count">{plural(rows.length, 'question')}</span>
              <div className={`v2-bulkbar ${selected.size ? 'is-visible' : ''}`}>
                <span className="v2-bulkbar__count">{selected.size} selected</span>
                <Button size="sm" onClick={() => setAddOpen(true)} tabIndex={selected.size ? 0 : -1}>
                  <LuLibrary aria-hidden="true" /> Add to exam
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="v2-btn--danger-outline"
                  onClick={() => setConfirmDelete([...selected])}
                  tabIndex={selected.size ? 0 : -1}
                >
                  <LuTrash2 aria-hidden="true" /> Delete
                </Button>
                <Button variant="outline" size="sm" onClick={() => setSelected(new Set())} tabIndex={selected.size ? 0 : -1}>
                  <LuX aria-hidden="true" /> Clear
                </Button>
              </div>
            </div>
            <SelectPill label="Sort questions" value={sort} options={SORTS} onChange={setSort} />
          </div>

          {list}

          {!loading && rows.length > PAGE_SIZE && <Pagination page={current} pageSize={PAGE_SIZE} total={rows.length} onChange={setPage} />}
        </Card>
      </div>

      <BankEditorDrawer
        question={editing?.question}
        isNew={editing?.isNew}
        title={editing?.title}
        subjects={subjects}
        findDuplicate={findDuplicate}
        onClose={() => setEditing(null)}
        onSave={saveQuestion}
      />

      <JsonImportModal open={jsonOpen} onClose={() => setJsonOpen(false)} hasQuestions={false} onImported={importJson} />

      <Modal
        open={importOpen}
        onClose={() => !busy && setImportOpen(false)}
        width={460}
        title="Import questions from an exam"
        description="The exam's questions are copied into the bank with its subject and Medium difficulty. The exam itself doesn't change."
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" onClick={importFromExam} disabled={!sourceExam || busy}>
              <LuFileInput aria-hidden="true" /> {busy ? 'Importing…' : 'Import questions'}
            </Button>
          </>
        }
      >
        <label className="v2-field">
          <span className="v2-field__label">Exam</span>
          <select className="v2-input" value={sourceExam} onChange={(e) => setSourceExam(e.target.value)}>
            <option value="">Choose an exam…</option>
            {examsWithQuestions.map((e) => (
              <option key={e.id} value={e.id}>
                {examLabel(e)} · {plural(e.questionCount, 'question')}
              </option>
            ))}
          </select>
        </label>
      </Modal>

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        width={460}
        title={`Add ${plural(selected.size, 'question')} to an exam`}
        description="They're copied into the exam and open in the builder so you can review before saving."
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={addToExam} disabled={!targetExam}>
              <LuLibrary aria-hidden="true" /> Add and open exam
            </Button>
          </>
        }
      >
        <label className="v2-field">
          <span className="v2-field__label">Exam</span>
          <select className="v2-input" value={targetExam} onChange={(e) => setTargetExam(e.target.value)}>
            <option value="">Choose an exam…</option>
            {exams.map((e) => (
              <option key={e.id} value={e.id}>
                {examLabel(e)}
              </option>
            ))}
          </select>
        </label>
      </Modal>

      <Modal
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        width={420}
        title={`Delete ${plural(confirmDelete?.length ?? 0, 'question')}?`}
        description="They're removed from the bank. Exams that already use them keep their own copies."
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setConfirmDelete(null)}>
              Cancel
            </Button>
            <Button size="sm" className="v2-btn--danger" onClick={doDelete}>
              <LuTrash2 aria-hidden="true" /> Delete
            </Button>
          </>
        }
      />
    </div>
  );
}
