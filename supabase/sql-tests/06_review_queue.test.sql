-- Trial run of 20261129000600_review_queue.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/06_review_queue.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000600_review_queue.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_postgres() returns void language plpgsql as $$
begin execute 'reset role'; end $$;

-- the same lists the app passes (src/admin-v2/utils/alerts.js)
\set types '\'{NO_FACE_DETECTED,MULTIPLE_FACES_DETECTED,SUSPICIOUS_OBJECT_DETECTED,LOOKING_AWAY,TAB_SWITCH,FULLSCREEN_EXIT,SCREEN_SHARE_STOPPED,COPY_CUT_PASTE,PROCTOR_FLAGGED,PROCTOR_WARNING,PROCTOR_TERMINATED}\''
\set danger '\'{NO_FACE_DETECTED,MULTIPLE_FACES_DETECTED,SUSPICIOUS_OBJECT_DETECTED,SCREEN_SHARE_STOPPED,PROCTOR_FLAGGED,PROCTOR_TERMINATED}\''

select id as s1 from public.users where role = 'student' order by created_at limit 1 \gset
select id as s2 from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as s3 from public.users where role = 'student' order by created_at offset 2 limit 1 \gset
select id as s4 from public.users where role = 'student' order by created_at offset 3 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] review', 'physics', 30, '[{"id":"m1","question":"Q","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A"}]', :'admin_id')
returning id as exam_id \gset

-- s1: proctor-flagged while in progress
select pg_temp.act_as(:'s1');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s1') returning id as a1 \gset
select pg_temp.act_as(:'admin_id');
select public.admin_flag_attempt_v1(:'a1', 'looked at phone') is not null as f \gset
select case when count(*) filter (where attempt_id = :'a1') = 0 then 'PASS' else 'FAIL' end || ' proctor-flagged attempt NOT listed while still in progress'
from public.admin_review_cases_v1(:types, :danger);
select pg_temp.act_as(:'s1');
select public.submit_student_exam_attempt_v2(:'a1', '{"m1":"A"}') is not null as x \gset
select pg_temp.act_as(:'admin_id');
select case when count(*) filter (where attempt_id = :'a1') = 1 then 'PASS' else 'FAIL' end || ' proctor-flagged attempt listed after the student finished'
from public.admin_review_cases_v1(:types, :danger);

-- s2: one danger event; s3: three warnings; s4: two warnings
select pg_temp.act_as(:'s2');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s2') returning id as a2 \gset
insert into public.exam_flags (exam_id, user_id, exam_attempt_id, flag_type, timestamp) values (:'exam_id', :'s2', :'a2', 'SUSPICIOUS_OBJECT_DETECTED', now());
select public.submit_student_exam_attempt_v2(:'a2', '{}') is not null as x \gset
select pg_temp.act_as(:'s3');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s3') returning id as a3 \gset
insert into public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details)
select :'a3', :'exam_id', :'s3', 'TAB_SWITCH', '{}' from generate_series(1, 3);
select public.submit_student_exam_attempt_v2(:'a3', '{}') is not null as x \gset
select pg_temp.act_as(:'s4');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s4') returning id as a4 \gset
insert into public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details)
select :'a4', :'exam_id', :'s4', 'TAB_SWITCH', '{}' from generate_series(1, 2);
insert into public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details)
values (:'a4', :'exam_id', :'s4', 'PROCTOR_MESSAGE', '{}');
select public.submit_student_exam_attempt_v2(:'a4', '{}') is not null as x \gset

select pg_temp.act_as(:'admin_id');
select case when count(*) filter (where attempt_id = :'a2') = 1 then 'PASS' else 'FAIL' end || ' one serious alert qualifies' from public.admin_review_cases_v1(:types, :danger);
select case when count(*) filter (where attempt_id = :'a3') = 1 then 'PASS' else 'FAIL' end || ' 3 tab switches qualify' from public.admin_review_cases_v1(:types, :danger);
select case when count(*) filter (where attempt_id = :'a4') = 0 then 'PASS' else 'FAIL' end || ' 2 tab switches (+ a proctor message) do not qualify' from public.admin_review_cases_v1(:types, :danger);
select case when jsonb_array_length(events) = 3 and (events->0->>'offset_seconds')::int >= 0 then 'PASS' else 'FAIL' end || ' events with offsets returned'
from public.admin_review_cases_v1(:types, :danger) where attempt_id = :'a3';

\echo '--- verdicts'
select public.admin_set_review_v1(:'a2', 'suspicious', 'phone on desk') ->> 'status' as st \gset
select case when review_status = 'suspicious' and review_note = 'phone on desk' and reviewer_name is not null then 'PASS' else 'FAIL' end
       || ' decision saved with reviewer name' from public.admin_review_cases_v1(:types, :danger) where attempt_id = :'a2';
select decided_at as first_at, reviewer_id as first_by from public.attempt_reviews where attempt_id = :'a2' \gset
select public.admin_clear_review_v1(:'a2') is not null as c \gset
select case when review_status is null then 'PASS' else 'FAIL' end || ' reopen -> pending' from public.admin_review_cases_v1(:types, :danger) where attempt_id = :'a2';
select public.admin_restore_review_v1(:'a2', 'suspicious', 'phone on desk', :'first_by', :'first_at') is not null as r \gset
select case when decided_at = :'first_at'::timestamptz and reviewer_id = :'first_by' then 'PASS' else 'FAIL' end || ' undo restores original reviewer and time'
from public.attempt_reviews where attempt_id = :'a2';
select case when count(*) filter (where attempt_id = :'a4') = 0 then 'PASS' else 'FAIL' end || ' (sanity) a4 still not a case' from public.admin_review_cases_v1(:types, :danger);
select public.admin_set_review_v1(:'a4', 'clean', '') is not null as x \gset
select case when count(*) filter (where attempt_id = :'a4') = 1 then 'PASS' else 'FAIL' end || ' decided attempts stay listed' from public.admin_review_cases_v1(:types, :danger);

\echo '--- report incident'
-- third argument: 20261129000800 added the time in recording
select public.admin_report_incident_v1(:'a4', 'copied from friend', null) is not null as x \gset
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' report incident adds a proctor flag' from public.exam_flags where exam_attempt_id = :'a4' and flag_type = 'PROCTOR_FLAGGED';

\echo '--- students are denied'
select pg_temp.act_as(:'s1');
do $$ begin
  perform * from public.admin_review_cases_v1('{}'::text[], '{}'::text[]);
  raise notice 'FAIL student read cases';
exception when insufficient_privilege then raise notice 'PASS student cannot read cases'; end $$;
do $$ begin
  perform public.admin_set_review_v1(gen_random_uuid(), 'clean', '');
  raise notice 'FAIL student set a review';
exception when insufficient_privilege then raise notice 'PASS student cannot decide'; end $$;
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' student sees no review rows' from public.attempt_reviews;

rollback;
\echo '--- rolled back: nothing was saved'
