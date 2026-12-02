-- ==============================================================================
-- Student roster + "Who can join" (exam access).
--
-- Approved by the user on 2026-11-29:
--   * CSV import creates students before they sign in ("Not signed in yet");
--     on first sign-in the Google-verified email links the account and copies
--     name, class and roll number from the roster
--   * students can't change their own email (it is always the verified one)
--   * cohort = the student's class (one per student)
--   * exams are 'open' (anyone signed in with the code) or 'assigned' (the
--     exam's class + extra cohorts, plus single students added / removed by
--     email). ALL EXISTING EXAMS STAY OPEN. An assigned exam that nobody can
--     join can't be published.
--   * enforced here: code lookup, exam link, attempt start, direct reads of
--     `exams`; questions already need a started attempt
--   * a not-signed-in student's email can be fixed, or the entry removed
--
-- The caller's email is read from the signed JWT (auth.jwt() ->> 'email'),
-- never from a value the browser sends.
-- ==============================================================================

-- ---------- 1. Roster of students who haven't signed in yet ----------
CREATE TABLE IF NOT EXISTS public.student_roster (
  email TEXT PRIMARY KEY CHECK (email = lower(btrim(email)) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  user_name TEXT,
  class_name TEXT,
  roll_no TEXT,
  linked_user_id UUID UNIQUE REFERENCES public.users(id) ON DELETE SET NULL,
  linked_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.student_roster ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'student_roster'
                 AND policyname = 'Admins can read the roster') THEN
    CREATE POLICY "Admins can read the roster" ON public.student_roster
      FOR SELECT TO authenticated USING (public.examlytic_is_admin());
  END IF;
END $$;
REVOKE ALL ON public.student_roster FROM anon;
REVOKE ALL ON public.student_roster FROM authenticated;
GRANT SELECT ON public.student_roster TO authenticated;
GRANT ALL ON public.student_roster TO service_role;

-- ---------- 2. Students: verified email, admin-only class / roll ----------
-- Replaces the 20261129000700 version: also pins the email to the JWT email.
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
    NEW.email := COALESCE(NULLIF(auth.jwt() ->> 'email', ''), NEW.email);
    NEW.class_name := NULL;
    NEW.roll_no := NULL;
  ELSIF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'Your email comes from your Google account and cannot be changed here.' USING ERRCODE = '42501';
  ELSIF NEW.class_name IS DISTINCT FROM OLD.class_name OR NEW.roll_no IS DISTINCT FROM OLD.roll_no THEN
    RAISE EXCEPTION 'Only an admin can change class or roll number.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- First sign-in: attach the roster entry with the same (verified) email.
CREATE OR REPLACE FUNCTION public.examlytic_link_roster_on_signup()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_r public.student_roster%ROWTYPE;
BEGIN
  IF COALESCE(NEW.role, 'student') <> 'student' OR NEW.email IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_r FROM public.student_roster
  WHERE email = lower(btrim(NEW.email)) AND linked_user_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.users SET
    user_name = COALESCE(NULLIF(btrim(v_r.user_name), ''), user_name),
    class_name = v_r.class_name,
    roll_no = v_r.roll_no
  WHERE id = NEW.id;

  UPDATE public.student_roster SET linked_user_id = NEW.id, linked_at = now(), updated_at = now()
  WHERE email = v_r.email;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_link_roster_on_signup() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_link_roster_on_signup() FROM anon;

DROP TRIGGER IF EXISTS trg_link_roster_on_signup ON public.users;
CREATE TRIGGER trg_link_roster_on_signup
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.examlytic_link_roster_on_signup();

-- ---------- 3. Exam access ----------
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS access_mode TEXT NOT NULL DEFAULT 'open';
ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS access_classes TEXT[] NOT NULL DEFAULT '{}';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exams_access_mode_check') THEN
    ALTER TABLE public.exams ADD CONSTRAINT exams_access_mode_check CHECK (access_mode IN ('open', 'assigned'));
  END IF;
END $$;

-- Single students on an exam, by email (so not-signed-in students work too).
CREATE TABLE IF NOT EXISTS public.exam_access_students (
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (email = lower(btrim(email))),
  effect TEXT NOT NULL CHECK (effect IN ('include', 'exclude')),
  added_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (exam_id, email)
);
ALTER TABLE public.exam_access_students ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'exam_access_students'
                 AND policyname = 'Admins can read exam access') THEN
    CREATE POLICY "Admins can read exam access" ON public.exam_access_students
      FOR SELECT TO authenticated USING (public.examlytic_is_admin());
  END IF;
