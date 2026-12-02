-- Trial run of 20261129000100_fix_attempt_trigger_for_rpcs.sql against the
-- real database, inside ONE transaction that is ROLLED BACK at the end.
-- Nothing persists. Run with:
--   psql "service=examlytic" -X -f supabase/sql-tests/01_submit_fix.test.sql
-- Prints only PASS/FAIL lines and scores, never names or emails.

\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Fixtures: an existing student, an existing admin, an active exam whose MCQ
-- questions all have answer keys.
select id as student_id from public.users where role = 'student' order by created_at limit 1 \gset
select id as admin_id from public.users where role = 'admin' order by created_at limit 1 \gset
select e.id as exam_id, jsonb_array_length(e.questions) as qcount
from public.exams e
-- open exams only: assigned ones (20261129000900) refuse students outside their cohorts
where e.is_active and e.access_mode = 'open' and e.status = 'published' and e.archived_at is null
  and jsonb_typeof(e.questions) = 'array' and jsonb_array_length(e.questions) > 0
  and not exists (select 1 from jsonb_array_elements(e.questions) q where q->>'type' = 'mcq' and coalesce(q->>'correct_answer','') = '')
order by jsonb_array_length(e.questions) desc limit 1 \gset
\echo 'fixture exam question count:' :qcount

-- helper: act as a given user through PostgREST
create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.act_as_postgres() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

-- Build an answer set: correct for the first half of the questions, wrong for the rest.
select jsonb_object_agg(coalesce(q->>'id', 'q-' || (i - 1)),
         case when i <= (:qcount / 2) then coalesce(q->>'correct_answer', '') else 'zzz-wrong' end) as answers,
       round((:qcount / 2)::numeric / :qcount * 100, 2) as expected_score
from public.exams e, jsonb_array_elements(e.questions) with ordinality as t(q, i)
where e.id = :'exam_id' \gset
\echo 'expected score:' :expected_score

---------------------------------------------------------------- BEFORE the fix
\echo '--- BEFORE fix (current live behaviour)'
select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id, answers, status) values (:'exam_id', :'student_id', '{}', 'in_progress')
returning id as attempt_before \gset
savepoint before_submit;
\set ON_ERROR_STOP off
select (public.submit_student_exam_attempt_v1(:'attempt_before', :'answers'::jsonb))->>'score' as before_score;
\set ON_ERROR_STOP on
rollback to savepoint before_submit;
select pg_temp.act_as_postgres();

---------------------------------------------------------------- apply the fix
\echo '--- applying migration (inside this transaction)'
\ir ../migrations/20261129000100_fix_attempt_trigger_for_rpcs.sql
\echo '--- AFTER fix'

-- 1) Student: a forged "completed / 100" insert is neutralized
select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id, answers, status, score, submitted_at)
values (:'exam_id', :'student_id', '{}', 'completed', 100, now())
returning id as attempt_id,
  case when status = 'in_progress' and score is null and submitted_at is null then 'PASS' else 'FAIL' end
  || ' forged completed/100 insert neutralized (status=' || status || ')' as forged_result \gset
\echo :forged_result

-- 2) Heartbeat + autosave RPCs work
select case when (public.record_student_heartbeat_v2(:'attempt_id', 'STREAM_CONNECTED')->>'success')::boolean
            then 'PASS' else 'FAIL' end || ' heartbeat v2' as result;
select case when (public.save_student_answers_v1(:'attempt_id', :'answers'::jsonb)->>'success')::boolean
            then 'PASS' else 'FAIL' end || ' autosave' as result;

-- 3) Direct score write by the student is still blocked
select set_config('t.attempt', :'attempt_id', true) \gset
do $$
begin
  update public.exam_attempts set score = 100 where id = current_setting('t.attempt')::uuid;
  raise notice 'FAIL direct score write allowed';
exception when insufficient_privilege then raise notice 'PASS direct score write blocked';
end $$;
do $$
begin
  update public.exam_attempts set status = 'completed' where id = current_setting('t.attempt')::uuid;
  raise notice 'FAIL direct status write allowed';
exception when insufficient_privilege then raise notice 'PASS direct status write blocked';
end $$;

-- 4) A second open attempt exists -> submit should abandon it
select pg_temp.act_as_postgres();
insert into public.exam_attempts (exam_id, student_id, answers, status) values (:'exam_id', :'student_id', '{}', 'in_progress')
returning id as sibling_id \gset
select pg_temp.act_as(:'student_id');

-- 5) Submit through the official RPC: score is computed and stored
select public.submit_student_exam_attempt_v1(:'attempt_id', :'answers'::jsonb) as submit_result \gset
select pg_temp.act_as_postgres();
select status as final_status, score as final_score from public.exam_attempts where id = :'attempt_id' \gset
select case when :'final_status' = 'completed' and :'final_score'::numeric = :'expected_score'::numeric
            then 'PASS' else 'FAIL' end
       || ' submit stored score ' || :'final_score' || ' (expected ' || :'expected_score' || ')' as result;
select case when status = 'abandoned' then 'PASS' else 'FAIL' end || ' sibling open attempt abandoned (' || status || ')' as result
from public.exam_attempts where id = :'sibling_id';

-- 6) After submit, answers can no longer be changed by the student
select pg_temp.act_as(:'student_id');
do $$
begin
  update public.exam_attempts set answers = '{"x":"y"}' where id = current_setting('t.attempt')::uuid;
  raise notice 'FAIL answers editable after submit';
exception when insufficient_privilege then raise notice 'PASS answers locked after submit';
end $$;

-- 7) Student cannot create an attempt for someone else
do $$
begin
  insert into public.exam_attempts (exam_id, student_id) values
    ((select exam_id from public.exam_attempts where id = current_setting('t.attempt')::uuid), gen_random_uuid());
  raise notice 'FAIL insert for another student allowed';
exception when insufficient_privilege or foreign_key_violation then raise notice 'PASS insert for another student blocked';
end $$;

-- 8) Student cannot promote themselves
do $$
begin
  update public.users set role = 'admin' where id = auth.uid();
  raise notice 'FAIL self-promotion allowed';
exception when insufficient_privilege then raise notice 'PASS self-promotion blocked';
end $$;

-- 9) Admin can still write status directly (old admin "Report incident")
select pg_temp.act_as(:'admin_id');
update public.exam_attempts set status = 'flagged' where id = :'attempt_id' returning 'PASS admin direct status write' as result;

-- 10) SQL editor / migrations (postgres, no JWT) are trusted
select pg_temp.act_as_postgres();
update public.exam_attempts set status = 'completed' where id = :'attempt_id' returning 'PASS postgres direct write' as result;

-- 11) Stale past-deadline attempt is expired when a new one starts
update public.exam_attempts set started_at = now() - interval '3 days', status = 'in_progress', submitted_at = null
where id = :'sibling_id';
select pg_temp.act_as(:'student_id');
insert into public.exam_attempts (exam_id, student_id) values (:'exam_id', :'student_id') returning id as fresh_id \gset
select pg_temp.act_as_postgres();
select case when status = 'expired' then 'PASS' else 'FAIL' end || ' stale attempt expired on new start (' || status || ')' as result
from public.exam_attempts where id = :'sibling_id';

rollback;
\echo '--- rolled back: nothing was saved'
