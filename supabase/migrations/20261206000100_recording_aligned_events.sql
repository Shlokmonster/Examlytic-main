-- ==============================================================================
-- Phase 2 (ISSUES.md M2): review markers line up with the recording.
--
-- Replaces examlytic_attempt_events (same signature, same fields + new ones).
-- Callers: admin_review_cases_v1, admin_student_attempts_v1.
--
-- Before: offset = server insert time - exam_attempts.started_at. The screen
-- recording starts later (after the share picker and the recorder's own
-- picker), so every marker was early by that gap (often 10-20 s).
--
-- Now:
--   * Event time = when it happened on the student's computer:
--       exam_flags.timestamp (set to the episode's real start by the client), or
--       exam_logs.event_details.client_timestamp, used only when it is within
--       10 minutes before / 5 seconds after the server insert time (else the
--       insert time).
--   * Offset = event time - the attempt's latest RECORDING_STARTED log
--     (same clock: both are the student's computer, so a wrong computer clock
--     cancels out). Attempts without one (older attempts) keep the old
--     attempt-start base.
--   * Events before the recording started get offset 0 and before_recording.
--   * duration_seconds: webcam episodes (PROCTOR_EPISODE_ENDED with the same
--     episode_id) and tab switches (the WINDOW_FOCUS that reports the same
--     left_at) say how long they lasted.
--
-- Read-only, additive. New helper: examlytic_safe_ts (text -> timestamptz or
-- NULL, so a malformed client value can't break the review pages).
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.examlytic_safe_ts(p_value TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_value IS NULL OR p_value !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::TIMESTAMPTZ;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.examlytic_safe_ts(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_safe_ts(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_safe_ts(TEXT) TO authenticated, service_role;

-- Every event: { id, type, created_at, offset_seconds }
--   + duration_seconds (episodes, tab switches), before_recording (true when
--     it happened before the recording started)
-- Admin reports (PROCTOR_FLAGGED) also: note, reported_by, previous_review
--   offset_seconds = the reported time in the recording when one was given.
CREATE OR REPLACE FUNCTION public.examlytic_attempt_events(p_attempt_id UUID, p_types TEXT[])
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH a AS (
    SELECT t.id, t.exam_id, t.student_id, t.started_at,
           COALESCE(t.submitted_at, t.started_at + make_interval(mins => COALESCE(e.duration_minutes, 90))) AS ended_at
    FROM public.exam_attempts t JOIN public.exams e ON e.id = t.exam_id
    WHERE t.id = p_attempt_id
  ),
  -- exam_logs of this attempt with their occurrence time.
  logs AS (
    SELECT l.id, l.event_type, l.created_at, l.event_details,
           CASE WHEN c.ts BETWEEN l.created_at - interval '10 minutes' AND l.created_at + interval '5 seconds'
                THEN c.ts ELSE l.created_at END AS at
    FROM public.exam_logs l
    CROSS JOIN a
    CROSS JOIN LATERAL (SELECT public.examlytic_safe_ts(l.event_details->>'client_timestamp') AS ts) c
    WHERE l.exam_attempt_id = a.id
       OR (l.exam_attempt_id IS NULL AND l.student_id = a.student_id
           AND (l.exam_id = a.exam_id OR l.event_details->>'exam_id' = a.exam_id::TEXT)
           AND l.created_at BETWEEN a.started_at - interval '1 minute' AND a.ended_at + interval '1 minute')
  ),
  rec AS (
    SELECT max(at) AS started_at FROM logs WHERE event_type = 'RECORDING_STARTED'
  ),
  base AS (
    SELECT COALESCE(rec.started_at, a.started_at) AS at, rec.started_at IS NOT NULL AS from_recording
    FROM a CROSS JOIN rec
  ),
  ev AS (
    SELECT 'exam_flags:' || f.id AS id, f.flag_type AS type, f.timestamp AS at,
           CASE WHEN f.flag_type = 'PROCTOR_FLAGGED' THEN f.metadata END AS meta,
           (SELECT max((ep.event_details->>'duration_ms')::NUMERIC)
              FROM logs ep
             WHERE ep.event_type = 'PROCTOR_EPISODE_ENDED'
               AND f.metadata->>'episode_id' IS NOT NULL
               AND ep.event_details->>'episode_id' = f.metadata->>'episode_id'
               AND (ep.event_details->>'duration_ms') ~ '^[0-9]{1,9}(\.[0-9]+)?$') AS duration_ms
    FROM public.exam_flags f, a
    WHERE (f.exam_attempt_id = a.id
           OR (f.exam_attempt_id IS NULL AND f.exam_id = a.exam_id AND f.user_id = a.student_id
               AND f.timestamp BETWEEN a.started_at - interval '1 minute' AND a.ended_at + interval '1 minute'))
      AND f.flag_type = ANY (p_types)
    UNION ALL
    SELECT 'exam_logs:' || l.id, l.event_type, l.at, NULL::JSONB,
           CASE WHEN l.event_type = 'TAB_SWITCH' AND l.event_details->>'left_at' IS NOT NULL THEN
             (SELECT min((r.event_details->>'away_ms')::NUMERIC)
                FROM logs r
               WHERE r.event_type = 'WINDOW_FOCUS'
                 AND r.event_details->>'left_at' = l.event_details->>'left_at'
                 AND (r.event_details->>'away_ms') ~ '^[0-9]{1,9}(\.[0-9]+)?$')
           END
    FROM logs l
    WHERE l.event_type = ANY (p_types)
  ),
  shaped AS (
    SELECT ev.*,
           CASE WHEN (ev.meta->>'offset_seconds') ~ '^[0-9]{1,6}$' THEN (ev.meta->>'offset_seconds')::INT
                ELSE GREATEST(0, floor(EXTRACT(EPOCH FROM (ev.at - base.at))))::INT END AS offset_s,
           NOT COALESCE((ev.meta->>'offset_seconds') ~ '^[0-9]{1,6}$', FALSE) AS computed,
           base.from_recording AND ev.at < base.at AS before_rec,
           COALESCE(NULLIF(ru.user_name, ''), split_part(ru.email, '@', 1)) AS reporter
    FROM ev
    CROSS JOIN base
    LEFT JOIN public.users ru ON ev.meta IS NOT NULL AND ru.id::TEXT = ev.meta->>'by'
  )
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', s.id,
           'type', s.type,
           'created_at', s.at,
           'offset_seconds', s.offset_s,
           'duration_seconds', CASE WHEN s.duration_ms > 0 THEN round(s.duration_ms / 1000.0, 1) END,
           'before_recording', CASE WHEN s.before_rec AND s.computed THEN TRUE END,
           'note', NULLIF(btrim(s.meta->>'note'), ''),
           'reported_by', s.reporter,
           'previous_review', s.meta->'previous_review'
         )) ORDER BY s.offset_s, s.at), '[]'::JSONB)
  FROM shaped s;
$$;
REVOKE ALL ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) TO service_role;

NOTIFY pgrst, 'reload schema';
