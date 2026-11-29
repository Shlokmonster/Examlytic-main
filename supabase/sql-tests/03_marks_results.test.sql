-- Trial run of 20261129000300_marks_results_grading.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/03_marks_results.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000300_marks_results_grading.sql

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

\echo '--- pure grading'
select case when g->>'marks_total' = '9' and g->>'marks_obtained' = '6' and g->>'pending_count' = '1' then 'PASS' else 'FAIL ' || g::text end
       || ' marks: 2 MCQ (1+5 marks, one right) + MCQ by option text + written pending'
from (select public.examlytic_grade_answers(
  '[{"id":"a","type":"mcq","optionA":"x","optionB":"y","correct_answer":"A","marks":1},
    {"id":"b","type":"mcq","optionA":"x","optionB":"y","correct_answer":"B","marks":5},
    {"id":"c","type":"mcq","optionA":"Newton","optionB":"Joule","correct_answer":"A"},
    {"id":"d","type":"answerable","correct_answer":"inertia","marks":2}]',
  '{"a":"B","b":"b","c":"newton","d":"something"}') g) t;

select case when (g->'question_results'->0->>'awarded') = '1' then 'PASS' else 'FAIL' end
       || ' legacy question without id uses q-<index> key'
from (select public.examlytic_grade_answers('[{"type":"mcq","optionA":"x","correct_answer":"A"}]', '{"q-0":"A"}') g) t;

select case when (g->>'pending_count') = '0' and (g->'question_results'->0->>'awarded') = '0' then 'PASS' else 'FAIL' end
       || ' unanswered written answer = 0 marks, not pending'
from (select public.examlytic_grade_answers('[{"id":"w","type":"answerable","correct_answer":"x"}]', '{}') g) t;

\echo '--- test exam with pass mark 50%'
select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, pass_percentage, questions, created_by)
values ('[TEST] marks', 'physics', 30, 50,
  '[{"id":"m1","question":"Q1","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A","marks":2},
    {"id":"m2","question":"Q2","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"B","marks":2},
    {"id":"w1","question":"Explain","type":"answerable","correct_answer":"inertia","marks":6}]', :'admin_id')
returning id as exam_id \gset

\echo '--- student submits via v2'
select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'student_id') returning id as attempt_id \gset
select public.submit_student_exam_attempt_v2(:'attempt_id', '{"m1":"A","m2":"C","w1":"Objects keep moving"}') as r \gset
select case when (:'r'::jsonb->>'success')::boolean and :'r'::jsonb->>'grading_status' = 'pending'
              and (:'r'::jsonb->>'marks_obtained')::numeric = 2 and (:'r'::jsonb->>'marks_total')::numeric = 10 and (:'r'::jsonb->'passed') = 'null'::jsonb
            then 'PASS' else 'FAIL ' || :'r' end || ' submit v2: 2/10 so far, written pending, no pass/fail yet';
select case when public.get_my_exam_result_v1(:'exam_id')->>'score_pct' = '20.00' then 'PASS' else 'FAIL' end || ' student can read own result';

\echo '--- student cannot write grades or read the results table'
do $$ begin
  perform public.examlytic_apply_written_grades(current_setting('t.a', true)::uuid, '{}'::jsonb, 'teacher');
  raise notice 'FAIL student applied grades';
exception when insufficient_privilege then raise notice 'PASS student cannot apply grades'; end $$;
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' student sees 0 rows in exam_attempt_results' from public.exam_attempt_results;

\echo '--- AI grades the written answer (service role)'
select pg_temp.as_postgres();
select public.examlytic_apply_written_grades(:'attempt_id', '{"w1":{"awarded":5,"feedback":"Good"}}', 'ai') as g \gset
select case when :'g'::jsonb->>'grading_status' = 'ai_graded' and (:'g'::jsonb->>'marks_obtained')::numeric = 7 then 'PASS' else 'FAIL ' || :'g' end
       || ' AI graded 5/6 -> 7/10';
select case when score = 70 then 'PASS' else 'FAIL' end || ' exam_attempts.score mirrored = ' || score from public.exam_attempts where id = :'attempt_id';
select pg_temp.act_as(:'student_id');
select case when (public.get_my_exam_result_v1(:'exam_id')->>'passed')::boolean then 'PASS' else 'FAIL' end || ' student now Passed (70% >= 50%)';

\echo '--- over-award is clamped, teacher grade wins over AI'
select pg_temp.as_postgres();
select public.examlytic_apply_written_grades(:'attempt_id', '{"w1":{"awarded":99}}', 'teacher') ->> 'marks_obtained' as clamped \gset
select case when :'clamped'::numeric = 8 then 'PASS' else 'FAIL ' || :'clamped' end || ' 99 clamped to max 6 -> 8/10';
select case when (public.examlytic_apply_written_grades(:'attempt_id', '{"w1":{"awarded":0}}', 'ai')->>'skipped')::boolean
            then 'PASS' else 'FAIL' end || ' AI cannot override a teacher grade';

\echo '--- visibility: hidden results'
update public.exams set results_visibility = 'hidden' where id = :'exam_id';
select pg_temp.act_as(:'student_id');
select case when (r->>'result_hidden')::boolean and not (r ? 'score_pct') then 'PASS' else 'FAIL' end || ' hidden: no score for the student'
from (select public.get_my_exam_result_v1(:'exam_id') r) t;

\echo '--- legacy attempt without stored result is graded on read'
select pg_temp.as_postgres();
select id as legacy_attempt from public.exam_attempts where status = 'completed' and id not in (select attempt_id from public.exam_attempt_results) limit 1 \gset
select case when public.examlytic_result_json(:'legacy_attempt', false) ? 'score_pct' then 'PASS' else 'FAIL' end || ' legacy attempt result computed';

rollback;
\echo '--- rolled back: nothing was saved'
