-- ==============================================================================
-- Settings (admin v2): workspace settings, logo storage, admin team + invites.
--
-- Approved by the user on 2026-11-29 (Phase 9):
--   * one settings row: institution name, logo, timezone, support email,
--     exam defaults, alert preferences (email digest stays hidden until email
--     exists, so it isn't stored)
--   * the logo lives in a public Storage bucket `branding` (admins upload)
--   * students and the login page can read only the name + logo
--   * roles stay student / admin (no proctor role for now)
--   * invite an admin by email: they become admin on first Google sign-in
--     with that verified email; someone who already has a student account is
--     promoted right away after the admin confirms
--   * removing an admin makes them a student; you can't remove yourself or
--     the last admin
-- Additive: two tables, one bucket + its policies, a sign-up trigger, RPCs.
-- ==============================================================================

-- ---------- 1. Settings (a single row) ----------
CREATE TABLE IF NOT EXISTS public.workspace_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  institution TEXT NOT NULL DEFAULT '' CHECK (length(institution) <= 120),
  logo_url TEXT CHECK (logo_url IS NULL OR length(logo_url) <= 1000),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  support_email TEXT NOT NULL DEFAULT '' CHECK (length(support_email) <= 200),
  exam_defaults JSONB NOT NULL DEFAULT
    '{"duration_minutes": 60, "webcam_proctoring": true, "strict_tabs": true, "availability": "anytime"}',
  alerts JSONB NOT NULL DEFAULT
    '{"cooldown_seconds": 30, "sound": false, "notify": {"ai_flags": true, "browser": true, "disconnects": true, "starting": true, "submissions": false}}',
  updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.workspace_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.workspace_settings ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_settings'
                 AND policyname = 'Admins can read settings') THEN
    CREATE POLICY "Admins can read settings" ON public.workspace_settings
      FOR SELECT TO authenticated USING (public.examlytic_is_admin());
  END IF;
END $$;
-- Writes go through admin_save_settings_v1 (validated).
REVOKE ALL ON public.workspace_settings FROM anon;
REVOKE ALL ON public.workspace_settings FROM authenticated;
GRANT SELECT ON public.workspace_settings TO authenticated;
GRANT ALL ON public.workspace_settings TO service_role;

-- Name + logo for the login and student pages (no other settings).
CREATE OR REPLACE FUNCTION public.get_workspace_branding_v1()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object('institution', s.institution, 'logo_url', s.logo_url)
  FROM public.workspace_settings s WHERE s.id;
$$;

REVOKE ALL ON FUNCTION public.get_workspace_branding_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_workspace_branding_v1() FROM anon;
-- The login page shows the logo before anyone signs in.
GRANT EXECUTE ON FUNCTION public.get_workspace_branding_v1() TO anon, authenticated, service_role;

