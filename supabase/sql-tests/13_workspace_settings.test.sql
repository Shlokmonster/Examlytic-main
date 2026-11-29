-- Trial run of 20261129001300_workspace_settings.sql, ROLLED BACK.
--   psql "service=examlytic" -X -f supabase/sql-tests/13_workspace_settings.test.sql
\set ON_ERROR_STOP on
\pset pager off
\set QUIET on
begin;
set local lock_timeout = '5s';

\ir ../migrations/20261129001300_workspace_settings.sql

create or replace function pg_temp.act_as(p_uid uuid) returns void language plpgsql as $$
declare v_email text;
begin
  execute 'reset role';
  v_email := (select email from auth.users where id = p_uid);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'email', v_email)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
end $$;

select id as s1, email as s1_email from public.users where role = 'student' order by created_at limit 1 \gset
select id as a1 from public.users where role = 'admin' order by created_at limit 1 \gset
select id as a2 from public.users where role = 'admin' order by created_at offset 1 limit 1 \gset

\echo '--- settings'
select pg_temp.act_as(:'a1');
select public.admin_save_settings_v1(jsonb_build_object(
  'institution', '  [TEST] Academy ', 'timezone', 'Europe/London', 'support_email', 'help@test.example',
  'exam_defaults', jsonb_build_object('duration_minutes', 9999, 'availability', 'window'),
  'alerts', jsonb_build_object('cooldown_seconds', 45, 'sound', true, 'notify', jsonb_build_object('submissions', true))
)) as saved \gset
select case when s.institution = '[TEST] Academy' and s.timezone = 'Europe/London' and s.support_email = 'help@test.example'
             and (s.exam_defaults->>'duration_minutes')::int = 600 and s.exam_defaults->>'availability' = 'window'
             and (s.exam_defaults->>'webcam_proctoring')::boolean
             and (s.alerts->>'cooldown_seconds')::int = 45 and (s.alerts->>'sound')::boolean
             and (s.alerts->'notify'->>'submissions')::boolean and (s.alerts->'notify'->>'ai_flags')::boolean
             and s.updated_by = :'a1'
       then 'PASS' else 'FAIL ' || to_jsonb(s)::text end || ' saved, trimmed, clamped and merged'
from public.workspace_settings s;
do $$ begin
  perform public.admin_save_settings_v1('{"timezone":"Mars/Olympus"}');
  raise notice 'FAIL unknown timezone saved';
exception when invalid_parameter_value then raise notice 'PASS unknown timezone refused'; end $$;
do $$ begin
  perform public.admin_save_settings_v1('{"support_email":"not-an-email"}');
  raise notice 'FAIL bad email saved';
exception when invalid_parameter_value then raise notice 'PASS bad support email refused'; end $$;
do $$ begin
  perform public.admin_save_settings_v1('{"logo_url":"https://evil.example/x.png"}');
  raise notice 'FAIL foreign logo saved';
exception when invalid_parameter_value then raise notice 'PASS logo must come from the branding bucket'; end $$;
select public.admin_save_settings_v1('{"logo_url":"https://x.supabase.co/storage/v1/object/public/branding/logo-1.png"}') is not null as ok \gset
\echo 'PASS logo from the branding bucket saved'

select pg_temp.as_anon();
select case when public.get_workspace_branding_v1() = jsonb_build_object('institution', '[TEST] Academy',
            'logo_url', 'https://x.supabase.co/storage/v1/object/public/branding/logo-1.png')
       then 'PASS' else 'FAIL' end || ' login page (signed out) gets only name + logo';
select pg_temp.act_as(:'s1');
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' students cannot read the settings row' from public.workspace_settings;
do $$ begin
  perform public.admin_save_settings_v1('{"institution":"hacked"}');
  raise notice 'FAIL student saved settings';
exception when insufficient_privilege then raise notice 'PASS students cannot save settings'; end $$;

