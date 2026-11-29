import { useState } from 'react';
import { getSubjectHeatmap } from '../../data/results';
import { useData } from '../../data/useData';
import { Card, ErrorState, SelectPill, Skeleton } from '../../components/ui';

const PERIODS = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'yearly', label: 'Yearly' },
];

// Primary color at 4 strengths for the 4 score bands.
const BANDS = [
  { max: 40, label: '0 – 40', opacity: 0.15 },
  { max: 60, label: '40 – 60', opacity: 0.35 },
  { max: 80, label: '60 – 80', opacity: 0.65 },
  { max: 101, label: '80 – 100', opacity: 1 },
];

const bandFor = (score) => BANDS.find((b) => score < b.max) || BANDS[BANDS.length - 1];
const PERIOD_NOUN = { monthly: 'months', weekly: 'weeks', yearly: 'years' };

/** Average score per subject over the last 9 periods. `search` filters subjects. */
export default function SubjectHeatmap({ search = '' }) {
  const [period, setPeriod] = useState('monthly');
  const { data, loading, error, refetch } = useData(getSubjectHeatmap, period);
  const q = search.trim().toLowerCase();
  const rows = (data?.rows || []).filter((r) => !q || r.subject.toLowerCase().includes(q));

  return (
    <Card className="v2-heatmap">
      <div className="v2-card-head">
        <h2 className="h2">Performance Analytics by Subject</h2>
        <SelectPill label="Heatmap period" value={period} options={PERIODS} onChange={setPeriod} />
      </div>

      <div className="v2-heatmap__body">
        {error ? (
          <ErrorState error={error} onRetry={refetch} style={{ flex: 1 }} />
        ) : loading || !data ? (
          <Skeleton height={300} />
        ) : rows.length === 0 ? (
          <p className="v2-results__empty">
            {q ? 'No subject matches your search.' : `No exams were taken in the last 9 ${PERIOD_NOUN[period]}.`}
          </p>
        ) : (
          <table className="v2-heatmap__grid">
            <caption className="v2-sr-only">Average score per subject by {period} period</caption>
            <thead>
              <tr>
                <th scope="col">
                  <span className="v2-sr-only">Subject</span>
                </th>
                {data.columns.map((c) => (
                  <th key={c} scope="col" className="v2-heatmap__col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.subject}>
                  <th scope="row">{row.subject}</th>
                  {row.scores.map((score, i) => {
                    const label = score === null ? 'No exams' : `${score}%`;
                    return (
                      <td key={data.columns[i]}>
                        <span
                          className={`v2-heatmap__cell ${score === null ? 'is-empty' : ''}`}
                          style={score === null ? undefined : { '--cell-opacity': bandFor(score).opacity }}
                          title={`${row.subject} · ${data.columns[i]}: ${label}`}
                        >
                          <span className="v2-sr-only">
                            {data.columns[i]}: {label}
                          </span>
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <ul className="v2-heatmap__legend">
          {BANDS.map((b) => (
            <li key={b.label}>
              <span className="v2-heatmap__legend-bar" style={{ '--cell-opacity': b.opacity }} />
              {b.label}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
