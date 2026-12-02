import { useState } from 'react';
import { getSubjectsNeedingAttention } from '../../data/results';
import { useData } from '../../data/useData';
import { Card, ErrorState, SelectPill, Skeleton } from '../../components/ui';

// SelectPill works with strings; the value is the number of days.
const RANGES = [
  { value: '7', label: 'This week' },
  { value: '30', label: 'This month' },
  { value: '120', label: 'This term' },
];

const PRIORITY_TONE = { Urgent: 'danger', High: 'warning', Medium: 'primary', Low: 'success' };

/**
 * Subjects ranked by how much help they need, from real scores:
 * Urgent (avg < 40 or half the class below 50), High (< 55), Medium (< 70), Low.
 * `search` filters subjects.
 */
export default function SubjectsAttention({ search = '' }) {
  const [range, setRange] = useState('7');
  const { data, loading, error, refetch } = useData(getSubjectsNeedingAttention, Number(range));
  const q = search.trim().toLowerCase();
  const rows = (data || []).filter((r) => !q || r.subject.toLowerCase().includes(q));
  const rangeLabel = RANGES.find((r) => r.value === range).label.toLowerCase();

  let body;
  if (error) body = <ErrorState error={error} onRetry={refetch} />;
  else if (loading || !data) body = <Skeleton height={260} />;
  else if (!rows.length) {
    body = <p className="v2-results__empty">{q ? 'No subject matches your search.' : `No exams were finished ${rangeLabel}.`}</p>;
  } else {
    body = (
      <table className="v2-accel__table">
        <thead>
          <tr>
            <th>Priority</th>
            <th>Subject</th>
            <th>Average</th>
            <th>Pass rate</th>
            <th>Below 50%</th>
            <th>Suggested action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td className={`v2-priority v2-priority--${PRIORITY_TONE[row.priority]}`}>{row.priority}</td>
              <td>
                {row.subject}
                <span className="v2-accel__sub">
                  {row.attempts} attempt{row.attempts === 1 ? '' : 's'}
                </span>
              </td>
              <td>{row.avg}%</td>
              <td>{row.passRate === null ? <span className="v2-accel__muted" title="No pass mark set">—</span> : `${row.passRate}%`}</td>
              <td>{row.below50Pct}% of students</td>
              <td>{row.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <Card className="v2-accel">
      <div className="v2-card-head">
        <h2 className="h2">Subjects Needing Attention</h2>
        <SelectPill label="Date range" value={range} options={RANGES} onChange={setRange} />
      </div>
      <div className="v2-table-wrap v2-accel__wrap">{body}</div>
    </Card>
  );
}
