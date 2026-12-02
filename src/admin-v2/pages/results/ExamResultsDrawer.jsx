import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LuDownload, LuEye, LuEyeOff, LuX } from 'react-icons/lu';
import Drawer from '../../components/Drawer';
import Avatar from '../../components/Avatar';
import { Button, ErrorState, IconButton, Skeleton } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { useData } from '../../data/useData';
import { getExamsWithResults, listQuestionStats, listResultRows, releaseResults } from '../../data/results';
import { RESULT_CSV_COLUMNS, examSummary, hardestQuestions, resultCsvRows } from '../../data/mappers/results';
import { downloadCsv } from '../../utils/csv';
import { currentTimezone } from '../../data/settings';
import { rosterLabel } from '../../utils/roster';
import { ADMIN_V2_BASE } from '../../layout/navItems';
import { RESULT_META } from '../student-profile/summary';

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const fmtMarks = (n) => String(Math.round(Number(n) * 100) / 100);

function fmtDuration(seconds) {
  if (seconds === null) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h} hr ${m} min` : `${m} min`;
}

const VISIBILITY_TEXT = {
  immediate: 'Students see their result right after submitting.',
  hidden: 'Results are hidden from students.',
};

/** One exam's results: summary, score spread, hardest questions, students, release + export. */
export default function ExamResultsDrawer({ open, examId, onClose, onSelectExam }) {
  const toast = useToast();
  const navigate = useNavigate();
  const examsQ = useData(getExamsWithResults);
  const exams = useMemo(() => examsQ.data || [], [examsQ.data]);
  const exam = exams.find((e) => e.id === examId) || null;

  const rowsQ = useData(listResultRows, exam ? exam.id : null);
  const statsQ = useData(listQuestionStats, exam ? exam.id : null);
  const rows = useMemo(() => (exam ? rowsQ.data || [] : []), [exam, rowsQ.data]);
  const summary = useMemo(() => examSummary(rows), [rows]);
  const questions = useMemo(() => hardestQuestions(statsQ.data || []), [statsQ.data]);
  const [busy, setBusy] = useState(false);

  const maxBucket = Math.max(1, ...summary.distribution.map((d) => d.count));

  const toggleRelease = async () => {
    setBusy(true);
    try {
      const { released } = await releaseResults(exam.id, !exam.released_at);
      toast({ message: released ? `Results of ${exam.title} are now visible to students` : `Results of ${exam.title} are hidden again` });
    } catch (err) {
      toast({ message: err.message || "Couldn't change the results.", tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = () => downloadCsv(`${slug(exam.title)}-results.csv`, RESULT_CSV_COLUMNS, resultCsvRows(rows, currentTimezone()));

  let body;
  const loadError = examsQ.error || rowsQ.error || statsQ.error;
  if (loadError) {
    body = (
      <ErrorState
        error={loadError}
        onRetry={() => {
          examsQ.refetch();
          rowsQ.refetch();
          statsQ.refetch();
        }}
      />
    );
  } else if (examsQ.loading) {
    body = <Skeleton height={320} />;
  } else if (!exams.length) {
    body = <p className="v2-results__empty">No exam has finished attempts yet.</p>;
  } else if (!exam) {
    body = <p className="v2-results__empty">Pick an exam to see its results.</p>;
  } else if (rowsQ.loading || statsQ.loading) {
    body = <Skeleton height={320} />;
  } else {
    const tiles = [
      ['Finished', summary.finished],
      ['Average', summary.average === null ? '—' : `${summary.average}%`],
      ['Highest', summary.highest === null ? '—' : `${summary.highest}%`],
      ['Pass rate', summary.passRate === null ? '—' : `${summary.passRate}%`],
      ['Avg time', fmtDuration(summary.avgTimeSeconds)],
    ];
    body = (
      <>
        <div className="v2-xres__tiles">
          {tiles.map(([label, value]) => (
            <div key={label} className="v2-xres__tile">
              <span className="v2-xres__tile-label">{label}</span>
              <span className="v2-xres__tile-value">{value}</span>
            </div>
          ))}
        </div>

        <section className="v2-xres__release">
          <div>
            <h3 className="v2-side-title">Results for students</h3>
            <p className="v2-field__hint v2-xres__hint">
              {exam.visibility === 'after_release'
                ? exam.released_at
                  ? `Released on ${fmtDate(exam.released_at)}. Students can see their score.`
                  : 'Not released yet. Students see "results pending" until you release them.'
                : VISIBILITY_TEXT[exam.visibility] || VISIBILITY_TEXT.immediate}
            </p>
          </div>
          {exam.visibility === 'after_release' && (
            <Button size="sm" variant={exam.released_at ? 'outline' : 'primary'} onClick={toggleRelease} disabled={busy}>
              {exam.released_at ? <LuEyeOff aria-hidden="true" /> : <LuEye aria-hidden="true" />}
              {busy ? 'Saving…' : exam.released_at ? 'Hide results' : 'Release results'}
            </Button>
          )}
        </section>

        <section>
          <div className="v2-card-head">
            <h3 className="v2-side-title">Score spread</h3>
            <span className="v2-side-meta">
              {summary.passed} passed · {summary.failed} not passed{summary.pending ? ` · ${summary.pending} grading` : ''}
            </span>
          </div>
          <div className="v2-xres__bars" role="img" aria-label="Number of students per 10-point score range">
            {summary.distribution.map((d) => (
              <div key={d.from} className="v2-xres__bar" title={`${d.from}–${d.to}%: ${d.count} student${d.count === 1 ? '' : 's'}`}>
                <span className="v2-xres__bar-count">{d.count || ''}</span>
                <span className="v2-xres__bar-track">
                  <span className="v2-xres__bar-fill" style={{ transform: `scaleY(${d.count / maxBucket})` }} />
                </span>
                <span className="v2-xres__bar-label">{d.from}</span>
              </div>
            ))}
          </div>
        </section>

        <section>
          <h3 className="v2-side-title">Questions, hardest first</h3>
          {questions.length === 0 ? (
            <p className="v2-results__empty">No graded answers yet.</p>
          ) : (
            <div className="v2-table-wrap">
              <table className="v2-dtable v2-xres__table">
                <thead>
                  <tr>
                    <th>Q</th>
                    <th>Question</th>
                    <th>Correct</th>
                    <th>Avg marks</th>
                  </tr>
                </thead>
                <tbody>
                  {questions.map((q) => (
                    <tr key={q.id} className="v2-xres__static">
                      <td>{q.index + 1}</td>
                      <td className="v2-xres__question" title={q.question}>
                        {q.question || '—'}
                        <span className="v2-xres__type">{q.type === 'mcq' ? 'MCQ' : 'Written'}</span>
                      </td>
                      <td>
                        <span className={`v2-pill v2-pill--${q.correctRate >= 0.7 ? 'success' : q.correctRate >= 0.4 ? 'warning' : 'danger'}`}>
                          {Math.round(q.correctRate * 100)}%
                        </span>
                      </td>
                      <td className="v2-dtable__muted">
                        {q.avg_awarded === null ? '—' : fmtMarks(q.avg_awarded)} / {fmtMarks(q.max_marks)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section>
          <h3 className="v2-side-title">Students ({rows.length})</h3>
          <div className="v2-table-wrap">
            <table className="v2-dtable v2-xres__table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Score</th>
                  <th>Result</th>
                  <th>Submitted</th>
                </tr>
              </thead>
              <tbody>
                {[...rows]
                  .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))
                  .map((r) => {
                    const result = RESULT_META[r.result];
                    const openProfile = () => navigate(`${ADMIN_V2_BASE}/students/${r.student_id}`);
                    return (
                      <tr
                        key={r.attempt_id}
                        tabIndex={0}
                        onClick={openProfile}
                        onKeyDown={(e) => e.key === 'Enter' && openProfile()}
                        aria-label={`Open profile of ${r.user_name}`}
                      >
                        <td>
                          <div className="v2-person">
                            <Avatar name={r.user_name} size={32} />
                            <div className="v2-person__text">
                              <span className="v2-person__name">{r.user_name}</span>
                              <span className="v2-person__email">{rosterLabel(r, r.email)}</span>
                            </div>
                          </div>
                        </td>
                        <td>
                          {r.score === null ? '—' : `${r.score}%`}
                          {r.marks_total !== null && (
                            <span className="v2-xres__type">
                              {fmtMarks(r.marks_obtained ?? 0)}/{fmtMarks(r.marks_total)}
                            </span>
                          )}
                        </td>
                        <td>{result ? <span className={`v2-pill v2-pill--${result.tone}`}>{result.label}</span> : <span className="v2-dtable__muted">—</span>}</td>
                        <td className="v2-dtable__muted">{fmtDate(r.submitted_at || r.started_at)}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>
      </>
    );
  }

  return (
    <Drawer open={open} onClose={onClose} label="Exam results" width={860}>
      <div className="v2-xres">
        <header className="v2-xres__head">
          <div className="v2-xres__head-main">
            <h2 className="v2-review__title">Exam results</h2>
            {exams.length > 0 && (
              <select
                className="v2-input v2-xres__picker"
                aria-label="Exam"
                value={exam?.id || ''}
                onChange={(e) => onSelectExam(e.target.value)}
              >
                {!exam && <option value="">Pick an exam…</option>}
                {exams.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title} · {e.count} finished
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="v2-xres__head-actions">
            {exam && rows.length > 0 && (
              <Button variant="outline" size="sm" onClick={exportCsv}>
                <LuDownload aria-hidden="true" /> Export CSV
              </Button>
            )}
            <IconButton label="Close exam results" variant="ghost" onClick={onClose}>
              <LuX />
            </IconButton>
          </div>
        </header>
        <div className="v2-xres__body">{body}</div>
      </div>
    </Drawer>
  );
}
