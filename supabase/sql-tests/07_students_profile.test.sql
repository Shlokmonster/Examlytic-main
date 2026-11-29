-- Trial run of 20261129000700_students_profile.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/07_students_profile.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000700_students_profile.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

-- the same list the app passes (src/admin-v2/utils/alerts.js)
\set types '\'{NO_FACE_DETECTED,MULTIPLE_FACES_DETECTED,SUSPICIOUS_OBJECT_DETECTED,LOOKING_AWAY,TAB_SWITCH,FULLSCREEN_EXIT,SCREEN_SHARE_STOPPED,COPY_CUT_PASTE,PROCTOR_FLAGGED,PROCTOR_WARNING,PROCTOR_TERMINATED}\''

select id as s1, email as s1_email from public.users where role = 'student' order by created_at limit 1 \gset
select id as s2 from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as admin_id, email as admin_email from public.users where role = 'admin' order by created_at limit 1 \gset

\echo '--- roster fields'
select pg_temp.act_as(:'s1');
do $$ begin
  update public.users set class_name = 'Class-12' where id = auth.uid();
  raise notice 'FAIL student changed own class';
exception when insufficient_privilege then raise notice 'PASS student cannot change own class'; end $$;
update public.users set user_name = user_name where id = :'s1';
\echo 'PASS student can still update own profile (name)'

select pg_temp.act_as(:'admin_id');
select public.admin_update_roster_v1(jsonb_build_array(
  jsonb_build_object('id', :'s1', 'class_name', ' Class-10 ', 'roll_no', '1001'),
  jsonb_build_object('email', upper(:'s1_email'), 'roll_no', '1002'),
  jsonb_build_object('email', 'nobody@example.invalid', 'class_name', 'X'),
  jsonb_build_object('email', :'admin_email', 'class_name', 'X')
)) as res \gset
select case when (:'res'::jsonb->>'updated')::int = 2 and :'res'::jsonb->'unmatched' = jsonb_build_array('nobody@example.invalid', lower(:'admin_email'))
       then 'PASS' else 'FAIL ' || :'res' end || ' roster: matched by id and email (case-insensitive), admins and unknown emails reported';
select case when class_name = 'Class-10' and roll_no = '1002' then 'PASS' else 'FAIL' end
       || ' roster: trimmed, missing key keeps value, later row wins' from public.users where id = :'s1';
select public.admin_update_roster_v1(jsonb_build_array(jsonb_build_object('id', :'s1', 'roll_no', ''))) is not null as x \gset
select case when class_name = 'Class-10' and roll_no is null then 'PASS' else 'FAIL' end || ' roster: empty string clears' from public.users where id = :'s1';
select case when class_name is null then 'PASS' else 'FAIL' end || ' roster: admin row untouched' from public.users where id = :'admin_id';

\echo '--- attempts'
insert into public.exams (title, subject, duration_minutes, pass_percentage, questions, created_by)
values ('[TEST] students', 'physics', 30, 50,
  '[{"id":"m1","question":"Unit of force?","type":"mcq","marks":2,"optionA":"Newton","optionB":"Joule","optionC":"Watt","optionD":"Pascal","correct_answer":"A"},
    {"id":"w1","question":"Explain inertia","type":"answerable","marks":3,"correct_answer":"Resistance to change in motion"}]', :'admin_id')
returning id as exam_id \gset

select pg_temp.act_as(:'s1');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s1') returning id as a1 \gset
insert into public.exam_logs (exam_attempt_id, exam_id, student_id, event_type, event_details)
select :'a1', :'exam_id', :'s1', 'TAB_SWITCH', '{}' from generate_series(1, 2);
select public.submit_student_exam_attempt_v2(:'a1', '{"m1":"A","w1":"objects keep moving"}') is not null as x \gset
select pg_temp.act_as(:'s2');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'s2') returning id as a2 \gset

select pg_temp.act_as(:'admin_id');
select case when status = 'live' then 'PASS' else 'FAIL ' || status end || ' list: student with an open attempt is live'
from public.admin_list_students_v1(:types) where id = :'s2';
select case when exams_taken >= 1 and class_name = 'Class-10' and integrity_score between 60 and 100 and flags_30d >= 2 and status <> 'live'
       then 'PASS' else 'FAIL' end || ' list: exams taken, class, integrity, 30-day flags'
