import { useNavigate } from 'react-router-dom';
import { LuArrowUpRight, LuTrendingDown, LuTrendingUp } from 'react-icons/lu';
import { getResultOverview } from '../../data/dashboard';
import { useData } from '../../data/useData';
import { Card, ErrorState, IconButton, Skeleton } from '../../components/ui';
import { ADMIN_V2_BASE } from '../../layout/navItems';

const TICKS = 64;
const SIZE = 196;

/** Ring of tick marks split into Top (primary), Average (warning) and Fail (danger). */
function TickGauge({ top, average, total }) {
  const cx = SIZE / 2;
  const rOuter = SIZE / 2 - 2;
  const rInner = rOuter - 18;
  const startDeg = -60; // starts at about 10 o'clock and runs clockwise
  const topEnd = top / 100;
  const avgEnd = topEnd + average / 100;

  const ticks = Array.from({ length: TICKS }, (_, i) => {
    const t = i / TICKS;
    const a = ((startDeg + t * 360 - 90) * Math.PI) / 180;
    let stroke = 'var(--color-danger)';
    let opacity = 1;
    if (t < topEnd) stroke = 'var(--color-primary)';
    else if (t < avgEnd) {
      stroke = 'var(--color-warning)';
      opacity = 0.45;
    }
    return (
      <line
        key={i}
        x1={cx + rInner * Math.cos(a)}
        y1={cx + rInner * Math.sin(a)}
        x2={cx + rOuter * Math.cos(a)}
        y2={cx + rOuter * Math.sin(a)}
        stroke={stroke}
        strokeOpacity={opacity}
        strokeWidth="4"
        strokeLinecap="round"
      />
    );
  });

  return (
    <div className="v2-gauge" style={{ width: SIZE, height: SIZE }}>
      <svg width={SIZE} height={SIZE} aria-hidden="true">
        {ticks}
      </svg>
      <div className="v2-gauge__center">
        <span className="v2-gauge__label">Total Students</span>
        <span className="v2-gauge__num">{total}</span>
      </div>
    </div>
  );
}

function LegendRow({ tone, label, pct, students }) {
  return (
    <li className={`v2-result-legend__row v2-result-legend__row--${tone}`}>
      <span className="v2-result-legend__label">{label}</span>
      <span className="v2-result-legend__stats">
        <span>{pct}%</span>
        <span className="v2-result-legend__sep" aria-hidden="true" />
        <span>{students} Students</span>
      </span>
    </li>
  );
}

/**
 * Students by their average score: Top (80%+), Average, Fail (below the pass
 * mark of their exams, or 40% when none has one). See resultOverview().
 */
export default function ResultOverview() {
  const navigate = useNavigate();
  const { data, loading, error, refetch } = useData(getResultOverview);
  const change = data?.averageChange;

  let body;
  if (error) body = <ErrorState error={error} onRetry={refetch} />;
  else if (loading) body = <Skeleton height={220} />;
  else if (!data) body = <p className="v2-dash-empty">Results appear once students finish exams.</p>;
  else {
    body = (
      <>
        <p className="v2-results__cgpa">
          Average Score : <span className="v2-results__cgpa-num">{data.averageScore}%</span>
          {change !== null && (
            <span className={`v2-results__change ${change < 0 ? 'is-down' : ''}`}>
              {change > 0 ? '+' : ''}
              {change}% {change < 0 ? <LuTrendingDown aria-hidden="true" /> : <LuTrendingUp aria-hidden="true" />}
            </span>
          )}
        </p>

        <div className="v2-results__body">
          <TickGauge top={data.top.pct} average={data.average.pct} total={data.totalStudents} />
          <ul className="v2-result-legend">
            <LegendRow tone="primary" label="Top Result" pct={data.top.pct} students={data.top.students} />
            <LegendRow tone="warning" label="Average Result" pct={data.average.pct} students={data.average.students} />
            <LegendRow tone="danger" label="Fail" pct={data.fail.pct} students={data.fail.students} />
          </ul>
        </div>
      </>
    );
  }

  return (
    <Card className="v2-results">
      <div className="v2-card-head">
        <h2 className="h2">Result Overview</h2>
        <IconButton label="Open Results & Analytics" onClick={() => navigate(`${ADMIN_V2_BASE}/results`)}>
          <LuArrowUpRight />
        </IconButton>
      </div>
      {body}
    </Card>
  );
}
