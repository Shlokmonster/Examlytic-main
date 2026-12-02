-- ==============================================================================
-- Review Queue (admin v2): real cases + saved verdicts.
--
-- Approved by the user on 2026-11-29:
--   * a case = a FINISHED attempt (submitted / ended by proctor / time over) that
--     was flagged by an admin (Live Monitor "Flag for review" or profile
--     "Report incident" -> PROCTOR_FLAGGED), or has any serious (danger) event,
--     or 3+ suspicious events. Same rule and weights as the page's mock.
--   * proctor-flagged attempts appear only after the student finishes
--   * "Cheating confirmed" is a label only (score unchanged)
--
-- Event type lists are passed in from src/admin-v2/utils/alerts.js so the rule
-- has one source of truth (unknown types such as PROCTOR_MESSAGE never count).
-- Additive: new table attempt_reviews + admin RPCs.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.attempt_reviews (
  attempt_id UUID PRIMARY KEY REFERENCES public.exam_attempts(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('clean', 'suspicious', 'cheating')),
  note TEXT NOT NULL DEFAULT '',
  reviewer_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.attempt_reviews ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'attempt_reviews'
                 AND policyname = 'Admins can read reviews') THEN
    CREATE POLICY "Admins can read reviews" ON public.attempt_reviews
      FOR SELECT TO authenticated USING (public.examlytic_is_admin());
  END IF;
END $$;

REVOKE ALL ON public.attempt_reviews FROM anon;
REVOKE ALL ON public.attempt_reviews FROM authenticated;
GRANT SELECT ON public.attempt_reviews TO authenticated;
GRANT ALL ON public.attempt_reviews TO service_role;

-- ---------- Events of one attempt (AI flags + browser events + proctor flags) ----------
-- offset_seconds = event time - attempt start (the recording starts with the exam).
-- Legacy rows without an attempt id are matched by exam + student + time window.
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
    SELECT 'exam_flags:' || f.id AS id, f.flag_type AS type, f.timestamp AS at
    FROM public.exam_flags f, a
    WHERE (f.exam_attempt_id = a.id
           OR (f.exam_attempt_id IS NULL AND f.exam_id = a.exam_id AND f.user_id = a.student_id
               AND f.timestamp BETWEEN a.started_at - interval '1 minute' AND a.ended_at + interval '1 minute'))
      AND f.flag_type = ANY (p_types)
    UNION ALL
    SELECT 'exam_logs:' || l.id, l.event_type, l.created_at
    FROM public.exam_logs l, a
    WHERE (l.exam_attempt_id = a.id
           OR (l.exam_attempt_id IS NULL AND l.student_id = a.student_id
               AND (l.exam_id = a.exam_id OR l.event_details->>'exam_id' = a.exam_id::TEXT)
               AND l.created_at BETWEEN a.started_at - interval '1 minute' AND a.ended_at + interval '1 minute'))
      AND l.event_type = ANY (p_types)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', ev.id,
           'type', ev.type,
           'created_at', ev.at,
           'offset_seconds', GREATEST(0, floor(EXTRACT(EPOCH FROM (ev.at - a.started_at))))::INT
         ) ORDER BY ev.at), '[]'::JSONB)
  FROM ev, a;
$$;

REVOKE ALL ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_attempt_events(UUID, TEXT[]) TO service_role;

