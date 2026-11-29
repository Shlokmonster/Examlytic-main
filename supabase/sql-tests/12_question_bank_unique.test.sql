-- Trial run of 20261129001200_question_bank_unique.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/12_question_bank_unique.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129001200_question_bank_unique.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset
select pg_temp.act_as(:'admin_id');

select case when public.examlytic_question_key('{"type":"mcq","question":"  What   is\nJSX? "}') = 'mcq:what is jsx?'
             and public.examlytic_question_key('{"type":"answerable","question":"Explain"}') = 'written:explain'
       then 'PASS' else 'FAIL' end || ' key: type + lowercased text with whitespace collapsed';

insert into public.question_bank (subject, content) values ('Test', '{"type":"mcq","question":"[TEST] Unit of force?","correct_answer":"A"}');
do $$ begin
  insert into public.question_bank (subject, content) values ('Other', '{"type":"mcq","question":"  [test]   unit of FORCE? ","correct_answer":"B"}');
  raise notice 'FAIL the same question was saved twice';
exception when unique_violation then raise notice 'PASS the same question (other case / spaces) is refused'; end $$;
insert into public.question_bank (subject, content) values ('Test', '{"type":"answerable","question":"[TEST] Unit of force?"}');
\echo 'PASS same text as a written question is a different question'

-- what the app's imports do: ON CONFLICT DO NOTHING skips duplicates, also inside one batch
with ins as (
  insert into public.question_bank (subject, content) values
    ('Test', '{"type":"mcq","question":"[TEST] Unit of force?"}'),
    ('Test', '{"type":"mcq","question":"[TEST] New one"}'),
    ('Test', '{"type":"mcq","question":"[test] new ONE"}')
  on conflict (question_key) do nothing returning id)
select case when count(*) = 1 then 'PASS' else 'FAIL ' || count(*) end || ' batch import adds only the 1 new question' from ins;

do $$ begin
  update public.question_bank set content = '{"type":"mcq","question":"[TEST] new one"}' where content->>'question' = '[TEST] Unit of force?' and content->>'type' = 'mcq';
  raise notice 'FAIL an edit made a duplicate';
exception when unique_violation then raise notice 'PASS editing into an existing question is refused'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
