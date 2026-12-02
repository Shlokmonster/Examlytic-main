-- Read-only audit of the live database (Phase 0).
-- Run: psql "service=examlytic" -X -f supabase/sql-tests/00_audit.sql
-- Everything runs inside a READ ONLY transaction that is rolled back.
-- Data probes return counts only (no names, emails or answers).

\pset pager off
\pset null '∅'
begin transaction read only;

\echo '== server'
select version(), current_user;

\echo '== migration history (CLI)'
select to_regclass('supabase_migrations.schema_migrations') is not null as has_history \gset
\if :has_history
  select version, name from supabase_migrations.schema_migrations order by 1;
\else
  \echo 'no supabase_migrations.schema_migrations table (CLI never pushed here)'
\endif

\echo '== tables: rls / owner / approx rows'
select c.relname, c.relkind, c.relrowsecurity as rls, c.relforcerowsecurity as force_rls,
       pg_get_userbyid(c.relowner) as owner, c.reltuples::bigint as approx_rows
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','m')
order by 1;

\echo '== columns'
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
order by table_name, ordinal_position;

\echo '== constraints (public)'
select conrelid::regclass as tbl, conname, contype, pg_get_constraintdef(oid) as def
from pg_constraint
where connamespace = 'public'::regnamespace
order by 1, 2;

\echo '== FKs into auth.users'
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as def
from pg_constraint
where contype = 'f' and confrelid = 'auth.users'::regclass;

\echo '== indexes'
select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by 1, 2;

\echo '== policies'
select schemaname, tablename, policyname, cmd, roles, qual, with_check
from pg_policies where schemaname in ('public','storage') order by 1, 2, 3;

\echo '== triggers'
select c.relname as tbl, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) as def
from pg_trigger t join pg_class c on c.oid = t.tgrelid
where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
order by 1, 2;

\echo '== functions'
select p.oid::regprocedure as fn, pg_get_function_result(p.oid) as returns,
       p.prosecdef as security_definer, pg_get_userbyid(p.proowner) as owner, p.proconfig,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p where p.pronamespace = 'public'::regnamespace
order by 1;

\echo '== trigger function bodies: do they contain the rev2 rules?'
select p.proname,
       position('Students cannot directly alter examination scores' in pg_get_functiondef(p.oid)) > 0 as rev2_attempt_rule,
       position('current_user' in pg_get_functiondef(p.oid)) > 0 as has_current_user_guard,
       length(pg_get_functiondef(p.oid)) as body_len
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('protect_exam_attempts_update','protect_user_role_elevation','enforce_new_user_default_role',
                    'validate_exam_flag_audit','validate_exam_log_audit','protect_terminal_exam_attempts',
                    'record_student_heartbeat','record_student_heartbeat_v2','save_student_answers_v1',
                    'submit_student_exam_attempt_v1','get_student_exam_questions_v1')
order by 1;

\echo '== table grants'
select table_name, grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated','service_role')
group by 1, 2 order by 1, 2;

\echo '== realtime publication'
select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;

\echo '== extensions / storage buckets'
select extname, extnamespace::regnamespace as schema from pg_extension order by 1;
select id, public from storage.buckets order by 1;

\echo '== data probes (counts only)'
select status, count(*) as n, count(score) as scored, round(avg(score)::numeric, 1) as avg_score
from public.exam_attempts group by 1 order by 2 desc;

select count(*) as completed_with_zero_score_but_answers
from public.exam_attempts
where status = 'completed' and coalesce(score, 0) = 0 and answers is not null and answers <> '{}'::jsonb;

select count(*) as students_with_duplicate_open_attempts from (
  select 1 from public.exam_attempts
  where submitted_at is null and status in ('in_progress','interrupted')
  group by exam_id, student_id having count(*) > 1) d;

select role, count(*) from public.users group by 1 order by 1;

select count(*) as exams, count(*) filter (where is_active) as active from public.exams;

select count(*) as total_questions,
       count(*) filter (where q ? 'id') as with_id,
       count(*) filter (where q ? 'marks') as with_marks,
       count(*) filter (where q->>'type' = 'mcq') as mcq,
       count(*) filter (where q->>'type' <> 'mcq') as written
from public.exams e,
     jsonb_array_elements(case when jsonb_typeof(e.questions) = 'array' then e.questions else '[]'::jsonb end) q;

select count(*) as logs, count(exam_attempt_id) as logs_with_attempt, count(exam_id) as logs_with_exam from public.exam_logs;
select count(*) as flags, count(exam_attempt_id) as flags_with_attempt from public.exam_flags;

select count(*) as live_now
from public.exam_attempts
where submitted_at is null and last_heartbeat_at > now() - interval '2 minutes';

rollback;
