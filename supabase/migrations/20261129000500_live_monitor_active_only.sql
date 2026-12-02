-- ==============================================================================
-- Live Monitor shows ONLY students who are taking the exam right now.
--
-- User feedback 2026-11-29: finished students (submitted / ended by proctor /
-- time over) must not appear on the live page, and the exam dropdown lists
-- only exams that are running now. Finished attempts are seen in Students /
-- Results instead.
--
-- "Active" attempt = not submitted, status in_progress/interrupted, and still
-- within its time (started_at + duration + 1 min grace).
-- Same function signatures as 20261129000400 (CREATE OR REPLACE).
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.admin_live_exams_v1(p_include_exam_id UUID DEFAULT NULL)
RETURNS TABLE (
  id UUID,
  title TEXT,
  class_name TEXT,
  code TEXT,
  duration_minutes INT,
  started_at TIMESTAMPTZ,
  start_at TIMESTAMPTZ,
  end_at TIMESTAMPTZ,
  students INT,
  active INT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  -- p_include_exam_id is kept for compatibility; exams without active
  -- students are not listed (the page shows "nothing running" instead).
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH active AS (
    SELECT a.exam_id, count(*) AS n, min(a.started_at) AS first_start
    FROM public.exam_attempts a
    JOIN public.exams e ON e.id = a.exam_id
    WHERE a.submitted_at IS NULL
      AND a.status IN ('in_progress', 'interrupted')
      AND a.started_at + make_interval(mins => COALESCE(e.duration_minutes, 90) + 1) > now()
    GROUP BY a.exam_id
  )
  SELECT e.id, e.title, COALESCE(e.class_name, ''), e.code, COALESCE(e.duration_minutes, 90),
         act.first_start, e.start_at, e.end_at, act.n::INT, act.n::INT
  FROM public.exams e
  JOIN active act ON act.exam_id = e.id
  WHERE e.archived_at IS NULL
  ORDER BY act.n DESC, e.title;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_live_exams_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_live_exams_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_live_exams_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_live_exams_v1(UUID) TO service_role;

-- status: in_progress | interrupted (no heartbeat for 45s)
CREATE OR REPLACE FUNCTION public.admin_live_sessions_v1(p_exam_id UUID)
RETURNS TABLE (
  id UUID,
  exam_id UUID,
  student_id UUID,
  user_name TEXT,
  email TEXT,
  user_avatar TEXT,
  status TEXT,
  stream_status TEXT,
  started_at TIMESTAMPTZ,
  last_heartbeat_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  flags_count INT,
  events_count INT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_duration INT;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(duration_minutes, 90) INTO v_duration FROM public.exams WHERE exams.id = p_exam_id;

  RETURN QUERY
  SELECT
    a.id, a.exam_id, a.student_id,
    COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1), 'Student'),
    u.email, u.user_avatar,
    (CASE WHEN a.last_heartbeat_at < now() - interval '45 seconds' THEN 'interrupted' ELSE 'in_progress' END)::TEXT,
    a.stream_status::TEXT,
    a.started_at, a.last_heartbeat_at, a.submitted_at,
    (SELECT count(*) FROM public.exam_flags f
      WHERE f.exam_attempt_id = a.id
         OR (f.exam_attempt_id IS NULL AND f.exam_id = a.exam_id AND f.user_id = a.student_id
             AND f.timestamp >= a.started_at))::INT,
    (SELECT count(*) FROM public.exam_logs l
      WHERE l.exam_attempt_id = a.id
        AND l.event_type IN ('TAB_SWITCH', 'FULLSCREEN_EXIT', 'SCREEN_SHARE_STOPPED', 'COPY_CUT_PASTE'))::INT
  FROM public.exam_attempts a
  LEFT JOIN public.users u ON u.id = a.student_id
  WHERE a.exam_id = p_exam_id
    AND a.submitted_at IS NULL
    AND a.status IN ('in_progress', 'interrupted')
    AND a.started_at + make_interval(mins => v_duration + 1) > now()
  ORDER BY a.started_at;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_live_sessions_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_live_sessions_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_live_sessions_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_live_sessions_v1(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_exam_alerts_v1(p_exam_id UUID, p_types TEXT[], p_limit INT DEFAULT 200)
RETURNS TABLE (
  id TEXT,
  exam_id UUID,
  attempt_id UUID,
  student_id UUID,
  user_name TEXT,
  type TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_duration INT;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(duration_minutes, 90) INTO v_duration FROM public.exams WHERE exams.id = p_exam_id;

  RETURN QUERY
  WITH attempts AS (
    SELECT a.id FROM public.exam_attempts a
    WHERE a.exam_id = p_exam_id
      AND a.submitted_at IS NULL
      AND a.status IN ('in_progress', 'interrupted')
      AND a.started_at + make_interval(mins => v_duration + 1) > now()
  ),
  events AS (
    SELECT 'exam_flags:' || f.id AS eid, f.exam_attempt_id AS att, f.user_id AS sid, f.flag_type AS etype, f.timestamp AS at
    FROM public.exam_flags f
    WHERE f.exam_attempt_id IN (SELECT attempts.id FROM attempts)
      AND (p_types IS NULL OR f.flag_type = ANY (p_types))
    UNION ALL
    SELECT 'exam_logs:' || l.id, l.exam_attempt_id, l.student_id, l.event_type, l.created_at
    FROM public.exam_logs l
    WHERE l.exam_attempt_id IN (SELECT attempts.id FROM attempts)
      AND (p_types IS NULL OR l.event_type = ANY (p_types))
  )
  SELECT ev.eid, p_exam_id, ev.att, ev.sid,
         COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1), 'Student'),
         ev.etype, ev.at
  FROM events ev
  LEFT JOIN public.users u ON u.id = ev.sid
  ORDER BY ev.at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_exam_alerts_v1(UUID, TEXT[], INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_exam_alerts_v1(UUID, TEXT[], INT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_exam_alerts_v1(UUID, TEXT[], INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_exam_alerts_v1(UUID, TEXT[], INT) TO service_role;

NOTIFY pgrst, 'reload schema';
