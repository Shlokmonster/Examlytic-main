-- Trial run of 20261129001000_results_analytics.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/10_results_analytics.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129001000_results_analytics.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := (select email from auth.users where id = p_uid);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

\set types '\'{NO_FACE_DETECTED,MULTIPLE_FACES_DETECTED,SUSPICIOUS_OBJECT_DETECTED,LOOKING_AWAY,TAB_SWITCH,FULLSCREEN_EXIT,SCREEN_SHARE_STOPPED,COPY_CUT_PASTE,PROCTOR_FLAGGED,PROCTOR_WARNING,PROCTOR_TERMINATED}\''

select id as s1 from public.users where role = 'student' order by created_at limit 1 \gset
select id as s2 from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, pass_percentage, results_visibility, questions, created_by)
values ('[TEST] results', 'physics', 30, 50, 'after_release',
  '[{"id":"m1","question":"Unit of force?","type":"mcq","marks":2,"optionA":"Newton","optionB":"Joule","optionC":"Watt","optionD":"Pascal","correct_answer":"A"},
    {"id":"m2","question":"Unit of energy?","type":"mcq","marks":2,"optionA":"Newton","optionB":"Joule","optionC":"Watt","optionD":"Pascal","correct_answer":"B"}]', :'admin_id')
returning id as ex \gset

-- s1 gets both right, s2 gets one right
select pg_temp.act_as(:'s1');
insert into public.exam_attempts (exam_id, student_id) values (:'ex', :'s1') returning id as a1 \gset
insert into public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details) values (:'a1', :'ex', :'s1', 'TAB_SWITCH', '{}');
select public.submit_student_exam_attempt_v2(:'a1', '{"m1":"A","m2":"B"}') is not null as x \gset
select pg_temp.act_as(:'s2');
insert into public.exam_attempts (exam_id, student_id) values (:'ex', :'s2') returning id as a2 \gset
select public.submit_student_exam_attempt_v2(:'a2', '{"m1":"A","m2":"C"}') is not null as x \gset

\echo '--- result rows'
select pg_temp.act_as(:'admin_id');
select case when count(*) = 2 and sum(score) = 150 and bool_and(pass_percentage = 50) and bool_and(grading_status = 'auto')
       then 'PASS' else 'FAIL' end || ' one exam: 2 finished attempts with scores 100 + 50'
from public.admin_result_rows_v1(:'ex', :types);
select case when events_count = 1 then 'PASS' else 'FAIL' end || ' events counted per attempt'
from public.admin_result_rows_v1(:'ex', :types) where attempt_id = :'a1';
select case when count(*) filter (where exam_id = :'ex') = 2 and count(*) > 2 then 'PASS' else 'FAIL' end || ' all exams: includes real data too'
from public.admin_result_rows_v1(null, :types);

\echo '--- question stats'
select case when attempts = 2 and answered = 2 and correct = 2 and avg_awarded = 2 and question = 'Unit of force?' then 'PASS' else 'FAIL' end
       || ' Q1: both correct' from public.admin_question_stats_v1(:'ex') where question_id = 'm1';
select case when attempts = 2 and correct = 1 and avg_awarded = 1 then 'PASS' else 'FAIL' end
       || ' Q2: one correct' from public.admin_question_stats_v1(:'ex') where question_id = 'm2';
select case when count(*) > 0 then 'PASS' else 'FAIL' end || ' all exams: older attempts graded on read'
from public.admin_question_stats_v1(null) where exam_id <> :'ex';

\echo '--- release results'
select pg_temp.act_as(:'s1');
select case when (public.get_my_exam_result_v1(:'ex')->>'result_visible')::boolean = false then 'PASS' else 'FAIL' end
       || ' before release: student cannot see the score';
select pg_temp.act_as(:'admin_id');
select (public.admin_release_results_v1(:'ex', true)->>'released')::boolean as rel \gset
select pg_temp.act_as(:'s1');
select case when (public.get_my_exam_result_v1(:'ex')->>'result_visible')::boolean and (public.get_my_exam_result_v1(:'ex')->>'score_pct')::numeric = 100
       then 'PASS' else 'FAIL ' || public.get_my_exam_result_v1(:'ex')::text end || ' after release: student sees 100%';
select pg_temp.act_as(:'admin_id');
select (public.admin_release_results_v1(:'ex', false)->>'released')::boolean as rel \gset
select case when not :'rel'::boolean then 'PASS' else 'FAIL' end || ' hide again';
update public.exams set results_visibility = 'immediate' where id = :'ex';
do $$ begin
  perform public.admin_release_results_v1((select id from public.exams where title = '[TEST] results'), true);
  raise notice 'FAIL released an immediate exam';
exception when raise_exception then raise notice 'PASS immediate exams cannot be released (%)', sqlerrm; end $$;

\echo '--- students are denied'
select pg_temp.act_as(:'s1');
do $$ begin
  perform * from public.admin_result_rows_v1(null, '{}');
  raise notice 'FAIL student read result rows';
exception when insufficient_privilege then raise notice 'PASS student cannot read result rows'; end $$;
do $$ begin
  perform * from public.admin_question_stats_v1(null);
  raise notice 'FAIL student read question stats';
exception when insufficient_privilege then raise notice 'PASS student cannot read question stats'; end $$;
do $$ begin
  perform public.admin_release_results_v1(gen_random_uuid(), true);
  raise notice 'FAIL student released results';
exception when insufficient_privilege then raise notice 'PASS student cannot release results'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
