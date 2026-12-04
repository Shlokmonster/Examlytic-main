-- ==============================================================================
-- Phase 6 (build plan): telemetry, tamper signals, consent, attempt summary.
--
-- New tables (RLS on, no policies: only the functions below read or write):
--   attempt_consents   who agreed to what (version), when, from which IP / browser
--   attempt_telemetry  per attempt: one 'snapshot' per page load (device,
--                      screens, GPU, media devices, device id, …) and a 'tick'
--                      every heartbeat (~15 s) with tamper signals and typing
--                      statistics. session = one page load (a refresh starts a
--                      new one), seq = tick number inside it.
--
-- Functions:
--   examlytic_request_ip()          the caller's IP from the request headers
--   record_exam_consent_v1          student: save consent for an exam
--   record_attempt_telemetry_v1     student: save a snapshot / tick for their
--                                   own open attempt (64 KB max per row)
--   admin_attempt_summary_v1        admin: one attempt's "report card": event
--                                   counts and durations, pastes, typing,
--                                   tamper signals + gaps, device / IP, other
--                                   students on the same device or network
--
-- A gap = more than 60 s without a tick while the attempt was running. When
-- the page still sent other events during a gap, the checks were blocked
-- (not just a lost connection): `alive_during` in the summary.
--
-- Additive: no existing data or function changes.
-- ==============================================================================

-- ---------- Tables ----------
CREATE TABLE IF NOT EXISTS public.attempt_consents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip TEXT,
  user_agent TEXT,
  UNIQUE (user_id, exam_id, version)
);
ALTER TABLE public.attempt_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attempt_consents FROM PUBLIC;
REVOKE ALL ON TABLE public.attempt_consents FROM anon;
REVOKE ALL ON TABLE public.attempt_consents FROM authenticated;

CREATE TABLE IF NOT EXISTS public.attempt_telemetry (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attempt_id UUID NOT NULL REFERENCES public.exam_attempts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  session TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('snapshot', 'tick')),
  seq INT NOT NULL CHECK (seq BETWEEN 0 AND 100000),
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  client_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip TEXT,
  user_agent TEXT,
  UNIQUE (attempt_id, session, kind, seq)
);
CREATE INDEX IF NOT EXISTS attempt_telemetry_attempt_time ON public.attempt_telemetry (attempt_id, received_at);
CREATE INDEX IF NOT EXISTS attempt_telemetry_device ON public.attempt_telemetry ((payload->>'device_id')) WHERE kind = 'snapshot';
CREATE INDEX IF NOT EXISTS attempt_telemetry_ip ON public.attempt_telemetry (ip) WHERE kind = 'snapshot';
ALTER TABLE public.attempt_telemetry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attempt_telemetry FROM PUBLIC;
REVOKE ALL ON TABLE public.attempt_telemetry FROM anon;
REVOKE ALL ON TABLE public.attempt_telemetry FROM authenticated;

-- ---------- The caller's IP ----------
CREATE OR REPLACE FUNCTION public.examlytic_request_ip()
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  h JSONB;
  v TEXT;
BEGIN
  h := NULLIF(current_setting('request.headers', true), '')::JSONB;
  v := btrim(COALESCE(h->>'cf-connecting-ip', h->>'x-real-ip', split_part(h->>'x-forwarded-for', ',', 1)));
  IF v IS NULL OR v = '' THEN
    RETURN NULL;
  END IF;
  RETURN host(v::INET);
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.examlytic_request_ip() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_request_ip() FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_request_ip() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.examlytic_request_user_agent()
RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN left(NULLIF(current_setting('request.headers', true), '')::JSONB->>'user-agent', 400);
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.examlytic_request_user_agent() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.examlytic_request_user_agent() FROM anon;
GRANT EXECUTE ON FUNCTION public.examlytic_request_user_agent() TO authenticated, service_role;

-- ---------- Consent ----------
CREATE OR REPLACE FUNCTION public.record_exam_consent_v1(p_exam_id UUID, p_version TEXT)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_version TEXT := left(btrim(COALESCE(p_version, '')), 40);
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF v_version = '' THEN
    RAISE EXCEPTION 'Consent version required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.exams WHERE id = p_exam_id) THEN
    RAISE EXCEPTION 'Exam not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.attempt_consents (user_id, exam_id, version, ip, user_agent)
  VALUES (v_uid, p_exam_id, v_version, public.examlytic_request_ip(), public.examlytic_request_user_agent())
  ON CONFLICT (user_id, exam_id, version) DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'version', v_version);
