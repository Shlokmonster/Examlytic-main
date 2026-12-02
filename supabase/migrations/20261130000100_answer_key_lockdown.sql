-- ==============================================================================
-- Phase 11 security: answer keys never leave the database directly.
--
-- Approved by the user on 2026-11-30:
--   * nobody can read exams.questions straight from the table any more
--     (column privilege); questions are only reachable through functions:
--       - students: get_student_exam_questions_v1 (no answers, during an
--         attempt; unchanged) and get_my_answer_sheet_v1 (after submitting;
--         the correct answers only when results are visible to them)
--       - admins:   admin_get_exam_v1 (Exam Builder, duplicate, bank import)
--   * admin_list_exams_v1 also returns access_mode (Open / Assigned badge)
--   * handle_new_user / is_admin get a pinned search_path
-- Writes are unchanged: admins still insert / update exams under RLS.
-- NOTE for future migrations: a new column on public.exams must be added to
-- the GRANT SELECT list below, or clients can't read it.
-- ==============================================================================

-- ---------- 1. Column privileges: everything except questions ----------
REVOKE SELECT ON public.exams FROM anon;
REVOKE SELECT ON public.exams FROM authenticated;
GRANT SELECT (
  id, title, subject, duration_minutes, support_email, instructions, created_by, created_at,
  is_active, status, code, class_name, start_at, end_at, archived_at, updated_at,
  pass_percentage, results_visibility, results_released_at, access_mode, access_classes
) ON public.exams TO authenticated;

-- ---------- 2. Admins: one exam with its questions ----------
CREATE OR REPLACE FUNCTION public.admin_get_exam_v1(p_exam_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  SELECT to_jsonb(e) INTO v_exam FROM public.exams e WHERE e.id = p_exam_id;
  RETURN v_exam; -- NULL when not found
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_exam_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_get_exam_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_get_exam_v1(UUID) TO authenticated, service_role;

-- ---------- 3. Students: their answer sheet after submitting ----------
-- The caller's latest finished attempt of the exam: score / pass info from
-- examlytic_result_json (which already respects results_visibility), every
-- question with their answer, and - only when the result is visible - the
-- correct answer, the marks awarded and feedback. NULL when they haven't
-- finished this exam.
CREATE OR REPLACE FUNCTION public.get_my_answer_sheet_v1(p_exam_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_result JSONB;
  v_visible BOOLEAN;
  v_results JSONB;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT t.id, t.answers, e.questions INTO v_a
  FROM public.exam_attempts t JOIN public.exams e ON e.id = t.exam_id
  WHERE t.exam_id = p_exam_id
    AND t.student_id = auth.uid()
    AND (t.submitted_at IS NOT NULL OR t.status IN ('completed', 'terminated', 'expired'))
  ORDER BY COALESCE(t.submitted_at, t.created_at) DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_result := public.examlytic_result_json(v_a.id, TRUE);
  v_visible := COALESCE((v_result->>'result_visible')::BOOLEAN, FALSE);
  v_results := public.examlytic_question_results(v_a.id);

  RETURN v_result || jsonb_build_object(
    'questions', COALESCE((
      SELECT jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'id', COALESCE(NULLIF(q.value->>'id', ''), 'q-' || (q.ordinality - 1)),
          'index', q.ordinality - 1,
          'type', CASE WHEN COALESCE(q.value->>'type', 'mcq') = 'mcq' THEN 'mcq' ELSE 'answerable' END,
          'question', COALESCE(q.value->>'question', ''),
          'optionA', q.value->>'optionA',
          'optionB', q.value->>'optionB',
          'optionC', q.value->>'optionC',
          'optionD', q.value->>'optionD',
          'marks', res.value->'max_marks',
          'student_answer', btrim(COALESCE(
            CASE WHEN NULLIF(q.value->>'id', '') IS NOT NULL THEN v_a.answers->>(q.value->>'id')
                 ELSE COALESCE(v_a.answers->>('q-' || (q.ordinality - 1)), v_a.answers->>((q.ordinality - 1)::TEXT)) END,
            '')),
          -- Only when the student may see their result:
          'correct_answer', CASE WHEN v_visible THEN COALESCE(q.value->>'correct_answer', q.value->>'correctAnswer', q.value->>'answer') END,
          'awarded', CASE WHEN v_visible THEN res.value->'awarded' END,
          'correct', CASE WHEN v_visible THEN res.value->'correct' END,
          'feedback', CASE WHEN v_visible THEN NULLIF(res.value->>'feedback', '') END
        )) ORDER BY q.ordinality)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_a.questions) = 'array' THEN v_a.questions ELSE '[]'::JSONB END) WITH ORDINALITY q
      LEFT JOIN LATERAL (
        SELECT x.value FROM jsonb_array_elements(v_results) x
        WHERE x.value->>'id' = COALESCE(NULLIF(q.value->>'id', ''), 'q-' || (q.ordinality - 1))
        LIMIT 1
      ) res ON TRUE
    ), '[]'::JSONB)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_answer_sheet_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_answer_sheet_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_answer_sheet_v1(UUID) TO authenticated, service_role;

