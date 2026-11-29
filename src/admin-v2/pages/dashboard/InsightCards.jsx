import { useNavigate } from 'react-router-dom';
import { LuArrowUpRight } from 'react-icons/lu';
import { getInsights } from '../../data/dashboard';
import { useData } from '../../data/useData';
import { Card, ErrorState, IconButton, Skeleton } from '../../components/ui';
import { ADMIN_V2_BASE } from '../../layout/navItems';

function InsightCard({ title, onOpen, children }) {
  return (
    <Card className="v2-insight">
      <div className="v2-insight__head">
        <h3 className="v2-insight__title">{title}</h3>
        <IconButton label={`Open ${title}`} size="sm" onClick={onOpen}>
          <LuArrowUpRight />
        </IconButton>
      </div>
      <div className="v2-insight__body">{children}</div>
    </Card>
  );
}

/** Skipped questions (from all finished attempts) and attempts confirmed as cheating in the Review Queue. */
export default function InsightCards() {
  const navigate = useNavigate();
  const { data, loading, error, refetch } = useData(getInsights);

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (loading || !data) {
    return (
      <div className="v2-insights">
        <Skeleton height={160} style={{ borderRadius: 16 }} />
        <Skeleton height={160} style={{ borderRadius: 16 }} />
      </div>
    );
  }

  const { questions, proctoring } = data;

  return (
    <div className="v2-insights">
      <InsightCard title="Questions Performance" onOpen={() => navigate(`${ADMIN_V2_BASE}/results`)}>
        {questions ? (
          <>
            <p className="v2-insight__line" title="Questions that more than half of the students left unanswered">
              Most Skipped Questions :{' '}
              <span className="v2-insight__num">{String(questions.mostSkipped).padStart(2, '0')}</span>{' '}
              {questions.mostSkippedSubject && <span className="v2-insight__small">{questions.mostSkippedSubject}</span>}
            </p>
            <p className="v2-insight__line">
              <span className="v2-insight__small">Skip Rate</span> <span className="v2-insight__num">{questions.skipRate}%</span>
            </p>
          </>
        ) : (
          <p className="v2-insight__line v2-insight__small">No answers yet.</p>
        )}
      </InsightCard>

      <InsightCard title="Advanced AI Proctoring Enabled" onOpen={() => navigate(`${ADMIN_V2_BASE}/reviews`)}>
        <p className="v2-insight__line">Students Flagged for Cheating</p>
        <p className="v2-insight__line v2-insight__danger" title="Attempts marked “Cheating confirmed” in the Review Queue">
          <span className="v2-insight__small">Cheating Detected :</span> <span className="v2-insight__num">{proctoring.cheatingDetected}</span>
        </p>
      </InsightCard>
    </div>
  );
}