END;
$$;
REVOKE ALL ON FUNCTION public.record_exam_consent_v1(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_exam_consent_v1(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_exam_consent_v1(UUID, TEXT) TO authenticated, service_role;

-- ---------- Telemetry ----------
CREATE OR REPLACE FUNCTION public.record_attempt_telemetry_v1(
  p_attempt_id UUID, p_session TEXT, p_kind TEXT, p_seq INT, p_payload JSONB, p_client_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_ok BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('snapshot', 'tick') THEN
    RAISE EXCEPTION 'Unknown telemetry kind' USING ERRCODE = '22023';
  END IF;
  IF p_seq IS NULL OR p_seq NOT BETWEEN 0 AND 100000 OR btrim(COALESCE(p_session, '')) = '' THEN
    RAISE EXCEPTION 'Bad telemetry sequence' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::TEXT) > 65536 THEN
    RAISE EXCEPTION 'Telemetry payload must be a JSON object of at most 64 KB' USING ERRCODE = '22023';
  END IF;

  -- Own attempt, still running (or submitted in the last 2 minutes: the last tick).
  SELECT TRUE INTO v_ok
  FROM public.exam_attempts
  WHERE id = p_attempt_id AND student_id = v_uid
    AND (submitted_at IS NULL OR submitted_at > now() - interval '2 minutes');
  IF v_ok IS NULL THEN
    RAISE EXCEPTION 'Not your open attempt' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.attempt_telemetry (attempt_id, user_id, session, kind, seq, payload, client_at, ip, user_agent)
  VALUES (p_attempt_id, v_uid, left(p_session, 64), p_kind, p_seq, p_payload, p_client_at,
          public.examlytic_request_ip(), public.examlytic_request_user_agent())
  ON CONFLICT (attempt_id, session, kind, seq) DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'server_time', now());
END;
$$;
REVOKE ALL ON FUNCTION public.record_attempt_telemetry_v1(UUID, TEXT, TEXT, INT, JSONB, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_attempt_telemetry_v1(UUID, TEXT, TEXT, INT, JSONB, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_attempt_telemetry_v1(UUID, TEXT, TEXT, INT, JSONB, TIMESTAMPTZ) TO authenticated, service_role;

-- ---------- Attempt summary (admin) ----------
CREATE OR REPLACE FUNCTION public.admin_attempt_summary_v1(p_attempt_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_a RECORD;
  v_end TIMESTAMPTZ;
  v_counts JSONB;
  v_episodes JSONB;
  v_away_ms NUMERIC;
  v_pastes INT;
  v_typing JSONB;
  v_tamper JSONB;
  v_gaps JSONB;
  v_device JSONB;
  v_links JSONB;
  v_consent JSONB;
BEGIN
  IF NOT public.examlytic_is_admin() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;

  SELECT t.id, t.exam_id, t.student_id, t.started_at, t.submitted_at, t.status,
         COALESCE(t.submitted_at, t.started_at + make_interval(mins => COALESCE(e.duration_minutes, 90))) AS ends_at
  INTO v_a
  FROM public.exam_attempts t JOIN public.exams e ON e.id = t.exam_id
  WHERE t.id = p_attempt_id;
  IF v_a.id IS NULL THEN
    RAISE EXCEPTION 'Attempt not found' USING ERRCODE = 'P0002';
  END IF;
  v_end := LEAST(v_a.ends_at, now());

  -- Event counts (browser events + webcam flags).
  SELECT COALESCE(jsonb_object_agg(type, n), '{}'::JSONB) INTO v_counts FROM (
    SELECT type, count(*) AS n FROM (
      SELECT l.event_type AS type FROM public.exam_logs l WHERE l.exam_attempt_id = p_attempt_id
      UNION ALL
      SELECT f.flag_type FROM public.exam_flags f WHERE f.exam_attempt_id = p_attempt_id
    ) x GROUP BY type
  ) c;

  -- Webcam episode time per flag type, and time away from the exam.
  SELECT COALESCE(jsonb_object_agg(ft, jsonb_build_object('count', n, 'total_seconds', round(ms / 1000.0, 1))), '{}'::JSONB)
  INTO v_episodes FROM (
    SELECT l.event_details->>'flag_type' AS ft, count(*) AS n,
           sum(CASE WHEN (l.event_details->>'duration_ms') ~ '^[0-9]{1,9}(\.[0-9]+)?$' THEN (l.event_details->>'duration_ms')::NUMERIC ELSE 0 END) AS ms
    FROM public.exam_logs l
    WHERE l.exam_attempt_id = p_attempt_id AND l.event_type = 'PROCTOR_EPISODE_ENDED' AND l.event_details->>'flag_type' IS NOT NULL
    GROUP BY 1
  ) e;
  SELECT COALESCE(sum((l.event_details->>'away_ms')::NUMERIC), 0) INTO v_away_ms
  FROM public.exam_logs l
  WHERE l.exam_attempt_id = p_attempt_id AND l.event_type = 'WINDOW_FOCUS'
    AND (l.event_details->>'away_ms') ~ '^[0-9]{1,9}(\.[0-9]+)?$';
  SELECT count(*) INTO v_pastes FROM public.exam_logs l
  WHERE l.exam_attempt_id = p_attempt_id AND l.event_type = 'COPY_CUT_PASTE' AND l.event_details->>'type' = 'paste';

  -- Typing: the latest tick of each page load has the totals per question.
  WITH last_ticks AS (
    SELECT DISTINCT ON (session) payload->'typing' AS typing
    FROM public.attempt_telemetry
    WHERE attempt_id = p_attempt_id AND kind = 'tick' AND jsonb_typeof(payload->'typing') = 'object'
    ORDER BY session, seq DESC
  ), per_q AS (
    SELECT q.key AS question_id, q.value AS s FROM last_ticks, jsonb_each(last_ticks.typing) q
  )
  SELECT jsonb_build_object(
           'bursts', COALESCE(sum((s->>'bursts')::INT), 0),
           'dumps_after_pause', COALESCE(sum((s->>'dumps_after_pause')::INT), 0),
           'paste_attempts', COALESCE(sum((s->>'pasted_blocked')::INT), 0),
           'robotic_questions', COALESCE(jsonb_agg(question_id) FILTER (WHERE (s->>'robotic')::BOOLEAN), '[]'::JSONB),
           'per_question', COALESCE(jsonb_object_agg(question_id, s), '{}'::JSONB)
         )
  INTO v_typing FROM per_q;

  -- Tamper: replaced functions seen in any tick, worker mismatches, tick count.
  SELECT jsonb_build_object(
           'ticks', (SELECT count(*) FROM public.attempt_telemetry WHERE attempt_id = p_attempt_id AND kind = 'tick'),
           'page_loads', (SELECT count(DISTINCT session) FROM public.attempt_telemetry WHERE attempt_id = p_attempt_id),
           'patched', COALESCE((SELECT jsonb_agg(DISTINCT p) FROM public.attempt_telemetry t,
                                  jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.payload->'tamper'->'patched') = 'array' THEN t.payload->'tamper'->'patched' ELSE '[]'::JSONB END) p
                                WHERE t.attempt_id = p_attempt_id), '[]'::JSONB),
           'worker_mismatch', COALESCE((SELECT jsonb_agg(DISTINCT m) FROM public.attempt_telemetry t,
                                  jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.payload->'worker_mismatch') = 'array' THEN t.payload->'worker_mismatch' ELSE '[]'::JSONB END) m
                                WHERE t.attempt_id = p_attempt_id AND t.kind = 'snapshot'), '[]'::JSONB),
           'collectors', COALESCE((SELECT jsonb_agg(DISTINCT t.payload->>'collector') FROM public.attempt_telemetry t
                                WHERE t.attempt_id = p_attempt_id AND t.kind = 'snapshot' AND t.payload ? 'collector'), '[]'::JSONB)
         )
  INTO v_tamper;

  -- Gaps: > 60 s without telemetry while the attempt ran (start gets 90 s for
  -- the page to load). alive_during = other events arrived in the gap.
  WITH pts AS (
    SELECT v_a.started_at + interval '30 seconds' AS at
    UNION ALL SELECT received_at FROM public.attempt_telemetry WHERE attempt_id = p_attempt_id
    UNION ALL SELECT v_end
  ), ordered AS (
    SELECT at, lag(at) OVER (ORDER BY at) AS prev FROM pts
  ), gaps AS (
    SELECT prev AS from_at, at AS to_at FROM ordered
    WHERE prev IS NOT NULL AND at - prev > interval '60 seconds'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'from', g.from_at, 'to', g.to_at,
           'seconds', floor(EXTRACT(EPOCH FROM g.to_at - g.from_at)),
           'alive_during', EXISTS (
             SELECT 1 FROM public.exam_logs l
             WHERE l.exam_attempt_id = p_attempt_id AND l.created_at > g.from_at + interval '20 seconds' AND l.created_at < g.to_at
             UNION ALL
             SELECT 1 FROM public.exam_flags f
             WHERE f.exam_attempt_id = p_attempt_id AND f.created_at > g.from_at + interval '20 seconds' AND f.created_at < g.to_at)
         ) ORDER BY g.from_at), '[]'::JSONB)
  INTO v_gaps FROM gaps g;

  -- Device and network.
  SELECT jsonb_build_object(
           'device_ids', COALESCE(jsonb_agg(DISTINCT payload->>'device_id') FILTER (WHERE payload->>'device_id' IS NOT NULL), '[]'::JSONB),
           'ips', COALESCE(jsonb_agg(DISTINCT ip) FILTER (WHERE ip IS NOT NULL), '[]'::JSONB),
           'latest', (SELECT payload - 'media_devices' FROM public.attempt_telemetry
                      WHERE attempt_id = p_attempt_id AND kind = 'snapshot' ORDER BY received_at DESC LIMIT 1),
           'media_devices', (SELECT payload->'media_devices' FROM public.attempt_telemetry
                      WHERE attempt_id = p_attempt_id AND kind = 'snapshot' ORDER BY received_at DESC LIMIT 1)
         )
  INTO v_device
  FROM public.attempt_telemetry
  WHERE attempt_id = p_attempt_id AND kind = 'snapshot';
  v_device := v_device || jsonb_build_object('device_changed', jsonb_array_length(v_device->'device_ids') > 1);

  -- Other students on the same device (any exam) or the same IP (this exam).
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
           'student_id', o.user_id,
           'user_name', COALESCE(NULLIF(u.user_name, ''), split_part(u.email, '@', 1)),
           'attempt_id', o.attempt_id,
           'same_exam', o.exam_id = v_a.exam_id,
           'via', o.via)), '[]'::JSONB)
  INTO v_links
  FROM (
    SELECT t.user_id, t.attempt_id, a2.exam_id, 'device' AS via
    FROM public.attempt_telemetry t JOIN public.exam_attempts a2 ON a2.id = t.attempt_id
    WHERE t.kind = 'snapshot' AND t.user_id <> v_a.student_id
      AND t.payload->>'device_id' IN (SELECT jsonb_array_elements_text(v_device->'device_ids'))
    UNION
    SELECT t.user_id, t.attempt_id, a2.exam_id, 'ip'
    FROM public.attempt_telemetry t JOIN public.exam_attempts a2 ON a2.id = t.attempt_id
    WHERE t.kind = 'snapshot' AND t.user_id <> v_a.student_id AND a2.exam_id = v_a.exam_id
      AND t.ip IN (SELECT jsonb_array_elements_text(v_device->'ips'))
  ) o
  LEFT JOIN public.users u ON u.id = o.user_id;

  SELECT jsonb_build_object('version', c.version, 'accepted_at', c.accepted_at, 'ip', c.ip)
  INTO v_consent
  FROM public.attempt_consents c
  WHERE c.user_id = v_a.student_id AND c.exam_id = v_a.exam_id
  ORDER BY c.accepted_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'attempt_id', v_a.id,
    'started_at', v_a.started_at,
    'ended_at', v_a.submitted_at,
    'counts', v_counts,
    'episodes', v_episodes,
    'away_seconds', round(v_away_ms / 1000.0, 1),
    'pastes', v_pastes,
    'typing', COALESCE(v_typing, '{}'::JSONB),
    'tamper', v_tamper || jsonb_build_object(
      'gaps', v_gaps,
      'blocked_gaps', (SELECT count(*) FROM jsonb_array_elements(v_gaps) g WHERE (g->>'alive_during')::BOOLEAN)),
    'device', COALESCE(v_device, '{}'::JSONB),
    'links', v_links,
    'consent', v_consent
  );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_attempt_summary_v1(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_attempt_summary_v1(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_attempt_summary_v1(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