-- ---------- Cases ----------
CREATE OR REPLACE FUNCTION public.admin_review_cases_v1(p_types TEXT[], p_danger_types TEXT[], p_min_events INT DEFAULT 3)
RETURNS TABLE (
  attempt_id UUID,
  student_id UUID,
  user_name TEXT,
  email TEXT,
  user_avatar TEXT,
  class_name TEXT,
  exam_id UUID,
  exam_title TEXT,
  subject TEXT,
  attempt_status TEXT,
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  duration_minutes INT,
  score NUMERIC,
  recording_url TEXT,
  recording_duration NUMERIC,
  events JSONB,
  review_status TEXT,
  review_note TEXT,
  reviewer_id UUID,
  reviewer_name TEXT,
  decided_at TIMESTAMPTZ
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH finished AS (
    SELECT t.*, e.title, e.subject AS exam_subject, e.class_name AS exam_class, COALESCE(e.duration_minutes, 90) AS dur
    FROM public.exam_attempts t
    JOIN public.exams e ON e.id = t.exam_id
    WHERE t.status <> 'abandoned'
      AND (t.submitted_at IS NOT NULL OR t.status IN ('completed', 'terminated', 'expired'))
  ),
  withev AS (
    SELECT f.*, public.examlytic_attempt_events(f.id, p_types) AS evs FROM finished f
  )
  SELECT
    w.id, w.student_id,
    COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1), 'Student'),
    u.email, u.user_avatar,
    COALESCE(w.exam_class, ''),
    w.exam_id, w.title, COALESCE(w.exam_subject, ''),
    w.status::TEXT, w.started_at, COALESCE(w.submitted_at, w.completed_at), w.dur,
    COALESCE(r.score_pct, w.score),
    w.recording_url, w.recording_duration,
    w.evs,
    rv.status, rv.note, rv.reviewer_id,
    COALESCE(NULLIF(ru.user_name, ''), split_part(ru.email, '@', 1)),
    rv.decided_at
  FROM withev w
  LEFT JOIN public.users u ON u.id = w.student_id
  LEFT JOIN public.exam_attempt_results r ON r.attempt_id = w.id
  LEFT JOIN public.attempt_reviews rv ON rv.attempt_id = w.id
  LEFT JOIN public.users ru ON ru.id = rv.reviewer_id
  WHERE rv.attempt_id IS NOT NULL                                      -- decided cases stay listed
     OR jsonb_array_length(w.evs) >= COALESCE(p_min_events, 3)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(w.evs) x
                WHERE x->>'type' = 'PROCTOR_FLAGGED' OR x->>'type' = ANY (p_danger_types))
  ORDER BY COALESCE(w.submitted_at, w.completed_at, w.started_at) DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_cases_v1(TEXT[], TEXT[], INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_review_cases_v1(TEXT[], TEXT[], INT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_review_cases_v1(TEXT[], TEXT[], INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_review_cases_v1(TEXT[], TEXT[], INT) TO service_role;

-- ---------- Verdicts ----------
CREATE OR REPLACE FUNCTION public.admin_set_review_v1(p_attempt_id UUID, p_status TEXT, p_note TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.attempt_reviews%ROWTYPE;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('clean', 'suspicious', 'cheating') THEN
    RAISE EXCEPTION 'Invalid review status' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.exam_attempts WHERE id = p_attempt_id) THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.attempt_reviews AS r (attempt_id, status, note, reviewer_id, decided_at, updated_at)
  VALUES (p_attempt_id, p_status, left(COALESCE(p_note, ''), 2000), auth.uid(), now(), now())
  ON CONFLICT (attempt_id) DO UPDATE SET
    status = EXCLUDED.status,
    note = EXCLUDED.note,
    reviewer_id = EXCLUDED.reviewer_id,
    decided_at = EXCLUDED.decided_at,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('status', v_row.status, 'note', v_row.note, 'reviewer_id', v_row.reviewer_id, 'decided_at', v_row.decided_at);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_review_v1(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_set_review_v1(UUID, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_set_review_v1(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_review_v1(UUID, TEXT, TEXT) TO service_role;

-- Reopen: back to Pending.
CREATE OR REPLACE FUNCTION public.admin_clear_review_v1(p_attempt_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  -- Reviews are decisions, not evidence: reopening removes only this
  -- attempt's decision row (search_path is pinned to public).
  DELETE FROM attempt_reviews WHERE attempt_id = p_attempt_id;
  RETURN jsonb_build_object('cleared', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_clear_review_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_clear_review_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_clear_review_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_clear_review_v1(UUID) TO service_role;

-- Undo: put back the exact previous verdict (original reviewer and time).
CREATE OR REPLACE FUNCTION public.admin_restore_review_v1(
  p_attempt_id UUID, p_status TEXT, p_note TEXT, p_reviewer_id UUID, p_decided_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('clean', 'suspicious', 'cheating') THEN
    RAISE EXCEPTION 'Invalid review status' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.attempt_reviews AS r (attempt_id, status, note, reviewer_id, decided_at, updated_at)
  VALUES (p_attempt_id, p_status, left(COALESCE(p_note, ''), 2000), p_reviewer_id, COALESCE(p_decided_at, now()), now())
  ON CONFLICT (attempt_id) DO UPDATE SET
    status = EXCLUDED.status,
    note = EXCLUDED.note,
    reviewer_id = EXCLUDED.reviewer_id,
    decided_at = EXCLUDED.decided_at,
    updated_at = now();

  RETURN jsonb_build_object('restored', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_restore_review_v1(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_restore_review_v1(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_restore_review_v1(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_restore_review_v1(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) TO service_role;

-- Report incident (Student Profile): same as Live Monitor "Flag for review".
CREATE OR REPLACE FUNCTION public.admin_report_incident_v1(p_attempt_id UUID, p_note TEXT DEFAULT '')
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN public.admin_flag_attempt_v1(p_attempt_id, COALESCE(NULLIF(btrim(p_note), ''), 'Incident reported by admin'));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_report_incident_v1(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_report_incident_v1(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_report_incident_v1(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_report_incident_v1(UUID, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