from public.admin_list_students_v1(:types) where id = :'s1';
select case when count(*) = (select count(*) from public.users where role = 'student') then 'PASS' else 'FAIL' end
       || ' list: every student, no admins' from public.admin_list_students_v1(:types);

select public.admin_students_overview_v1(:types) as ov \gset
select case when (:'ov'::jsonb->>'total_students')::int = (select count(*) from public.users where role = 'student')
             and (:'ov'::jsonb->>'live_now')::int >= 1
             and exists (select 1 from jsonb_array_elements(:'ov'::jsonb->'violations') v where v->>'type' = 'TAB_SWITCH')
       then 'PASS' else 'FAIL' end || ' overview: totals, live now, top violations';

select case when score = 40 and marks_obtained = 2 and marks_total = 5 and pass_percentage = 50 and grading_status = 'pending'
             and answers = '{"total":2,"correct":1,"wrong":0,"skipped":0,"pending":1}'::jsonb
             and jsonb_array_length(events) = 2
       then 'PASS' else 'FAIL ' || score || ' ' || answers::text end || ' attempts: score, marks, pass mark, answer counts, events'
from public.admin_student_attempts_v1(:'s1', :types) where attempt_id = :'a1';
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' attempts: open attempts are not in the history'
from public.admin_student_attempts_v1(:'s2', :types) where attempt_id = :'a2';

\echo '--- answer sheet'
select public.admin_attempt_detail_v1(:'a1') as d \gset
select case when :'d'::jsonb->'questions'->0->>'student_answer' = 'A'
             and :'d'::jsonb->'questions'->0->>'correct_answer' = 'A'
             and :'d'::jsonb->'questions'->0->'options'->>'A' = 'Newton'
             and (:'d'::jsonb->'questions'->0->>'awarded')::numeric = 2
             and :'d'::jsonb->'questions'->1->>'type' = 'written'
             and :'d'::jsonb->'questions'->1->>'student_answer' = 'objects keep moving'
             and jsonb_typeof(:'d'::jsonb->'questions'->1->'awarded') = 'null'
       then 'PASS' else 'FAIL ' || :'d' end || ' detail: answers, key, options and marks per question';

\echo '--- teacher marks'
select public.admin_grade_written_v1(:'a1', '{"w1":{"awarded":2.5,"feedback":"Good"}}') as g \gset
select case when grading_status = 'graded' and score = 90 and answers->>'pending' = '0' then 'PASS' else 'FAIL ' || grading_status || ' ' || score end
       || ' teacher grade: written marks saved, score updated, status graded'
from public.admin_student_attempts_v1(:'s1', :types) where attempt_id = :'a1';
reset role;
select public.examlytic_apply_written_grades(:'a1', '{"w1":{"awarded":0}}', 'ai') ->> 'skipped' as ai_skipped \gset
select case when :'ai_skipped' = 'true' then 'PASS' else 'FAIL' end || ' AI does not override teacher marks';

\echo '--- students are denied'
select pg_temp.act_as(:'s1');
do $$ begin
  perform * from public.admin_list_students_v1('{}'::text[]);
  raise notice 'FAIL student listed students';
exception when insufficient_privilege then raise notice 'PASS student cannot list students'; end $$;
do $$ begin
  perform public.admin_attempt_detail_v1(gen_random_uuid());
  raise notice 'FAIL student read an answer sheet';
exception when insufficient_privilege then raise notice 'PASS student cannot read answer sheets'; end $$;
do $$ begin
  perform public.admin_update_roster_v1('[]'::jsonb);
  raise notice 'FAIL student updated the roster';
exception when insufficient_privilege then raise notice 'PASS student cannot update the roster'; end $$;
do $$ begin
  perform public.admin_grade_written_v1(gen_random_uuid(), '{}'::jsonb);
  raise notice 'FAIL student graded';
exception when insufficient_privilege then raise notice 'PASS student cannot grade'; end $$;
do $$ begin
  perform public.examlytic_attempt_summaries(null, '{}'::text[]);
  raise notice 'FAIL student called an internal helper';
exception when insufficient_privilege then raise notice 'PASS internal helpers are not callable'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