-- ---------- 4. Exam list: + access_mode (Open / Assigned badge) ----------
-- The return type changes, so the function is replaced (same name, same checks).
DROP FUNCTION IF EXISTS public.admin_list_exams_v1();

CREATE OR REPLACE FUNCTION public.admin_list_exams_v1()
RETURNS TABLE (
  id UUID, title TEXT, subject TEXT, class_name TEXT, status TEXT, code TEXT,
  start_at TIMESTAMPTZ, end_at TIMESTAMPTZ, is_active BOOLEAN, duration_minutes INT,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ,
  question_count INT, mcq_count INT, written_count INT, total_marks NUMERIC,
  attempt_count INT, live_count INT, access_mode TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    e.id, e.title, e.subject, e.class_name, e.status, e.code, e.start_at, e.end_at,
    e.is_active, e.duration_minutes, e.created_at, e.updated_at,
    COALESCE(q.n, 0)::INT,
    COALESCE(q.mcq, 0)::INT,
    COALESCE(q.written, 0)::INT,
    COALESCE(q.marks, 0)::NUMERIC,
    COALESCE(a.attempts, 0)::INT,
    COALESCE(a.live, 0)::INT,
    e.access_mode
  FROM public.exams e
  LEFT JOIN LATERAL (
    SELECT
      count(*) AS n,
      count(*) FILTER (WHERE COALESCE(x->>'type', 'mcq') = 'mcq') AS mcq,
      count(*) FILTER (WHERE COALESCE(x->>'type', 'mcq') <> 'mcq') AS written,
      sum(CASE WHEN (x->>'marks') ~ '^[0-9]+(\.[0-9]+)?$' THEN (x->>'marks')::NUMERIC ELSE 1 END) AS marks
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.questions) = 'array' THEN e.questions ELSE '[]'::JSONB END) x
  ) q ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      count(*) FILTER (WHERE t.status NOT IN ('abandoned')) AS attempts,
      count(*) FILTER (
        WHERE t.submitted_at IS NULL
          AND t.status IN ('in_progress', 'interrupted')
          AND t.last_heartbeat_at > now() - interval '2 minutes'
      ) AS live
    FROM public.exam_attempts t WHERE t.exam_id = e.id
  ) a ON TRUE
  WHERE e.archived_at IS NULL
  ORDER BY e.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_exams_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_exams_v1() FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_list_exams_v1() TO authenticated, service_role;

-- ---------- 5. Pinned search_path on two older definer functions ----------
ALTER FUNCTION public.handle_new_user() SET search_path = public, pg_temp;
ALTER FUNCTION public.is_admin() SET search_path = public, pg_temp;

NOTIFY pgrst, 'reload schema';
