-- Trial run of 20261208000100_exam_telemetry.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/18_exam_telemetry.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261208000100_exam_telemetry.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := (select email from auth.users where id = p_uid);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  perform set_config('request.headers', '{"x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "TestBrowser/1.0"}', true);
  execute 'set local role authenticated';
end $$;

create or replace function pg_temp.expect_error(p_sql text, p_label text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL ' || p_label || ' (no error)';
exception when others then
  return 'PASS ' || p_label || ' (' || sqlstate || ')';
end $$;
grant execute on function pg_temp.expect_error(text, text) to authenticated, anon;

select id as s1 from public.users where role = 'student' and not is_tester order by created_at limit 1 \gset
select id as s2 from public.users where role = 'student' and not is_tester order by created_at offset 1 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

insert into public.exams (title, subject, duration_minutes, status, is_active, access_mode, questions, created_by)
values ('[TEST] telemetry', 'physics', 30, 'published', true, 'open', '[]', :'admin_id') returning id as ex \gset

\echo '--- IP from headers'
select case when public.examlytic_request_ip() is null then 'PASS' else 'FAIL' end || ' no headers -> null';
select set_config('request.headers', '{"x-forwarded-for": "203.0.113.7, 10.0.0.1"}', true) is not null as x \gset
select case when public.examlytic_request_ip() = '203.0.113.7' then 'PASS' else 'FAIL' end || ' first x-forwarded-for address';
select set_config('request.headers', '{"cf-connecting-ip": "198.51.100.2", "x-forwarded-for": "1.1.1.1"}', true) is not null as x \gset
select case when public.examlytic_request_ip() = '198.51.100.2' then 'PASS' else 'FAIL' end || ' cf-connecting-ip wins';
select set_config('request.headers', '{"x-forwarded-for": "not-an-ip"}', true) is not null as x \gset
select case when public.examlytic_request_ip() is null then 'PASS' else 'FAIL' end || ' junk -> null, no error';

\echo '--- consent'
select pg_temp.act_as(:'s1');
select case when (public.record_exam_consent_v1(:'ex', '2026-12-04')->>'ok')::boolean
             and (public.record_exam_consent_v1(:'ex', '2026-12-04')->>'ok')::boolean
        then 'PASS' else 'FAIL' end || ' consent saved (twice is fine)';
select pg_temp.expect_error(format('select public.record_exam_consent_v1(%L, %L)', :'ex', ''), 'empty version refused');
select pg_temp.expect_error('select count(*) from public.attempt_consents', 'students cannot read consents');

\echo '--- telemetry'
insert into public.exam_attempts (exam_id, student_id) values (:'ex', :'s1') returning id as a1 \gset
reset role;
-- the attempt started 10 minutes ago
update public.exam_attempts set started_at = now() - interval '10 minutes' where id = :'a1';
select pg_temp.act_as(:'s1');
select case when (public.record_attempt_telemetry_v1(:'a1', 'sess-1', 'snapshot', 0,
                   '{"device_id": "dev-A", "worker_mismatch": ["tz"], "collector": "abc12345", "media_devices": [{"kind":"videoinput","label":"FaceTime"}]}')->>'ok')::boolean
        then 'PASS' else 'FAIL' end || ' snapshot saved';
select case when (public.record_attempt_telemetry_v1(:'a1', 'sess-1', 'tick', 1,
                   '{"tamper": {"patched": ["fetch"]}, "typing": {"w1": {"bursts": 2, "dumps_after_pause": 1, "pasted_blocked": 3, "robotic": true}}}')->>'ok')::boolean
             and (public.record_attempt_telemetry_v1(:'a1', 'sess-1', 'tick', 1, '{}')->>'ok')::boolean
        then 'PASS' else 'FAIL' end || ' tick saved (a resent tick is ignored)';
select pg_temp.expect_error(format('select public.record_attempt_telemetry_v1(%L, %L, %L, 2, %L)', :'a1', 'sess-1', 'other', '{}'), 'unknown kind refused');
select pg_temp.expect_error(format('select public.record_attempt_telemetry_v1(%L, %L, %L, 2, %L)', :'a1', 'sess-1', 'tick', '[1]'), 'non-object payload refused');
select pg_temp.expect_error(format('select public.record_attempt_telemetry_v1(%L, %L, %L, 2, %L)', :'a1', 'sess-1', 'tick',
                                   json_build_object('x', repeat('a', 70000))::text), 'payload over 64 KB refused');
select pg_temp.expect_error('select count(*) from public.attempt_telemetry', 'students cannot read telemetry');
select pg_temp.act_as(:'s2');
select pg_temp.expect_error(format('select public.record_attempt_telemetry_v1(%L, %L, %L, 5, %L)', :'a1', 'x', 'tick', '{}'), 'another student cannot write to this attempt');
-- student 2: same device, same IP, same exam
insert into public.exam_attempts (exam_id, student_id) values (:'ex', :'s2') returning id as a2 \gset
select (public.record_attempt_telemetry_v1(:'a2', 'sess-9', 'snapshot', 0, '{"device_id": "dev-A"}')->>'ok') as x \gset
select pg_temp.expect_error(format('select public.admin_attempt_summary_v1(%L)', :'a1'), 'students cannot read the summary');

\echo '--- summary'
reset role;
select set_config('request.jwt.claims', '{"role": "service_role"}', true) is not null as x \gset
-- a second page load on another device, and a 4-minute silence with other events inside it
select pg_temp.act_as(:'s1');
select (public.record_attempt_telemetry_v1(:'a1', 'sess-2', 'snapshot', 0, '{"device_id": "dev-B"}')->>'ok') as x \gset
reset role;
update public.attempt_telemetry set received_at = now() - interval '9 minutes 20 seconds' where attempt_id = :'a1' and session = 'sess-1' and kind = 'snapshot';
update public.attempt_telemetry set received_at = now() - interval '9 minutes' where attempt_id = :'a1' and session = 'sess-1' and kind = 'tick';
update public.attempt_telemetry set received_at = now() - interval '5 minutes' where attempt_id = :'a1' and session = 'sess-2';
select set_config('request.jwt.claims', '{"role": "service_role"}', true) is not null as x \gset
insert into public.exam_logs (exam_attempt_id, student_id, exam_id, event_type, event_details, created_at) values
  (:'a1', :'s1', :'ex', 'TAB_SWITCH', '{"kind":"tab"}', now() - interval '7 minutes'),
  (:'a1', :'s1', :'ex', 'WINDOW_FOCUS', '{"away_ms": 12500}', now() - interval '7 minutes'),
  (:'a1', :'s1', :'ex', 'COPY_CUT_PASTE', '{"type":"paste"}', now() - interval '6 minutes'),
  (:'a1', :'s1', :'ex', 'PROCTOR_EPISODE_ENDED', '{"flag_type":"LOOKING_AWAY:Left","duration_ms":4200}', now() - interval '6 minutes'),
  (:'a1', :'s1', :'ex', 'PROCTOR_EPISODE_ENDED', '{"flag_type":"LOOKING_AWAY:Left","duration_ms":"bad"}', now() - interval '6 minutes');
-- keep the end of the attempt inside the test: submitted 4 min ago (no later ticks)
update public.exam_attempts set submitted_at = now() - interval '4 minutes 30 seconds' where id = :'a1';

select pg_temp.act_as(:'admin_id');
create temp table s as select public.admin_attempt_summary_v1(:'a1') as j;
grant select on s to authenticated;
select case when (select (j->'counts'->>'TAB_SWITCH')::int = 1 and (j->'counts'->>'PROCTOR_EPISODE_ENDED')::int = 2 from s)
        then 'PASS' else 'FAIL' end || ' event counts';
select case when (select (j->'episodes'->'LOOKING_AWAY:Left'->>'count')::int = 2
                     and (j->'episodes'->'LOOKING_AWAY:Left'->>'total_seconds')::numeric = 4.2
                     and (j->>'away_seconds')::numeric = 12.5 and (j->>'pastes')::int = 1 from s)
        then 'PASS' else 'FAIL' end || ' episode time, time away, pastes (bad numbers ignored)';
select case when (select (j->'typing'->>'bursts')::int = 2 and (j->'typing'->>'dumps_after_pause')::int = 1
                     and (j->'typing'->>'paste_attempts')::int = 3 and j->'typing'->'robotic_questions' = '["w1"]' from s)
        then 'PASS' else 'FAIL' end || ' typing totals';
select case when (select j->'tamper'->'patched' = '["fetch"]' and j->'tamper'->'worker_mismatch' = '["tz"]'
                     and (j->'tamper'->>'page_loads')::int = 2 from s)
        then 'PASS' else 'FAIL' end || ' tamper: replaced functions, worker mismatch, page loads';
select case when (select (j->'tamper'->>'blocked_gaps')::int = 1
                     and jsonb_array_length(j->'tamper'->'gaps') = 1
                     and (j->'tamper'->'gaps'->0->>'seconds')::int between 230 and 250 from s)
        then 'PASS' else 'FAIL' end || ' a 4-minute silence while events still arrived = 1 blocked gap ('
        || (select j->'tamper'->>'gaps' from s) || ')';
select case when (select (j->'device'->>'device_changed')::boolean and j->'device'->'ips' = '["203.0.113.7"]'
                     and j->'device'->'media_devices' is not null from s)
        then 'PASS' else 'FAIL' end || ' device changed mid-attempt, IP recorded';
select case when (select exists (select 1 from jsonb_array_elements(j->'links') l
                                 where l->>'student_id' = :'s2' and (l->>'same_exam')::boolean) from s)
        then 'PASS' else 'FAIL' end || ' same device / IP as student 2 is listed';
select case when (select j->'consent'->>'version' = '2026-12-04' and j->'consent'->>'ip' = '203.0.113.7' from s)
        then 'PASS' else 'FAIL' end || ' consent shown with version and IP';
select case when (public.admin_attempt_summary_v1(:'a2')->'tamper'->>'ticks')::int = 0
        then 'PASS' else 'FAIL' end || ' an attempt without ticks still gives a summary';

\echo '--- anon'
reset role;
set local role anon;
select pg_temp.expect_error(format('select public.record_exam_consent_v1(%L, %L)', :'ex', 'v'), 'anon cannot record consent');
reset role;

rollback;
\echo '--- rolled back: nothing was saved'
