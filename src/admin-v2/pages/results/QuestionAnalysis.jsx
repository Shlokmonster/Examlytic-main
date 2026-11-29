import { LuArrowUpRight } from 'react-icons/lu';
import { getQuestionLevels } from '../../data/results';
import { useData } from '../../data/useData';
import { Card, ErrorState, IconButton, Skeleton } from '../../components/ui';

/**
 * Questions grouped by how many students got full marks
 * (easy >= 70%, difficult 40–70%, hard < 40%), across all exams.
 * The ↗ button opens the per-exam question breakdown.
 */
export default function QuestionAnalysis({ onOpen }) {
  const { data, loading, error, refetch } = useData(getQuestionLevels);

  let body;
  if (error) body = <ErrorState error={error} onRetry={refetch} style={{ marginTop: 24 }} />;
  else if (loading || !data) body = <Skeleton height={200} style={{ marginTop: 24 }} />;
  else if (!data.length) body = <p className="v2-results__empty">No graded answers yet.</p>;
  else {
    body = (
      <div className="v2-qla__levels" style={{ gridTemplateColumns: data.map((l) => `minmax(120px, ${l.pct}fr)`).join(' ') }}>
        {data.map((level) => (
          <div key={level.key} className={`v2-qla__level v2-qla__level--${level.key}`}>
            <div className="v2-qla__head">
              <span className="v2-qla__pct">{level.pct}%</span>
              <span className="v2-qla__label">{level.label}</span>
            </div>
            <div className="v2-qla__tickwrap">
              <span className="v2-qla__ticks" aria-hidden="true" />
            </div>
            <p className="v2-qla__foot">
              {level.correctPct === null ? (
                'No questions at this level'
              ) : (
                <>
                  <span className="v2-qla__foot-num">{level.correctPct}%</span> students answered correctly
                </>
              )}
            </p>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card className="v2-qla">
      <div className="v2-card-head">
        <h2 className="h2">Question-Level Analysis</h2>
        <IconButton label="Open question breakdown by exam" onClick={onOpen}>
          <LuArrowUpRight />
        </IconButton>
      </div>
      {body}
    </Card>
  );
}
