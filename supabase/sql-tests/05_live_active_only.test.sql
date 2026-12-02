-- Trial run of 20261129000500_live_monitor_active_only.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/05_live_active_only.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000500_live_monitor_active_only.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_postgres() returns void language plpgsql as $$
begin execute 'reset role'; end $$;

select id as student_id from public.users where role = 'student' order by created_at limit 1 \gset
select id as student2_id from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] live-active', 'physics', 30,
  '[{"id":"m1","question":"Q1","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A"}]', :'admin_id')
returning id as exam_id \gset

-- two students start
select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'student_id') returning id as a1 \gset
select pg_temp.act_as(:'student2_id');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'student2_id') returning id as a2 \gset
insert into public.exam_flags (exam_id, user_id, exam_attempt_id, flag_type, timestamp) values (:'exam_id', :'student2_id', :'a2', 'LOOKING_AWAY', now());

select pg_temp.act_as(:'admin_id');
select case when count(*) = 2 then 'PASS' else 'FAIL ' || count(*) end || ' two active students listed' from public.admin_live_sessions_v1(:'exam_id');
select case when count(*) filter (where id = :'exam_id' and active = 2) = 1 then 'PASS' else 'FAIL' end || ' exam listed as running with 2'
from public.admin_live_exams_v1();

\echo '--- student 2 submits, student 1 is ended by the proctor'
select pg_temp.act_as(:'student2_id');
select public.submit_student_exam_attempt_v2(:'a2', '{"m1":"A"}') is not null as s \gset
select pg_temp.act_as(:'admin_id');
select case when count(*) = 1 then 'PASS' else 'FAIL ' || count(*) end || ' submitted student gone from the wall' from public.admin_live_sessions_v1(:'exam_id');
select case when count(*) = 0 then 'PASS' else 'FAIL ' || count(*) end || ' submitted student alerts gone'
from public.admin_exam_alerts_v1(:'exam_id', array['LOOKING_AWAY'], 50);

\echo '--- interrupted (no heartbeat 2 min) still listed'
select pg_temp.as_postgres();
update public.exam_attempts set last_heartbeat_at = now() - interval '2 minutes' where id = :'a1';
select pg_temp.act_as(:'admin_id');
select case when status = 'interrupted' then 'PASS' else 'FAIL ' || status end || ' interrupted student still shown as reconnecting' from public.admin_live_sessions_v1(:'exam_id');

select public.admin_terminate_attempt_v1(:'a1', '') is not null as t \gset
select case when count(*) = 0 then 'PASS' else 'FAIL ' || count(*) end || ' ended student gone from the wall' from public.admin_live_sessions_v1(:'exam_id');
select case when count(*) filter (where id = :'exam_id') = 0 then 'PASS' else 'FAIL' end || ' exam no longer listed as running'
from public.admin_live_exams_v1();

\echo '--- time over is not live either'
select pg_temp.act_as(:'student_id');
select pg_temp.as_postgres();
insert into public.exam_attempts (exam_id, student_id, status, started_at, last_heartbeat_at)
values (:'exam_id', :'student_id', 'in_progress', now() - interval '2 hours', now() - interval '2 hours');
select pg_temp.act_as(:'admin_id');
select case when count(*) = 0 then 'PASS' else 'FAIL ' || count(*) end || ' time-over attempt not on the wall' from public.admin_live_sessions_v1(:'exam_id');

rollback;
\echo '--- rolled back: nothing was saved'
