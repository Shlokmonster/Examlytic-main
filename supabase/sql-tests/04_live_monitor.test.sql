-- Trial run of 20261129000400_live_monitor.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/04_live_monitor.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000400_live_monitor.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_postgres() returns void language plpgsql as $$
begin execute 'reset role'; end $$;

select id as student_id from public.users where role = 'student' order by created_at limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] live', 'physics', 30,
  '[{"id":"m1","question":"Q1","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A","marks":2}]', :'admin_id')
returning id as exam_id \gset

select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'student_id') returning id as attempt_id \gset
select public.save_student_answers_v1(:'attempt_id', '{"m1":"A"}') is not null as saved \gset
insert into public.exam_flags (exam_id, user_id, exam_attempt_id, flag_type, timestamp, metadata)
values (:'exam_id', :'student_id', :'attempt_id', 'LOOKING_AWAY', now(), '{}');

\echo '--- admin reads'
select pg_temp.act_as(:'admin_id');
select case when count(*) filter (where id = :'exam_id' and active = 1) = 1 then 'PASS' else 'FAIL' end || ' exam listed as live with 1 active student'
from public.admin_live_exams_v1();
select case when status = 'in_progress' and flags_count = 1 then 'PASS' else 'FAIL ' || status || '/' || flags_count end || ' session in_progress with 1 flag'
from public.admin_live_sessions_v1(:'exam_id');
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' alert history has the flag'
from public.admin_exam_alerts_v1(:'exam_id', array['LOOKING_AWAY','TAB_SWITCH'], 50);

\echo '--- warn + flag'
select (public.admin_send_proctor_message_v1(:'attempt_id', 'warning', ''))->>'success' as warned \gset
select case when :'warned' = 'true' then 'PASS' else 'FAIL' end || ' warning sent';
select public.admin_flag_attempt_v1(:'attempt_id', 'looked at phone') is not null as flagged \gset
select case when flags_count = 2 then 'PASS' else 'FAIL' end || ' flag for review counted' from public.admin_live_sessions_v1(:'exam_id');

\echo '--- student sees own message, not others'
select pg_temp.act_as(:'student_id');
select case when count(*) = 1 and bool_and(kind = 'warning') then 'PASS' else 'FAIL' end || ' student reads own warning' from public.proctor_messages where attempt_id = :'attempt_id';
do $$ begin
  insert into public.proctor_messages (attempt_id, exam_id, student_id, kind, body)
  select id, exam_id, student_id, 'message', 'x' from public.exam_attempts limit 1;
  raise notice 'FAIL student inserted a proctor message';
exception when insufficient_privilege then raise notice 'PASS student cannot write proctor messages'; end $$;
do $$ begin
  perform public.admin_terminate_attempt_v1(gen_random_uuid());
  raise notice 'FAIL student called terminate';
exception when insufficient_privilege then raise notice 'PASS student cannot terminate'; end $$;

\echo '--- end exam'
select pg_temp.act_as(:'admin_id');
select (public.admin_terminate_attempt_v1(:'attempt_id', ''))->>'status' as tstatus \gset
select case when :'tstatus' = 'terminated' then 'PASS' else 'FAIL' end || ' attempt terminated';
select case when status = 'terminated' then 'PASS' else 'FAIL ' || status end || ' session shows terminated' from public.admin_live_sessions_v1(:'exam_id');
select case when score = 100 then 'PASS' else 'FAIL ' || coalesce(score::text, 'null') end || ' saved answers graded (score ' || coalesce(score::text,'') || ')' from public.exam_attempts where id = :'attempt_id';
select pg_temp.act_as(:'student_id');
select case when (r->>'status') = 'terminated' then 'PASS' else 'FAIL' end || ' student heartbeat reports terminated'
from (select public.record_student_heartbeat_v2(:'attempt_id', 'STREAM_CONNECTED') r) t;
select case when count(*) filter (where kind = 'terminated') = 1 then 'PASS' else 'FAIL' end || ' student got the end-exam message' from public.proctor_messages where attempt_id = :'attempt_id';

rollback;
\echo '--- rolled back: nothing was saved'
