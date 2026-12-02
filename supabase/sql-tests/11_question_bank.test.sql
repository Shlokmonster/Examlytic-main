-- Trial run of 20261129001100_question_bank.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/11_question_bank.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129001100_question_bank.sql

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
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

\echo '--- admins manage the bank'
select pg_temp.act_as(:'admin_id');
insert into public.question_bank (subject, difficulty, content)
values ('Physics', 'easy', '{"question":"Unit of force?","type":"mcq","optionA":"Newton","optionB":"Joule","optionC":"Watt","optionD":"Pascal","correct_answer":"A","marks":1}')
returning id as q1, created_by as by1, updated_at as t1 \gset
select case when :'by1' = :'admin_id' then 'PASS' else 'FAIL' end || ' created_by is the admin';
insert into public.question_bank (subject, content) values ('Physics', '{"question":"Explain inertia","type":"answerable","correct_answer":"x","marks":5}')
returning id as q2 \gset
do $$ begin
  insert into public.question_bank (subject, content) values ('Physics', '{"question":""}');
  raise notice 'FAIL empty question accepted';
exception when check_violation then raise notice 'PASS a question needs text'; end $$;
do $$ begin
  insert into public.question_bank (subject, difficulty, content) values ('Physics', 'impossible', '{"question":"q"}');
  raise notice 'FAIL bad difficulty accepted';
exception when check_violation then raise notice 'PASS difficulty must be easy / medium / hard'; end $$;

-- now() is fixed inside this transaction, so age the row first, then edit it.
reset role;
alter table public.question_bank disable trigger trg_question_bank_touch;
update public.question_bank set updated_at = now() - interval '1 day' where id = :'q1';
alter table public.question_bank enable trigger trg_question_bank_touch;
select pg_temp.act_as(:'admin_id');
update public.question_bank set difficulty = 'hard' where id = :'q1';
select case when updated_at = now() then 'PASS' else 'FAIL' end || ' editing bumps updated_at' from public.question_bank where id = :'q1';

\echo '--- usage counts'
select case when used_in = 0 then 'PASS' else 'FAIL' end || ' new question used in 0 exams'
from public.admin_list_question_bank_v1() where id = :'q1';
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] bank A', 'physics', 30, jsonb_build_array(jsonb_build_object('id', 'c1', 'question', 'Unit of force?', 'type', 'mcq', 'correct_answer', 'A', 'source_question_id', :'q1')), :'admin_id');
insert into public.exams (title, subject, duration_minutes, questions, created_by)
values ('[TEST] bank B', 'physics', 30, jsonb_build_array(
  jsonb_build_object('id', 'c2', 'question', 'Unit of force?', 'type', 'mcq', 'correct_answer', 'A', 'source_question_id', :'q1'),
  jsonb_build_object('id', 'c3', 'question', 'Unit of force?', 'type', 'mcq', 'correct_answer', 'A', 'source_question_id', :'q1')), :'admin_id')
returning id as exb \gset
select case when used_in = 2 then 'PASS' else 'FAIL ' || used_in end || ' used in 2 exams (twice in one exam counts once)'
from public.admin_list_question_bank_v1() where id = :'q1';
update public.exams set archived_at = now() where id = :'exb';
select case when used_in = 1 then 'PASS' else 'FAIL' end || ' archived exams are not counted'
from public.admin_list_question_bank_v1() where id = :'q1';

delete from public.question_bank where id = :'q2';
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' admin can delete a bank question' from public.question_bank where id = :'q2';
-- questions can't be read from the table (20261130000100): use the admin function.
select case when public.admin_get_exam_v1((select id from public.exams where title = '[TEST] bank A'))->'questions'->0->>'question' = 'Unit of force?'
       then 'PASS' else 'FAIL' end || ' ...and exams keep their own copies';

\echo '--- students cannot see or change the bank'
select pg_temp.act_as(:'s1');
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' student reads no bank rows' from public.question_bank;
do $$ begin
  insert into public.question_bank (subject, content) values ('x', '{"question":"q"}');
  raise notice 'FAIL student added a bank question';
exception when insufficient_privilege then raise notice 'PASS student cannot add to the bank'; end $$;
do $$ begin
  perform * from public.admin_list_question_bank_v1();
  raise notice 'FAIL student listed the bank';
exception when insufficient_privilege then raise notice 'PASS student cannot list the bank'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