-- Save settings. p_settings: { institution, logo_url, timezone, support_email, exam_defaults, alerts }
-- Missing keys keep their value. Values are checked and clamped here.
CREATE OR REPLACE FUNCTION public.admin_save_settings_v1(p_settings JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_cur public.workspace_settings%ROWTYPE;
  v_tz TEXT;
  v_email TEXT;
  v_logo TEXT;
  v_defaults JSONB;
  v_alerts JSONB;
  v_notify JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN
    RAISE EXCEPTION 'Settings must be an object' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_cur FROM public.workspace_settings WHERE id FOR UPDATE;

  v_tz := COALESCE(NULLIF(btrim(p_settings->>'timezone'), ''), v_cur.timezone);
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    RAISE EXCEPTION 'Unknown timezone: %', v_tz USING ERRCODE = '22023';
  END IF;

  v_email := CASE WHEN p_settings ? 'support_email' THEN btrim(COALESCE(p_settings->>'support_email', '')) ELSE v_cur.support_email END;
  IF v_email <> '' AND v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'The support email is not an email address.' USING ERRCODE = '22023';
  END IF;

  -- The logo must be a file in our own branding bucket (or none).
  v_logo := CASE WHEN p_settings ? 'logo_url' THEN NULLIF(btrim(COALESCE(p_settings->>'logo_url', '')), '') ELSE v_cur.logo_url END;
  IF v_logo IS NOT NULL AND v_logo !~ '/storage/v1/object/public/branding/' THEN
    RAISE EXCEPTION 'The logo must be uploaded through Settings.' USING ERRCODE = '22023';
  END IF;

  v_defaults := v_cur.exam_defaults || COALESCE(p_settings->'exam_defaults', '{}'::JSONB);
  v_defaults := jsonb_build_object(
    'duration_minutes', LEAST(600, GREATEST(5, COALESCE((v_defaults->>'duration_minutes')::NUMERIC, 60)::INT)),
    'webcam_proctoring', COALESCE((v_defaults->>'webcam_proctoring')::BOOLEAN, TRUE),
    'strict_tabs', COALESCE((v_defaults->>'strict_tabs')::BOOLEAN, TRUE),
    'availability', CASE WHEN v_defaults->>'availability' = 'window' THEN 'window' ELSE 'anytime' END
  );

  v_alerts := v_cur.alerts || COALESCE(p_settings->'alerts', '{}'::JSONB);
  v_notify := COALESCE(v_cur.alerts->'notify', '{}'::JSONB) || COALESCE(p_settings->'alerts'->'notify', '{}'::JSONB);
  v_alerts := jsonb_build_object(
    'cooldown_seconds', LEAST(300, GREATEST(0, COALESCE((v_alerts->>'cooldown_seconds')::NUMERIC, 30)::INT)),
    'sound', COALESCE((v_alerts->>'sound')::BOOLEAN, FALSE),
    'notify', jsonb_build_object(
      'ai_flags', COALESCE((v_notify->>'ai_flags')::BOOLEAN, TRUE),
      'browser', COALESCE((v_notify->>'browser')::BOOLEAN, TRUE),
      'disconnects', COALESCE((v_notify->>'disconnects')::BOOLEAN, TRUE),
      'starting', COALESCE((v_notify->>'starting')::BOOLEAN, TRUE),
      'submissions', COALESCE((v_notify->>'submissions')::BOOLEAN, FALSE)
    )
  );

  UPDATE public.workspace_settings SET
    institution = CASE WHEN p_settings ? 'institution' THEN left(btrim(COALESCE(p_settings->>'institution', '')), 120) ELSE institution END,
    logo_url = v_logo,
    timezone = v_tz,
    support_email = v_email,
    exam_defaults = v_defaults,
    alerts = v_alerts,
    updated_by = auth.uid(),
    updated_at = now()
  WHERE id
  RETURNING * INTO v_cur;

  RETURN to_jsonb(v_cur) - 'id';
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_settings_v1(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_save_settings_v1(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_save_settings_v1(JSONB) TO authenticated, service_role;

-- ---------- 2. Logo bucket ----------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('branding', 'branding', TRUE, 1048576, ARRAY['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- Public bucket: anyone can view the logo by URL; only admins upload / replace / remove.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                 AND policyname = 'Admins upload branding') THEN
    CREATE POLICY "Admins upload branding" ON storage.objects
      FOR INSERT TO authenticated WITH CHECK (bucket_id = 'branding' AND public.examlytic_is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                 AND policyname = 'Admins update branding') THEN
    CREATE POLICY "Admins update branding" ON storage.objects
      FOR UPDATE TO authenticated USING (bucket_id = 'branding' AND public.examlytic_is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                 AND policyname = 'Admins remove branding') THEN
    CREATE POLICY "Admins remove branding" ON storage.objects
      FOR DELETE TO authenticated USING (bucket_id = 'branding' AND public.examlytic_is_admin());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                 AND policyname = 'Admins list branding') THEN
    CREATE POLICY "Admins list branding" ON storage.objects
      FOR SELECT TO authenticated USING (bucket_id = 'branding' AND public.examlytic_is_admin());
  END IF;
END $$;

-- ---------- 3. Admin team + invites ----------
CREATE TABLE IF NOT EXISTS public.admin_invites (
  email TEXT PRIMARY KEY CHECK (email = lower(btrim(email)) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  invited_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ
);
ALTER TABLE public.admin_invites ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'admin_invites'
                 AND policyname = 'Admins can read invites') THEN
    CREATE POLICY "Admins can read invites" ON public.admin_invites
      FOR SELECT TO authenticated USING (public.examlytic_is_admin());
  END IF;
END $$;
REVOKE ALL ON public.admin_invites FROM anon;
REVOKE ALL ON public.admin_invites FROM authenticated;
GRANT SELECT ON public.admin_invites TO authenticated;
GRANT ALL ON public.admin_invites TO service_role;

-- First sign-in with an invited (verified) email -> admin.
-- NEW.email is the Google-verified email: Supabase's sign-up trigger copies it
-- from auth.users, and protect_user_roster_fields pins browser inserts to the JWT email.
CREATE OR REPLACE FUNCTION public.examlytic_accept_admin_invite_on_signup()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.email IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE public.admin_invites SET accepted_user_id = NEW.id, accepted_at = now()
  WHERE email = lower(btrim(NEW.email)) AND accepted_at IS NULL;
  IF FOUND THEN
    UPDATE public.users SET role = 'admin' WHERE id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.examlytic_accept_admin_invite_on_signup() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_accept_admin_invite_on_signup() FROM anon;

DROP TRIGGER IF EXISTS trg_accept_admin_invite_on_signup ON public.users;
CREATE TRIGGER trg_accept_admin_invite_on_signup
  AFTER INSERT ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.examlytic_accept_admin_invite_on_signup();

-- Admins + pending invites.
CREATE OR REPLACE FUNCTION public.admin_list_team_v1()
RETURNS TABLE (
  kind TEXT,          -- 'admin' | 'invite'
  user_id UUID,
  user_name TEXT,
  email TEXT,
  user_avatar TEXT,
  since TIMESTAMPTZ,  -- account created / invite sent
  invited_by_name TEXT,
  is_me BOOLEAN
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT 'admin'::TEXT, u.id, COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1)), u.email, u.user_avatar,
         u.created_at, NULL::TEXT, u.id = auth.uid()
  FROM public.users u WHERE u.role = 'admin'
  UNION ALL
  SELECT 'invite'::TEXT, NULL::UUID, split_part(i.email, '@', 1), i.email, NULL::TEXT,
         i.invited_at, COALESCE(NULLIF(b.user_name, ''), split_part(b.email, '@', 1)), FALSE
  FROM public.admin_invites i LEFT JOIN public.users b ON b.id = i.invited_by
  WHERE i.accepted_at IS NULL
  ORDER BY 1, 6;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_team_v1() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_team_v1() FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_list_team_v1() TO authenticated, service_role;

-- Invite an admin.
--   new email                         -> invite, accepted on first sign-in
--   existing student, p_promote=false -> { status: 'needs_confirm', name } (nothing changes)
--   existing student, p_promote=true  -> promoted now
--   already an admin                  -> { status: 'already_admin' }
CREATE OR REPLACE FUNCTION public.admin_invite_admin_v1(p_email TEXT, p_promote_existing BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_email TEXT := lower(btrim(COALESCE(p_email, '')));
  v_user RECORD;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'That is not an email address.' USING ERRCODE = '22023';
  END IF;

  SELECT u.id, u.role, COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1)) AS name INTO v_user
  FROM public.users u WHERE lower(u.email) = v_email;

  IF FOUND AND v_user.role = 'admin' THEN
    RETURN jsonb_build_object('status', 'already_admin', 'name', v_user.name);
  END IF;
  IF FOUND THEN
    IF NOT COALESCE(p_promote_existing, FALSE) THEN
      RETURN jsonb_build_object('status', 'needs_confirm', 'name', v_user.name);
    END IF;
    UPDATE public.users SET role = 'admin' WHERE id = v_user.id;
    INSERT INTO public.admin_invites (email, invited_by, accepted_user_id, accepted_at)
    VALUES (v_email, auth.uid(), v_user.id, now())
    ON CONFLICT (email) DO UPDATE SET accepted_user_id = EXCLUDED.accepted_user_id, accepted_at = now();
    RETURN jsonb_build_object('status', 'promoted', 'name', v_user.name);
  END IF;

  INSERT INTO public.admin_invites (email, invited_by) VALUES (v_email, auth.uid())
  ON CONFLICT (email) DO UPDATE SET invited_by = EXCLUDED.invited_by, invited_at = now(), accepted_user_id = NULL, accepted_at = NULL;
  RETURN jsonb_build_object('status', 'invited', 'name', split_part(v_email, '@', 1));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_invite_admin_v1(TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_invite_admin_v1(TEXT, BOOLEAN) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_invite_admin_v1(TEXT, BOOLEAN) TO authenticated, service_role;

-- Cancel a pending invite (only invites nobody has accepted yet).
CREATE OR REPLACE FUNCTION public.admin_cancel_invite_v1(p_email TEXT)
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
  -- Pending invites only (search_path is pinned to public).
  DELETE FROM admin_invites WHERE email = v_email AND accepted_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'No pending invite for that email.' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('cancelled', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_cancel_invite_v1(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_cancel_invite_v1(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_cancel_invite_v1(TEXT) TO authenticated, service_role;

-- Remove an admin: they become a student. Not yourself, never the last admin.
CREATE OR REPLACE FUNCTION public.admin_remove_admin_v1(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'TEAM_SELF: you can''t remove yourself. Ask another admin to do it.' USING ERRCODE = 'P0001';
  END IF;
  -- Lock the admin rows so two removals can't both pass the "last admin" check.
  PERFORM 1 FROM public.users WHERE role = 'admin' FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_user_id AND role = 'admin') THEN
    RAISE EXCEPTION 'That person is not an admin.' USING ERRCODE = 'P0002';
  END IF;
  IF (SELECT count(*) FROM public.users WHERE role = 'admin') <= 1 THEN
    RAISE EXCEPTION 'TEAM_LAST_ADMIN: the workspace needs at least one admin.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.users SET role = 'student' WHERE id = p_user_id;
  RETURN jsonb_build_object('removed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_remove_admin_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_remove_admin_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_remove_admin_v1(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