END $$;
REVOKE ALL ON public.exam_access_students FROM anon;
REVOKE ALL ON public.exam_access_students FROM authenticated;
GRANT SELECT ON public.exam_access_students TO authenticated;
GRANT ALL ON public.exam_access_students TO service_role;

-- Cohort keys of an exam: its own class + extra cohorts, trimmed and lowercased.
CREATE OR REPLACE FUNCTION public.examlytic_cohort_keys(p_class TEXT, p_extra TEXT[])
RETURNS TEXT[]
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(array_agg(DISTINCT lower(btrim(c))), '{}')
  FROM unnest(array_append(COALESCE(p_extra, '{}'), p_class)) c
  WHERE c IS NOT NULL AND btrim(c) <> '';
$$;

REVOKE ALL ON FUNCTION public.examlytic_cohort_keys(TEXT, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_cohort_keys(TEXT, TEXT[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_cohort_keys(TEXT, TEXT[]) TO authenticated, service_role;

-- Can the caller take this exam? Admins: always. Open exams: yes.
-- Assigned: not removed by email, and (added by email OR their class is a cohort).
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
  IF public.examlytic_is_admin() THEN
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

-- What the caller sees: 'not_assigned' hides every other detail of the exam.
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
  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_exam_availability_for_me(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_exam_availability_for_me(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_exam_availability_for_me(UUID) TO authenticated, service_role;

-- How many people could join an assigned exam with these cohorts:
-- signed-in students + not-signed-in roster entries + emails added by hand,
-- minus emails removed by hand.
CREATE OR REPLACE FUNCTION public.examlytic_exam_eligible_count(p_exam_id UUID, p_cohorts TEXT[])
RETURNS INT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH people AS (
    SELECT lower(u.email) AS email, u.class_name FROM public.users u WHERE u.role = 'student'
    UNION ALL
    SELECT r.email, r.class_name FROM public.student_roster r
    WHERE r.linked_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.users u WHERE lower(u.email) = r.email)
  ),
  x AS (SELECT email, effect FROM public.exam_access_students WHERE exam_id = p_exam_id)
  SELECT count(*)::INT FROM (
    SELECT p.email FROM people p
    WHERE lower(btrim(COALESCE(p.class_name, ''))) = ANY (COALESCE(p_cohorts, '{}'))
    UNION
    SELECT x.email FROM x WHERE x.effect = 'include'
  ) eligible
  WHERE NOT EXISTS (SELECT 1 FROM x WHERE x.email = eligible.email AND x.effect = 'exclude');
$$;

REVOKE ALL ON FUNCTION public.examlytic_exam_eligible_count(UUID, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_exam_eligible_count(UUID, TEXT[]) FROM anon;
REVOKE ALL ON FUNCTION public.examlytic_exam_eligible_count(UUID, TEXT[]) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_exam_eligible_count(UUID, TEXT[]) TO service_role;

-- Publishing an assigned exam that nobody can join is refused.
CREATE OR REPLACE FUNCTION public.examlytic_check_assigned_publish()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'published' AND NEW.access_mode = 'assigned' AND NEW.archived_at IS NULL
     AND (TG_OP = 'INSERT'
          OR OLD.status IS DISTINCT FROM NEW.status
          OR OLD.access_mode IS DISTINCT FROM NEW.access_mode
          OR OLD.class_name IS DISTINCT FROM NEW.class_name
          OR OLD.access_classes IS DISTINCT FROM NEW.access_classes)
     AND public.examlytic_exam_eligible_count(NEW.id, public.examlytic_cohort_keys(NEW.class_name, NEW.access_classes)) = 0 THEN
    RAISE EXCEPTION 'NO_ELIGIBLE_STUDENTS: nobody can join this exam yet. Add students to its class or change who can join.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_check_assigned_publish() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_check_assigned_publish() FROM anon;

DROP TRIGGER IF EXISTS trg_exams_check_assigned_publish ON public.exams;
CREATE TRIGGER trg_exams_check_assigned_publish
  BEFORE INSERT OR UPDATE ON public.exams
  FOR EACH ROW EXECUTE FUNCTION public.examlytic_check_assigned_publish();

-- ---------- 4. Enforcement ----------

-- 4a. Starting an attempt (replaces the 20261129000100 version: adds the access check).
CREATE OR REPLACE FUNCTION public.protect_exam_attempts_insert()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  v_availability TEXT;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF public.examlytic_is_admin() THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL OR NEW.student_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Permission denied: Cannot start an exam attempt for another student.' USING ERRCODE = '42501';
  END IF;

  v_availability := public.examlytic_exam_availability_for_me(NEW.exam_id);
  IF v_availability <> 'open' THEN
    RAISE EXCEPTION 'EXAM_NOT_AVAILABLE:%', v_availability USING ERRCODE = 'P0001';
  END IF;

  NEW.status := 'in_progress';
  NEW.score := NULL;
  NEW.submitted_at := NULL;
  NEW.completed_at := NULL;
  NEW.started_at := now();
  NEW.last_heartbeat_at := now();

  PERFORM public.examlytic_expire_my_stale_attempts(NEW.exam_id);

  RETURN NEW;
END;
$$;

-- 4b. Entering a code.
CREATE OR REPLACE FUNCTION public.resolve_exam_code_v1(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_raw TEXT := upper(regexp_replace(COALESCE(p_code, ''), '\s', '', 'g'));
  v_exam public.exams%ROWTYPE;
  v_availability TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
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

-- 4c. Opening the exam link (intro / attempt / blocked pages).
CREATE OR REPLACE FUNCTION public.get_exam_public_info_v1(p_exam_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam public.exams%ROWTYPE;
  v_availability TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_exam FROM public.exams WHERE id = p_exam_id;
  IF v_exam.id IS NULL THEN
    RETURN NULL;
  END IF;

  v_availability := public.examlytic_exam_availability_for_me(v_exam.id);
  IF v_availability = 'not_assigned' THEN
    RETURN jsonb_build_object('id', v_exam.id, 'availability', v_availability);
  END IF;

  RETURN jsonb_build_object(
    'id', v_exam.id,
    'title', v_exam.title,
    'subject', v_exam.subject,
    'class_name', v_exam.class_name,
    'instructions', v_exam.instructions,
    'duration_minutes', v_exam.duration_minutes,
    'support_email', v_exam.support_email,
    'is_active', v_exam.is_active,
    'status', v_exam.status,
    'code', v_exam.code,
    'start_at', v_exam.start_at,
    'end_at', v_exam.end_at,
    'question_count', CASE WHEN jsonb_typeof(v_exam.questions) = 'array' THEN jsonb_array_length(v_exam.questions) ELSE 0 END,
    'availability', v_availability
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_exam_public_info_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_exam_public_info_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_exam_public_info_v1(UUID) TO authenticated, service_role;

-- 4d. Direct reads of `exams`: only exams the student may take, or already attempted.
DROP POLICY IF EXISTS "Allow authenticated users to read exams" ON public.exams;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'exams'
                 AND policyname = 'Read exams you can take or took') THEN
    CREATE POLICY "Read exams you can take or took" ON public.exams
      FOR SELECT TO authenticated
      USING (
        public.examlytic_is_admin()
        OR public.examlytic_can_take_exam(id)
        OR EXISTS (SELECT 1 FROM public.exam_attempts a WHERE a.exam_id = exams.id AND a.student_id = auth.uid())
      );
  END IF;
END $$;

-- ---------- 5. Admin functions ----------

-- Students who haven't signed in yet.
CREATE OR REPLACE FUNCTION public.admin_list_pending_students_v1()
RETURNS TABLE (email TEXT, user_name TEXT, class_name TEXT, roll_no TEXT, created_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.email, COALESCE(r.user_name, ''), COALESCE(r.class_name, ''), COALESCE(r.roll_no, ''), r.created_at
  FROM public.student_roster r
  WHERE r.linked_user_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.users u WHERE lower(u.email) = r.email)
  ORDER BY lower(COALESCE(NULLIF(r.user_name, ''), r.email));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_pending_students_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_pending_students_v1() FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_list_pending_students_v1() TO authenticated, service_role;

-- Class / roll / name for students, one edit or a CSV import.
-- p_rows: [{ "id": "<uuid>" | "email": "...", "user_name"?, "class_name"?, "roll_no"? }]
--  * id or email of a signed-in student -> their account is updated
--  * email nobody has signed in with    -> a "Not signed in yet" student is created / updated
--  * an admin's email, an unknown id, an invalid email -> reported in `unmatched`
-- A missing key keeps the value; '' clears class / roll (an empty name is ignored).
CREATE OR REPLACE FUNCTION public.admin_update_roster_v1(p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_row JSONB;
  v_id TEXT;
  v_email TEXT;
  v_uid UUID;
  v_role TEXT;
  v_name TEXT;
  v_updated INT := 0;
  v_created INT := 0;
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
    v_id := NULLIF(btrim(v_row->>'id'), '');
    v_email := NULLIF(lower(btrim(v_row->>'email')), '');
    v_name := NULLIF(left(btrim(COALESCE(v_row->>'user_name', '')), 120), '');
    IF v_id IS NULL AND v_email IS NULL THEN
      CONTINUE;
    END IF;

    -- SELECT INTO sets both to NULL when no row matches.
    IF v_id IS NOT NULL THEN
      SELECT u.id, u.role INTO v_uid, v_role FROM public.users u WHERE u.id::TEXT = v_id;
    ELSE
      SELECT u.id, u.role INTO v_uid, v_role FROM public.users u WHERE lower(u.email) = v_email;
    END IF;

    IF v_uid IS NOT NULL AND v_role = 'student' THEN
      UPDATE public.users u SET
        user_name  = COALESCE(v_name, u.user_name),
        class_name = CASE WHEN v_row ? 'class_name' THEN NULLIF(left(btrim(COALESCE(v_row->>'class_name', '')), 60), '') ELSE u.class_name END,
        roll_no    = CASE WHEN v_row ? 'roll_no'    THEN NULLIF(left(btrim(COALESCE(v_row->>'roll_no', '')), 30), '')    ELSE u.roll_no END
      WHERE u.id = v_uid;
      v_updated := v_updated + 1;

    ELSIF v_uid IS NULL AND v_id IS NULL
          AND v_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
      IF EXISTS (SELECT 1 FROM public.student_roster r WHERE r.email = v_email) THEN
        UPDATE public.student_roster r SET
          user_name  = COALESCE(v_name, r.user_name),
          class_name = CASE WHEN v_row ? 'class_name' THEN NULLIF(left(btrim(COALESCE(v_row->>'class_name', '')), 60), '') ELSE r.class_name END,
          roll_no    = CASE WHEN v_row ? 'roll_no'    THEN NULLIF(left(btrim(COALESCE(v_row->>'roll_no', '')), 30), '')    ELSE r.roll_no END,
          updated_at = now()
        WHERE r.email = v_email;
        v_updated := v_updated + 1;
      ELSE
        INSERT INTO public.student_roster (email, user_name, class_name, roll_no, created_by)
        VALUES (v_email, v_name,
                NULLIF(left(btrim(COALESCE(v_row->>'class_name', '')), 60), ''),
                NULLIF(left(btrim(COALESCE(v_row->>'roll_no', '')), 30), ''),
                auth.uid());
        v_created := v_created + 1;
      END IF;

    ELSE
      v_unmatched := v_unmatched || to_jsonb(COALESCE(v_id, v_email));
    END IF;
  END LOOP;

  RETURN jsonb_build_object('updated', v_updated, 'created', v_created, 'unmatched', v_unmatched);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_roster_v1(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_update_roster_v1(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_update_roster_v1(JSONB) TO authenticated, service_role;

-- Fix the email of a student who hasn't signed in yet.
CREATE OR REPLACE FUNCTION public.admin_update_pending_email_v1(p_email TEXT, p_new_email TEXT)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_old TEXT := lower(btrim(COALESCE(p_email, '')));
  v_new TEXT := lower(btrim(COALESCE(p_new_email, '')));
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF v_new !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'That is not an email address.' USING ERRCODE = '22023';
  END IF;
  IF v_old = v_new THEN
    RETURN jsonb_build_object('email', v_new);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.student_roster WHERE email = v_old AND linked_user_id IS NULL) THEN
    RAISE EXCEPTION 'Student not found or already signed in.' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.users WHERE lower(email) = v_new)
     OR EXISTS (SELECT 1 FROM public.student_roster WHERE email = v_new) THEN
    RAISE EXCEPTION 'Another student already uses that email.' USING ERRCODE = '23505';
  END IF;

  UPDATE public.student_roster SET email = v_new, updated_at = now() WHERE email = v_old;
  UPDATE public.exam_access_students x SET email = v_new
  WHERE x.email = v_old
    AND NOT EXISTS (SELECT 1 FROM public.exam_access_students y WHERE y.exam_id = x.exam_id AND y.email = v_new);
  RETURN jsonb_build_object('email', v_new);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_pending_email_v1(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_update_pending_email_v1(TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_update_pending_email_v1(TEXT, TEXT) TO authenticated, service_role;

-- Remove a student who hasn't signed in yet (they have no exams, so nothing else is lost).
CREATE OR REPLACE FUNCTION public.admin_remove_pending_student_v1(p_email TEXT)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_email TEXT := lower(btrim(COALESCE(p_email, '')));
  v_count INT;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  -- Only never-signed-in entries (search_path is pinned to public).
  DELETE FROM student_roster WHERE email = v_email AND linked_user_id IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'Student not found or already signed in.' USING ERRCODE = 'P0002';
  END IF;

  -- Their per-exam additions go too, unless someone signed in with that email.
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE lower(email) = v_email) THEN
    DELETE FROM exam_access_students WHERE email = v_email;
  END IF;
  RETURN jsonb_build_object('removed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_remove_pending_student_v1(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_remove_pending_student_v1(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_remove_pending_student_v1(TEXT) TO authenticated, service_role;

-- "Who can join" of one exam.
CREATE OR REPLACE FUNCTION public.admin_exam_access_v1(p_exam_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam RECORD;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  SELECT id, access_mode, class_name, access_classes, status INTO v_exam FROM public.exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'exam_id', v_exam.id,
    'mode', v_exam.access_mode,
    'status', v_exam.status,
    'exam_class', COALESCE(v_exam.class_name, ''),
    'classes', to_jsonb(v_exam.access_classes),
    'students', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('email', x.email, 'effect', x.effect) ORDER BY x.email)
      FROM public.exam_access_students x WHERE x.exam_id = p_exam_id
    ), '[]'::JSONB),
    'eligible', public.examlytic_exam_eligible_count(v_exam.id, public.examlytic_cohort_keys(v_exam.class_name, v_exam.access_classes))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_exam_access_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_exam_access_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_exam_access_v1(UUID) TO authenticated, service_role;

-- Save "Who can join".
-- p_classes: extra cohorts (the exam's own class always counts)
-- p_students: [{ "email": "...", "effect": "include" | "exclude" }] replaces the list
CREATE OR REPLACE FUNCTION public.admin_set_exam_access_v1(p_exam_id UUID, p_mode TEXT, p_classes TEXT[], p_students JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam RECORD;
  v_classes TEXT[];
  v_eligible INT;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_mode NOT IN ('open', 'assigned') THEN
    RAISE EXCEPTION 'Invalid access mode' USING ERRCODE = '22023';
  END IF;
  IF p_students IS NOT NULL AND jsonb_typeof(p_students) <> 'array' THEN
    RAISE EXCEPTION 'Students must be an array' USING ERRCODE = '22023';
  END IF;

  SELECT id, class_name, status, archived_at INTO v_exam FROM public.exams WHERE id = p_exam_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam not found' USING ERRCODE = 'P0002';
  END IF;

  -- Extra cohorts: trimmed, distinct (case-insensitive), without the exam's own class.
  SELECT COALESCE(array_agg(c ORDER BY lower(c)), '{}') INTO v_classes
  FROM (
    SELECT DISTINCT ON (lower(btrim(c))) left(btrim(c), 60) AS c
    FROM unnest(COALESCE(p_classes, '{}')) c
    WHERE c IS NOT NULL AND btrim(c) <> ''
      AND lower(btrim(c)) IS DISTINCT FROM lower(btrim(COALESCE(v_exam.class_name, '')))
  ) d;

  -- The single-student list is replaced as a whole (search_path is pinned to public).
  DELETE FROM exam_access_students WHERE exam_id = p_exam_id;
  INSERT INTO public.exam_access_students (exam_id, email, effect, added_by)
  SELECT DISTINCT ON (lower(btrim(s->>'email'))) p_exam_id, lower(btrim(s->>'email')), s->>'effect', auth.uid()
  FROM jsonb_array_elements(COALESCE(p_students, '[]'::JSONB)) s
  WHERE s->>'effect' IN ('include', 'exclude')
    AND lower(btrim(COALESCE(s->>'email', ''))) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$';

  UPDATE public.exams SET access_mode = p_mode, access_classes = v_classes WHERE id = p_exam_id;

  v_eligible := public.examlytic_exam_eligible_count(p_exam_id, public.examlytic_cohort_keys(v_exam.class_name, v_classes));
  IF p_mode = 'assigned' AND v_exam.status = 'published' AND v_exam.archived_at IS NULL AND v_eligible = 0 THEN
    RAISE EXCEPTION 'NO_ELIGIBLE_STUDENTS: nobody could join this published exam. Add a cohort or a student.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object('mode', p_mode, 'classes', to_jsonb(v_classes), 'eligible', v_eligible);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_exam_access_v1(UUID, TEXT, TEXT[], JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_set_exam_access_v1(UUID, TEXT, TEXT[], JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_set_exam_access_v1(UUID, TEXT, TEXT[], JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
