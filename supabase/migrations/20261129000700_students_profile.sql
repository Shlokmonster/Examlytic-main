-- ==============================================================================
-- Students page + Student Profile (admin v2).
--
-- Approved by the user on 2026-11-29:
--   * users.class_name / users.roll_no: set by admins only (typed on the
--     Students page or imported from a CSV matched by email)
--   * real student list, stats, integrity and top violations
--   * a student's finished attempts with score, pass/fail, events, recording
--     and review verdict; per-question answer sheet
--   * teachers can change marks of written answers (the AI never overrides
--     them: grade-written only grades answers that have no marks yet, and is
--     skipped once grading_status = 'graded')
--   * attempts graded before exam_attempt_results existed are NOT re-graded;
--     their per-question breakdown is computed on the fly for display only
--
-- Rules shared with the other admin pages:
--   * finished attempt = not abandoned AND (submitted OR completed/terminated/expired)
--   * live attempt     = same rule as the Live Monitor (20261129000500)
--   * integrity        = max(60, 100 - 1.5 x events) per attempt, averaged
--   * events           = examlytic_attempt_events (20261129000600), filtered by
--                        the alert types passed in from src/admin-v2/utils/alerts.js
-- Additive only: two nullable columns, one trigger, admin RPCs.
-- ==============================================================================

-- ---------- 1. Roster columns ----------
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS class_name TEXT;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS roll_no TEXT;

-- Students may still edit their own profile (name, avatar), but class and
-- roll number belong to the institute: only admins (or trusted RPCs) set them.
CREATE OR REPLACE FUNCTION public.protect_user_roster_fields()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF public.examlytic_is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.class_name := NULL;
    NEW.roll_no := NULL;
  ELSIF NEW.class_name IS DISTINCT FROM OLD.class_name OR NEW.roll_no IS DISTINCT FROM OLD.roll_no THEN
    RAISE EXCEPTION 'Only an admin can change class or roll number.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_user_roster_fields ON public.users;
CREATE TRIGGER trg_protect_user_roster_fields
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.protect_user_roster_fields();

-- ---------- 2. Shared helpers (internal, not callable by clients) ----------

