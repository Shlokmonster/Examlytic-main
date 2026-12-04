-- ==============================================================================
-- Phase 5 (build plan): protect the questions.
--
-- 1. examlytic_exam_config(instructions): the exam's ---CONFIG--- JSON (the
--    same format as src/utils/examConfig.js), '{}' when missing or invalid.
--
-- 2. get_student_exam_questions_v1: when the exam's config has
--    "shuffle_questions": true, a student gets
--      * the questions in their own order, and
--      * for each MCQ an `option_order` (e.g. ["C","A","D","B"]): the order to
--        SHOW the options in.
--    Both come from md5(attempt id || question id [|| letter]), so the order
--    is fixed for an attempt (a refresh shows the same order) and different
--    for every attempt. Nothing is stored.
--    Answers keep the ORIGINAL option letters (the page shows position labels
--    but saves the original letter), so saving, grading, the answer sheet,
--    Results and question stats are unchanged. An older page that ignores
--    option_order still shows the original options, just in the new question
--    order. Admins, and exams without the setting, are unchanged.
--
-- 3. Exam-code guessing limit: resolve_exam_code_v1 allows 10 wrong codes per
--    user per 10 minutes, then answers { found: false, availability:
--    'rate_limited', retry_after_seconds }. Wrong codes are kept in the new
--    table exam_code_misses (RLS on, no policies: only this function writes or
--    reads it).
--
-- Additive: no data is changed or removed.
-- ==============================================================================

-- ---------- 1. Exam config reader ----------
CREATE OR REPLACE FUNCTION public.examlytic_exam_config(p_instructions TEXT)
RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  v_marker CONSTANT TEXT := '---CONFIG---';
  v_rpos INT;
  v_start INT;
  v_cfg JSONB;
BEGIN
  IF p_instructions IS NULL THEN
    RETURN '{}'::JSONB;
  END IF;
  -- The LAST marker (free text before it could mention the marker).
  v_rpos := strpos(reverse(p_instructions), reverse(v_marker));
  IF v_rpos = 0 THEN
    RETURN '{}'::JSONB;
  END IF;
  v_start := length(p_instructions) - v_rpos - length(v_marker) + 2;
  v_cfg := btrim(substr(p_instructions, v_start + length(v_marker)))::JSONB;
  RETURN CASE WHEN jsonb_typeof(v_cfg) = 'object' THEN v_cfg ELSE '{}'::JSONB END;
EXCEPTION WHEN others THEN
  RETURN '{}'::JSONB;
