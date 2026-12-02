-- ==============================================================================
-- Results & Analytics (admin v2).
--
-- Approved by the user on 2026-11-29 (Phase 7 plan):
--   * one row per finished attempt for the analytics widgets and CSV export
--   * per-question stats (correct rate, average marks) for question analysis
--   * "Release results" for exams whose results_visibility = 'after_release'
--     (students already see results through examlytic_result_json once
--     results_released_at is set)
-- All aggregation happens in the app (src/admin-v2/data/mappers/results.js) so
-- the rules have one tested source. Additive: three admin RPCs.
-- ==============================================================================

-- ---------- 1. Finished attempts, all exams or one ----------
CREATE OR REPLACE FUNCTION public.admin_result_rows_v1(p_exam_id UUID DEFAULT NULL, p_types TEXT[] DEFAULT '{}')
RETURNS TABLE (
  attempt_id UUID,
  exam_id UUID,
  exam_title TEXT,
  subject TEXT,
  exam_class TEXT,
  student_id UUID,
  user_name TEXT,
  email TEXT,
  class_name TEXT,
  roll_no TEXT,
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  duration_minutes INT,
  score NUMERIC,
  marks_obtained NUMERIC,
  marks_total NUMERIC,
  pass_percentage NUMERIC,
  grading_status TEXT,
  results_visibility TEXT,
  results_released_at TIMESTAMPTZ,
  events_count INT,
  review_status TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    s.attempt_id,
    s.exam_id,
    e.title,
    COALESCE(e.subject, ''),
    COALESCE(e.class_name, ''),
    s.student_id,
    COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1), 'Student'),
    COALESCE(u.email, ''),
    COALESCE(u.class_name, ''),
    COALESCE(u.roll_no, ''),
    s.started_at,
    s.finished_at,
    COALESCE(e.duration_minutes, 90),
    s.score,
    r.marks_obtained,
    r.marks_total,
    e.pass_percentage,
    COALESCE(r.grading_status, 'legacy'),
    COALESCE(e.results_visibility, 'immediate'),
    e.results_released_at,
    jsonb_array_length(s.events),
    rv.status
  FROM public.examlytic_attempt_summaries(NULL, COALESCE(p_types, '{}')) s
  JOIN public.exams e ON e.id = s.exam_id
  LEFT JOIN public.users u ON u.id = s.student_id
  LEFT JOIN public.exam_attempt_results r ON r.attempt_id = s.attempt_id
  LEFT JOIN public.attempt_reviews rv ON rv.attempt_id = s.attempt_id
  WHERE s.is_finished
    AND e.archived_at IS NULL
    AND (p_exam_id IS NULL OR s.exam_id = p_exam_id)
  ORDER BY s.started_at;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_result_rows_v1(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_result_rows_v1(UUID, TEXT[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_result_rows_v1(UUID, TEXT[]) TO authenticated, service_role;

-- ---------- 2. Per-question stats, all exams or one ----------
-- correct = full marks; pending = answered written question without marks yet.
-- Older attempts without stored results are graded on read (nothing is saved).
CREATE OR REPLACE FUNCTION public.admin_question_stats_v1(p_exam_id UUID DEFAULT NULL)
RETURNS TABLE (
  exam_id UUID,
  exam_title TEXT,
  subject TEXT,
  question_id TEXT,
  question_index INT,
  question TEXT,
  question_type TEXT,
  max_marks NUMERIC,
  attempts INT,
  answered INT,
  correct INT,
  pending INT,
  avg_awarded NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH finished AS (
    SELECT s.attempt_id, s.exam_id
    FROM public.examlytic_attempt_summaries(NULL, '{}') s
    JOIN public.exams e ON e.id = s.exam_id
    WHERE s.is_finished AND e.archived_at IS NULL
      AND (p_exam_id IS NULL OR s.exam_id = p_exam_id)
  ),
  results AS (
    SELECT f.exam_id, q.value AS res
    FROM finished f
    CROSS JOIN LATERAL jsonb_array_elements(public.examlytic_question_results(f.attempt_id)) q
  ),
  agg AS (
    SELECT
      r.exam_id,
      r.res->>'id' AS qid,
      count(*)::INT AS attempts,
      count(*) FILTER (WHERE (r.res->>'answered')::BOOLEAN IS TRUE)::INT AS answered,
      count(*) FILTER (WHERE (r.res->>'correct')::BOOLEAN IS TRUE)::INT AS correct,
      count(*) FILTER (WHERE (r.res->>'answered')::BOOLEAN IS TRUE
                         AND jsonb_typeof(r.res->'awarded') IS DISTINCT FROM 'number')::INT AS pending,
      round(avg((r.res->>'awarded')::NUMERIC) FILTER (WHERE jsonb_typeof(r.res->'awarded') = 'number'), 2) AS avg_awarded
    FROM results r
    GROUP BY r.exam_id, r.res->>'id'
  )
  SELECT
    e.id,
    e.title,
    COALESCE(e.subject, ''),
    COALESCE(NULLIF(q.value->>'id', ''), 'q-' || (q.ordinality - 1)),
    (q.ordinality - 1)::INT,
    COALESCE(q.value->>'question', ''),
    CASE WHEN COALESCE(q.value->>'type', 'mcq') = 'mcq' THEN 'mcq' ELSE 'written' END,
    CASE WHEN (q.value->>'marks') ~ '^[0-9]+(\.[0-9]+)?$' AND (q.value->>'marks')::NUMERIC > 0
         THEN (q.value->>'marks')::NUMERIC ELSE 1 END,
    a.attempts,
    a.answered,
    a.correct,
    a.pending,
    a.avg_awarded
  FROM public.exams e
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.questions) = 'array' THEN e.questions ELSE '[]'::JSONB END)
    WITH ORDINALITY q
  JOIN agg a ON a.exam_id = e.id AND a.qid = COALESCE(NULLIF(q.value->>'id', ''), 'q-' || (q.ordinality - 1))
  ORDER BY e.title, q.ordinality;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_question_stats_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_question_stats_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_question_stats_v1(UUID) TO authenticated, service_role;

-- ---------- 3. Release / hide results ----------
CREATE OR REPLACE FUNCTION public.admin_release_results_v1(p_exam_id UUID, p_released BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_visibility TEXT;
  v_at TIMESTAMPTZ;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT results_visibility INTO v_visibility FROM public.exams WHERE id = p_exam_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_visibility IS DISTINCT FROM 'after_release' THEN
    RAISE EXCEPTION 'RESULTS_NOT_RELEASABLE: this exam shows results %. Change "Results" to "After release" in the Exam Builder first.',
      CASE WHEN v_visibility = 'hidden' THEN 'to nobody' ELSE 'right after submitting' END
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.exams
  SET results_released_at = CASE WHEN p_released THEN now() ELSE NULL END
  WHERE id = p_exam_id
  RETURNING results_released_at INTO v_at;

  RETURN jsonb_build_object('released', v_at IS NOT NULL, 'released_at', v_at);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_release_results_v1(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_release_results_v1(UUID, BOOLEAN) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_release_results_v1(UUID, BOOLEAN) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
