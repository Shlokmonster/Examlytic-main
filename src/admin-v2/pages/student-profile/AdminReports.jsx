import { LuShieldAlert } from 'react-icons/lu';
import { formatDuration } from '../../components/useNow';
import { adminReports } from '../../data/mappers/reviews';
import { relativeTime } from '../../utils/time';
import { REVIEW_LABEL } from './summary';

/**
 * Notes admins added with "Report incident" (Students / Profile) or "Flag for
 * review" (Live Monitor). A report whose time falls inside the attempt can jump
 * the recording there. Renders nothing when there are no reports.
 */
export default function AdminReports({ events, maxSeconds, onJump }) {
  const reports = adminReports(events);
  if (!reports.length) return null;

  return (
    <section className="v2-reports" aria-label="Admin reports">
      <h3 className="v2-side-title">Admin reports ({reports.length})</h3>
      <ul className="v2-reports__list">
        {reports.map((r) => {
          const canJump = Boolean(onJump) && r.offset_seconds <= maxSeconds;
          return (
            <li key={r.id} className="v2-reports__item">
              <LuShieldAlert aria-hidden="true" className="v2-reports__icon" />
              <div className="v2-reports__body">
                <p className={`v2-reports__note ${r.note ? '' : 'is-empty'}`}>{r.note || 'No note added.'}</p>
                <p className="v2-reports__meta">
                  {r.reported_by || 'Admin'} · {relativeTime(r.created_at)}
                  {r.previous_review &&
                    ` · Reopened: previously marked ${REVIEW_LABEL[r.previous_review.status] || r.previous_review.status} by ${r.previous_review.by}`}
                </p>
              </div>
              {canJump && (
                <button
                  type="button"
                  className="v2-reports__jump"
                  onClick={() => onJump(r.offset_seconds)}
                  aria-label={`Jump to ${formatDuration(r.offset_seconds)} in the recording`}
                >
                  {formatDuration(r.offset_seconds)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
