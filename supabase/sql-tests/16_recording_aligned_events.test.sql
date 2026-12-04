-- Trial run of 20261206000100_recording_aligned_events.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/16_recording_aligned_events.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261206000100_recording_aligned_events.sql

-- Test rows are written as the service role (the audit triggers let it through).
select set_config('request.jwt.claims', '{"role": "service_role"}', true) is not null as x \gset

select id as student from public.users where role = 'student' order by created_at limit 1 \gset
select id as exam from public.exams where status = 'published' order by created_at limit 1 \gset

-- An attempt that started 10 minutes ago; times below are seconds after that.
create temp table t0 as select now() - interval '10 minutes' as s;
insert into public.exam_attempts (exam_id, student_id, started_at, status)
values (:'exam', :'student', (select s from t0), 'in_progress') returning id as att \gset

create or replace function pg_temp.at(sec numeric) returns timestamptz language sql as
  $$ select (select s from t0) + make_interval(secs => sec) $$;
create or replace function pg_temp.iso(sec numeric) returns text language sql as
  $$ select to_char(pg_temp.at(sec) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- Server insert times are ~0.1 s after the student's own time.
insert into public.exam_logs (exam_attempt_id, student_id, exam_id, event_type, event_details, created_at) values
  (:'att', :'student', :'exam', 'TAB_SWITCH',        jsonb_build_object('client_timestamp', pg_temp.iso(5),  'left_at', pg_temp.iso(5)),  pg_temp.at(5.1)),
  (:'att', :'student', :'exam', 'RECORDING_STARTED', jsonb_build_object('client_timestamp', pg_temp.iso(15)), pg_temp.at(15.1)),
  (:'att', :'student', :'exam', 'TAB_SWITCH',        jsonb_build_object('client_timestamp', pg_temp.iso(45), 'left_at', pg_temp.iso(45)), pg_temp.at(45.1)),
  (:'att', :'student', :'exam', 'WINDOW_FOCUS',      jsonb_build_object('client_timestamp', pg_temp.iso(49.2), 'left_at', pg_temp.iso(45), 'away_ms', 4200), pg_temp.at(49.3)),
  -- an impossible date and a clock 2 hours off: the insert time is used
  (:'att', :'student', :'exam', 'FULLSCREEN_EXIT',   '{"client_timestamp": "2026-02-30T10:00:00Z"}', pg_temp.at(60)),
  (:'att', :'student', :'exam', 'COPY_CUT_PASTE',    jsonb_build_object('client_timestamp', to_char((pg_temp.at(65) - interval '2 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), pg_temp.at(65)),
  (:'att', :'student', :'exam', 'PROCTOR_EPISODE_ENDED', '{"episode_id": "ep-1", "duration_ms": 3100}', pg_temp.at(80));
insert into public.exam_flags (exam_attempt_id, exam_id, user_id, flag_type, timestamp, metadata, created_at) values
  (:'att', :'exam', :'student', 'LOOKING_AWAY', pg_temp.at(75), '{"episode_id": "ep-1", "direction": "Down"}', pg_temp.at(77)),
  (:'att', :'exam', :'student', 'PROCTOR_FLAGGED', pg_temp.at(200), '{"offset_seconds": "120", "note": "seen at 2:00"}', pg_temp.at(200));

create temp table ev as
  select e from jsonb_array_elements(public.examlytic_attempt_events(:'att',
    array['TAB_SWITCH','FULLSCREEN_EXIT','COPY_CUT_PASTE','LOOKING_AWAY','PROCTOR_FLAGGED'])) e;
create or replace function pg_temp.ev(t text, n int default 1) returns jsonb language sql as
  $$ select e from (select e, row_number() over (order by (e->>'created_at')::timestamptz) rn from ev where e->>'type' = t) x where rn = n $$;

\echo '--- results'
select case when (select count(*) from ev) = 6 then 'PASS' else 'FAIL' end || ' 6 events returned (RECORDING_STARTED / WINDOW_FOCUS / episode logs are not markers)';
select case when (pg_temp.ev('TAB_SWITCH', 2)->>'offset_seconds')::int = 30 then 'PASS' else 'FAIL (' || (pg_temp.ev('TAB_SWITCH', 2)->>'offset_seconds') || ')' end
       || ' a tab switch 45 s into the attempt is at 0:30 in a recording that started at 15 s (old rule: 0:45)';
select case when (pg_temp.ev('TAB_SWITCH', 2)->>'duration_seconds')::numeric = 4.2 then 'PASS' else 'FAIL' end || ' the tab switch lasted 4.2 s (from its WINDOW_FOCUS)';
select case when (pg_temp.ev('TAB_SWITCH', 1)->>'before_recording')::boolean and (pg_temp.ev('TAB_SWITCH', 1)->>'offset_seconds')::int = 0
       then 'PASS' else 'FAIL' end || ' a tab switch before the recording started is marked before_recording, at 0:00';
select case when (pg_temp.ev('LOOKING_AWAY')->>'offset_seconds')::int = 60 and (pg_temp.ev('LOOKING_AWAY')->>'duration_seconds')::numeric = 3.1
       then 'PASS' else 'FAIL' end || ' a webcam episode uses its real start (75 s -> 1:00) and its duration (3.1 s)';
select case when (pg_temp.ev('FULLSCREEN_EXIT')->>'offset_seconds')::int = 45 then 'PASS' else 'FAIL' end || ' an impossible client date falls back to the insert time (no error)';
select case when (pg_temp.ev('COPY_CUT_PASTE')->>'offset_seconds')::int = 50 then 'PASS' else 'FAIL' end || ' a client clock 2 hours off falls back to the insert time';
select case when (pg_temp.ev('PROCTOR_FLAGGED')->>'offset_seconds')::int = 120 and pg_temp.ev('PROCTOR_FLAGGED')->>'note' = 'seen at 2:00'
       then 'PASS' else 'FAIL' end || ' an admin report keeps the time the admin gave';

\echo '--- an older attempt without RECORDING_STARTED keeps the attempt-start base'
delete from ev;
insert into public.exam_attempts (exam_id, student_id, started_at, status)
values (:'exam', :'student', (select s from t0), 'in_progress') returning id as old \gset
insert into public.exam_logs (exam_attempt_id, student_id, exam_id, event_type, event_details, created_at) values
  (:'old', :'student', :'exam', 'TAB_SWITCH', '{}', pg_temp.at(45));
select case when (public.examlytic_attempt_events(:'old', array['TAB_SWITCH'])->0->>'offset_seconds')::int = 45
             and public.examlytic_attempt_events(:'old', array['TAB_SWITCH'])->0->'before_recording' is null
        then 'PASS' else 'FAIL' end || ' no recording start: offset from the attempt start, as before';

\echo '--- permissions'
select case when not has_function_privilege('anon', 'public.examlytic_attempt_events(uuid,text[])', 'execute')
             and not has_function_privilege('authenticated', 'public.examlytic_attempt_events(uuid,text[])', 'execute')
             and not has_function_privilege('anon', 'public.examlytic_safe_ts(text)', 'execute')
        then 'PASS' else 'FAIL' end || ' students and anonymous users cannot call it directly';
select case when public.examlytic_safe_ts('nonsense') is null and public.examlytic_safe_ts('2026-12-04T10:00:00Z') is not null
        then 'PASS' else 'FAIL' end || ' examlytic_safe_ts: bad text -> NULL, ISO -> time';

rollback;
\echo '--- rolled back: nothing was saved'
