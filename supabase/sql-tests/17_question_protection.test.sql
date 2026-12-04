-- Trial run of 20261207000100_question_protection.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/17_question_protection.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261207000100_question_protection.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := (select email from auth.users where id = p_uid);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

select id as s1 from public.users where role = 'student' and not is_tester order by created_at limit 1 \gset
select id as s2 from public.users where role = 'student' and not is_tester order by created_at offset 1 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset

-- 6 MCQs + 1 written; one MCQ has only 3 options. Correct answers: q1..q6 = A, B, C, D, A, B.
create temp table qs as select '[
  {"id":"q1","type":"mcq","question":"1","optionA":"a1","optionB":"b1","optionC":"c1","optionD":"d1","correct_answer":"A"},
  {"id":"q2","type":"mcq","question":"2","optionA":"a2","optionB":"b2","optionC":"c2","optionD":"d2","correct_answer":"B"},
  {"id":"q3","type":"mcq","question":"3","optionA":"a3","optionB":"b3","optionC":"c3","optionD":"d3","correct_answer":"C"},
  {"id":"q4","type":"mcq","question":"4","optionA":"a4","optionB":"b4","optionC":"c4","optionD":"d4","correct_answer":"D"},
  {"id":"q5","type":"mcq","question":"5","optionA":"a5","optionB":"b5","optionC":"","optionD":"d5","correct_answer":"A"},
  {"id":"q6","type":"mcq","question":"6","optionA":"a6","optionB":"b6","optionC":"c6","optionD":"d6","correct_answer":"B"},
  {"id":"w1","type":"answerable","question":"Explain","expected_answer":"x","marks":5}
]'::jsonb as q;

insert into public.exams (title, subject, duration_minutes, status, is_active, access_mode, questions, created_by, instructions) values
  ('[TEST] shuffled', 'physics', 30, 'published', true, 'open', (select q from qs), :'admin_id',
   E'Read carefully. Mentions ---CONFIG--- in prose.\n\n---CONFIG---\n{"webcam_proctoring":true,"shuffle_questions":true}'),
  ('[TEST] plain', 'physics', 30, 'published', true, 'open', (select q from qs), :'admin_id',
   E'Plain.\n\n---CONFIG---\n{"shuffle_questions":false}');
select id as shuf from public.exams where title = '[TEST] shuffled' \gset
select id as plain from public.exams where title = '[TEST] plain' \gset

\echo '--- config reader'
select case when public.examlytic_exam_config(E'x\n\n---CONFIG---\n{"a":1}')->>'a' = '1'
             and public.examlytic_exam_config('no marker') = '{}'::jsonb
             and public.examlytic_exam_config(E'---CONFIG---\nnot json') = '{}'::jsonb
             and public.examlytic_exam_config(E'---CONFIG--- {"a":0}\n---CONFIG---\n{"a":2}')->>'a' = '2'
             and public.examlytic_exam_config(null) = '{}'::jsonb
        then 'PASS' else 'FAIL' end || ' examlytic_exam_config: last marker, bad / missing -> {}';

\echo '--- student 1'
select pg_temp.act_as(:'s1');
insert into public.exam_attempts (exam_id, student_id) values (:'shuf', :'s1') returning id as a1 \gset
create temp table r1 as select public.get_student_exam_questions_v1(:'shuf') as r;
grant select on r1 to authenticated;
select case when (select (r->>'shuffled')::boolean from r1) then 'PASS' else 'FAIL' end || ' the exam is shuffled';
select case when (select array_agg(q->>'id' order by q->>'id') from r1, jsonb_array_elements(r->'questions') q)
                 = array['q1','q2','q3','q4','q5','q6','w1']
        then 'PASS' else 'FAIL' end || ' every question is there exactly once';
select case when (select string_agg(q->>'id', ',') from r1, jsonb_array_elements(r->'questions') q) <> 'q1,q2,q3,q4,q5,q6,w1'
        then 'PASS' else 'FAIL' end || ' in a different order than the exam (' || (select string_agg(q->>'id', ',') from r1, jsonb_array_elements(r->'questions') q) || ')';
select case when public.get_student_exam_questions_v1(:'shuf')->'questions' = (select r->'questions' from r1)
        then 'PASS' else 'FAIL' end || ' a refresh gives the same order';
select case when not exists (select 1 from r1, jsonb_array_elements(r->'questions') q
                             where q ? 'correct_answer' or q ? 'expected_answer')
        then 'PASS' else 'FAIL' end || ' still no answer keys';
