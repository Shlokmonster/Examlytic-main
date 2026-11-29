import { getRecommendation } from '../../data/results';
import { useData } from '../../data/useData';
import { Card, ErrorState, Skeleton } from '../../components/ui';

/** The weakest subject and a rule-based next step (see recommendation() in data/mappers/results). */
export default function RecommendationsCard() {
  const { data, loading, error, refetch } = useData(getRecommendation);

  let body;
  if (error) body = <ErrorState error={error} onRetry={refetch} compact style={{ marginTop: 16 }} />;
  else if (loading) body = <Skeleton height={100} style={{ marginTop: 16 }} />;
  else if (!data) body = <p className="v2-results__empty">Recommendations appear once students finish exams.</p>;
  else {
    body = (
      <div className="v2-reco__rows">
        <div className="v2-reco__row">
          <span className={`v2-reco__tag v2-reco__tag--${data.crisis.avgScore < 70 ? 'danger' : 'success'}`}>
            {data.crisis.avgScore < 70 ? 'Crisis' : 'Status'}
          </span>
          <div className="v2-reco__box v2-reco__box--split">
            <span>
              Avg Score
              <br />
              {data.crisis.avgScore}%
            </span>
            <span className="v2-reco__sep" aria-hidden="true" />
            <span>
              {data.crisis.studentsBelow50Pct}% Students
              <br />
              scored &lt;50%
            </span>
          </div>
        </div>
        <div className="v2-reco__row">
          <span className="v2-reco__tag v2-reco__tag--success">Action</span>
          <div className="v2-reco__box">{data.action}</div>
        </div>
      </div>
    );
  }

  return (
    <Card className="v2-mini v2-reco">
      <h2 className="v2-mini__title">{data ? `Recommendations Growth for ${data.subject}` : 'Recommendations'}</h2>
      {body}
    </Card>
  );
}