\echo '--- logo bucket'
reset role;
select case when public and file_size_limit = 1048576 then 'PASS' else 'FAIL' end || ' branding bucket is public, 1 MB limit' from storage.buckets where id = 'branding';
select case when count(*) = 4 then 'PASS' else 'FAIL ' || count(*) end || ' admin-only upload / update / remove / list policies'
from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'Admins % branding';

\echo '--- team'
select pg_temp.act_as(:'a1');
select case when count(*) filter (where kind = 'admin') >= 2 and count(*) filter (where is_me) = 1 then 'PASS' else 'FAIL' end
       || ' team lists the admins and marks me' from public.admin_list_team_v1();

select public.admin_invite_admin_v1('New.Admin@Example.com') ->> 'status' as st \gset
select case when :'st' = 'invited' then 'PASS' else 'FAIL ' || :'st' end || ' new email -> pending invite';
select case when count(*) = 1 then 'PASS' else 'FAIL' end || ' invite listed' from public.admin_list_team_v1() where kind = 'invite' and email = 'new.admin@example.com';

reset role;
insert into auth.users (id, email, aud, role, instance_id)
values ('00000000-0000-4000-8000-0000000000b1', 'new.admin@example.com', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
select case when role = 'admin' then 'PASS' else 'FAIL ' || role end || ' first sign-in with the invited email -> admin'
from public.users where id = '00000000-0000-4000-8000-0000000000b1';

select pg_temp.act_as(:'a1');
select public.admin_invite_admin_v1(:'s1_email') ->> 'status' as st \gset
select case when :'st' = 'needs_confirm' and (select role from public.users where id = :'s1') = 'student' then 'PASS' else 'FAIL ' || :'st' end
       || ' existing student: asks to confirm, nothing changes yet';
select public.admin_invite_admin_v1(:'s1_email', true) ->> 'status' as st \gset
select case when :'st' = 'promoted' and (select role from public.users where id = :'s1') = 'admin' then 'PASS' else 'FAIL ' || :'st' end
       || ' confirmed -> promoted now';
select case when public.admin_invite_admin_v1(:'s1_email') ->> 'status' = 'already_admin' then 'PASS' else 'FAIL' end || ' already an admin';

select public.admin_invite_admin_v1('cancel.me@example.com') is not null as ok \gset
select (public.admin_cancel_invite_v1('cancel.me@example.com') ->> 'cancelled')::boolean as c \gset
select case when count(*) = 0 then 'PASS' else 'FAIL' end || ' invite cancelled' from public.admin_invites where email = 'cancel.me@example.com';

do $$ begin
  perform public.admin_remove_admin_v1(auth.uid());
  raise notice 'FAIL removed myself';
exception when raise_exception then raise notice 'PASS cannot remove yourself (%)', sqlerrm; end $$;
select (public.admin_remove_admin_v1(:'s1') ->> 'removed')::boolean as r \gset
select case when role = 'student' then 'PASS' else 'FAIL' end || ' removed admin is a student again' from public.users where id = :'s1';

-- last-admin guard: leave only a1 and a2, then a2 removes a1 -> a2 is the last; a2 cannot be removed by... nobody else is left
reset role;
update public.users set role = 'student' where role = 'admin' and id not in (:'a1', :'a2');
select pg_temp.act_as(:'a2');
select (public.admin_remove_admin_v1(:'a1') ->> 'removed')::boolean as r \gset
select case when (select count(*) from public.users where role = 'admin') = 1 then 'PASS' else 'FAIL' end || ' down to one admin';
select pg_temp.act_as(:'a1');
do $$ begin
  perform public.admin_remove_admin_v1((select id from public.users where role = 'admin' limit 1));
  raise notice 'FAIL a non-admin removed the last admin';
exception when insufficient_privilege then raise notice 'PASS a removed admin can no longer manage the team'; end $$;

rollback;
\echo '--- rolled back: nothing was saved'
