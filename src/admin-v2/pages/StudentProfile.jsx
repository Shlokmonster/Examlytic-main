import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link, useParams } from 'react-router-dom';
import './student-profile/StudentProfile.css';
import { Card, ErrorState, Skeleton } from '../components/ui';
import Drawer from '../components/Drawer';
import { useToast } from '../components/toast/toastContext';
import { useData } from '../data/useData';
import { getStudentProfile, listStudentAttempts } from '../data/studentProfile';
import { getReview, getReviewsVersion, setReview, subscribeReviewErrors, subscribeReviews } from '../data/reviewStore';
import { downloadStudentReport } from '../utils/pdf';
import { ADMIN_V2_BASE } from '../layout/navItems';
import ProfileHeader from './student-profile/ProfileHeader';
import ProfileStats from './student-profile/ProfileStats';
import IntegritySummary from './student-profile/IntegritySummary';
import ScoreIntegrityChart from './student-profile/ScoreIntegrityChart';
import ExamHistory from './student-profile/ExamHistory';
import AttemptReview from './student-profile/AttemptReview';
import ReportIncidentModal from './student-profile/ReportIncidentModal';
import { downloadAttemptAnswerSheet } from './student-profile/answerSheet';
import { NO_REVIEW, summarize } from './student-profile/summary';

export default function StudentProfile() {
  const { id } = useParams();
  const toast = useToast();
  const profile = useData(getStudentProfile, id);
  const attemptsQ = useData(listStudentAttempts, id);
  // Verdicts live in the shared review store (also used by the Review Queue).
  const reviewsVersion = useSyncExternalStore(subscribeReviews, getReviewsVersion);

  const [reviewId, setReviewId] = useState(null);
  const [reporting, setReporting] = useState(false);
  const [downloading, setDownloading] = useState(null);

  useEffect(
    () =>
      subscribeReviewErrors((err) =>
        toast({ message: `Couldn't save that verdict. ${err?.message || 'Please try again.'}`, tone: 'danger' }),
      ),
    [toast],
  );

  const attempts = useMemo(
    () => (attemptsQ.data || []).map((a) => ({ ...a, review: getReview(a.id) || NO_REVIEW })),
    // reviewsVersion: re-read verdicts when the store changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attemptsQ.data, reviewsVersion],
  );
  const summary = useMemo(() => summarize(attempts), [attempts]);
  const reviewing = attempts.find((a) => a.id === reviewId) || null;
  const student = profile.data;

  const runDownload = async (key, fn) => {
    setDownloading(key);
    try {
      await fn();
    } catch (err) {
      toast({ message: `Couldn't create the PDF. ${err?.message || ''}`.trim(), tone: 'danger' });
    } finally {
      setDownloading(null);
    }
  };
  const downloadSheet = (a) => runDownload(a.id, () => downloadAttemptAnswerSheet(student, a));

  const loadError = profile.error || attemptsQ.error;
  if (loadError && !(profile.data && attemptsQ.data)) {
    return (
      <div className="v2-profile">
        <ErrorState
          error={loadError}
          onRetry={() => {
            profile.refetch();
            attemptsQ.refetch();
          }}
        />
      </div>
    );
  }

  if (profile.loading || attemptsQ.loading) {
    return (
      <div className="v2-profile">
        <Skeleton height={150} style={{ borderRadius: 16 }} />
        <div className="v2-stats v2-stats--4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={112} style={{ borderRadius: 16 }} />
          ))}
        </div>
        <Skeleton height={360} style={{ borderRadius: 16 }} />
      </div>
    );
  }

  if (!student) {
    return (
      <Card className="v2-profile-missing">
        <h1 className="h2">Student not found</h1>
        <p className="body-2 text-secondary">This student may have been removed.</p>
        <Link to={`${ADMIN_V2_BASE}/students`} className="v2-backlink">
          Back to Students
        </Link>
      </Card>
    );
  }

  return (
    <div className="v2-profile">
      <ProfileHeader
        student={student}
        onReport={() => setReporting(true)}
        downloading={downloading === 'report'}
        onDownloadReport={() => runDownload('report', () => downloadStudentReport(student, attempts, summary))}
      />

      <ProfileStats attempts={attempts} summary={summary} />

      <div className="v2-profile__grid">
        <IntegritySummary summary={summary} />
        <ScoreIntegrityChart attempts={attempts} />
      </div>

      <ExamHistory attempts={attempts} onReview={setReviewId} downloadingId={downloading} onDownload={downloadSheet} />

      <Drawer open={Boolean(reviewing)} onClose={() => setReviewId(null)} label="Attempt review" width={1080}>
        <AttemptReview
          key={reviewId}
          attempt={reviewing}
          onClose={() => setReviewId(null)}
          downloading={downloading === reviewId}
          onDownload={downloadSheet}
          onSaveReview={setReview}
        />
      </Drawer>

      <ReportIncidentModal open={reporting} onClose={() => setReporting(false)} student={student} />
    </div>
  );
}
