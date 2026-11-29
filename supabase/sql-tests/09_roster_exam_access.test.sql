-- Trial run of 20261129000900_roster_exam_access.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/09_roster_exam_access.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129000900_roster_exam_access.sql

-- act as a signed-in user; the JWT carries the Google-verified email
create or replace function pg_temp.act_as(p_uid uuid, p_email text default null) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := coalesce(p_email, (select email from auth.users where id = p_uid));
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;

-- Existing exams were all open when this shipped; admins may change that since,
-- so check the rule that keeps old-admin exams open instead: the column default.
select case when column_default like '%open%' then 'PASS' else 'FAIL' end || ' exams default to open (old admin keeps working)'
from information_schema.columns where table_schema = 'public' and table_name = 'exams' and column_name = 'access_mode';

select id as s1, email as s1_email from public.users where role = 'student' order by created_at limit 1 \gset
select id as s2, email as s2_email from public.users where role = 'student' order by created_at offset 1 limit 1 \gset
select id as admin_id, email as admin_email from public.users where role = 'admin' order by created_at limit 1 \gset
update public.users set class_name = null where id = :'s2';

\echo '--- roster import'
select pg_temp.act_as(:'admin_id');
select public.admin_update_roster_v1(jsonb_build_array(
  jsonb_build_object('email', 'New.Kid@Example.com', 'user_name', 'New Kid', 'class_name', 'Class-T', 'roll_no', '9'),
  jsonb_build_object('email', 'typo.kid@example.com', 'class_name', 'Class-T'),
  jsonb_build_object('email', :'s1_email', 'class_name', 'Class-T'),
  jsonb_build_object('email', :'admin_email', 'class_name', 'Class-T'),
  jsonb_build_object('email', 'not-an-email', 'class_name', 'Class-T')
)) as res \gset
select case when (:'res'::jsonb->>'created')::int = 2 and (:'res'::jsonb->>'updated')::int = 1
             and jsonb_array_length(:'res'::jsonb->'unmatched') = 2
       then 'PASS' else 'FAIL ' || :'res' end || ' import: 2 created, 1 updated, admin + bad email reported';
select case when count(*) = 2 then 'PASS' else 'FAIL' end || ' two students listed as not signed in yet'
from public.admin_list_pending_students_v1() where email in ('new.kid@example.com', 'typo.kid@example.com');

\echo '--- verified email + first sign-in'
select pg_temp.act_as(:'s1');
do $$ begin
  update public.users set email = 'someone.else@example.com' where id = auth.uid();
  raise notice 'FAIL student changed own email';
exception when insufficient_privilege then raise notice 'PASS student cannot change own email'; end $$;

