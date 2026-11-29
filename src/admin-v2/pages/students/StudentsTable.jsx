import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LuDownload, LuFileText, LuPencil, LuShieldAlert, LuTags, LuUserRound, LuX } from 'react-icons/lu';
import { listStudents } from '../../data/students';
import { classesOf } from '../../data/mappers/students';
import { useData } from '../../data/useData';
import { Button, Card, ErrorState, SelectPill, Skeleton } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import Avatar from '../../components/Avatar';
import Checkbox from '../../components/Checkbox';
import Pagination from '../../components/Pagination';
import RowMenu from '../../components/RowMenu';
import { downloadCsv, STUDENT_CSV_COLUMNS } from '../../utils/csv';
import { ADMIN_V2_BASE } from '../../layout/navItems';
import RosterEditModal from './RosterEditModal';
import ReportIncidentModal from '../student-profile/ReportIncidentModal';
import { downloadLatestAnswerSheet } from '../student-profile/answerSheet';

const PAGE_SIZE = 10;
const NO_CLASS = '__none__';

const TABS = [
  { value: 'all', label: 'All', test: () => true },
  { value: 'live', label: 'Live', test: (s) => s.status === 'live' },
  { value: 'flagged', label: 'Flagged', test: (s) => s.flags_30d > 0 },
  { value: 'inactive', label: 'Inactive', test: (s) => s.status === 'inactive' },
  { value: 'pending', label: 'Not signed in', test: (s) => s.pending },
];

// Students without a score sort after everyone who has one.
const byScore = (a, b) => (b.avg_score ?? -1) - (a.avg_score ?? -1);

const SORTS = [
  { value: 'name', label: 'Name A–Z', compare: (a, b) => a.user_name.localeCompare(b.user_name) },
  { value: 'score', label: 'Top score', compare: byScore },
  { value: 'integrity', label: 'Lowest integrity', compare: (a, b) => a.integrity_score - b.integrity_score },
  { value: 'recent', label: 'Recently active', compare: (a, b) => new Date(b.last_active_at) - new Date(a.last_active_at) },
];

const STATUS_LABEL = { live: 'Live in exam', active: 'Active', inactive: 'Inactive', pending: 'Not signed in' };
const COLUMN_COUNT = 8;

function relativeTime(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'Yesterday' : `${d} days ago`;
}

function integrityTone(score) {
  if (score >= 90) return 'success';
  if (score >= 70) return 'warning';
  return 'danger';
}

