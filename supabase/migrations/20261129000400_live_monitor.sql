-- ==============================================================================
-- Live Monitor (admin v2): live exams, sessions, alert history, and proctor
-- actions (warn / message / flag / end exam).
--
-- Approved by the user on 2026-11-29 (Phase 4: Warn + End exam really work,
-- connection badge, Expired tab).
--
-- Additive. New table: proctor_messages (what the proctor sends to a student
-- during the exam; the student's exam page listens to it via Realtime).
-- ==============================================================================

-- ---------- 1. Proctor -> student messages ----------
CREATE TABLE IF NOT EXISTS public.proctor_messages (
  id BIGSERIAL PRIMARY KEY,
  attempt_id UUID NOT NULL REFERENCES public.exam_attempts(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL,
  student_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('warning', 'message', 'terminated')),
  body TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_proctor_messages_attempt ON public.proctor_messages (attempt_id, created_at);

ALTER TABLE public.proctor_messages ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'proctor_messages'
                 AND policyname = 'Students read their own proctor messages') THEN
    CREATE POLICY "Students read their own proctor messages" ON public.proctor_messages
      FOR SELECT TO authenticated USING (student_id = auth.uid() OR public.examlytic_is_admin());
  END IF;
END $$;

REVOKE ALL ON public.proctor_messages FROM anon;
REVOKE ALL ON public.proctor_messages FROM authenticated;
GRANT SELECT ON public.proctor_messages TO authenticated;
GRANT ALL ON public.proctor_messages TO service_role;

-- The student's exam page subscribes to its own rows (RLS applies to Realtime).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'proctor_messages') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.proctor_messages;
  END IF;
END $$;

-- ---------- 2. Live exams (exams with recent or open sessions) ----------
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
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH recent AS (
    SELECT a.exam_id,
           count(*) AS students,
           count(*) FILTER (WHERE a.submitted_at IS NULL AND a.status IN ('in_progress', 'interrupted')
                              AND a.started_at + make_interval(mins => COALESCE(e.duration_minutes, 90) + 1) > now()) AS active,
           min(a.started_at) AS first_start
    FROM public.exam_attempts a
    JOIN public.exams e ON e.id = a.exam_id
    WHERE a.status <> 'abandoned'
      AND (a.started_at > now() - interval '24 hours'
           OR (a.submitted_at IS NULL AND a.status IN ('in_progress', 'interrupted')))
    GROUP BY a.exam_id
  )
  SELECT e.id, e.title, COALESCE(e.class_name, ''), e.code, COALESCE(e.duration_minutes, 90),
         COALESCE(r.first_start, e.start_at, now()), e.start_at, e.end_at,
         COALESCE(r.students, 0)::INT, COALESCE(r.active, 0)::INT
  FROM public.exams e
  LEFT JOIN recent r ON r.exam_id = e.id
  WHERE e.archived_at IS NULL
    AND (r.exam_id IS NOT NULL
         OR e.id = p_include_exam_id
         OR (e.status = 'published' AND e.start_at IS NOT NULL AND e.start_at <= now()
             AND (e.end_at IS NULL OR e.end_at > now())))
  ORDER BY COALESCE(r.active, 0) DESC, COALESCE(r.students, 0) DESC, e.title;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_live_exams_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_live_exams_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_live_exams_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_live_exams_v1(UUID) TO service_role;

-- ---------- 3. Sessions of one exam (polled every few seconds) ----------
-- status: in_progress | interrupted (no heartbeat for 45s) | expired | completed | terminated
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
    (CASE
      WHEN a.status = 'terminated' THEN 'terminated'
      WHEN a.submitted_at IS NOT NULL OR a.status = 'completed' THEN 'completed'
      WHEN a.status = 'expired' THEN 'expired'
      WHEN a.started_at + make_interval(mins => v_duration + 1) < now() THEN 'expired'
      WHEN a.last_heartbeat_at < now() - interval '45 seconds' THEN 'interrupted'
      ELSE 'in_progress'
    END)::TEXT,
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
    AND a.status <> 'abandoned'
    AND (a.started_at > now() - interval '24 hours'
         OR (a.submitted_at IS NULL AND a.status IN ('in_progress', 'interrupted')))
  ORDER BY a.started_at;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_live_sessions_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_live_sessions_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_live_sessions_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_live_sessions_v1(UUID) TO service_role;

-- ---------- 4. Alert history for one exam (AI flags + browser events) ----------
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
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH attempts AS (
    SELECT a.id, a.student_id, a.started_at FROM public.exam_attempts a
    WHERE a.exam_id = p_exam_id AND a.status <> 'abandoned'
      AND (a.started_at > now() - interval '24 hours'
           OR (a.submitted_at IS NULL AND a.status IN ('in_progress', 'interrupted')))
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

-- ---------- 5. Proctor actions ----------
-- Warn / message: the student sees it immediately (Realtime) and it is logged.
CREATE OR REPLACE FUNCTION public.admin_send_proctor_message_v1(p_attempt_id UUID, p_kind TEXT, p_body TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_body TEXT := left(btrim(COALESCE(p_body, '')), 500);
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('warning', 'message') THEN
    RAISE EXCEPTION 'Invalid message kind' USING ERRCODE = '22023';
  END IF;

  SELECT id, exam_id, student_id, submitted_at, status INTO v_a FROM public.exam_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_a.submitted_at IS NOT NULL OR v_a.status NOT IN ('in_progress', 'interrupted') THEN
    RAISE EXCEPTION 'This student is no longer taking the exam' USING ERRCODE = 'P0001';
  END IF;

  IF v_body = '' THEN
    v_body := CASE WHEN p_kind = 'warning'
      THEN 'Your proctor has flagged suspicious activity. Please keep your eyes on the screen and stay in the exam window.'
      ELSE 'Message from your proctor.' END;
  END IF;

  INSERT INTO public.proctor_messages (attempt_id, exam_id, student_id, kind, body, created_by)
  VALUES (v_a.id, v_a.exam_id, v_a.student_id, p_kind, v_body, auth.uid());

  INSERT INTO public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details)
  VALUES (v_a.id, v_a.exam_id, v_a.student_id,
          CASE WHEN p_kind = 'warning' THEN 'PROCTOR_WARNING' ELSE 'PROCTOR_MESSAGE' END,
          jsonb_build_object('message', v_body, 'by', auth.uid(), 'exam_id', v_a.exam_id));

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_send_proctor_message_v1(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_send_proctor_message_v1(UUID, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_send_proctor_message_v1(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_send_proctor_message_v1(UUID, TEXT, TEXT) TO service_role;

-- Flag for review: adds a PROCTOR_FLAGGED flag (shows in Review Queue later).
CREATE OR REPLACE FUNCTION public.admin_flag_attempt_v1(p_attempt_id UUID, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT id, exam_id, student_id INTO v_a FROM public.exam_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.exam_flags (exam_id, user_id, exam_attempt_id, flag_type, timestamp, metadata)
  VALUES (v_a.exam_id, v_a.student_id, v_a.id, 'PROCTOR_FLAGGED', now(),
          jsonb_build_object('note', left(COALESCE(p_note, ''), 500), 'by', auth.uid()));

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_flag_attempt_v1(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_flag_attempt_v1(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_flag_attempt_v1(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_flag_attempt_v1(UUID, TEXT) TO service_role;

-- End exam: submits the student's saved answers, marks the attempt
-- 'terminated', stores the result and tells the student's page.
CREATE OR REPLACE FUNCTION public.admin_terminate_attempt_v1(p_attempt_id UUID, p_reason TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_reason TEXT := left(btrim(COALESCE(p_reason, '')), 500);
  v_grade JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.exam_id, a.student_id, a.submitted_at, a.status, a.answers, e.questions
  INTO v_a
  FROM public.exam_attempts a JOIN public.exams e ON e.id = a.exam_id
  WHERE a.id = p_attempt_id
  FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_a.submitted_at IS NOT NULL OR v_a.status IN ('completed', 'terminated') THEN
    RETURN jsonb_build_object('success', false, 'error', 'ALREADY_FINISHED', 'status', v_a.status);
  END IF;

  IF v_reason = '' THEN
    v_reason := 'Your exam was ended by the proctor.';
  END IF;

  v_grade := public.examlytic_grade_answers(v_a.questions, v_a.answers);

  UPDATE public.exam_attempts
  SET status = 'terminated',
      submitted_at = v_now,
      completed_at = v_now,
      last_heartbeat_at = v_now,
      stream_status = 'STREAM_DISCONNECTED'
  WHERE id = p_attempt_id;

  PERFORM public.examlytic_store_attempt_result(p_attempt_id, v_grade);

  INSERT INTO public.proctor_messages (attempt_id, exam_id, student_id, kind, body, created_by)
  VALUES (v_a.id, v_a.exam_id, v_a.student_id, 'terminated', v_reason, auth.uid());

  INSERT INTO public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details)
  VALUES (v_a.id, v_a.exam_id, v_a.student_id, 'PROCTOR_TERMINATED',
          jsonb_build_object('reason', v_reason, 'by', auth.uid(), 'exam_id', v_a.exam_id));

  RETURN jsonb_build_object('success', true, 'status', 'terminated',
                            'pending_count', (v_grade->>'pending_count')::INT);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_terminate_attempt_v1(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_terminate_attempt_v1(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_terminate_attempt_v1(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_terminate_attempt_v1(UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