END;
$$;
REVOKE ALL ON FUNCTION public.examlytic_exam_config(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_exam_config(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_exam_config(TEXT) TO authenticated, service_role;

-- ---------- 2. Questions, shuffled per attempt ----------
-- Same as the live definition (migration 20261205000100) plus the shuffle.
CREATE OR REPLACE FUNCTION public.get_student_exam_questions_v1(p_exam_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID;
  v_is_admin BOOLEAN := FALSE;
  v_exam RECORD;
  v_sanitized_questions JSONB := '[]'::jsonb;
  v_q JSONB;
  v_idx INT := 0;
  v_attempt_id UUID;
  v_shuffle BOOLEAN := FALSE;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT (role = 'admin') INTO v_is_admin FROM public.users WHERE id = v_caller_id;
  v_is_admin := COALESCE(v_is_admin, FALSE);

  SELECT id, title, subject, instructions, duration_minutes, is_active, questions
  INTO v_exam
  FROM public.exams
  WHERE id = p_exam_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_is_admin THEN
    -- Verify exam is active (tester accounts may open locked exams)
    IF v_exam.is_active IS FALSE AND NOT public.examlytic_is_tester() THEN
      RAISE EXCEPTION 'Exam is currently unavailable or inactive.' USING ERRCODE = '42501';
    END IF;

    -- The caller's open attempt (also the shuffle seed).
    SELECT id INTO v_attempt_id
    FROM public.exam_attempts
    WHERE exam_id = p_exam_id
      AND student_id = v_caller_id
      AND status IN ('in_progress', 'interrupted')
      AND submitted_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_attempt_id IS NULL THEN
      RAISE EXCEPTION 'Access denied: You do not have an active in-progress attempt for this examination.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_is_admin THEN
    v_sanitized_questions := v_exam.questions;
  ELSE
    IF v_exam.questions IS NOT NULL AND jsonb_typeof(v_exam.questions) = 'array' THEN
      FOR v_q IN SELECT * FROM jsonb_array_elements(v_exam.questions)
      LOOP
        v_idx := v_idx + 1;
        v_q := v_q - 'correct_answer'
                   - 'correctAnswer'
                   - 'answer'
                   - 'expected_answer'
                   - 'expectedAnswer'
                   - 'answer_key'
                   - 'answerKey'
                   - 'explanation'
                   - 'solution'
                   - 'grading_rubric'
                   - 'points_breakdown';

        -- Ids are given by the ORIGINAL position, before any shuffle.
        IF (v_q->>'id') IS NULL THEN
          v_q := jsonb_set(v_q, '{id}', to_jsonb('q-' || (v_idx - 1)::text));
        END IF;

        v_sanitized_questions := v_sanitized_questions || jsonb_build_array(v_q);
      END LOOP;
    END IF;

    v_shuffle := (public.examlytic_exam_config(v_exam.instructions)->>'shuffle_questions') = 'true';
    IF v_shuffle THEN
      SELECT COALESCE(jsonb_agg(
               CASE WHEN COALESCE(q->>'type', 'mcq') = 'mcq' THEN
                 q || jsonb_build_object('option_order', (
                   SELECT COALESCE(jsonb_agg(l ORDER BY md5(v_attempt_id::TEXT || (q->>'id') || l)), '[]'::JSONB)
                   FROM unnest(ARRAY['A', 'B', 'C', 'D']) AS l
                   WHERE NULLIF(btrim(q->>('option' || l)), '') IS NOT NULL))
               ELSE q END
               ORDER BY md5(v_attempt_id::TEXT || (q->>'id'))), '[]'::JSONB)
      INTO v_sanitized_questions
      FROM jsonb_array_elements(v_sanitized_questions) AS q;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_exam.id,
    'title', v_exam.title,
    'subject', v_exam.subject,
    'instructions', v_exam.instructions,
    'duration_minutes', v_exam.duration_minutes,
    'is_active', v_exam.is_active,
    'shuffled', v_shuffle,
    'questions', v_sanitized_questions
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_student_exam_questions_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_student_exam_questions_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_student_exam_questions_v1(UUID) TO authenticated, service_role;

-- ---------- 3. Exam-code guessing limit ----------
CREATE TABLE IF NOT EXISTS public.exam_code_misses (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL,
  code TEXT NOT NULL,
  missed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exam_code_misses_user_time ON public.exam_code_misses (user_id, missed_at DESC);
ALTER TABLE public.exam_code_misses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.exam_code_misses FROM PUBLIC;
REVOKE ALL ON TABLE public.exam_code_misses FROM anon;
REVOKE ALL ON TABLE public.exam_code_misses FROM authenticated;

-- Same as the live definition plus the limit (now VOLATILE: it writes misses).
CREATE OR REPLACE FUNCTION public.resolve_exam_code_v1(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_raw TEXT := upper(regexp_replace(COALESCE(p_code, ''), '\s', '', 'g'));
  v_exam public.exams%ROWTYPE;
  v_availability TEXT;
  v_misses INT;
  v_oldest TIMESTAMPTZ;
  c_max_misses CONSTANT INT := 10;
  c_window CONSTANT INTERVAL := interval '10 minutes';
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT count(*), min(missed_at) INTO v_misses, v_oldest
  FROM public.exam_code_misses
  WHERE user_id = auth.uid() AND missed_at > now() - c_window;
  IF v_misses >= c_max_misses THEN
    RETURN jsonb_build_object(
      'found', false,
      'availability', 'rate_limited',
      'retry_after_seconds', GREATEST(1, ceil(EXTRACT(EPOCH FROM (v_oldest + c_window - now())))::INT)
    );
  END IF;

  IF v_raw ~ '^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$' THEN
    SELECT * INTO v_exam FROM public.exams WHERE id = lower(v_raw)::UUID;
  ELSE
    IF v_raw ~ '^[A-Z]{3}[A-Z0-9]{4}$' THEN
      v_raw := left(v_raw, 3) || '-' || right(v_raw, 4);
    END IF;
    SELECT * INTO v_exam FROM public.exams WHERE upper(code) = v_raw;
  END IF;

  IF v_exam.id IS NULL THEN
    INSERT INTO public.exam_code_misses (user_id, code) VALUES (auth.uid(), left(v_raw, 64));
    RETURN jsonb_build_object('found', false, 'availability', 'missing');
  END IF;

  v_availability := public.examlytic_exam_availability_for_me(v_exam.id);
  IF v_availability = 'not_assigned' THEN
    RETURN jsonb_build_object('found', true, 'id', v_exam.id, 'availability', v_availability);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_exam.id,
    'code', v_exam.code,
    'title', v_exam.title,
    'subject', v_exam.subject,
    'start_at', v_exam.start_at,
    'end_at', v_exam.end_at,
    'availability', v_availability
  );
END;
$$;
REVOKE ALL ON FUNCTION public.resolve_exam_code_v1(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_exam_code_v1(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.resolve_exam_code_v1(TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
