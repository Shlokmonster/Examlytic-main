-- Trial run of 20261205000100_tester_accounts.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/15_tester_accounts.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261205000100_tester_accounts.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := (select email from auth.users where id = p_uid);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

select id as tester from public.users where role = 'student' order by created_at limit 1 \gset
select id as other from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset
update public.users set is_tester = false where id in (:'tester', :'other');

-- Test exams: locked, scheduled, ended, assigned to a class nobody has, draft.
insert into public.exams (title, subject, duration_minutes, status, is_active, access_mode, class_name, start_at, end_at, questions, created_by) values
  ('[TEST] locked',    'physics', 30, 'published', false, 'open', null, null, null, '[{"id":"q1","question":"1+1?","type":"mcq","optionA":"2","optionB":"3","correct_answer":"A"}]', :'admin_id'),
  ('[TEST] scheduled', 'physics', 30, 'published', true,  'open', null, now() + interval '2 days', now() + interval '3 days', '[]', :'admin_id'),
  ('[TEST] ended',     'physics', 30, 'published', true,  'open', null, now() - interval '3 days', now() - interval '2 days', '[]', :'admin_id'),
  ('[TEST] assigned',  'physics', 30, 'published', true,  'open', 'No Such Class 999', null, null, '[]', :'admin_id'),
  ('[TEST] draft',     'physics', 30, 'draft',     true,  'open', null, null, null, '[]', :'admin_id');
-- access_mode is set separately (the publish check refuses an assigned exam nobody can join)
alter table public.exams disable trigger user;
update public.exams set access_mode = 'assigned' where title = '[TEST] assigned';
alter table public.exams enable trigger user;
select id as locked from public.exams where title = '[TEST] locked' \gset
select id as sched from public.exams where title = '[TEST] scheduled' \gset
select id as ended from public.exams where title = '[TEST] ended' \gset
select id as assigned from public.exams where title = '[TEST] assigned' \gset
select id as draft from public.exams where title = '[TEST] draft' \gset

\echo '--- a normal student'
select pg_temp.act_as(:'other');
select case when public.examlytic_exam_availability_for_me(:'locked') = 'locked'
             and public.examlytic_exam_availability_for_me(:'sched') = 'scheduled'
             and public.examlytic_exam_availability_for_me(:'ended') = 'ended'
             and public.examlytic_exam_availability_for_me(:'assigned') = 'not_assigned'
        then 'PASS' else 'FAIL' end || ' normal students: locked / scheduled / ended / not assigned unchanged';
do $$ begin
  update public.users set is_tester = true where id = auth.uid();
  raise notice 'FAIL a student made themselves a tester';
exception when insufficient_privilege then raise notice 'PASS students cannot make themselves testers'; end $$;
do $$ begin
  insert into public.exam_attempts (exam_id, student_id) values ((select id from public.exams where title = '[TEST] locked'), auth.uid());
  raise notice 'FAIL a normal student started a locked exam';
exception when others then raise notice 'PASS a normal student cannot start a locked exam (%)', sqlerrm; end $$;

\echo '--- the admin marks a tester'
select pg_temp.act_as(:'admin_id');
update public.users set is_tester = true where id = :'tester';
select case when (select is_tester from public.users where id = :'tester') then 'PASS' else 'FAIL' end || ' admins can set is_tester';

\echo '--- the tester'
select pg_temp.act_as(:'tester');
select case when public.examlytic_is_tester() then 'PASS' else 'FAIL' end || ' examlytic_is_tester() is true for them';
select case when public.examlytic_exam_availability_for_me(:'locked') = 'open'
             and public.examlytic_exam_availability_for_me(:'sched') = 'open'
             and public.examlytic_exam_availability_for_me(:'ended') = 'open'
             and public.examlytic_exam_availability_for_me(:'assigned') = 'open'
        then 'PASS' else 'FAIL' end || ' testers: locked / scheduled / ended / other class are open';
select case when public.examlytic_exam_availability_for_me(:'draft') = 'draft' then 'PASS' else 'FAIL' end || ' drafts stay closed for testers';
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' testers can read an assigned exam row' from public.exams where id = :'assigned';

insert into public.exam_attempts (exam_id, student_id) values (:'locked', :'tester') returning id as a1 \gset
\echo 'PASS testers can start a locked exam'
select case when jsonb_array_length(public.get_student_exam_questions_v1(:'locked')->'questions') = 1
             and not (public.get_student_exam_questions_v1(:'locked')->'questions'->0 ? 'correct_answer')
        then 'PASS' else 'FAIL' end || ' testers get the questions of a locked exam (still without answers)';
select public.submit_student_exam_attempt_v2(:'a1', '{"q1":"A"}') is not null as x \gset
insert into public.exam_attempts (exam_id, student_id) values (:'locked', :'tester') returning id as a2 \gset
select case when :'a2' <> :'a1' then 'PASS' else 'FAIL' end || ' testers can start the same exam again after submitting';

\echo '--- other students are not affected'
select pg_temp.act_as(:'other');
select case when public.examlytic_exam_availability_for_me(:'locked') = 'locked' then 'PASS' else 'FAIL' end || ' the other student still sees it locked';

rollback;
\echo '--- rolled back: nothing was saved'
