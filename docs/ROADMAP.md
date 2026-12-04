# Examlytic roadmap

The single place to pick work back up. Last updated **2026-11-28**.
Branch: `ui-revamp`. Detailed checklists live in `docs/admin-v2/`.

---

## Where things stand

### Admin v2 UI: built (mock data), at `/v2/admin/*` (`src/admin-v2/`)
| Page | Route | User-approved? |
|---|---|---|
| Sidebar + Dashboard | `/v2/admin` | ✅ |
| Exams (cards/list, status, lock, duplicate, delete, copy code) | `/v2/admin/exams` | ✅ (page) · ⏳ (new actions) |
| Exam Builder (3-pane, AI generate, JSON import, from bank) | `/v2/admin/exams/new`, `/exams/:id/edit` | ⏳ |
| Results & Analytics | `/v2/admin/results` | ⏳ |
| Students | `/v2/admin/students` | ⏳ |
| Student Profile (recording player, attempt review, PDFs) | `/v2/admin/students/:id` | ⏳ |
| Live Monitor | `/v2/admin/live-monitor` | ⏳ |
| Question Bank | `/v2/admin/question-bank` | ⏳ |
| Settings | `/v2/admin/settings` | ⏳ |
| Review Queue | `/v2/admin/reviews` | ✅ |
| Help & Support | `/v2/admin/help` | ✅ |
| Notification bell, ⌘K search (global) | n/a | ⏳ |

✅ = user tested and approved · ⏳ = waiting for the user's manual test ("good / needs fixes" + improvements to note)

**Decided against:** Certificates and Survey pages (reasons in `docs/admin-v2/feature-gap.md` → "Decided against").

---

## Backend wiring (branch `backend-wiring`, started 2026-11-29)
The plan is in `~/.claude/plans/okay-so-we-are-tidy-puzzle-of-…md`. The DB audit is in `docs/backend/db-audit-2026-11-29.md`. SQL trial tests live in `supabase/sql-tests/` and run with `psql "service=examlytic"`. Every migration is pushed with `supabase db push` after the user approves it.

