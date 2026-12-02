import { Link } from 'react-router-dom';
import { LuClipboardList, LuClock, LuTrophy, LuUserPlus, LuWallet } from 'react-icons/lu';
import { getResultStats } from '../../data/results';
import { useData } from '../../data/useData';
import { Change, ErrorState } from '../../components/ui';
import StatCard, { StatCardSkeleton } from '../../components/StatCard';
import { ADMIN_V2_BASE } from '../../layout/navItems';

const NONE = <span className="v2-stat__num">—</span>;

export default function ResultStats() {
  const { data, loading, error, refetch } = useData(getResultStats);

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (loading || !data) {
    return (
      <div className="v2-stats v2-stats--5">
        {[0, 1, 2, 3, 4].map((i) => (
          <StatCardSkeleton key={i} />
        ))}
      </div>
    );
  }

  const { averageScore, highestScore, examsAnalyzed, averageTime, topPerformer } = data;

  return (
    <div className="v2-stats v2-stats--5">
      <StatCard label="Average Score" icon={LuClipboardList} tone="warning">
        {averageScore.pct === null ? (
          NONE
        ) : (
          <>
            <span className="v2-stat__num">{averageScore.pct}%</span>
            <span className="v2-stat__unit v2-stat__unit--sm">Marks</span>
            <Change value={averageScore.changePct} />
          </>
        )}
      </StatCard>

      <StatCard label="Highest Score Achieved" icon={LuWallet} tone="success">
        {highestScore.pct === null ? (
          NONE
        ) : (
          <>
            <span className="v2-stat__num" title={`${highestScore.name} · ${highestScore.exam}`}>
              {highestScore.pct}%
            </span>
            <span className="v2-stat__unit v2-stat__unit--sm">Marks</span>
            <Change value={highestScore.changePct} />
          </>
        )}
      </StatCard>

      <StatCard label="Total Exams Analyzed" icon={LuUserPlus} tone="warning">
        <span className="v2-stat__num">{examsAnalyzed.value}</span>
        <Change value={examsAnalyzed.changePct} />
      </StatCard>

      <StatCard label="Average Time per Exam" icon={LuClock} tone="primary">
        {averageTime.hours === null ? (
          NONE
        ) : (
          <>
            {averageTime.hours > 0 && (
              <>
                <span className="v2-stat__num">{averageTime.hours}</span>
                <span className="v2-stat__unit">hr</span>
              </>
            )}
            <span className="v2-stat__num">{averageTime.minutes}</span>
            <span className="v2-stat__unit">min</span>
            <Change value={averageTime.changePct} />
          </>
        )}
      </StatCard>

      <StatCard label="Top Performer" icon={LuTrophy} tone="primary">
        {!topPerformer ? (
          NONE
        ) : (
          <>
            <span className="v2-stat__num">
              {topPerformer.score}/{topPerformer.outOf}
            </span>
            <span className="v2-stat__unit">Avg</span>
            <Link to={`${ADMIN_V2_BASE}/students/${topPerformer.id}`} className="v2-stat__name v2-stat__name--link" title="Open profile">
              {topPerformer.name}
            </Link>
          </>
        )}
      </StatCard>
    </div>
  );
}
