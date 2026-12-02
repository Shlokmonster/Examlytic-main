-- Trial run of 20261130000100_answer_key_lockdown.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/14_answer_key_lockdown.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261130000100_answer_key_lockdown.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := (select email from auth.users where id = p_uid);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

select id as s1 from public.users where role = 'student' order by created_at limit 1 \gset
select id as s2 from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

\echo '--- admins still write exams; nobody reads questions from the table'
select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, pass_percentage, results_visibility, questions, created_by)
values ('[TEST] lockdown', 'physics', 30, 50, 'after_release',
  '[{"id":"m1","question":"Unit of force?","type":"mcq","marks":2,"optionA":"Newton","optionB":"Joule","optionC":"Watt","optionD":"Pascal","correct_answer":"A"},
    {"id":"w1","question":"Explain inertia","type":"answerable","marks":3,"correct_answer":"Resists change"}]', :'admin_id')
returning id as ex \gset
\echo 'PASS admin inserts an exam (returning id only)'
-- The builder saves the whole question list (it never reads the old one back).
update public.exams set questions = '[{"id":"m1","question":"Unit of force?","type":"mcq","marks":2,"optionA":"Newton","optionB":"Joule","optionC":"Watt","optionD":"Pascal","correct_answer":"A"},
    {"id":"w1","question":"Explain inertia","type":"answerable","marks":3,"correct_answer":"Resists change"},
    {"id":"m2","question":"Unit of power?","type":"mcq","marks":1,"optionA":"Watt","optionB":"Volt","optionC":"Ohm","optionD":"Amp","correct_answer":"A"}]' where id = :'ex';
\echo 'PASS admin updates questions'
do $$ begin
  perform questions from public.exams limit 1;
  raise notice 'FAIL admin read questions from the table';
exception when insufficient_privilege then raise notice 'PASS admins cannot read questions from the table either'; end $$;
select case when jsonb_array_length(public.admin_get_exam_v1(:'ex')->'questions') = 3
             and public.admin_get_exam_v1(:'ex')->'questions'->0->>'correct_answer' = 'A' then 'PASS' else 'FAIL' end
       || ' admin_get_exam_v1 returns the exam with its answer keys';
select case when access_mode = 'open' then 'PASS' else 'FAIL' end || ' exam list returns access_mode' from public.admin_list_exams_v1() where id = :'ex';

select pg_temp.act_as(:'s1');
do $$ begin
  perform questions from public.exams limit 1;
  raise notice 'FAIL student read questions';
exception when insufficient_privilege then raise notice 'PASS students cannot read questions (answer keys)'; end $$;
do $$ begin
  perform * from public.exams limit 1;
  raise notice 'FAIL select * still works';
exception when insufficient_privilege then raise notice 'PASS select * on exams is refused'; end $$;
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' students still read the other exam columns' from public.exams where id = :'ex' and title = '[TEST] lockdown';
do $$ begin
  perform public.admin_get_exam_v1((select id from public.exams limit 1));
  raise notice 'FAIL student used admin_get_exam_v1';
exception when insufficient_privilege then raise notice 'PASS students cannot use admin_get_exam_v1'; end $$;

\echo '--- the exam flow still works'
insert into public.exam_attempts (exam_id, student_id) values (:'ex', :'s1') returning id as a1 \gset
select case when public.get_student_exam_questions_v1(:'ex')->'questions'->0 ? 'correct_answer' then 'FAIL' else 'PASS' end
       || ' questions during the attempt come without answers';
select case when public.get_exam_public_info_v1(:'ex')->>'question_count' = '3' then 'PASS' else 'FAIL' end || ' exam info still counts questions';
select case when public.get_my_answer_sheet_v1(:'ex') is null then 'PASS' else 'FAIL' end || ' no answer sheet before submitting';
select public.submit_student_exam_attempt_v2(:'a1', '{"m1":"A","w1":"objects keep moving","m2":"B"}') is not null as x \gset

\echo '--- answer sheet'
select public.get_my_answer_sheet_v1(:'ex') as hidden \gset
select case when jsonb_array_length(:'hidden'::jsonb->'questions') = 3
             and :'hidden'::jsonb->'questions'->0->>'student_answer' = 'A'
             and not (:'hidden'::jsonb->'questions'->0 ? 'correct_answer')
             and not (:'hidden'::jsonb->'questions'->0 ? 'awarded')
             and (:'hidden'::jsonb->>'result_visible')::boolean = false
       then 'PASS' else 'FAIL ' || :'hidden' end || ' results not released: own answers only, no key or marks';

select pg_temp.act_as(:'admin_id');
select public.admin_release_results_v1(:'ex', true) is not null as r \gset
select pg_temp.act_as(:'s1');
select public.get_my_answer_sheet_v1(:'ex') as shown \gset
select case when :'shown'::jsonb->'questions'->0->>'correct_answer' = 'A'
             and (:'shown'::jsonb->'questions'->0->>'awarded')::numeric = 2
             and :'shown'::jsonb->'questions'->2->>'correct_answer' = 'A'
             and (:'shown'::jsonb->'questions'->2->>'correct')::boolean = false
             and (:'shown'::jsonb->>'result_visible')::boolean
       then 'PASS' else 'FAIL ' || :'shown' end || ' after release: key, marks and correctness per question';

select pg_temp.act_as(:'s2');
select case when public.get_my_answer_sheet_v1(:'ex') is null then 'PASS' else 'FAIL' end || ' another student gets nothing';

\echo '--- pinned search_path'
reset role;
select case when count(*) = 2 then 'PASS' else 'FAIL' end || ' handle_new_user and is_admin pin search_path'
from pg_proc where proname in ('handle_new_user', 'is_admin') and 'search_path=public, pg_temp' = any (proconfig);

rollback;
\echo '--- rolled back: nothing was saved'
