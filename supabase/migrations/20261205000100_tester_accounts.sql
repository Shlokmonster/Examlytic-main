-- ==============================================================================
-- Tester accounts (approved by the owner on 2026-12-05).
--
-- A tester is a student account used to test the exam flow. Testers can:
--   * open every published exam: locked, scheduled, ended, or assigned to
--     another class (examlytic_exam_availability_for_me / examlytic_can_take_exam
--     / get_student_exam_questions_v1);
--   * retake an exam as often as they want (the browser skips the
--     "already submitted" stop for them; see docs/ISSUES.md M0).
-- Drafts, closed and archived exams stay closed. Only an admin (or the
-- database owner) can set users.is_tester; students can't change it.
-- ==============================================================================

-- ---------- 1. The flag ----------
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_tester BOOLEAN NOT NULL DEFAULT FALSE;

-- Students can't make themselves testers.
CREATE OR REPLACE FUNCTION public.protect_user_tester_flag()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF public.examlytic_is_admin() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.is_tester := FALSE;
  ELSIF NEW.is_tester IS DISTINCT FROM OLD.is_tester THEN
    RAISE EXCEPTION 'Only an admin can change tester access.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_user_tester_flag ON public.users;
CREATE TRIGGER trg_protect_user_tester_flag
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.protect_user_tester_flag();

-- ---------- 2. Is the caller a tester? ----------
CREATE OR REPLACE FUNCTION public.examlytic_is_tester()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((SELECT u.is_tester FROM public.users u WHERE u.id = auth.uid()), FALSE);
$$;

REVOKE ALL ON FUNCTION public.examlytic_is_tester() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_is_tester() FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_is_tester() TO authenticated, service_role;

-- ---------- 3. Availability: testers see locked / scheduled / ended as open ----------
CREATE OR REPLACE FUNCTION public.examlytic_exam_availability_for_me(p_exam_id UUID)
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v TEXT := public.examlytic_exam_availability(p_exam_id);
BEGIN
  IF v = 'missing' THEN
    RETURN v;
  END IF;
  IF NOT public.examlytic_can_take_exam(p_exam_id) THEN
    RETURN 'not_assigned';
  END IF;
  IF v IN ('locked', 'scheduled', 'ended') AND public.examlytic_is_tester() THEN
    RETURN 'open';
  END IF;
  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_exam_availability_for_me(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_exam_availability_for_me(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_exam_availability_for_me(UUID) TO authenticated, service_role;

-- ---------- 4. Assigned exams: testers may join any ----------
CREATE OR REPLACE FUNCTION public.examlytic_can_take_exam(p_exam_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam RECORD;
  v_email TEXT := lower(btrim(COALESCE(auth.jwt() ->> 'email', '')));
  v_effect TEXT;
  v_class TEXT;
BEGIN
  IF public.examlytic_is_admin() OR public.examlytic_is_tester() THEN
    RETURN TRUE;
  END IF;

  SELECT access_mode, class_name, access_classes INTO v_exam FROM public.exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;
  IF v_exam.access_mode <> 'assigned' THEN
    RETURN TRUE;
  END IF;
  IF auth.uid() IS NULL OR v_email = '' THEN
    RETURN FALSE;
  END IF;

  SELECT effect INTO v_effect FROM public.exam_access_students WHERE exam_id = p_exam_id AND email = v_email;
  IF v_effect = 'exclude' THEN
    RETURN FALSE;
  END IF;
  IF v_effect = 'include' THEN
    RETURN TRUE;
  END IF;

  -- The class must belong to the account with this verified email.
  SELECT class_name INTO v_class FROM public.users WHERE id = auth.uid() AND lower(email) = v_email;
  RETURN v_class IS NOT NULL AND btrim(v_class) <> ''
     AND lower(btrim(v_class)) = ANY (public.examlytic_cohort_keys(v_exam.class_name, v_exam.access_classes));
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_can_take_exam(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_can_take_exam(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_can_take_exam(UUID) TO authenticated, service_role;

-- ---------- 5. Questions during the attempt: testers may open locked exams ----------
-- Same as before (migration 20261123000100), plus the tester exception.
CREATE OR REPLACE FUNCTION public.get_student_exam_questions_v1(p_exam_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID;
  v_is_admin BOOLEAN := FALSE;
  v_exam RECORD;
  v_sanitized_questions JSONB := '[]'::jsonb;
  v_q JSONB;
  v_idx INT := 0;
  v_has_active_attempt BOOLEAN := FALSE;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  -- Check if caller is admin
  SELECT (role = 'admin') INTO v_is_admin FROM public.users WHERE id = v_caller_id;

  -- Verify exam exists and is available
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

    -- Verify caller has an authorized attempt in an allowed active state
    SELECT EXISTS (
      SELECT 1 FROM public.exam_attempts
      WHERE exam_id = p_exam_id
        AND student_id = v_caller_id
        AND status IN ('in_progress', 'interrupted')
        AND submitted_at IS NULL
    ) INTO v_has_active_attempt;

    IF NOT v_has_active_attempt THEN
      RAISE EXCEPTION 'Access denied: You do not have an active in-progress attempt for this examination.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- If admin, return full questions with answer keys for management
  IF v_is_admin THEN
    v_sanitized_questions := v_exam.questions;
  ELSE
    -- For students, sanitize question objects: remove correct_answer, answer keys, explanations
    IF v_exam.questions IS NOT NULL AND jsonb_typeof(v_exam.questions) = 'array' THEN
      FOR v_q IN SELECT * FROM jsonb_array_elements(v_exam.questions)
      LOOP
        v_idx := v_idx + 1;
        -- Strip every sensitive answer, key, or grading explanation field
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
        
        -- Ensure an id exists for frontend option tracking
        IF (v_q->>'id') IS NULL THEN
          v_q := jsonb_set(v_q, '{id}', to_jsonb('q-' || (v_idx - 1)::text));
        END IF;

        v_sanitized_questions := v_sanitized_questions || jsonb_build_array(v_q);
      END LOOP;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_exam.id,
    'title', v_exam.title,
    'subject', v_exam.subject,
    'instructions', v_exam.instructions,
    'duration_minutes', v_exam.duration_minutes,
    'is_active', v_exam.is_active,
    'questions', v_sanitized_questions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_exam_questions_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_student_exam_questions_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_student_exam_questions_v1(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
