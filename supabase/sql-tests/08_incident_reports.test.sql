-- Trial run of 20261129000800_incident_reports.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/08_incident_reports.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000800_incident_reports.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

\set types '\'{NO_FACE_DETECTED,MULTIPLE_FACES_DETECTED,SUSPICIOUS_OBJECT_DETECTED,LOOKING_AWAY,TAB_SWITCH,FULLSCREEN_EXIT,SCREEN_SHARE_STOPPED,COPY_CUT_PASTE,PROCTOR_FLAGGED,PROCTOR_WARNING,PROCTOR_TERMINATED}\''
\set danger '\'{NO_FACE_DETECTED,MULTIPLE_FACES_DETECTED,SUSPICIOUS_OBJECT_DETECTED,SCREEN_SHARE_STOPPED,PROCTOR_FLAGGED,PROCTOR_TERMINATED}\''

select id as s1 from public.users where role = 'student' order by created_at limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] incidents', 'physics', 30, '[{"id":"m1","question":"Q","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A"}]', :'admin_id')
returning id as exam_id \gset

select pg_temp.act_as(:'s1');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s1') returning id as a1 \gset
select public.submit_student_exam_attempt_v2(:'a1', '{"m1":"A"}') is not null as x \gset

select pg_temp.act_as(:'admin_id');

\echo '--- first report, with a note and a time in the recording'
select public.admin_report_incident_v1(:'a1', '  seen using phone  ', 823) as r1 \gset
select case when (:'r1'::jsonb->>'reopened')::boolean = false then 'PASS' else 'FAIL' end || ' report on an undecided attempt does not reopen anything';
select case when e->>'note' = 'seen using phone' and (e->>'offset_seconds')::int = 823 and e->>'reported_by' is not null
              and not (e ? 'previous_review')
       then 'PASS' else 'FAIL ' || e::text end || ' queue event has note, reporter and reported time'
from public.admin_review_cases_v1(:types, :danger) c, jsonb_array_elements(c.events) e
where c.attempt_id = :'a1' and e->>'type' = 'PROCTOR_FLAGGED';

\echo '--- decide, then report again -> reopened with the old verdict kept'
select public.admin_set_review_v1(:'a1', 'clean', 'looked fine') is not null as x \gset
select public.admin_report_incident_v1(:'a1', 'friend beside at 14:02', null) as r2 \gset
select case when (:'r2'::jsonb->>'reopened')::boolean and :'r2'::jsonb->'previous_review'->>'status' = 'clean' then 'PASS' else 'FAIL ' || :'r2' end
       || ' report on a decided attempt reopens it';
select case when review_status is null then 'PASS' else 'FAIL' end || ' case is Pending again'
from public.admin_review_cases_v1(:types, :danger) where attempt_id = :'a1';
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' old verdict kept inside the new report'
from public.admin_review_cases_v1(:types, :danger) c, jsonb_array_elements(c.events) e
where c.attempt_id = :'a1' and e->'previous_review'->>'status' = 'clean' and e->'previous_review'->>'note' = 'looked fine';
select case when count(*) = 2 then 'PASS' else 'FAIL' end || ' both reports listed'
from public.admin_review_cases_v1(:types, :danger) c, jsonb_array_elements(c.events) e
where c.attempt_id = :'a1' and e->>'type' = 'PROCTOR_FLAGGED';

\echo '--- validation and access'
do $$ begin
  perform public.admin_report_incident_v1(gen_random_uuid(), 'x', -5);
  raise notice 'FAIL negative time accepted';
exception when invalid_parameter_value then raise notice 'PASS negative time rejected'; end $$;
select case when public.admin_report_incident_v1(:'a1') ->> 'success' = 'true' then 'PASS' else 'FAIL' end || ' old two-argument call still works';
select pg_temp.act_as(:'s1');
do $$ begin
  perform public.admin_report_incident_v1(gen_random_uuid(), 'x', null);
  raise notice 'FAIL student reported an incident';
exception when insufficient_privilege then raise notice 'PASS student cannot report incidents'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