select case when (select bool_and(
                    (select array_agg(x order by x) from jsonb_array_elements_text(q->'option_order') x) = array['A','B','C','D'])
                  from r1, jsonb_array_elements(r->'questions') q where q->>'id' in ('q1','q2','q3','q4','q6'))
             and (select array_agg(x order by x) from r1, jsonb_array_elements(r->'questions') q, jsonb_array_elements_text(q->'option_order') x where q->>'id' = 'q5') = array['A','B','D']
             and not exists (select 1 from r1, jsonb_array_elements(r->'questions') q where q->>'id' = 'w1' and q ? 'option_order')
        then 'PASS' else 'FAIL' end || ' option_order: every option once, empty options left out, none for written';
select case when exists (select 1 from r1, jsonb_array_elements(r->'questions') q
                         where q->>'id' like 'q%' and q->'option_order' <> '["A","B","C","D"]'::jsonb and q->>'id' <> 'q5')
        then 'PASS' else 'FAIL' end || ' options are really reordered';

-- Answers keep the ORIGINAL letters, so grading is unchanged.
select public.submit_student_exam_attempt_v2(:'a1', '{"q1":"A","q2":"B","q3":"C","q4":"D","q5":"A","q6":"B"}') is not null as x \gset
reset role;
select case when (select score from public.exam_attempts where id = :'a1') is not null
             and (select score from public.exam_attempts where id = :'a1')::numeric > 0
        then 'PASS' else 'FAIL' end || ' correct original letters are graded correct (score ' || (select score from public.exam_attempts where id = :'a1') || ')';

\echo '--- student 2 gets a different order'
select pg_temp.act_as(:'s2');
insert into public.exam_attempts (exam_id, student_id) values (:'shuf', :'s2') returning id as a2 \gset
select case when public.get_student_exam_questions_v1(:'shuf')->'questions' <> (select r->'questions' from r1)
        then 'PASS' else 'FAIL' end || ' another attempt gets another order';

\echo '--- exams without the setting are unchanged'
insert into public.exam_attempts (exam_id, student_id) values (:'plain', :'s2') returning id as a3 \gset
select case when (select string_agg(q->>'id', ',') from jsonb_array_elements(public.get_student_exam_questions_v1(:'plain')->'questions') q) = 'q1,q2,q3,q4,q5,q6,w1'
             and not exists (select 1 from jsonb_array_elements(public.get_student_exam_questions_v1(:'plain')->'questions') q where q ? 'option_order')
             and not (public.get_student_exam_questions_v1(:'plain')->>'shuffled')::boolean
        then 'PASS' else 'FAIL' end || ' original order, no option_order';

\echo '--- admins see the original exam'
select pg_temp.act_as(:'admin_id');
select case when (select string_agg(q->>'id', ',') from jsonb_array_elements(public.get_student_exam_questions_v1(:'shuf')->'questions') q) = 'q1,q2,q3,q4,q5,q6,w1'
             and public.get_student_exam_questions_v1(:'shuf')->'questions'->0 ? 'correct_answer'
        then 'PASS' else 'FAIL' end || ' admin: original order with keys';

\echo '--- exam-code guessing limit'
select pg_temp.act_as(:'s1');
select code as real_code from public.exams where id = :'shuf' \gset
select case when public.resolve_exam_code_v1(coalesce(:'real_code', :'shuf'))->>'found' = 'true' then 'PASS' else 'FAIL' end || ' a real code is found';
do $$ begin for i in 1..10 loop perform public.resolve_exam_code_v1('ZZZ-' || lpad(i::text, 4, '0')); end loop; end $$;
select case when public.resolve_exam_code_v1('ZZZ-9999')->>'availability' = 'rate_limited'
             and (public.resolve_exam_code_v1('ZZZ-9999')->>'retry_after_seconds')::int between 1 and 600
        then 'PASS' else 'FAIL' end || ' the 11th wrong code within 10 minutes is refused, with a wait time';
select case when public.resolve_exam_code_v1(coalesce(:'real_code', :'shuf'))->>'availability' = 'rate_limited'
        then 'PASS' else 'FAIL' end || ' while limited, even a real code waits';
select pg_temp.act_as(:'s2');
select case when public.resolve_exam_code_v1(coalesce(:'real_code', :'shuf'))->>'found' = 'true' then 'PASS' else 'FAIL' end || ' other students are not affected';
do $$ begin
  perform 1 from public.exam_code_misses limit 1;
  raise notice 'FAIL students can read exam_code_misses';
exception when insufficient_privilege then raise notice 'PASS students cannot read exam_code_misses'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
