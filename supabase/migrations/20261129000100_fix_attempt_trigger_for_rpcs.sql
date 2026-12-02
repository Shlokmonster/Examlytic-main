-- ==============================================================================
-- Fix: student marks were not being stored.
--
-- protect_exam_attempts_update() (20261123000100_exam_security_reliability_hardening)
-- decided "is this a student?" only from auth.uid() / the JWT. Inside the trusted
-- SECURITY DEFINER RPCs (submit_student_exam_attempt_v1, heartbeats,
-- save_student_answers_v1) the JWT is still the student's, so the RPCs' own
-- UPDATE of score / status / last_heartbeat_at was rejected (42501) and the
-- whole submit rolled back.
--
-- Technique: the trigger function becomes SECURITY INVOKER and first checks
-- current_user:
--   * direct PostgREST writes run as 'authenticated' / 'anon'  -> rules apply
--   * writes from inside a SECURITY DEFINER RPC run as the RPC owner -> trusted
--   * SQL editor / migrations run as postgres                     -> trusted
-- Students cannot change current_user (PostgREST sets the role from the signed
-- JWT, and no exposed function runs SET ROLE), so this cannot be spoofed.
-- IMPORTANT: the trigger functions must stay SECURITY INVOKER. If they were
-- SECURITY DEFINER, current_user would always be the owner and every check
-- would be skipped.
--
-- Also:
--   * INSERT guard: a student can only create their own attempt, and it always
--     starts as in_progress with no score (previously a student could insert a
--     'completed' attempt with any score). Stale past-deadline open attempts of
--     the same exam are expired first (the client's direct status writes are
--     blocked by the update rule).
--   * When an attempt is completed, the student's other open attempts for the
--     same exam become 'abandoned' (server-side, so it works for every client).
--   * protect_user_role_elevation gets the same guard so admins can be promoted
--     from the SQL editor / Table Editor. enforce_new_user_default_role is NOT
--     changed (sign-up hooks also run as a trusted role).
--
-- Additive: no tables, columns or data are removed.
-- ==============================================================================

-- ---------- helpers (definer: read users / attempts regardless of RLS) ----------
CREATE OR REPLACE FUNCTION public.examlytic_is_admin()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'admin');
$$;

REVOKE ALL ON FUNCTION public.examlytic_is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_is_admin() FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_is_admin() TO service_role;

-- Expire the CALLER's own open attempts for an exam whose time (+1 min grace)
-- is already over. Only ever touches auth.uid()'s rows, so it is safe to expose.
CREATE OR REPLACE FUNCTION public.examlytic_expire_my_stale_attempts(p_exam_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.exam_attempts a
  SET status = 'expired'
  FROM public.exams e
  WHERE e.id = a.exam_id
    AND a.exam_id = p_exam_id
    AND a.student_id = auth.uid()
    AND a.submitted_at IS NULL
    AND a.status IN ('in_progress', 'interrupted')
    AND COALESCE(a.started_at, a.created_at)
        + make_interval(mins => COALESCE(e.duration_minutes, 0) + 1) < now();
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_expire_my_stale_attempts(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_expire_my_stale_attempts(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_expire_my_stale_attempts(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.examlytic_expire_my_stale_attempts(UUID) TO service_role;

-- ---------- 1. UPDATE rule on exam_attempts (the bug) ----------
CREATE OR REPLACE FUNCTION public.protect_exam_attempts_update()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  -- Trusted contexts: definer RPCs, service role, SQL editor, migrations.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF public.examlytic_is_admin() THEN
    RETURN NEW;
  END IF;

  -- Direct writes from a student (same rules as before):
  IF NEW.student_id IS DISTINCT FROM OLD.student_id THEN
    RAISE EXCEPTION 'Permission denied: Cannot reassign student_id on an exam attempt.' USING ERRCODE = '42501';
  END IF;
  IF NEW.exam_id IS DISTINCT FROM OLD.exam_id THEN
    RAISE EXCEPTION 'Permission denied: Cannot reassign exam_id on an exam attempt.' USING ERRCODE = '42501';
  END IF;
  IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'Permission denied: Exam start timestamp is immutable.' USING ERRCODE = '42501';
  END IF;
  IF NEW.score IS DISTINCT FROM OLD.score THEN
    RAISE EXCEPTION 'Permission denied: Students cannot directly alter examination scores. Must submit through server RPC.' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Permission denied: Students cannot directly alter lifecycle status. Must use heartbeat or submission RPC.' USING ERRCODE = '42501';
  END IF;
  IF NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'Permission denied: Direct modification of submitted_at timestamp is prohibited.' USING ERRCODE = '42501';
  END IF;
  IF NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'Permission denied: Direct modification of completed_at timestamp is prohibited.' USING ERRCODE = '42501';
  END IF;
  IF NEW.last_heartbeat_at IS DISTINCT FROM OLD.last_heartbeat_at THEN
    RAISE EXCEPTION 'Permission denied: Direct modification of last_heartbeat_at is prohibited. Use heartbeat RPC.' USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('completed', 'expired', 'terminated', 'abandoned') OR OLD.submitted_at IS NOT NULL THEN
    IF NEW.answers IS DISTINCT FROM OLD.answers THEN
      RAISE EXCEPTION 'Permission denied: Cannot modify answers on a closed or submitted exam attempt.' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_exam_attempts ON public.exam_attempts;
CREATE TRIGGER trg_protect_exam_attempts
  BEFORE UPDATE ON public.exam_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_exam_attempts_update();

-- ---------- 2. INSERT rule on exam_attempts (new) ----------
CREATE OR REPLACE FUNCTION public.protect_exam_attempts_insert()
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

  IF auth.uid() IS NULL OR NEW.student_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Permission denied: Cannot start an exam attempt for another student.' USING ERRCODE = '42501';
  END IF;

  -- A new attempt always starts clean; only the server may finish and score it.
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

DROP TRIGGER IF EXISTS trg_protect_exam_attempts_insert ON public.exam_attempts;
CREATE TRIGGER trg_protect_exam_attempts_insert
  BEFORE INSERT ON public.exam_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_exam_attempts_insert();

-- ---------- 3. On completion, abandon the student's other open attempts ----------
CREATE OR REPLACE FUNCTION public.exam_attempts_abandon_siblings()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.exam_attempts
  SET status = 'abandoned'
  WHERE exam_id = NEW.exam_id
    AND student_id = NEW.student_id
    AND id <> NEW.id
    AND submitted_at IS NULL
    AND status IN ('in_progress', 'interrupted');
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.exam_attempts_abandon_siblings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.exam_attempts_abandon_siblings() FROM anon;

DROP TRIGGER IF EXISTS trg_exam_attempts_after_complete ON public.exam_attempts;
CREATE TRIGGER trg_exam_attempts_after_complete
  AFTER UPDATE OF status ON public.exam_attempts
  FOR EACH ROW
  WHEN (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed')
  EXECUTE FUNCTION public.exam_attempts_abandon_siblings();

-- ---------- 4. Role changes: allow trusted contexts (SQL editor / Table Editor) ----------
CREATE OR REPLACE FUNCTION public.protect_user_role_elevation()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF NOT public.examlytic_is_admin() AND NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Unauthorized: Users cannot modify their security authorization role.' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_user_role ON public.users;
CREATE TRIGGER trg_protect_user_role
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_user_role_elevation();

NOTIFY pgrst, 'reload schema';