| Step | Status |
|---|---|
| 0. Audit, migration baseline (14-digit versions, history repaired) | ✅ |
| 1. Fix: marks not saved since 23 Nov (trigger blocked the submit RPC) | ✅ live, user-verified |
| Exams page: real list, lock, duplicate, archive, short codes, status/schedule, real widgets, invite box; student short-code entry and blocked reasons | ✅ approved |
| Exam Builder: real save, marks, pass %, result visibility, results table, AI generate + AI grading of written answers (edge functions `generate-questions`, `grade-written`), result card on the done page | ✅ approved |
| Live Monitor: real live exams/sessions (10s poll), realtime alerts, LiveKit video tiles, connection badge, Expired tab, Warn/Message/Flag/End exam (table `proctor_messages` + admin RPCs, student page listens), `rapid-task` secured (login required; viewers = admins; publishers = own open attempt). Fix 2026-11-29: shows only students mid-exam; dropdown lists only running exams (migration 20261129000500); camera + screen feeds both shown (track name read from the publication) | ✅ approved |
| Review Queue (done before Students, user request): real cases (proctor-flagged/reported + serious or 3+ events, finished attempts only), saved verdicts in `attempt_reviews` with reviewer + time, undo/reopen, real recording player with download, error state; Live Monitor flag/end refresh the queue (migration 20261129000600) | ✅ approved |
| Students & Profile: real list/stats/integrity/top violations/top performers, class + roll no (edit one, bulk "Set class", CSV import matched by email; students can't change their own), Export CSV, Invite Students, row menu answer sheet + report incident; profile exam history with pass/fail, shared verdicts, answers & marks panel with teacher marks for written answers (AI never overrides), real answer-sheet + report PDFs; Review Queue and Live Monitor show the student's own class/roll (migration 20261129000700) | ✅ approved |
| Incident reports (fix): a report on a decided case reopens it to Pending (old verdict kept in the report, shown as "previously marked …"), notes + reporter shown in an "Admin reports" box in the Review Queue and Attempt Review, optional time in recording, attempt start time in the Report picker (migration 20261129000800) | ✅ approved |
| Roster + exam access: CSV creates "Not signed in yet" students (Name/Email/Class/Roll), linked on first Google sign-in by verified email; students can't change their email; Exams ⋮ → Who can join (Open / Assigned: exam class + extra cohorts + add/remove single students); new exams Assigned to their class; DB-enforced at code lookup, exam link, attempt start and `exams` reads; publishing an assigned exam nobody can join is refused; blocked page with Switch account (migration 20261129000900) | ✅ approved |
| Results & Analytics: real stat cards, subject heatmap (weekly / monthly / yearly), Subjects Needing Attention (replaces Acceleration plan), question-level analysis, rule-based recommendation, growth over attempts, Export Report CSV, per-exam results drawer (score spread, hardest questions, students, Release / Hide results, CSV) also linked from Exams ⋮ → View results; Upgrade promo removed; "Upgrade Conversion at a Glance" kept unchanged (mock) at the user's request (migration 20261129001000) | ✅ approved |
| Question Bank: real `question_bank` table (free-text subjects, difficulty, same question format as exams), new / edit / duplicate / delete / Import JSON / **Import from exam**, real "Used in N exams" (exam copies keep `source_question_id`), "Add to exam" and the builder's "From bank" use it; sample questions removed (migrations 20261129001100, 20261129001200: no duplicate questions) | ✅ approved |
| Settings: settings saved in `workspace_settings` (institution, logo in Storage bucket `branding`, timezone, support email, exam defaults, alert preferences); institution name + logo on the student login / exam pages and in PDFs; timezone in PDFs + CSV; Live Monitor alert cooldown + sound; Team = real admins + email invites (admin on first sign-in by verified email, existing students promoted after confirm), remove admin (not yourself / last admin). Decisions: email digest hidden until email exists; no Proctor role yet (roadmap) (migration 20261129001300) | ✅ approved |
| Dashboard: all widgets on real data, no new database objects (live exams = window covering now or students inside, stat cards, attendance vs pass with a scaling axis, question insights, cheating confirmed, upcoming exams with candidates, result overview as Average score %); light/dark toggle and Invite Students removed from the header, Messages and Language unchanged; notification bell built from real flags (with cooldown), exams starting within an hour, recent submissions and pending reviews, following Settings → Alerts, read state per browser. Demo data: 3 exams live, 6 new scheduled exams | ✅ approved |
| Switchover + security (Phase 11): `/admin` is the new admin (old links redirect), old admin files removed; `exams.questions` can't be read from the table (students: questions without keys during the attempt, answer sheet after submitting with keys only when results are visible; admins: `admin_get_exam_v1`); student PDF uses marks-based scores; browser Groq key removed; `handle_new_user` / `is_admin` pin `search_path`; Open / Assigned badge on exam cards; assigned-only note in Invite (migration 20261130000100). **User to do:** rotate the Groq key + set it as a Supabase secret, reset the database password | 🧪 waiting for approval |
| Push `backend-wiring` to GitHub | ✅ pushed 2026-12-02 (not merged) |
| Merge `backend-wiring` → `main` | when the user says so. Everything left is in `docs/WHATS-LEFT.md` |

Notes:
- The Groq key is now a Supabase secret (`GROQ_API_KEY`). Rotate it at switchover, because the old `CreateExam` still ships `VITE_GROQ_API_KEY` in the browser.
- The DB password was shared in chat on 2026-11-29. Rotate it, then update `~/.pgpass`.

## Future feature: student roster, cohorts and email invites
Planned and approved by the user on 2026-11-29. **Build this after the current backend-wiring phases.**

1. **Roster import** (CSV: name, email, roll no, cohort, optional phone).
   - Creates pre-registered student profiles before the student ever logs in. They are marked "Invited, not joined yet".
   - On the student's first Google sign-in the profile links automatically by matching the **signed** login email.
   - Shows an import preview ("48 new, 3 updated, 2 errors (row 7: bad email)"). Nothing is saved until the admin confirms.
2. **Cohorts** (table plus management UI on the Students page: create, rename, move students, see counts).
   - Each student is assigned one cohort. Multiple cohorts per student is a possible later option.
   - Exams can optionally be **restricted to selected cohorts**. Only those students can join, which also stops code sharing between batches.
   - The `users.class_name` values from the Students phase **migrate into cohorts** (decided: "Class" becomes the cohort).
3. **Invite wizard** (Students page → Invite Students):
   1. pick a published exam;
   2. pick cohorts, then untick individual students (each row shows already invited / already taken);
   3. preview the branded email (institute name and logo from Settings; exam name, window, duration, rules, a "Start exam" button);
   4. send now or schedule, with an optional reminder. A summary shows "Sending to N students".
4. **Personal one-time join links** (`/join/<token>`).
   - Each link is bound to the invited student's email and expires when the exam window closes. A forwarded link doesn't work for someone else.
   - Flow: sign in with Google → exam pre-selected → straight to the system check.
   - The exam code is still included as a fallback.
5. **Email delivery** with **Resend** (or SendGrid), from a Supabase Edge Function.
   - The API key is a Supabase secret, never in the browser.
   - A verified sending domain (SPF/DKIM) is required so mail doesn't go to spam.
   - Every email includes the institute name and contact.
6. **Tracking:**
   - per-student status: sent / delivered / opened / joined / submitted / bounced;
   - "Resend to students who haven't joined";
   - automatic reminders;
   - an audit log of who sent what to whom, and when.
7. **Later:** result-release emails, WhatsApp/SMS invites (popular in India), cohort comparison in Results.

**Until then:** the Students page "Invite Students" button opens the existing join-link + exam-code box (the same one as on the Exams page).

## Next goals, in order
> **Out of date (2026-12-02).** Most of the items below are done. The current list of remaining work is in `docs/WHATS-LEFT.md`.

### 0. Landing page ← current focus
- No landing page exists today. `/` redirects logged-out users to `/login`. `src/Pages/homepage.jsx` exists but no route uses it.
- To decide first:
  - a reference image, or layout proposals to choose from;
  - which sections it has;
  - whether it uses the admin v2 design system (Inter Tight and the 12 colors);
  - where the CTAs go (sign in, and enter exam code for students);
  - the route change in `src/App.jsx`: `/` shows the landing page for logged-out visitors, and logged-in users still redirect.

### 1. Commit and push the v2 work
Nothing in `src/admin-v2/`, `docs/` or `CLAUDE.md` has been committed yet.

### 2. Finish the reviews of built pages
For each ⏳ page above: get "good" or "fix" from the user, then save the improvements to `docs/admin-v2/improvements/<page>-improvements.md`. No notes file exists yet for:
- results
- students
- exam-builder
- question-bank
- settings

### 3. Small gaps from the old app (`feature-gap.md` A12–A16)
- [ ] Realtime connection badge (Live / Reconnecting / Offline) on the Dashboard and Live Monitor headers
- [ ] "Expired" tab in Live Monitor
- [ ] "Recent alerts" card on the Dashboard
- [ ] Timeline search and detected object names (e.g. "cell phone"). Consider the ReUI timeline (`docs/admin-v2/references-to-try.md`).
- [ ] "Download recording" button in Attempt Review (old `src/Components/StudentRecordings.jsx:244-277`)

### 4. Improvements pass
Do everything in `docs/admin-v2/improvements/*.md`. The biggest items:
- smooth Dashboard live-exam carousel;
- stop the cards below it from flickering;
- smooth chart hover and marker animation.

### 5. Backend phase
- **Replace the mock data with Supabase.** Each `src/admin-v2/data/*.js` header lists the tables and RPCs it needs, and the mock fields use the real column names. Reuse the old code listed in `feature-gap.md` §B:
  - `groqService`
  - `examConfig`
  - the PDF logic
  - `useRealtimeExamActivity`
  - `fetchLiveKitToken`
  - the interrupted/expired grouping
- **Security, before go-live:**
  - [ ] `rapid-task` edge function: issues LiveKit tokens without a proper auth check.
  - [ ] `VITE_GROQ_API_KEY` is exposed in the browser. Move AI generation into an edge function.
- **New DB columns and tables** (as migrations in `supabase/migrations/`):
  - exams: `status`, `start_at` / `end_at`, `code`;
  - question bank table;
  - `workspace_settings` and `admin_members`;
  - `attempt_reviews` (attempt_id, status, note, reviewer_id, decided_at);
  - `users.class_name` and `roll_no`;
  - notification read state.
- **Rules to keep:** RPC-first with fallbacks, and lifecycle writes only through RPCs (see `CLAUDE.md`).

### 6. Switchover
Point `/admin` to v2, delete the old admin files (`AdminDashboard.jsx`, `CreateExam.jsx` and the admin-only components), then merge `ui-revamp` → `main`.

---

## Working rules (agreed with the user)
- **Design system (locked):**
  - Inter Tight 400/500/600.
  - Type: H1 32/500, H2 24/500, H3 17/600, Body 16/400, 14/500, 12/500.
  - **Only 12 colors:** #174E4F primary; #FFFFFF, #F3F4F6, #E5E7EB, #D1D5DC, #99A1AF, #6A7282, #000000; #00A63E success, #FCC800 warning, #E7000B danger. Tints come only from their opacity.
  - Grid: 1440 width, 252px sidebar, 12 cols × 75px, 24px gutters. Light theme only.
- **Per page:**
  - ask for a reference image and copy it pixel for pixel; with no reference, offer layout proposals to pick from;
  - the user tests manually, so don't browser-test or screenshot;
  - after each page, give the localhost link and ask "good, or needs fixes?" plus which improvements to note.
- **Improvements are recorded per page** and implemented only after the whole UI is built.
- **Product feel:** professional SaaS. Few features, but each one impactful. Don't add pages just to fill the menu.
- **Commits:** only when the user says so.

## Roster and exam access (agreed with the user on 2026-11-29, built — see table above)

- **Roster:** CSV import creates students before they sign in (name, email, class, roll no), shown as "Not signed in yet". On first Google sign-in the exact verified email links the account to its roster entry (official name, class, roll no). `public.users.id` references `auth.users`, so pre-created students need their own roster table.
- **Cohort = the student's Class.** One student is in exactly one cohort.
- **Exam access**, set from the Exams page ⋮ menu → "Who can join":
  - *Open*: anyone signed in with the code. **All existing exams become Open.**
  - *Assigned*: one or more cohorts, plus individual students added (e.g. one Class-9 student on a Class-10 exam) or removed by the admin.
  - **New exams start Assigned to the Class chosen in the Exam Builder.** An Assigned exam with nobody assigned can't be published.
- **Enforced in the database** with the Google-verified email at: code lookup, exam link, attempt start (insert guard) and question loading. A different email is blocked from Assigned exams (message + "Switch account") but can take Open exams. Admins can always preview.
- Membership is checked when joining: added later = can join; removed = can't start (a running attempt finishes).