-- Every non-abandoned attempt (optionally of one student) with its score and events.
CREATE OR REPLACE FUNCTION public.examlytic_attempt_summaries(p_student_id UUID, p_types TEXT[])
RETURNS TABLE (
  attempt_id UUID,
  student_id UUID,
  exam_id UUID,
  is_finished BOOLEAN,
  is_live BOOLEAN,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  score NUMERIC,
  events JSONB
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT
    t.id,
    t.student_id,
    t.exam_id,
    (t.submitted_at IS NOT NULL OR t.status IN ('completed', 'terminated', 'expired')),
    (t.submitted_at IS NULL AND t.status IN ('in_progress', 'interrupted')
      AND t.started_at + make_interval(mins => COALESCE(e.duration_minutes, 90) + 1) > now()),
    t.started_at,
    COALESCE(t.submitted_at, t.completed_at),
    GREATEST(t.started_at, t.last_heartbeat_at, t.submitted_at, t.completed_at),
    COALESCE(r.score_pct, t.score),
    public.examlytic_attempt_events(t.id, p_types)
  FROM public.exam_attempts t
  JOIN public.exams e ON e.id = t.exam_id
  LEFT JOIN public.exam_attempt_results r ON r.attempt_id = t.id
  WHERE COALESCE(t.status, '') <> 'abandoned'
    AND (p_student_id IS NULL OR t.student_id = p_student_id);
$$;

REVOKE ALL ON FUNCTION public.examlytic_attempt_summaries(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_attempt_summaries(UUID, TEXT[]) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_attempt_summaries(UUID, TEXT[]) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_attempt_summaries(UUID, TEXT[]) TO service_role;

-- Per-question results of an attempt: the stored ones, or (attempts graded
-- before results were stored) computed from the saved answers, read-only.
CREATE OR REPLACE FUNCTION public.examlytic_question_results(p_attempt_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(r.question_results, public.examlytic_grade_answers(e.questions, t.answers)->'question_results', '[]'::JSONB)
  FROM public.exam_attempts t
  JOIN public.exams e ON e.id = t.exam_id
  LEFT JOIN public.exam_attempt_results r ON r.attempt_id = t.id
  WHERE t.id = p_attempt_id;
$$;

REVOKE ALL ON FUNCTION public.examlytic_question_results(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_question_results(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_question_results(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_question_results(UUID) TO service_role;

-- { total, correct, wrong, skipped, pending } from per-question results.
-- correct = full marks; pending = answered written question without marks yet.
CREATE OR REPLACE FUNCTION public.examlytic_answer_counts(p_results JSONB)
RETURNS JSONB
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'total', count(*),
    'correct', count(*) FILTER (WHERE (q->>'correct')::BOOLEAN IS TRUE),
    'skipped', count(*) FILTER (WHERE (q->>'answered')::BOOLEAN IS NOT TRUE),
    'pending', count(*) FILTER (WHERE (q->>'answered')::BOOLEAN IS TRUE AND jsonb_typeof(q->'awarded') IS DISTINCT FROM 'number'),
    'wrong', count(*) FILTER (WHERE (q->>'answered')::BOOLEAN IS TRUE AND jsonb_typeof(q->'awarded') = 'number'
                                AND (q->>'correct')::BOOLEAN IS NOT TRUE)
  )
  FROM jsonb_array_elements(COALESCE(p_results, '[]'::JSONB)) q;
$$;

REVOKE ALL ON FUNCTION public.examlytic_answer_counts(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_answer_counts(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_answer_counts(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_answer_counts(JSONB) TO service_role;

-- ---------- 3. Students list ----------
CREATE OR REPLACE FUNCTION public.admin_list_students_v1(p_types TEXT[])
RETURNS TABLE (
  id UUID,
  user_name TEXT,
  email TEXT,
  user_avatar TEXT,
  created_at TIMESTAMPTZ,
  class_name TEXT,
  roll_no TEXT,
  exams_taken INT,
  avg_score NUMERIC,
  integrity_score INT,
  flags_30d INT,
  last_active_at TIMESTAMPTZ,
  status TEXT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH s AS (
    SELECT x.*,
           (SELECT count(*) FROM jsonb_array_elements(x.events) ev
             WHERE (ev->>'created_at')::TIMESTAMPTZ >= now() - interval '30 days') AS recent_events
    FROM public.examlytic_attempt_summaries(NULL, p_types) x
  ),
  agg AS (
    SELECT
      s.student_id,
      count(*) FILTER (WHERE s.is_finished)::INT AS exams_taken,
      round(avg(s.score) FILTER (WHERE s.is_finished), 2) AS avg_score,
      round(avg(GREATEST(60, round(100 - jsonb_array_length(s.events) * 1.5))) FILTER (WHERE s.is_finished))::INT AS integrity,
      sum(s.recent_events)::INT AS flags_30d,
      bool_or(s.is_live) AS is_live,
      max(s.last_seen_at) AS last_seen_at
    FROM s
    GROUP BY s.student_id
  )
  SELECT
    u.id,
    COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1), 'Student'),
    u.email,
    u.user_avatar,
    u.created_at,
    COALESCE(u.class_name, ''),
    COALESCE(u.roll_no, ''),
    COALESCE(a.exams_taken, 0),
    a.avg_score,
    COALESCE(a.integrity, 100),
    COALESCE(a.flags_30d, 0),
    COALESCE(a.last_seen_at, u.created_at),
    CASE
      WHEN a.is_live THEN 'live'
      WHEN COALESCE(a.last_seen_at, u.created_at) < now() - interval '30 days' THEN 'inactive'
      ELSE 'active'
    END
  FROM public.users u
  LEFT JOIN agg a ON a.student_id = u.id
  WHERE u.role = 'student'
  ORDER BY lower(COALESCE(NULLIF(u.user_name, ''), u.email));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_students_v1(TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_students_v1(TEXT[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_list_students_v1(TEXT[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_students_v1(TEXT[]) TO service_role;

-- ---------- 4. Students overview (stat cards + top violations) ----------
-- "Change" numbers compare now with 30 days ago (same as the Exams page):
--   total students, average score of finished attempts, and students flagged
--   in the last 30 days vs the 30 days before.
CREATE OR REPLACE FUNCTION public.admin_students_overview_v1(p_types TEXT[])
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  WITH students AS (
    SELECT u.id, u.created_at FROM public.users u WHERE u.role = 'student'
  ),
  s AS (
    SELECT x.* FROM public.examlytic_attempt_summaries(NULL, p_types) x
    JOIN students st ON st.id = x.student_id
  ),
  ev AS (
    SELECT s.student_id, e->>'type' AS type, (e->>'created_at')::TIMESTAMPTZ AS at
    FROM s, jsonb_array_elements(s.events) e
  )
  SELECT jsonb_build_object(
    'total_students', (SELECT count(*) FROM students),
    'total_students_30d_ago', (SELECT count(*) FROM students WHERE created_at < now() - interval '30 days'),
    'live_now', (SELECT count(DISTINCT student_id) FROM s WHERE is_live),
    'avg_score', (SELECT round(avg(score), 2) FROM s WHERE is_finished),
    'avg_score_30d_ago', (SELECT round(avg(score), 2) FROM s
                          WHERE is_finished AND COALESCE(finished_at, started_at) < now() - interval '30 days'),
    'flagged_30d', (SELECT count(DISTINCT student_id) FROM ev WHERE at >= now() - interval '30 days'),
    'flagged_prev_30d', (SELECT count(DISTINCT student_id) FROM ev
                         WHERE at >= now() - interval '60 days' AND at < now() - interval '30 days'),
    'violations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('type', type, 'count', n) ORDER BY n DESC, type)
      FROM (SELECT type, count(*) AS n FROM ev WHERE at >= now() - interval '30 days' GROUP BY type) v
    ), '[]'::JSONB)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_students_overview_v1(TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_students_overview_v1(TEXT[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_students_overview_v1(TEXT[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_students_overview_v1(TEXT[]) TO service_role;

-- ---------- 5. One student's finished attempts ----------
CREATE OR REPLACE FUNCTION public.admin_student_attempts_v1(p_student_id UUID, p_types TEXT[])
RETURNS TABLE (
  attempt_id UUID,
  exam_id UUID,
  exam_title TEXT,
  subject TEXT,
  attempt_status TEXT,
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  duration_minutes INT,
  score NUMERIC,
  marks_obtained NUMERIC,
  marks_total NUMERIC,
  pass_percentage NUMERIC,
  grading_status TEXT,
  answers JSONB,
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
  SELECT
    s.attempt_id,
    s.exam_id,
    e.title,
    COALESCE(e.subject, ''),
    t.status::TEXT,
    s.started_at,
    s.finished_at,
    COALESCE(e.duration_minutes, 90),
    s.score,
    r.marks_obtained,
    r.marks_total,
    e.pass_percentage,
    -- 'legacy' = graded before results were stored (breakdown computed on the fly)
    COALESCE(r.grading_status, 'legacy'),
    public.examlytic_answer_counts(public.examlytic_question_results(s.attempt_id)),
    t.recording_url,
    t.recording_duration,
    s.events,
    rv.status,
    rv.note,
    rv.reviewer_id,
    COALESCE(NULLIF(ru.user_name, ''), split_part(ru.email, '@', 1)),
    rv.decided_at
  FROM public.examlytic_attempt_summaries(p_student_id, p_types) s
  JOIN public.exam_attempts t ON t.id = s.attempt_id
  JOIN public.exams e ON e.id = s.exam_id
  LEFT JOIN public.exam_attempt_results r ON r.attempt_id = s.attempt_id
  LEFT JOIN public.attempt_reviews rv ON rv.attempt_id = s.attempt_id
  LEFT JOIN public.users ru ON ru.id = rv.reviewer_id
  WHERE p_student_id IS NOT NULL AND s.is_finished
  ORDER BY s.started_at;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_student_attempts_v1(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_student_attempts_v1(UUID, TEXT[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_student_attempts_v1(UUID, TEXT[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_student_attempts_v1(UUID, TEXT[]) TO service_role;

-- ---------- 6. Answer sheet of one attempt ----------
-- Each question with the student's answer, the answer key and the marks.
-- Answers are matched exactly like examlytic_grade_answers (by id, index keys
-- only for questions without an id).
CREATE OR REPLACE FUNCTION public.admin_attempt_detail_v1(p_attempt_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_results JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT t.id, t.answers, e.title, e.questions, r.grading_status, r.marks_obtained, r.marks_total, r.score_pct, t.score
  INTO v_a
  FROM public.exam_attempts t
  JOIN public.exams e ON e.id = t.exam_id
  LEFT JOIN public.exam_attempt_results r ON r.attempt_id = t.id
  WHERE t.id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found' USING ERRCODE = 'P0002';
  END IF;

  v_results := public.examlytic_question_results(p_attempt_id);

  RETURN jsonb_build_object(
    'attempt_id', v_a.id,
    'exam_title', v_a.title,
    'grading_status', COALESCE(v_a.grading_status, 'legacy'),
    'score', COALESCE(v_a.score_pct, v_a.score),
    'marks_obtained', v_a.marks_obtained,
    'marks_total', v_a.marks_total,
    'questions', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', COALESCE(NULLIF(q.value->>'id', ''), 'q-' || (q.ordinality - 1)),
        'index', q.ordinality - 1,
        'type', CASE WHEN COALESCE(q.value->>'type', 'mcq') = 'mcq' THEN 'mcq' ELSE 'written' END,
        'question', COALESCE(q.value->>'question', ''),
        'options', CASE WHEN COALESCE(q.value->>'type', 'mcq') = 'mcq' THEN jsonb_build_object(
                     'A', q.value->>'optionA', 'B', q.value->>'optionB', 'C', q.value->>'optionC', 'D', q.value->>'optionD')
                   END,
        'correct_answer', COALESCE(q.value->>'correct_answer', q.value->>'correctAnswer', q.value->>'answer', ''),
        'student_answer', btrim(COALESCE(
          CASE WHEN NULLIF(q.value->>'id', '') IS NOT NULL THEN v_a.answers->>(q.value->>'id')
               ELSE COALESCE(v_a.answers->>('q-' || (q.ordinality - 1)), v_a.answers->>((q.ordinality - 1)::TEXT)) END,
          '')),
        'max_marks', res.value->'max_marks',
        'awarded', res.value->'awarded',
        'correct', res.value->'correct',
        'answered', res.value->'answered',
        'feedback', res.value->'feedback',
        'graded_by', res.value->'graded_by'
      ) ORDER BY q.ordinality)
      FROM jsonb_array_elements(COALESCE(v_a.questions, '[]'::JSONB)) WITH ORDINALITY q
      LEFT JOIN LATERAL (
        SELECT x.value FROM jsonb_array_elements(v_results) x
        WHERE x.value->>'id' = COALESCE(NULLIF(q.value->>'id', ''), 'q-' || (q.ordinality - 1))
        LIMIT 1
      ) res ON TRUE
    ), '[]'::JSONB)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_attempt_detail_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_attempt_detail_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_attempt_detail_v1(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_attempt_detail_v1(UUID) TO service_role;

-- ---------- 7. Teacher marks for written answers ----------
-- p_awards: { "<question id>": { "awarded": 3.5, "feedback": "..." }, ... }
CREATE OR REPLACE FUNCTION public.admin_grade_written_v1(p_attempt_id UUID, p_awards JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_awards IS NULL OR jsonb_typeof(p_awards) <> 'object' THEN
    RAISE EXCEPTION 'Marks must be an object keyed by question id' USING ERRCODE = '22023';
  END IF;
  RETURN public.examlytic_apply_written_grades(p_attempt_id, p_awards, 'teacher', auth.uid());
END;
$$;

REVOKE ALL ON FUNCTION public.admin_grade_written_v1(UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_grade_written_v1(UUID, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_grade_written_v1(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_grade_written_v1(UUID, JSONB) TO service_role;

-- ---------- 8. Class + roll number (one student, or a CSV import) ----------
-- p_rows: [{ "id": "<uuid>" | "email": "...", "class_name": "...", "roll_no": "..." }]
-- A key that is missing keeps the current value; an empty string clears it.
-- Only students are matched. Returns { updated, unmatched: [id or email] }.
CREATE OR REPLACE FUNCTION public.admin_update_roster_v1(p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_row JSONB;
  v_id UUID;
  v_key TEXT;
  v_updated INT := 0;
  v_unmatched JSONB := '[]'::JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Rows must be an array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN
    RAISE EXCEPTION 'Too many rows (max 5000)' USING ERRCODE = '22023';
  END IF;

  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(v_row) <> 'object' THEN
      CONTINUE;
    END IF;
    v_key := COALESCE(NULLIF(btrim(v_row->>'id'), ''), NULLIF(lower(btrim(v_row->>'email')), ''));
    IF v_key IS NULL THEN
      CONTINUE;
    END IF;

    SELECT u.id INTO v_id
    FROM public.users u
    WHERE u.role = 'student'
      AND (u.id::TEXT = btrim(COALESCE(v_row->>'id', '')) OR lower(u.email) = lower(btrim(COALESCE(v_row->>'email', ''))))
    LIMIT 1;

    IF v_id IS NULL THEN
      v_unmatched := v_unmatched || to_jsonb(v_key);
      CONTINUE;
    END IF;

    UPDATE public.users u SET
      class_name = CASE WHEN v_row ? 'class_name' THEN NULLIF(left(btrim(COALESCE(v_row->>'class_name', '')), 60), '') ELSE u.class_name END,
      roll_no    = CASE WHEN v_row ? 'roll_no'    THEN NULLIF(left(btrim(COALESCE(v_row->>'roll_no', '')), 30), '')    ELSE u.roll_no END
    WHERE u.id = v_id;
    v_updated := v_updated + 1;
  END LOOP;

  RETURN jsonb_build_object('updated', v_updated, 'unmatched', v_unmatched);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_roster_v1(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_update_roster_v1(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_update_roster_v1(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_roster_v1(JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
