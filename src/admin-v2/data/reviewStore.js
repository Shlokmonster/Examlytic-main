/**
 * Shared reviewer verdicts, keyed by attempt id, backed by the
 * `attempt_reviews` table (migration 20261129000600_review_queue.sql).
 * Used by the Review Queue and the Student Profile attempt review, so a
 * decision made in one shows up in the other.
 *
 * Same API as before: getReview / getReviewsVersion / setReview / subscribeReviews.
 * setReview is optimistic: the screen updates at once, the database write runs
 * in the background, and on failure the old verdict is restored and an error
 * is emitted (subscribeReviewErrors) so pages can show a toast.
 *
 *   setReview(id, { status: 'none' })                 -> reopen (admin_clear_review_v1)
 *   setReview(id, previousReview /* has at + by *\/)   -> undo   (admin_restore_review_v1)
 *   setReview(id, { status, note })                   -> decide (admin_set_review_v1)
 */
import supabase from '../../SupabaseClient';
import { rpc } from './db';
import { invalidate } from './useData';

const REVIEWS = new Map();
const listeners = new Set();
const errorListeners = new Set();
const inFlight = new Map(); // attemptId -> number of writes not finished yet
let version = 0;
let myName = null;

export const getReview = (attemptId) => REVIEWS.get(attemptId) || null;
export const getReviewsVersion = () => version;

function bump() {
  version += 1;
  listeners.forEach((fn) => fn());
}

async function currentAdminName() {
  if (myName) return myName;
  const { data } = await supabase.auth.getSession();
  const user = data?.session?.user;
  myName = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'You';
  return myName;
}
currentAdminName().catch(() => {});

/** Load verdicts from a fresh case list (skips attempts with a write still running). */
export function primeReviews(cases) {
  let changed = false;
  for (const c of cases) {
    if (inFlight.get(c.id)) continue;
    const next = c.review || null;
    const prev = REVIEWS.get(c.id) || null;
    if (JSON.stringify(next) === JSON.stringify(prev)) continue;
    if (next) REVIEWS.set(c.id, next);
    else REVIEWS.delete(c.id);
    changed = true;
  }
  if (changed) bump();
}

/** review = { status, note, by?, at?, reviewer_id? }; status 'none' removes the decision (reopen). */
export function setReview(attemptId, review) {
  const previous = REVIEWS.get(attemptId) || null;
  const isClear = !review || review.status === 'none';
  const isRestore = !isClear && Boolean(review.at) && 'reviewer_id' in review;

  // Optimistic update
  if (isClear) REVIEWS.delete(attemptId);
  else REVIEWS.set(attemptId, { by: myName || 'You', at: new Date().toISOString(), reviewer_id: null, ...review });
  bump();

  inFlight.set(attemptId, (inFlight.get(attemptId) || 0) + 1);
  const write = isClear
    ? rpc('admin_clear_review_v1', { p_attempt_id: attemptId })
    : isRestore
      ? rpc('admin_restore_review_v1', {
          p_attempt_id: attemptId,
          p_status: review.status,
          p_note: review.note || '',
          p_reviewer_id: review.reviewer_id,
          p_decided_at: review.at,
        })
      : rpc('admin_set_review_v1', { p_attempt_id: attemptId, p_status: review.status, p_note: review.note || '' });

  return write
    .then(() => true)
    .catch((err) => {
      if (previous) REVIEWS.set(attemptId, previous);
      else REVIEWS.delete(attemptId);
      bump();
      errorListeners.forEach((fn) => fn(err, attemptId));
      return false;
    })
    .finally(() => {
      inFlight.set(attemptId, inFlight.get(attemptId) - 1);
      if (!inFlight.get(attemptId)) inFlight.delete(attemptId);
      invalidate('reviews');
    });
}

export function subscribeReviews(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** fn(error, attemptId) when saving a verdict failed (the old verdict is already restored). */
export function subscribeReviewErrors(fn) {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}
