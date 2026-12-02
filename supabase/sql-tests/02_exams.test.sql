-- Trial run of 20261129000200_exams_lifecycle_and_codes.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/02_exams.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

-- 20261130000100 changed admin_list_exams_v1's return type; drop it (rolled
-- back) so this older version can be re-created for the trial.
drop function if exists public.admin_list_exams_v1();
\ir ../migrations/20261129000200_exams_lifecycle_and_codes.sql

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

\echo '--- backfill'
select case when count(*) = count(code) and count(distinct upper(code)) = count(*) then 'PASS' else 'FAIL' end
       || ' every exam has a unique code (' || count(*) || ' exams)' as r,
       string_agg(code, ', ' order by created_at) as codes
from public.exams;
select case when bool_and(status = 'published') then 'PASS' else 'FAIL' end || ' existing exams are published' from public.exams;

\echo '--- admin inserts like the old admin (no code given)'
select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] Physics quiz', 'physics', 30,
  '[{"question":"Q1","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A"},
    {"question":"Q2","type":"answerable","correct_answer":"x"}]', :'admin_id')
returning id as test_exam, code as test_code \gset
select case when :'test_code' ~ '^PHY-[A-Z2-9]{4}$' then 'PASS' else 'FAIL' end || ' generated code ' || :'test_code';

\echo '--- admin list + overview'
select case when count(*) > 0 then 'PASS' else 'FAIL' end || ' admin_list_exams_v1 rows=' || count(*),
       max(question_count) filter (where id = :'test_exam') as q, max(written_count) filter (where id = :'test_exam') as w
from public.admin_list_exams_v1();
select 'PASS overview: ' || (public.admin_exams_overview_v1() - 'subjects')::text;

\echo '--- student: resolve code in different spellings'
select pg_temp.act_as(:'student_id');
select case when (public.resolve_exam_code_v1(lower(replace(:'test_code', '-', ''))))->>'id' = :'test_exam'
            then 'PASS' else 'FAIL' end || ' resolve lowercase/no-dash code';
select case when (public.resolve_exam_code_v1(:'test_exam'))->>'availability' = 'open'
            then 'PASS' else 'FAIL' end || ' resolve by UUID, open';
select case when (public.resolve_exam_code_v1('ZZZ-0000'))->>'found' = 'false' then 'PASS' else 'FAIL' end || ' unknown code';
select case when (public.get_exam_public_info_v1(:'test_exam')) ? 'questions' then 'FAIL' else 'PASS' end
       || ' public info hides questions, question_count=' || ((public.get_exam_public_info_v1(:'test_exam'))->>'question_count');

\echo '--- student blocked from non-open exams'
select pg_temp.act_as(:'admin_id');
update public.exams set status = 'draft' where id = :'test_exam';
select pg_temp.act_as(:'student_id');
select set_config('t.exam', :'test_exam', true) \gset
do $$ begin
  insert into public.exam_attempts (exam_id, student_id) values (current_setting('t.exam')::uuid, auth.uid());
  raise notice 'FAIL draft exam startable';
exception when raise_exception then raise notice 'PASS draft blocked: %', sqlerrm; end $$;

select pg_temp.act_as(:'admin_id');
update public.exams set status = 'published', start_at = now() + interval '1 day' where id = :'test_exam';
select pg_temp.act_as(:'student_id');
do $$ begin
  insert into public.exam_attempts (exam_id, student_id) values (current_setting('t.exam')::uuid, auth.uid());
  raise notice 'FAIL scheduled exam startable';
exception when raise_exception then raise notice 'PASS scheduled blocked: %', sqlerrm; end $$;

select pg_temp.act_as(:'admin_id');
update public.exams set start_at = null, archived_at = now() where id = :'test_exam';
select pg_temp.act_as(:'student_id');
do $$ begin
  insert into public.exam_attempts (exam_id, student_id) values (current_setting('t.exam')::uuid, auth.uid());
  raise notice 'FAIL archived exam startable';
exception when raise_exception then raise notice 'PASS archived blocked: %', sqlerrm; end $$;

select pg_temp.act_as(:'admin_id');
update public.exams set archived_at = null where id = :'test_exam';
select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id) values (:'test_exam', :'student_id') returning 'PASS open exam startable' as r;

\echo '--- non-admin cannot call admin RPCs'
do $$ begin
  perform public.admin_list_exams_v1();
  raise notice 'FAIL student read admin list';
exception when insufficient_privilege then raise notice 'PASS admin_list_exams_v1 denied to student'; end $$;

\echo '--- duplicate code is rejected'
select pg_temp.as_postgres();
do $$ begin
  update public.exams set code = (select code from public.exams where id <> current_setting('t.exam')::uuid limit 1)
  where id = current_setting('t.exam')::uuid;
  raise notice 'FAIL duplicate code accepted';
exception when unique_violation then raise notice 'PASS duplicate code rejected'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
