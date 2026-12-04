/**
 * Admin v2 "Attempt insights" data (Review queue case + Student profile review).
 *
 * Reads:
 *   - RPC admin_attempt_summary_v1(p_attempt_id): counts, time away, typing,
 *     tamper signals and gaps, device / network, linked students, consent.
 *     Migration 20261208000100_exam_telemetry.sql (tables attempt_telemetry,
 *     attempt_consents).
 *   - exam_logs (COPY_CUT_PASTE, type paste): the text the student tried to
 *     paste (event_details.pasted_text, first 2,000 chars). Admins can read
 *     all logs (RLS "Allow users to read own logs or admins to read all").
 * Shaping: ./mappers/insights.js.
 */
import { db, isUuid, rpc, run } from './db';
import { defineQuery } from './useData';
import { mapAttemptInsights } from './mappers/insights.js';

export const getAttemptInsights = defineQuery(
  async function getAttemptInsights(attemptId) {
    if (!isUuid(attemptId)) return null;
    const [summary, pastes] = await Promise.all([
      rpc('admin_attempt_summary_v1', { p_attempt_id: attemptId }),
      // The pasted text is a nice-to-have: the panel still loads without it.
      run(
        db
          .from('exam_logs')
          .select('id, created_at, event_details')
          .eq('exam_attempt_id', attemptId)
          .eq('event_type', 'COPY_CUT_PASTE')
          .order('created_at', { ascending: true })
          .limit(50),
      ).catch(() => []),
    ]);
    return mapAttemptInsights(summary, pastes);
  },
  { tags: ['attempts'], ttlMs: 30_000 },
);
