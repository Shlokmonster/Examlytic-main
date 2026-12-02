import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuClipboardCheck, LuDownload } from 'react-icons/lu';
import './results/Results.css';
import PageHeader from '../components/PageHeader';
import { Button } from '../components/ui';
import { useToast } from '../components/toast/toastContext';
import ResultStats from './results/ResultStats';
import SubjectHeatmap from './results/SubjectHeatmap';
import SubjectsAttention from './results/SubjectsAttention';
import QuestionAnalysis from './results/QuestionAnalysis';
import ConversionCard from './results/ConversionCard';
import RecommendationsCard from './results/RecommendationsCard';
import AttemptGrowth from './results/AttemptGrowth';
import ExamResultsDrawer from './results/ExamResultsDrawer';
import NotificationBell from '../components/notifications/NotificationBell';
import { getExamsWithResults, listResultRows } from '../data/results';
import { RESULT_CSV_COLUMNS, resultCsvRows } from '../data/mappers/results';
import { fetchCached } from '../data/useData';
import { currentTimezone } from '../data/settings';
import { downloadCsv } from '../utils/csv';

/** The drawer follows ?exam=<id>, so Exams ⋮ → "View results" can link straight to it. */
export default function Results() {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [params, setParams] = useSearchParams();
  const examId = params.get('exam');
  const [drawerOpen, setDrawerOpen] = useState(Boolean(examId));
  // Opened from a link: keep the drawer in sync with the URL.
  const [linkedExam, setLinkedExam] = useState(examId);
  if (examId !== linkedExam) {
    setLinkedExam(examId);
    if (examId) setDrawerOpen(true);
  }

  const selectExam = (id) => setParams(id ? { exam: id } : {}, { replace: true });

  const openDrawer = async () => {
    setDrawerOpen(true);
    if (examId) return;
    try {
      const [latest] = await fetchCached(getExamsWithResults);
      if (latest) selectExam(latest.id);
    } catch {
      /* the drawer shows the load error itself */
    }
  };

  const closeDrawer = () => {
    setDrawerOpen(false);
    selectExam(null);
  };

  const exportReport = async () => {
    try {
      const rows = await fetchCached(listResultRows, null);
      if (!rows.length) {
        toast({ message: 'No finished exams to export yet.', tone: 'neutral' });
        return;
      }
      downloadCsv('exam-results.csv', RESULT_CSV_COLUMNS, resultCsvRows(rows, currentTimezone()));
    } catch (err) {
      toast({ message: `Couldn't export the results. ${err.message || ''}`.trim(), tone: 'danger' });
    }
  };

  return (
    <div className="v2-results-page">
      <PageHeader title="Results & Analytics" search={search} onSearch={setSearch} searchPlaceholder="Search subjects…">
        <NotificationBell />
        <Button variant="outline" onClick={openDrawer}>
          <LuClipboardCheck aria-hidden="true" /> Exam results
        </Button>
        <Button onClick={exportReport}>
          <LuDownload aria-hidden="true" /> Export Report
        </Button>
      </PageHeader>

      <ResultStats />

      <div className="v2-results-page__grid">
        <div className="v2-results-page__col">
          <SubjectHeatmap search={search} />
          <SubjectsAttention search={search} />
        </div>
        <div className="v2-results-page__col">
          <QuestionAnalysis onOpen={openDrawer} />
          <div className="v2-results-page__pair">
            <ConversionCard />
            <RecommendationsCard />
          </div>
          <div className="v2-results-page__grow">
            <AttemptGrowth />
          </div>
        </div>
      </div>

      <ExamResultsDrawer open={drawerOpen} examId={examId} onClose={closeDrawer} onSelectExam={selectExam} />
    </div>
  );
}
