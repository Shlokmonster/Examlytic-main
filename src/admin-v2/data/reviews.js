/**
 * Admin v2 Review queue data layer (Supabase).
 *
 * A "case" is one FINISHED attempt (submitted / ended by proctor / time over)
 * whose proctoring needs a human decision:
 *  - flagged by an admin (Live Monitor "Flag for review", profile "Report incident"), or
 *  - any serious (danger) event, or 3+ suspicious events,
 * plus every attempt that already has a decision. Built by the RPC
 * admin_review_cases_v1 (migration 20261129000600_review_queue.sql), using the
 * event types and severities from ../utils/alerts so the rule has one source.
 * Verdicts live in ./reviewStore (attempt_reviews table), shared with Student Profile.
 * Event times (offset in the recording, duration, before_recording) come from
 * examlytic_attempt_events, migration 20261206000100_recording_aligned_events.sql.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { getReview, getReviewsVersion, primeReviews, subscribeReviews } from './reviewStore';
import { defineQuery, fetchCached, invalidate, useData } from './useData';
import { rpc } from './db';
import { getRoster } from './students';
import { ALERT_TYPES } from '../utils/alerts';
import { PRIORITY, mapCase } from './mappers/reviews';

export { PRIORITY };
export { flagBreakdown } from './mappers/reviews';

const ALERT_KEYS = Object.keys(ALERT_TYPES);
const DANGER_KEYS = ALERT_KEYS.filter((k) => ALERT_TYPES[k].severity === 'danger');
const POLL_MS = 30_000;

/** All cases (verdicts are primed into the shared store; read them with getReview). */
export const listReviewCases = defineQuery(
  async function listReviewCases() {
    const [rows, roster] = await Promise.all([
      rpc('admin_review_cases_v1', { p_types: ALERT_KEYS, p_danger_types: DANGER_KEYS, p_min_events: 3 }),
      // Class + roll number are a nice-to-have here: the queue still loads without them.
      fetchCached(getRoster).catch(() => new Map()),
    ]);
    const cases = (rows || []).map((row) => mapCase(row, roster.get(row.student_id)));
    primeReviews(cases);
    return cases;
  },
  { tags: ['reviews', 'attempts', 'students'], ttlMs: 20_000 },
);

/** Pending first by priority then newest; decided ones by decision time. */
export function sortCases(list) {
  return [...list].sort((a, b) => {
    if (!a.review && !b.review) {
      return PRIORITY[a.priority].rank - PRIORITY[b.priority].rank || new Date(b.flagged_at) - new Date(a.flagged_at);
    }
    return new Date(b.review?.at || 0) - new Date(a.review?.at || 0);
  });
}

/**
 * Cases with their current verdict; re-renders whenever a verdict changes anywhere.
 * While mounted, the list refreshes every 30s so newly finished flagged attempts appear.
 */
export function useReviewCases({ poll = true } = {}) {
  const query = useData(listReviewCases);
  const version = useSyncExternalStore(subscribeReviews, getReviewsVersion);
  const { refetch } = query;

  useEffect(() => {
    if (!poll) return undefined;
    const t = setInterval(() => refetch(), POLL_MS);
    return () => clearInterval(t);
  }, [poll, refetch]);

  const cases = useMemo(
    () => (query.data || []).map((c) => ({ ...c, review: getReview(c.id) })),
    // version: re-read verdicts when the store changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query.data, version],
  );
  return { cases, loading: query.loading, error: query.error, refetch };
}

/** Number of undecided cases (sidebar badge). Shares the cached case list. */
export function usePendingReviewCount() {
  const { cases, loading } = useReviewCases({ poll: false });
  return loading ? 0 : cases.filter((c) => !c.review).length;
}

/**
 * "Report incident": sends that attempt to the Review Queue with a note and an
 * optional time in the recording (seconds). A case that already had a verdict
 * is reopened. Resolves { reopened, previousReview: { status, by } | null }.
 */
export async function reportIncident(attemptId, note = '', offsetSeconds = null) {
  const result = await rpc('admin_report_incident_v1', {
    p_attempt_id: attemptId,
    p_note: note,
    p_offset_seconds: offsetSeconds,
  });
  invalidate('reviews');
  return { reopened: Boolean(result?.reopened), previousReview: result?.previous_review || null };
}
