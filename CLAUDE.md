# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Examlytic is an online exam proctoring SPA (React 19 + Vite 7 + React Router 7, plain JavaScript/JSX). There is no app server of its own: the backend is Supabase (Postgres + RLS, Auth with Google OAuth, Realtime, RPCs, one Deno Edge Function). Live video goes through LiveKit, recordings upload to Cloudinary, and AI question generation uses Groq. It deploys to Netlify (`netlify.toml`, SPA redirect, camera/mic/display-capture Permissions-Policy). There is also a `vercel.json` rewrite.

## Commands

```bash
npm run dev        # Vite dev server
npm run build      # production build -> dist/
npm run lint       # eslint . (DEPLOYMENT.md expects 0 errors/0 warnings on `npx eslint src/`)
npm test           # node --test tests/**/*.test.js  (Node built-in test runner, no Jest/Vitest)

node --test tests/session-lifecycle.test.js                      # one file
node --test --test-name-pattern="expired" tests/*.test.js        # tests matching a name

supabase functions deploy rapid-task --project-ref <ref>        # deploy the LiveKit token function
```

The tests mostly **re-implement the logic they check inline** (timer math, race/lock rules, identity formats) and do not import from `src/`. Changing app code does not break them on its own, so when you change behavior they encode, such as the timer, heartbeat thresholds, LiveKit identity or submission guards, update the matching test too. `tests/security-authorization.test.js` reads `supabase/migrations/20261123000100_exam_security_reliability_hardening.sql` from disk and checks its contents.