export default function StudentsTable({ search = '' }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, refetch } = useData(listStudents);
  const [tab, setTab] = useState('all');
  const [classFilter, setClassFilter] = useState('all');
  const [sort, setSort] = useState('name');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(() => new Set());
  // The students stay set while a dialog fades out, so its text doesn't change mid-close.
  const [dialog, setDialog] = useState({ open: null, students: [] }); // open: 'roster' | 'incident' | null

  const students = useMemo(() => data || [], [data]);

  const classOptions = useMemo(
    () => [
      { value: 'all', label: 'All classes' },
      ...classesOf(students).map((c) => ({ value: c, label: c })),
      { value: NO_CLASS, label: 'No class' },
    ],
    [students],
  );

  // Everything except the tab filter, so tab counts reflect search + class.
  const baseFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter(
      (s) =>
        (classFilter === 'all' || (classFilter === NO_CLASS ? !s.class_name : s.class_name === classFilter)) &&
        (!q || s.user_name.toLowerCase().includes(q) || s.email.toLowerCase().includes(q) || s.roll_no.toLowerCase().includes(q)),
    );
  }, [students, search, classFilter]);

  const rows = useMemo(() => {
    const t = TABS.find((x) => x.value === tab);
    const s = SORTS.find((x) => x.value === sort);
    return baseFiltered.filter(t.test).sort(s.compare);
  }, [baseFiltered, tab, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const pageIds = pageRows.map((r) => r.id);
  const selectedOnPage = pageIds.filter((id) => selected.has(id)).length;
  const allOnPage = pageIds.length > 0 && selectedOnPage === pageIds.length;
  const selectedStudents = students.filter((s) => selected.has(s.id));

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

  const resetPage = (setter) => (value) => {
    setter(value);
    setPage(1);
  };

  const openProfile = (id) => navigate(`${ADMIN_V2_BASE}/students/${id}`);

  const exportSelected = () => downloadCsv('students-selected.csv', STUDENT_CSV_COLUMNS, selectedStudents);

  const downloadSheet = async (student) => {
    try {
      const found = await downloadLatestAnswerSheet(student);
      if (!found) toast({ message: `${student.user_name} has no finished exams yet.`, tone: 'neutral' });
    } catch (err) {
      toast({ message: `Couldn't create the answer sheet. ${err.message || ''}`.trim(), tone: 'danger' });
    }
  };

  const openDialog = (open, list) => setDialog({ open, students: list });
  const closeDialog = () => setDialog((d) => ({ ...d, open: null }));

  // Students who haven't signed in have no profile yet: open their details instead.
  const openRow = (s) => (s.pending ? openDialog('roster', [s]) : openProfile(s.id));

  const menuItemsFor = (s) =>
    s.pending
      ? [{ label: 'Edit details', icon: LuPencil, onSelect: () => openDialog('roster', [s]) }]
      : [
          { label: 'View profile', icon: LuUserRound, onSelect: () => openProfile(s.id) },
          { label: 'Edit details', icon: LuPencil, onSelect: () => openDialog('roster', [s]) },
          { label: 'Download answer sheet', icon: LuFileText, onSelect: () => downloadSheet(s) },
          { label: 'Report incident', icon: LuShieldAlert, tone: 'danger', onSelect: () => openDialog('incident', [s]) },
        ];

  let body;
  if (error && !data) {
    body = <ErrorState error={error} onRetry={refetch} />;
  } else if (loading) {
    body = <Skeleton height={420} />;
  } else {
    body = (
      <table className="v2-dtable v2-students__table">
        <colgroup>
          <col className="v2-students__col-check" />
          <col />
          <col className="v2-students__col-class" />
          <col className="v2-students__col-exams" />
          <col className="v2-students__col-score" />
          <col className="v2-students__col-integrity" />
          <col className="v2-students__col-status" />
          <col className="v2-students__col-actions" />
        </colgroup>
        <thead>
          <tr>
            <th className="v2-dtable__check">
              <Checkbox
                label="Select all students on this page"
                checked={allOnPage}
                indeterminate={selectedOnPage > 0 && !allOnPage}
                onChange={togglePage}
              />
            </th>
            <th>Student</th>
            <th>Class</th>
            <th className="is-num">Exams</th>
            <th>Avg Score</th>
            <th>Integrity</th>
            <th>Status</th>
            <th className="v2-dtable__actions">
              <span className="v2-sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {pageRows.map((s) => (
            <tr
              key={s.id}
              className={selected.has(s.id) ? 'is-selected' : ''}
              tabIndex={0}
              onClick={() => openRow(s)}
              onKeyDown={(e) => e.key === 'Enter' && openRow(s)}
              aria-label={s.pending ? `Edit ${s.user_name}` : `Open profile of ${s.user_name}`}
            >
              <td className="v2-dtable__check">
                <Checkbox label={`Select ${s.user_name}`} checked={selected.has(s.id)} onChange={(on) => toggle(s.id, on)} />
              </td>
              <td>
                <div className="v2-person">
                  <Avatar name={s.user_name} src={s.user_avatar} />
                  <div className="v2-person__text">
                    <span className="v2-person__name" title={s.user_name}>
                      {s.user_name}
                    </span>
                    <span className="v2-person__email" title={s.email}>
                      {s.email}
                    </span>
                  </div>
                </div>
              </td>
              <td>
                <div className="v2-students__stack">
                  {s.class_name ? (
                    <span className="v2-badge v2-students__class" title={s.class_name}>
                      {s.class_name}
                    </span>
                  ) : (
                    <span className="v2-dtable__muted">No class</span>
                  )}
                  <span className="v2-students__sub">{s.roll_no ? `Roll ${s.roll_no}` : 'No roll no.'}</span>
                </div>
              </td>
              <td className="is-num">{s.exams_taken}</td>
              <td>
                {s.avg_score === null ? (
                  <span className="v2-dtable__muted">—</span>
                ) : (
                  <div className="v2-scorebar">
                    <span className="v2-scorebar__value">{s.avg_score}%</span>
                    <span className="v2-scorebar__track">
                      <span className="v2-scorebar__fill" style={{ transform: `scaleX(${s.avg_score / 100})` }} />
                    </span>
                  </div>
                )}
              </td>
              <td>
                {s.exams_taken ? (
                  <span className={`v2-pill v2-pill--${integrityTone(s.integrity_score)}`}>{s.integrity_score}</span>
                ) : (
                  <span className="v2-dtable__muted">—</span>
                )}
              </td>
              <td>
                <div className="v2-students__stack">
                  <span className={`v2-status v2-status--${s.status}`}>
                    <span className="v2-status__dot" aria-hidden="true" />
                    {STATUS_LABEL[s.status]}
                  </span>
                  <span className="v2-students__sub">{s.pending ? 'Imported' : relativeTime(s.last_active_at)}</span>
                </div>
              </td>
              <td className="v2-dtable__actions">
                <RowMenu label={`Actions for ${s.user_name}`} items={menuItemsFor(s)} />
              </td>
            </tr>
          ))}
          {pageRows.length === 0 && (
            <tr className="v2-dtable__empty-row">
              <td colSpan={COLUMN_COUNT} className="v2-dtable__empty">
                {students.length ? 'No students match your search or filters.' : 'No students yet. Import a CSV or share an exam code to add students.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    );
  }

  return (
    <Card className="v2-students">
      <div className="v2-card-head">
        <h2 className="h2">All Students</h2>
        {selected.size > 0 ? (
          <div className="v2-bulkbar is-visible v2-students__bulk" aria-live="polite">
            <span className="v2-bulkbar__count">{selected.size} selected</span>
            <Button variant="outline" size="sm" onClick={() => openDialog('roster', selectedStudents)}>
              <LuTags aria-hidden="true" /> Set class
            </Button>
            <Button variant="outline" size="sm" onClick={exportSelected}>
              <LuDownload aria-hidden="true" /> Export
            </Button>
            <Button variant="outline" size="sm" onClick={() => setSelected(new Set())}>
              <LuX aria-hidden="true" /> Clear
            </Button>
          </div>
        ) : (
          <div className="v2-students__filters">
            <SelectPill label="Filter by class" value={classFilter} options={classOptions} onChange={resetPage(setClassFilter)} />
            <SelectPill label="Sort students" value={sort} options={SORTS} onChange={resetPage(setSort)} />
          </div>
        )}
      </div>

      <div className="v2-students__toolbar">
        <div className="v2-tabs" role="tablist" aria-label="Student status">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              className={`v2-tab ${tab === t.value ? 'is-active' : ''}`}
              onClick={() => resetPage(setTab)(t.value)}
            >
              {t.label}
              <span className="v2-tab__count">{baseFiltered.filter(t.test).length}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="v2-table-wrap v2-students__wrap">{body}</div>

      {!loading && rows.length > 0 && <Pagination page={current} pageSize={PAGE_SIZE} total={rows.length} onChange={setPage} />}

      <RosterEditModal open={dialog.open === 'roster'} onClose={closeDialog} students={dialog.students} allStudents={students} />
      <ReportIncidentModal open={dialog.open === 'incident'} onClose={closeDialog} student={dialog.students[0] || null} />
    </Card>
  );
}
