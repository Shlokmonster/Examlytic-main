-- ==============================================================================
-- Exam Builder phase: marks per question, pass percentage, stored results,
-- result visibility, and AI grading of written answers.
--
-- Approved by the user on 2026-11-29:
--   * grade by marks (questions without marks count as 1)
--   * per-exam pass percentage -> Passed / Failed
--   * per-attempt results stored in exam_attempt_results
--   * written answers graded by AI (edge function grade-written), teacher can
--     override later; until graded they are "pending"
--   * students see their result right after submitting (default)
--
-- Additive. submit_student_exam_attempt_v1 is unchanged (old clients keep
-- working); the new client calls submit_student_exam_attempt_v2.
-- ==============================================================================

-- ---------- 1. Exam settings ----------
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS pass_percentage NUMERIC(5, 2);
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS results_visibility TEXT NOT NULL DEFAULT 'immediate';
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS results_released_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exams_pass_percentage_check') THEN
    ALTER TABLE public.exams ADD CONSTRAINT exams_pass_percentage_check
      CHECK (pass_percentage IS NULL OR (pass_percentage >= 0 AND pass_percentage <= 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exams_results_visibility_check') THEN
    ALTER TABLE public.exams ADD CONSTRAINT exams_results_visibility_check
      CHECK (results_visibility IN ('immediate', 'after_release', 'hidden'));
  END IF;
END $$;

-- ---------- 2. Stored results ----------
CREATE TABLE IF NOT EXISTS public.exam_attempt_results (
  attempt_id UUID PRIMARY KEY REFERENCES public.exam_attempts(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL,
  student_id UUID NOT NULL,
  marks_obtained NUMERIC(8, 2) NOT NULL DEFAULT 0,
  marks_total NUMERIC(8, 2) NOT NULL DEFAULT 0,
  score_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  pending_count INT NOT NULL DEFAULT 0,
  -- auto: all graded automatically | pending: written answers not graded yet
  -- ai_graded: written answers graded by AI | graded: confirmed by a teacher
  grading_status TEXT NOT NULL DEFAULT 'auto'
    CHECK (grading_status IN ('auto', 'pending', 'ai_graded', 'graded')),
  question_results JSONB NOT NULL DEFAULT '[]'::JSONB,
  graded_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  graded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_exam_attempt_results_exam ON public.exam_attempt_results (exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempt_results_student ON public.exam_attempt_results (student_id);

ALTER TABLE public.exam_attempt_results ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'exam_attempt_results'
                 AND policyname = 'Admins can read results') THEN
    CREATE POLICY "Admins can read results" ON public.exam_attempt_results
      FOR SELECT TO authenticated USING (public.examlytic_is_admin());
  END IF;
END $$;

-- Writes happen only through the definer functions below.
REVOKE ALL ON public.exam_attempt_results FROM anon;
REVOKE ALL ON public.exam_attempt_results FROM authenticated;
GRANT SELECT ON public.exam_attempt_results TO authenticated;
GRANT ALL ON public.exam_attempt_results TO service_role;

-- ---------- 3. The one grading implementation ----------
-- Returns { marks_total, marks_obtained, pending_count, question_results[] }.
-- Each question result: { id, index, type, max_marks, awarded, correct, answered, feedback }
--   MCQ      -> awarded = max_marks or 0, correct = true/false
--   written  -> unanswered: awarded 0; answered: awarded NULL (pending)
-- Answers are looked up by question id; index keys ('q-<i>', '<i>') are used
-- only for questions without an id, so answers can't shift to another question.
CREATE OR REPLACE FUNCTION public.examlytic_grade_answers(p_questions JSONB, p_answers JSONB)
RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  v_q JSONB;
  v_idx INT;
  v_id TEXT;
  v_type TEXT;
  v_marks NUMERIC;
  v_given TEXT;
  v_key TEXT;
  v_correct BOOLEAN;
  v_awarded NUMERIC;
  v_total NUMERIC := 0;
  v_obtained NUMERIC := 0;
  v_pending INT := 0;
  v_results JSONB := '[]'::JSONB;
BEGIN
  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object' THEN
    p_answers := '{}'::JSONB;
  END IF;
  IF p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' THEN
    p_questions := '[]'::JSONB;
  END IF;

  FOR v_q, v_idx IN SELECT value, (ordinality - 1)::INT FROM jsonb_array_elements(p_questions) WITH ORDINALITY LOOP
    v_id := NULLIF(v_q->>'id', '');
    v_type := CASE WHEN COALESCE(v_q->>'type', 'mcq') = 'mcq' THEN 'mcq' ELSE 'written' END;
    v_marks := CASE WHEN (v_q->>'marks') ~ '^[0-9]+(\.[0-9]+)?$' AND (v_q->>'marks')::NUMERIC > 0
                    THEN (v_q->>'marks')::NUMERIC ELSE 1 END;

    IF v_id IS NOT NULL THEN
      v_given := p_answers->>v_id;
    ELSE
      v_given := COALESCE(p_answers->>('q-' || v_idx), p_answers->>(v_idx::TEXT));
    END IF;
    v_given := btrim(COALESCE(v_given, ''));

    v_total := v_total + v_marks;
    v_correct := NULL;
    v_awarded := NULL;

    IF v_type = 'mcq' THEN
      v_key := upper(btrim(COALESCE(v_q->>'correct_answer', v_q->>'correctAnswer', v_q->>'answer', '')));
      v_correct := v_key <> '' AND v_given <> '' AND (
        upper(v_given) = v_key
        OR (v_key = 'A' AND upper(btrim(COALESCE(v_q->>'optionA', ''))) = upper(v_given))
        OR (v_key = 'B' AND upper(btrim(COALESCE(v_q->>'optionB', ''))) = upper(v_given))
        OR (v_key = 'C' AND upper(btrim(COALESCE(v_q->>'optionC', ''))) = upper(v_given))
        OR (v_key = 'D' AND upper(btrim(COALESCE(v_q->>'optionD', ''))) = upper(v_given))
      );
      v_awarded := CASE WHEN v_correct THEN v_marks ELSE 0 END;
    ELSIF v_given = '' THEN
      v_awarded := 0;
      v_correct := FALSE;
    ELSE
      v_pending := v_pending + 1;
    END IF;

    IF v_awarded IS NOT NULL THEN
      v_obtained := v_obtained + v_awarded;
    END IF;

    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'id', COALESCE(v_id, 'q-' || v_idx),
      'index', v_idx,
      'type', v_type,
      'max_marks', v_marks,
      'awarded', v_awarded,
      'correct', v_correct,
      'answered', v_given <> '',
      'feedback', NULL
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'marks_total', v_total,
    'marks_obtained', v_obtained,
    'pending_count', v_pending,
    'question_results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_grade_answers(JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_grade_answers(JSONB, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_grade_answers(JSONB, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_grade_answers(JSONB, JSONB) TO service_role;

-- Save a grade for an attempt and mirror the % into exam_attempts.score
-- (the old admin reads that column). Internal: not executable by clients.
CREATE OR REPLACE FUNCTION public.examlytic_store_attempt_result(p_attempt_id UUID, p_grade JSONB, p_status TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt RECORD;
  v_total NUMERIC := COALESCE((p_grade->>'marks_total')::NUMERIC, 0);
  v_obtained NUMERIC := COALESCE((p_grade->>'marks_obtained')::NUMERIC, 0);
  v_pending INT := COALESCE((p_grade->>'pending_count')::INT, 0);
  v_pct NUMERIC(5, 2);
  v_status TEXT;
BEGIN
  SELECT id, exam_id, student_id INTO v_attempt FROM public.exam_attempts WHERE id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;

  v_pct := CASE WHEN v_total > 0 THEN round(v_obtained / v_total * 100, 2) ELSE 0 END;
  v_status := COALESCE(p_status, CASE WHEN v_pending > 0 THEN 'pending' ELSE 'auto' END);

  INSERT INTO public.exam_attempt_results AS r
    (attempt_id, exam_id, student_id, marks_obtained, marks_total, score_pct, pending_count,
     grading_status, question_results, updated_at)
  VALUES
    (v_attempt.id, v_attempt.exam_id, v_attempt.student_id, v_obtained, v_total, v_pct, v_pending,
     v_status, COALESCE(p_grade->'question_results', '[]'::JSONB), now())
  ON CONFLICT (attempt_id) DO UPDATE SET
    marks_obtained = EXCLUDED.marks_obtained,
    marks_total = EXCLUDED.marks_total,
    score_pct = EXCLUDED.score_pct,
    pending_count = EXCLUDED.pending_count,
    grading_status = EXCLUDED.grading_status,
    question_results = EXCLUDED.question_results,
    updated_at = now();

  UPDATE public.exam_attempts SET score = v_pct WHERE id = p_attempt_id;

  RETURN jsonb_build_object('score_pct', v_pct, 'grading_status', v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_store_attempt_result(UUID, JSONB, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_store_attempt_result(UUID, JSONB, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_store_attempt_result(UUID, JSONB, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_store_attempt_result(UUID, JSONB, TEXT) TO service_role;

-- ---------- 4. Result as JSON (for students: respects visibility) ----------
CREATE OR REPLACE FUNCTION public.examlytic_result_json(p_attempt_id UUID, p_for_student BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_r public.exam_attempt_results%ROWTYPE;
  v_grade JSONB;
  v_total NUMERIC;
  v_obtained NUMERIC;
  v_pending INT;
  v_pct NUMERIC(5, 2);
  v_status TEXT;
  v_visible BOOLEAN;
  v_passed BOOLEAN;
  v_out JSONB;
BEGIN
  SELECT a.id, a.exam_id, a.student_id, a.status, a.submitted_at, a.answers,
         e.title, e.questions, e.pass_percentage, e.results_visibility, e.results_released_at
  INTO v_a
  FROM public.exam_attempts a JOIN public.exams e ON e.id = a.exam_id
  WHERE a.id = p_attempt_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_r FROM public.exam_attempt_results WHERE attempt_id = p_attempt_id;
  IF v_r.attempt_id IS NOT NULL THEN
    v_total := v_r.marks_total;
    v_obtained := v_r.marks_obtained;
    v_pending := v_r.pending_count;
    v_pct := v_r.score_pct;
    v_status := v_r.grading_status;
    v_grade := jsonb_build_object('question_results', v_r.question_results);
  ELSE
    -- Attempt submitted before results were stored: grade on read (not saved).
    v_grade := public.examlytic_grade_answers(v_a.questions, v_a.answers);
    v_total := (v_grade->>'marks_total')::NUMERIC;
    v_obtained := (v_grade->>'marks_obtained')::NUMERIC;
    v_pending := (v_grade->>'pending_count')::INT;
    v_pct := CASE WHEN v_total > 0 THEN round(v_obtained / v_total * 100, 2) ELSE 0 END;
    v_status := CASE WHEN v_pending > 0 THEN 'pending' ELSE 'auto' END;
  END IF;

  v_passed := CASE
    WHEN v_a.pass_percentage IS NULL OR v_status = 'pending' THEN NULL
    ELSE v_pct >= v_a.pass_percentage
  END;

  v_visible := v_a.results_visibility = 'immediate'
    OR (v_a.results_visibility = 'after_release' AND v_a.results_released_at IS NOT NULL);

  v_out := jsonb_build_object(
    'attempt_id', v_a.id,
    'exam_id', v_a.exam_id,
    'exam_title', v_a.title,
    'status', v_a.status,
    'submitted_at', v_a.submitted_at,
    'results_visibility', v_a.results_visibility,
    'result_visible', v_visible,
    'grading_status', v_status,
    'pending_count', v_pending,
    'pass_percentage', v_a.pass_percentage
  );

  IF p_for_student AND NOT v_visible THEN
    RETURN v_out || jsonb_build_object('result_hidden', true);
  END IF;

  RETURN v_out || jsonb_build_object(
    'result_hidden', false,
    'score_pct', v_pct,
    'marks_obtained', v_obtained,
    'marks_total', v_total,
    'passed', v_passed,
    'question_results', COALESCE(v_grade->'question_results', '[]'::JSONB)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_result_json(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_result_json(UUID, BOOLEAN) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_result_json(UUID, BOOLEAN) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_result_json(UUID, BOOLEAN) TO service_role;

-- ---------- 5. Submit v2: same rules as v1, graded by marks, result stored ----------
CREATE OR REPLACE FUNCTION public.submit_student_exam_attempt_v2(p_attempt_id UUID, p_answers JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_attempt RECORD;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_deadline TIMESTAMPTZ;
  v_grade JSONB;
  v_is_admin BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.student_id, a.exam_id, a.started_at, a.status, a.submitted_at,
         COALESCE(e.duration_minutes, 90) AS duration_minutes, e.questions
  INTO v_attempt
  FROM public.exam_attempts a
  JOIN public.exams e ON e.id = a.exam_id
  WHERE a.id = p_attempt_id
  FOR UPDATE OF a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;

  v_is_admin := public.examlytic_is_admin();
  IF v_attempt.student_id <> v_caller_id AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Unauthorized: You cannot submit another student''s exam.' USING ERRCODE = '42501';
  END IF;

  IF v_attempt.submitted_at IS NOT NULL OR v_attempt.status = 'completed' THEN
    RETURN public.examlytic_result_json(p_attempt_id, NOT v_is_admin)
      || jsonb_build_object('success', true, 'already_submitted', true, 'status', 'completed');
  END IF;

  IF v_attempt.status IN ('expired', 'terminated', 'abandoned') THEN
    RETURN jsonb_build_object('success', false, 'status', v_attempt.status, 'error', 'ATTEMPT_CLOSED',
                              'message', 'Exam session is closed and cannot be submitted.');
  END IF;

  v_deadline := v_attempt.started_at + (v_attempt.duration_minutes * INTERVAL '1 minute');
  IF v_now > (v_deadline + INTERVAL '1 minute') THEN
    UPDATE public.exam_attempts
    SET status = 'expired', last_heartbeat_at = v_now, stream_status = 'STREAM_DISCONNECTED'
    WHERE id = p_attempt_id;
    RETURN jsonb_build_object('success', false, 'status', 'expired', 'error', 'EXAM_EXPIRED',
                              'message', 'The examination deadline has passed. Submission rejected.');
  END IF;

  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object' THEN
    p_answers := '{}'::JSONB;
  END IF;

  v_grade := public.examlytic_grade_answers(v_attempt.questions, p_answers);

  UPDATE public.exam_attempts
  SET answers = p_answers,
      status = 'completed',
      submitted_at = v_now,
      completed_at = v_now,
      last_heartbeat_at = v_now,
      stream_status = 'STREAM_DISCONNECTED'
  WHERE id = p_attempt_id;

  PERFORM public.examlytic_store_attempt_result(p_attempt_id, v_grade);

  RETURN public.examlytic_result_json(p_attempt_id, NOT v_is_admin)
    || jsonb_build_object('success', true, 'status', 'completed', 'submitted_at', v_now,
                          'total_questions', jsonb_array_length(v_grade->'question_results'));
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_exam_attempt_v2(UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_student_exam_attempt_v2(UUID, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.submit_student_exam_attempt_v2(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_student_exam_attempt_v2(UUID, JSONB) TO service_role;

-- ---------- 6. Student: my latest result for an exam ----------
CREATE OR REPLACE FUNCTION public.get_my_exam_result_v1(p_exam_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_attempt_id
  FROM public.exam_attempts
  WHERE exam_id = p_exam_id
    AND student_id = auth.uid()
    AND (submitted_at IS NOT NULL OR status = 'completed')
  ORDER BY COALESCE(submitted_at, created_at) DESC
  LIMIT 1;

  IF v_attempt_id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN public.examlytic_result_json(v_attempt_id, TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_exam_result_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_exam_result_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_exam_result_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_exam_result_v1(UUID) TO service_role;

-- ---------- 7. Apply marks for written answers (AI edge function / teacher) ----------
-- p_awards: { "<question id>": { "awarded": 3.5, "feedback": "..." }, ... }
-- p_source: 'ai' -> grading_status ai_graded | 'teacher' -> graded
CREATE OR REPLACE FUNCTION public.examlytic_apply_written_grades(p_attempt_id UUID, p_awards JSONB, p_source TEXT, p_grader UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_r public.exam_attempt_results%ROWTYPE;
  v_results JSONB;
  v_new JSONB := '[]'::JSONB;
  v_item JSONB;
  v_award JSONB;
  v_val NUMERIC;
  v_obtained NUMERIC := 0;
  v_total NUMERIC := 0;
  v_pending INT := 0;
  v_status TEXT;
BEGIN
  IF p_source NOT IN ('ai', 'teacher') THEN
    RAISE EXCEPTION 'Invalid grading source' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.answers, e.questions INTO v_a
  FROM public.exam_attempts a JOIN public.exams e ON e.id = a.exam_id
  WHERE a.id = p_attempt_id AND (a.submitted_at IS NOT NULL OR a.status = 'completed');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Submitted attempt not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_r FROM public.exam_attempt_results WHERE attempt_id = p_attempt_id;
  IF v_r.attempt_id IS NULL THEN
    v_results := public.examlytic_grade_answers(v_a.questions, v_a.answers)->'question_results';
  ELSE
    -- The AI never overrides marks a teacher already confirmed.
    IF p_source = 'ai' AND v_r.grading_status = 'graded' THEN
      RETURN jsonb_build_object('skipped', true, 'reason', 'already graded by a teacher');
    END IF;
    v_results := v_r.question_results;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_results) LOOP
    v_award := p_awards->(v_item->>'id');
    IF v_item->>'type' = 'written' AND v_award IS NOT NULL
       AND (v_award->>'awarded') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
      v_val := LEAST(GREATEST((v_award->>'awarded')::NUMERIC, 0), (v_item->>'max_marks')::NUMERIC);
      v_item := v_item || jsonb_build_object(
        'awarded', v_val,
        'correct', v_val >= (v_item->>'max_marks')::NUMERIC,
        'feedback', left(COALESCE(v_award->>'feedback', ''), 500),
        'graded_by', p_source
      );
    END IF;
    v_total := v_total + (v_item->>'max_marks')::NUMERIC;
    IF v_item->'awarded' IS NULL OR jsonb_typeof(v_item->'awarded') = 'null' THEN
      v_pending := v_pending + 1;
    ELSE
      v_obtained := v_obtained + (v_item->>'awarded')::NUMERIC;
    END IF;
    v_new := v_new || jsonb_build_array(v_item);
  END LOOP;

  v_status := CASE
    WHEN v_pending > 0 THEN 'pending'
    WHEN p_source = 'teacher' THEN 'graded'
    ELSE 'ai_graded'
  END;

  PERFORM public.examlytic_store_attempt_result(
    p_attempt_id,
    jsonb_build_object('marks_total', v_total, 'marks_obtained', v_obtained, 'pending_count', v_pending, 'question_results', v_new),
    v_status
  );

  UPDATE public.exam_attempt_results
  SET graded_by = COALESCE(p_grader, graded_by), graded_at = now()
  WHERE attempt_id = p_attempt_id;

  RETURN jsonb_build_object('grading_status', v_status, 'pending_count', v_pending,
                            'marks_obtained', v_obtained, 'marks_total', v_total);
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_apply_written_grades(UUID, JSONB, TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_apply_written_grades(UUID, JSONB, TEXT, UUID) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_apply_written_grades(UUID, JSONB, TEXT, UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_apply_written_grades(UUID, JSONB, TEXT, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