Env vars (`.env`, see `.env.example`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_CLOUDINARY_CLOUD_NAME`, `VITE_CLOUDINARY_UPLOUD_PRESET` (misspelled this way in `.env.example` and `DEPLOYMENT.md`; `src/utils/cloudinary.js` accepts both spellings). Edge function secrets (`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GROQ_API_KEY`, …) live in Supabase (`supabase secrets set`), never in the client. There is no browser Groq key: AI generation and grading run in the `generate-questions` and `grade-written` functions.

## Architecture

**Routing and auth** (`src/App.jsx`, `src/context/AuthProvider.jsx`): `AuthProvider` resolves the Supabase session, then looks up the user's row in `public.users` (by id, then by email, otherwise auto-creates a `student` row). `role` (`admin` | `student`) drives `ProtectedRoute`. The admin is `/admin/*` (`src/admin-v2`, see below). Old links redirect: `/admin/monitor/:examId` and `/monitor/:examId` → `/admin/live-monitor?exam=…`, `/create-exam` → `/admin/exams/new`, `/v2/admin/*` → `/admin/*`. The student flow is `/examcode` → `/diagnostics/:examCode` → `/exam/:id` (an `ExamStatusCheck` wrapper with nested intro/`attempt`/`blocked` routes) → `/exam/:examId/done`. `ExamActivityProvider` is mounted only for admins.

**The student exam page is large and holds most of its logic.** `src/Pages/ExamAttempt.jsx` (~3.4k lines: proctoring, browser lock, recording, camera, scratchpad, submit). The old admin (`AdminDashboard.jsx`, `CreateExam.jsx`, `LiveMonitoring.jsx`) was removed in Phase 11; the admin's LiveKit viewer is `src/admin-v2/pages/live-monitor/useLiveKitViewer.js`.

**Server-authoritative exam lifecycle** (`src/services/examService.js`):
- The attempt state lives in `exam_attempts`, using the statuses in `EXAM_STATUS` (`in_progress`, `interrupted`, `completed`, `expired`, …). The timer is always derived from `started_at` against the exam's duration, never from client state, so a refresh resumes the same attempt.
- Every operation calls a **versioned RPC first and falls back to older RPCs or direct table writes**. Examples: `get_student_exam_questions_v1` (strips answer keys), `record_student_heartbeat_v2` → `record_student_heartbeat` → direct update, `save_student_answers_v1`, and `submit_student_exam_attempt_v1` (server-side grading, deadline, `FOR UPDATE` lock). Keep the fallbacks unless the user asks to drop them, because deployed databases may not have every migration.
- Heartbeat runs every 15s (`HEARTBEAT_INTERVAL_MS`). An attempt counts as interrupted after 45s without one.
- The migrations in `supabase/migrations/` add triggers that **block clients from writing directly** to `score`, `status`, `started_at`, `submitted_at` and `last_heartbeat_at`, and from raising their own `users.role`. They also make `exam_logs`/`exam_flags` immutable. Lifecycle changes therefore have to go through RPCs.
- **Answer keys never leave the database directly** (migration `20261130000100`): the `exams.questions` column has no SELECT grant, so `select('*')` on `exams` fails for everyone. Read questions only through `get_student_exam_questions_v1` (no keys), `get_my_answer_sheet_v1` (after submitting; keys only when results are visible) and `admin_get_exam_v1` (admins). Writes are unchanged, but never `.select('questions')` after an insert/update. A new column on `exams` must be added to that migration's `GRANT SELECT (…)` list in a new migration. Migrations are applied by pasting them into the Supabase SQL editor or with `supabase db push`.

**Anti-cheating plan**: `docs/proctoring/ANTI-CHEATING-PLAN.md` is the source of truth for the proctoring phases (status, what was built where, the agreed Phase 7 design and the fairness rules for college conditions). Read it before touching proctoring.

**Proctoring events**: Every student activity event (TAB_SWITCH, WINDOW_BLUR, FULLSCREEN_EXIT, …) must go through `logExamEvent` in `src/services/examActivity.js`. That function retries, queues events in localStorage if inserts keep failing, holds events in memory until the attempt id exists, and must never throw or block submission. AI/webcam detections (TensorFlow.js coco-ssd/pose plus MediaPipe, which run in the browser) go to `exam_flags`. Admins receive both tables live through one Realtime channel, `admin-exam-activity` (`src/hooks/useRealtimeExamActivity.js`; setup is in `supabase/README-issue4.md`).

**Live video**: The `rapid-task` edge function (`supabase/functions/rapid-task/index.ts`) checks the caller's JWT and admin role and issues a LiveKit token. Students may only publish to their own room, and admins subscribe. The client fetches the token from `${VITE_SUPABASE_URL}/functions/v1/rapid-task`.

**Exam config storage**: `exams` has no dedicated columns for proctoring flags such as `webcam_proctoring` and `strict_tabs`. They are stored as JSON appended to `exams.instructions` after a `---CONFIG---` marker. Always use `src/utils/examConfig.js` (`serializeExamConfig`, `parseExamConfig`, `resolveExamConfigFlag`, `getDisplayInstructions`) and never parse it inline. Show candidates `getDisplayInstructions(...)`, never the raw column.

**Admin (`src/admin-v2/`)**: the admin UI, mounted at `/admin/*` (`AdminV2Routes.jsx`, admin-only via `ProtectedRoute` in `App.jsx`; base path `ADMIN_V2_BASE` in `layout/navItems.js`). Its rules:
- Styles are plain CSS scoped under `.admin-v2` with `v2-` class names and the CSS variables in `theme/tokens.css`. Don't add Tailwind, because its global reset would break the old app. Use only the 12 palette colors defined there; tints come from opacity variables, not new hex values. The font is Inter Tight, with the type scale in `theme/typography.css`.
- Pages read through async functions in `data/*.js` via `useData(fetcher, ...args)` (cached; register queries with `defineQuery(fn, { tags })` and refresh them with `invalidate(...tags)` after a write). Data files call `admin_*_v1` RPCs through `data/db.js` (`rpc` / `run`, which throw `DataError` with a `kind`). Row → UI shaping lives in pure, unit-tested `data/mappers/*.js` (import with `.js` extensions so `node --test` can load them). Each data file's header lists its tables, RPCs and migrations. The only mock left is the Results page's "Upgrade Conversion at a Glance" card, kept on purpose.
- New database objects need the user's approval first, are trial-tested in a rolled-back transaction (`supabase/sql-tests/*.test.sql`, run with `psql "service=examlytic" -X -f …`), and must pass `tests/migrations-contract.test.js` (definer functions pin `search_path` and revoke PUBLIC/anon, `protect_*` triggers are INVOKER with the `current_user` guard, `admin_*` functions check `examlytic_is_admin()`, no destructive SQL).
- Shared contexts and hooks (`useToast`, `useNotifications`, `useCommandPalette`) live in their own `.js` files, separate from their provider `.jsx`, to satisfy `react-refresh/only-export-components`. The `no-unused-vars` ignore pattern `^[A-Z_]` doesn't cover destructured arguments. So write `const Icon = item.icon`, not `({ icon: Icon })`.
- Animations use only transform, opacity and color, with `cubic-bezier(0.22,1,0.36,1)`, and honor `prefers-reduced-motion`.
- `docs/ROADMAP.md` is the resume point: each page's status, the next goals in order, and the working rules agreed with the user. `docs/admin-v2/improvements/*.md` collects per-page polish ideas.

**Build quirks**: `vite.config.js` adds Node polyfills, CommonJS interop, a `global`/`process` shim and a `@tensorflow/tfjs` alias so that TF.js, PeerJS and the recording libraries bundle. Be careful when editing it.

The root-level `*_REPORT.md`, `DEPLOYMENT.md`, `ROLLBACK_GUIDE.md` and similar files are deployment runbooks and audit history. `DEPLOYMENT.md` has the full deploy sequence and the post-deploy smoke tests.
