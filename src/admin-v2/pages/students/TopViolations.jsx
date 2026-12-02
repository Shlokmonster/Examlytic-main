import { getTopViolations } from '../../data/students';
import { useData } from '../../data/useData';
import { Card, ErrorState, Skeleton } from '../../components/ui';

export default function TopViolations() {
  const { data, error, refetch } = useData(getTopViolations);
  const max = Math.max(1, ...(data || []).map((v) => v.count));

  return (
    <Card className="v2-violations">
      <div className="v2-card-head">
        <h2 className="v2-side-title">Top Violations</h2>
        <span className="v2-side-meta">Last 30 days</span>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={refetch} compact style={{ marginTop: 16 }} />
      ) : !data ? (
        <Skeleton height={200} style={{ marginTop: 16 }} />
      ) : data.length === 0 ? (
        <p className="v2-students__side-empty">No violations in the last 30 days.</p>
      ) : (
        <ul className="v2-violations__list">
          {data.map((v) => (
            <li key={v.key}>
              <div className="v2-violations__row">
                <span>{v.label}</span>
                <strong>{v.count}</strong>
              </div>
              <span className="v2-violations__track">
                <span className="v2-violations__fill" style={{ transform: `scaleX(${v.count / max})` }} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
