# Superseded migrations — never apply

`20261123_security_hardening.sql` was an early draft of the security hardening.
It is superseded by `supabase/migrations/20261123000100_exam_security_reliability_hardening.sql`.

Do not run it: it redefines `record_student_heartbeat` with a JSONB return type,
and Postgres rejects changing a function's return type in place (error 42P13).
It is kept only for history. It lives outside `supabase/migrations/` so
`supabase db push` never picks it up.
