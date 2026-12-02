-- ==============================================================================
-- Incident reports: notes in the Review Queue, reopen on a new report, and an
-- optional time in the recording.
--
-- Approved by the user on 2026-11-29:
--   * a report on an attempt that already has a verdict reopens it (Pending);
--     the old verdict is kept inside the report ("Previously marked Clean by ...")
--   * each report's note, who reported it and when reach the Review Queue and
--     the Student Profile
--   * optional "time in recording" so the marker sits at the reported moment
--
-- Additive: replaces examlytic_attempt_events (same signature, more fields) and
-- admin_report_incident_v1 (new optional parameter). No data is removed: a
-- reopened verdict is copied into the report's metadata first.
-- ==============================================================================

-- ---------- 1. Events now carry the report details ----------
-- Every event: { id, type, created_at, offset_seconds }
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
  ev AS (
    SELECT 'exam_flags:' || f.id AS id, f.flag_type AS type, f.timestamp AS at,
           CASE WHEN f.flag_type = 'PROCTOR_FLAGGED' THEN f.metadata END AS meta
    FROM public.exam_flags f, a
    WHERE (f.exam_attempt_id = a.id
           OR (f.exam_attempt_id IS NULL AND f.exam_id = a.exam_id AND f.user_id = a.student_id
               AND f.timestamp BETWEEN a.started_at - interval '1 minute' AND a.ended_at + interval '1 minute'))
      AND f.flag_type = ANY (p_types)
    UNION ALL
    SELECT 'exam_logs:' || l.id, l.event_type, l.created_at, NULL::JSONB
    FROM public.exam_logs l, a
    WHERE (l.exam_attempt_id = a.id
           OR (l.exam_attempt_id IS NULL AND l.student_id = a.student_id
               AND (l.exam_id = a.exam_id OR l.event_details->>'exam_id' = a.exam_id::TEXT)
               AND l.created_at BETWEEN a.started_at - interval '1 minute' AND a.ended_at + interval '1 minute'))
      AND l.event_type = ANY (p_types)
  ),
  shaped AS (
    SELECT ev.*,
           CASE WHEN (ev.meta->>'offset_seconds') ~ '^[0-9]{1,6}$' THEN (ev.meta->>'offset_seconds')::INT
                ELSE GREATEST(0, floor(EXTRACT(EPOCH FROM (ev.at - a.started_at))))::INT END AS offset_s,
           COALESCE(NULLIF(ru.user_name, ''), split_part(ru.email, '@', 1)) AS reporter
    FROM ev
    CROSS JOIN a
    LEFT JOIN public.users ru ON ev.meta IS NOT NULL AND ru.id::TEXT = ev.meta->>'by'
  )
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', s.id,
           'type', s.type,
           'created_at', s.at,
           'offset_seconds', s.offset_s,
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

-- ---------- 2. Report incident (Student Profile / Students page) ----------
-- Adds a PROCTOR_FLAGGED report with the note and optional time in the recording.
-- If the attempt already has a verdict, the case is reopened (back to Pending)
-- and that verdict is saved inside the report.
DROP FUNCTION IF EXISTS public.admin_report_incident_v1(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.admin_report_incident_v1(
  p_attempt_id UUID, p_note TEXT DEFAULT '', p_offset_seconds INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_previous JSONB;
  v_meta JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_offset_seconds IS NOT NULL AND (p_offset_seconds < 0 OR p_offset_seconds > 86400) THEN
    RAISE EXCEPTION 'Time in recording must be between 0:00 and 24:00:00' USING ERRCODE = '22023';
  END IF;

  SELECT id, exam_id, student_id INTO v_a FROM public.exam_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT jsonb_build_object(
           'status', r.status,
           'note', r.note,
           'by', COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1)),
           'decided_at', r.decided_at)
  INTO v_previous
  FROM public.attempt_reviews r
  LEFT JOIN public.users u ON u.id = r.reviewer_id
  WHERE r.attempt_id = p_attempt_id;

  v_meta := jsonb_strip_nulls(jsonb_build_object(
    'note', left(btrim(COALESCE(p_note, '')), 500),
    'by', auth.uid(),
    'source', 'report',
    'offset_seconds', p_offset_seconds,
    'previous_review', v_previous
  ));

  INSERT INTO public.exam_flags (exam_id, user_id, exam_attempt_id, flag_type, timestamp, metadata)
  VALUES (v_a.exam_id, v_a.student_id, v_a.id, 'PROCTOR_FLAGGED', now(), v_meta);

  IF v_previous IS NOT NULL THEN
    -- Reopen: the decision row goes, its content is now in the report above
    -- (search_path is pinned to public).
    DELETE FROM attempt_reviews WHERE attempt_id = p_attempt_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'reopened', v_previous IS NOT NULL, 'previous_review', v_previous);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_report_incident_v1(UUID, TEXT, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_report_incident_v1(UUID, TEXT, INT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_report_incident_v1(UUID, TEXT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_report_incident_v1(UUID, TEXT, INT) TO service_role;

NOTIFY pgrst, 'reload schema';