-- Real sign-up: Supabase's on_auth_user_created trigger creates the profile
-- row with the verified email, which links the roster entry.
reset role;
insert into auth.users (id, email, aud, role, instance_id) values
  ('00000000-0000-4000-8000-0000000000a2', 'new.kid@example.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
select case when u.user_name = 'New Kid' and u.class_name = 'Class-T' and u.roll_no = '9' and r.linked_user_id = u.id then 'PASS' else 'FAIL' end
       || ' first sign-in links the roster entry (name, class, roll)'
from public.users u, public.student_roster r where u.id = '00000000-0000-4000-8000-0000000000a2' and r.email = 'new.kid@example.com';

-- Browser path: an app that creates its own profile row and claims a roster email.
insert into public.student_roster (email, class_name) values ('claimed.kid@example.com', 'Class-T');
insert into auth.users (id, email, aud, role, instance_id) values
  ('00000000-0000-4000-8000-0000000000a1', 'other.person@example.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
delete from public.users where id = '00000000-0000-4000-8000-0000000000a1';
select pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
insert into public.users (id, email, role, user_name) values ('00000000-0000-4000-8000-0000000000a1', 'claimed.kid@example.com', 'student', 'Spoofer');
reset role;
select case when u.email = 'other.person@example.com' and u.class_name is null and r.linked_user_id is null then 'PASS' else 'FAIL' end
       || ' a claimed email is replaced by the verified one and links nothing'
from public.users u, public.student_roster r where u.id = '00000000-0000-4000-8000-0000000000a1' and r.email = 'claimed.kid@example.com';

\echo '--- assigned exams'
select pg_temp.act_as(:'admin_id');
insert into public.exams (title, subject, duration_minutes, class_name, access_mode, status, questions, created_by)
values ('[TEST] assigned', 'physics', 30, 'Class-T', 'assigned', 'published',
  '[{"id":"m1","question":"Q","type":"mcq","optionA":"a","optionB":"b","optionC":"c","optionD":"d","correct_answer":"A"}]', :'admin_id')
returning id as ex, code as ex_code \gset
select set_config('my.ex', :'ex', false) is not null as x \gset
do $$ begin
  insert into public.exams (title, subject, duration_minutes, class_name, access_mode, status, questions)
  values ('[TEST] nobody', 'physics', 30, 'Empty-Class', 'assigned', 'published', '[]');
  raise notice 'FAIL published an assigned exam nobody can join';
exception when raise_exception then raise notice 'PASS publishing an assigned exam nobody can join is refused'; end $$;
insert into public.exams (title, subject, duration_minutes, class_name, access_mode, status, questions)
values ('[TEST] draft nobody', 'physics', 30, 'Empty-Class', 'assigned', 'draft', '[]');
\echo 'PASS a draft assigned exam with nobody is allowed'

select pg_temp.act_as(:'s1');
select case when public.resolve_exam_code_v1(:'ex_code')->>'availability' = 'open' then 'PASS' else 'FAIL' end || ' student in the cohort: code works';
insert into public.exam_attempts (exam_id, student_id) values (:'ex', :'s1') returning id as a1 \gset
\echo 'PASS student in the cohort can start'

select pg_temp.act_as(:'s2');
select public.resolve_exam_code_v1(:'ex_code') as r2 \gset
select case when :'r2'::jsonb->>'availability' = 'not_assigned' and not (:'r2'::jsonb ? 'title') then 'PASS' else 'FAIL ' || :'r2' end
       || ' student outside the cohort: not_assigned, no title shown';
select case when public.get_exam_public_info_v1(:'ex') = jsonb_build_object('id', :'ex'::uuid, 'availability', 'not_assigned') then 'PASS' else 'FAIL' end
       || ' exam link: not_assigned, no details';
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' cannot read the exam (or its questions) from the table' from public.exams where id = :'ex';
do $$ begin
  insert into public.exam_attempts (exam_id, student_id) values (current_setting('my.ex')::uuid, auth.uid());
  raise notice 'FAIL outside student started the exam';
exception when raise_exception then raise notice 'PASS outside student cannot start (%)', sqlerrm; end $$;

-- a wrong account with the right class name typed nowhere: verified email decides
select pg_temp.act_as('00000000-0000-4000-8000-0000000000a1');
select case when public.resolve_exam_code_v1(:'ex_code')->>'availability' = 'not_assigned' then 'PASS' else 'FAIL' end || ' a different Google account is not assigned';

\echo '--- single students'
select pg_temp.act_as(:'admin_id');
select public.admin_set_exam_access_v1(:'ex', 'assigned', '{}', jsonb_build_array(
  jsonb_build_object('email', upper(:'s2_email'), 'effect', 'include'),
  jsonb_build_object('email', :'s1_email', 'effect', 'exclude'))) as acc \gset
select pg_temp.act_as(:'s2');
select case when public.examlytic_can_take_exam(:'ex') then 'PASS' else 'FAIL' end || ' a student added by email can join';
select pg_temp.act_as(:'s1');
select case when not public.examlytic_can_take_exam(:'ex') then 'PASS' else 'FAIL' end || ' a student removed by email cannot join';
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' ...but can still read an exam they already attempted' from public.exams where id = :'ex';

select pg_temp.act_as(:'admin_id');
select public.admin_exam_access_v1(:'ex') as info \gset
select case when :'info'::jsonb->>'mode' = 'assigned' and jsonb_array_length(:'info'::jsonb->'students') = 2 and (:'info'::jsonb->>'eligible')::int >= 1
       then 'PASS' else 'FAIL ' || :'info' end || ' admin reads who can join';
select public.admin_set_exam_access_v1(:'ex', 'assigned', '{Class-Extra}', '[]') is not null as ok \gset
\echo 'PASS extra cohort saved'
-- move everyone out of the cohort, then try to leave the published exam with nobody
reset role;
update public.users set class_name = 'Nope' where role = 'student' and lower(class_name) = 'class-t';
delete from public.student_roster where class_name = 'Class-T' and linked_user_id is null;
select pg_temp.act_as(:'admin_id');
do $$ begin
  perform public.admin_set_exam_access_v1(current_setting('my.ex')::uuid, 'assigned', '{}', '[]'::jsonb);
  raise notice 'FAIL a published exam was left with nobody';
exception when raise_exception then raise notice 'PASS a published exam cannot be left with nobody'; end $$;

select public.admin_set_exam_access_v1(:'ex', 'open', '{}', '[]') is not null as ok \gset
select pg_temp.act_as(:'s2');
select case when public.resolve_exam_code_v1(:'ex_code')->>'availability' = 'open' then 'PASS' else 'FAIL' end || ' open exam: anyone signed in can join';

\echo '--- pending students'
select pg_temp.act_as(:'admin_id');
select public.admin_update_roster_v1('[{"email":"typo.kid@example.com","class_name":"Class-T"}]') is not null as ok \gset
select public.admin_update_pending_email_v1('typo.kid@example.com', 'Fixed.Kid@example.com') ->> 'email' as fixed \gset
select case when :'fixed' = 'fixed.kid@example.com' and exists (select 1 from public.student_roster where email = 'fixed.kid@example.com')
       then 'PASS' else 'FAIL' end || ' email of a not-signed-in student fixed';
do $$ begin
  perform public.admin_update_pending_email_v1('fixed.kid@example.com', (select email from public.users where role = 'student' limit 1));
  raise notice 'FAIL took a signed-in email';
exception when unique_violation then raise notice 'PASS cannot take an email someone already uses'; end $$;
select public.admin_remove_pending_student_v1('fixed.kid@example.com') ->> 'removed' as removed \gset
select case when not exists (select 1 from public.student_roster where email = 'fixed.kid@example.com') then 'PASS' else 'FAIL' end || ' not-signed-in student removed';
do $$ begin
  perform public.admin_remove_pending_student_v1('new.kid@example.com');
  raise notice 'FAIL removed a signed-in student';
exception when no_data_found then raise notice 'PASS a signed-in student cannot be removed this way'; end $$;

\echo '--- students are denied'
select pg_temp.act_as(:'s1');
do $$ begin
  perform * from public.admin_list_pending_students_v1();
  raise notice 'FAIL student listed the roster';
exception when insufficient_privilege then raise notice 'PASS student cannot list the roster'; end $$;
do $$ begin
  perform public.admin_set_exam_access_v1(gen_random_uuid(), 'open', '{}', '[]'::jsonb);
  raise notice 'FAIL student changed exam access';
exception when insufficient_privilege then raise notice 'PASS student cannot change who can join'; end $$;
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' student sees no roster rows' from public.student_roster;

rollback;
\echo '--- rolled back: nothing was saved'
