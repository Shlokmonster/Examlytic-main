-- ==============================================================================
-- Phase 3: Face Recognition Auth Storage, Templates, Audit Logs & Status RPCs
--
-- Security design:
--   * Private bucket `face-references`: stores original reference photographs.
--   * `public.face_profiles`: enrollment status visible to owner & admins.
--   * `public.face_templates`: encrypted 128-D SFace embeddings; strictly
--     service_role only (zero client SELECT/WRITE access).
--   * `public.face_verification_logs`: server-written verification audit trail
--     with `verified_until` window; students cannot forge verification rows.
-- ==============================================================================

-- ---------- 1. Private Supabase Storage bucket ----------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'face-references',
  'face-references',
  FALSE,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'face_references_admin_all'
  ) THEN
    CREATE POLICY face_references_admin_all
      ON storage.objects
      FOR ALL
      TO authenticated
      USING (bucket_id = 'face-references' AND public.examlytic_is_admin())
      WITH CHECK (bucket_id = 'face-references' AND public.examlytic_is_admin());
  END IF;
END $$;

-- ---------- 2. Face Profiles (Enrollment State) ----------
CREATE TABLE IF NOT EXISTS public.face_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  storage_path TEXT NOT NULL,
  enrollment_status TEXT NOT NULL DEFAULT 'enrolled'
    CHECK (enrollment_status IN ('pending', 'enrolled', 'revoked')),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  enrolled_by UUID REFERENCES public.users(id) ON DELETE SET NULL
);

ALTER TABLE public.face_profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'face_profiles'
      AND policyname = 'face_profiles_select_own_or_admin'
  ) THEN
    CREATE POLICY face_profiles_select_own_or_admin
      ON public.face_profiles
      FOR SELECT
      TO authenticated
      USING (user_id = auth.uid() OR public.examlytic_is_admin());
  END IF;
END $$;

GRANT SELECT ON public.face_profiles TO authenticated;
GRANT ALL ON public.face_profiles TO service_role;

-- ---------- 3. Encrypted Face Templates (service_role ONLY) ----------
CREATE TABLE IF NOT EXISTS public.face_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  model_version TEXT NOT NULL DEFAULT 'sface_2021dec',
  encrypted_embedding TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.face_templates ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.face_templates FROM PUBLIC;
REVOKE ALL ON public.face_templates FROM anon;
REVOKE ALL ON public.face_templates FROM authenticated;
GRANT ALL ON public.face_templates TO service_role;

-- ---------- 4. Biometric Verification Audit Logs ----------
CREATE TABLE IF NOT EXISTS public.face_verification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  verification_type TEXT NOT NULL
    CHECK (verification_type IN ('enroll', 'login_1to1', 'identify_1toN', 'liveness')),
  matched BOOLEAN NOT NULL DEFAULT FALSE,
  similarity_score NUMERIC(7, 6) NOT NULL DEFAULT 0,
  liveness_passed BOOLEAN NOT NULL DEFAULT FALSE,
  failure_reason TEXT,
  verified_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_face_verif_logs_user_recent
  ON public.face_verification_logs (user_id, created_at DESC);

ALTER TABLE public.face_verification_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'face_verification_logs'
      AND policyname = 'face_verif_logs_select_own_or_admin'
  ) THEN
    CREATE POLICY face_verif_logs_select_own_or_admin
      ON public.face_verification_logs
      FOR SELECT
      TO authenticated
      USING (user_id = auth.uid() OR public.examlytic_is_admin());
  END IF;
END $$;

REVOKE ALL ON public.face_verification_logs FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.face_verification_logs FROM authenticated;
GRANT SELECT ON public.face_verification_logs TO authenticated;
GRANT ALL ON public.face_verification_logs TO service_role;

-- ---------- 5. RPC: Caller Face Auth Status ----------
CREATE OR REPLACE FUNCTION public.get_my_face_auth_status_v1()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_role TEXT;
  v_profile RECORD;
  v_verified_until TIMESTAMPTZ;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(role, 'student') INTO v_role
  FROM public.users
  WHERE id = v_uid;

  -- Admins do not require face gate per workspace policy
  IF v_role = 'admin' THEN
    RETURN jsonb_build_object(
      'requires_face_auth', false,
      'enrolled', true,
      'enrollment_status', 'exempt_admin',
      'face_verified', true,
      'verified_until', NULL
    );
  END IF;

  SELECT enrollment_status, enrolled_at, storage_path
  INTO v_profile
  FROM public.face_profiles
  WHERE user_id = v_uid;

  SELECT verified_until INTO v_verified_until
  FROM public.face_verification_logs
  WHERE user_id = v_uid
    AND verification_type = 'login_1to1'
    AND matched = TRUE
    AND liveness_passed = TRUE
    AND verified_until > now()
  ORDER BY created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'requires_face_auth', true,
    'enrolled', COALESCE(v_profile.enrollment_status = 'enrolled', false),
    'enrollment_status', COALESCE(v_profile.enrollment_status, 'not_enrolled'),
    'face_verified', (v_verified_until IS NOT NULL AND COALESCE(v_profile.enrollment_status = 'enrolled', false)),
    'verified_until', v_verified_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_face_auth_status_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_face_auth_status_v1() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_face_auth_status_v1() TO authenticated, service_role;

-- ---------- 6. RPC: Admin Enrollment Roster & Revocation ----------
CREATE OR REPLACE FUNCTION public.admin_list_face_enrollments_v1()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      u.id AS user_id,
      u.email,
      u.user_name,
      COALESCE(fp.enrollment_status, 'not_enrolled') AS enrollment_status,
      fp.enrolled_at,
      fp.storage_path
    FROM public.users u
    LEFT JOIN public.face_profiles fp ON fp.user_id = u.id
    WHERE COALESCE(u.role, 'student') = 'student'
    ORDER BY u.email ASC
  ) t;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_face_enrollments_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_face_enrollments_v1() FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_list_face_enrollments_v1() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

