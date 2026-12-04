# What's left

Last updated: 2 December 2026.

## Where things stand
- **Anti-cheating work** (proctoring phases 1–9, their status and the next design): see `docs/proctoring/ANTI-CHEATING-PLAN.md`.
- **All 11 backend phases are built.** Every admin page uses real Supabase data, and `/admin` is the new admin.
- **Branch `backend-wiring`** holds everything: the new admin, the landing page, all phases and fixes. It was pushed to GitHub on 2 Dec 2026 and is **not merged into `main`**.
- **Supabase is already up to date.** All 14 new migrations are applied, and the edge functions `rapid-task`, `generate-questions` and `grade-written` are deployed.
- **The live site (Netlify, built from `main`) still runs the old code.** The database is newer than that code, so on the live site the old admin and the student "done" page can't load exam questions. This is fixed by merging into `main`.

---

## 0. Known bugs
The owner's bug list (proctoring accuracy, flag times, lockdown, research gaps) is in **`docs/ISSUES.md`**.

**⚠️ Top risk before deployment: `docs/ISSUES.md` M0.** The one-attempt-per-exam rule is only checked in the browser, so a student can retake an exam. Also turn off the tester accounts (`users.is_tester`) before going live.

---

## 1. Must do before going live

| # | Task | Who | How |
|---|---|---|---|
| 1 | **Test Phase 11 and the pop-up messages** | Owner | See "Test checklist" below |
| 2 | **Replace the Groq key** | Owner | The key in Supabase (`GROQ_API_KEY`, set 28 Nov) is the same one that used to be visible in the browser. In the Groq console, delete it and create a new one. Then, **in your own terminal**, run `supabase secrets set GROQ_API_KEY=<new key>`. Also delete `VITE_GROQ_API_KEY` from `.env` and from Netlify → Site settings → Environment variables. |
| 3 | **Reset the database password** | Owner | Supabase → Project Settings → Database → Reset database password. Put the new password in `~/.pgpass` (the last field of the line), then run `supabase link --project-ref kedwstnrcciqawkxsmsy` again. |
| 4 | **Open a draft pull request** `backend-wiring` → `main` and close the old PR #9 | Owner (Claude can do it) | The PR text is ready. PR #9 is the old mock-data version; its commit is already inside `backend-wiring`. |
| 5 | **Collaborator's changes** | Collaborator | See "Working on this branch" below |
| 6 | **Merge into `main`** | Owner | Only when 1–5 are done. Netlify then redeploys the live site. |
| 7 | **Check the live site after deploy** | Owner | Run the smoke tests in `DEPLOYMENT.md` |
| 8 | **Decide about the demo data** | Owner | See "Data in the database" below |

### Test checklist (Phase 11 + pop-ups)
1. `/admin` opens the new admin. `/v2/admin/students` and `/create-exam` redirect to the new pages.
2. Exam Builder: open an exam, the questions load, and saving works. Duplicate an exam. On the Question Bank page, **Import from exam** works.
3. Exam cards show **Open** or **Assigned**.
4. As a student, take an open exam, submit, and download the PDF. It shows marks and the correct answers. For an exam set to "After release", it shows "Results not released yet" until you click **Release** in Results.
5. Pop-up messages show for students. Opening `/exam/wrong-id` shows "Invalid or expired exam link". Pressing Back during an exam shows "Going back is disabled". A warning sent from Live Monitor also shows as a pop-up.

### Data in the database
- **Demo exams Claude created on 29 Nov**, all Open and published:
  - Physics – Motion & Forces Quiz (PHY-S4U8)
  - Chemistry – Periodic Table Test (CHE-EJC2)
  - Mathematics – Algebra Basics (MAT-7F53)
  - Biology – Cell Structure (BIO-ZZNP)
  - English – Grammar & Usage (ENG-JJBG)
  - Computer Science – Data Structures (COM-V4AZ)

  Keep them for testing, or remove them before real students use the site: Exams page → ⋮ → Delete. An exam that someone has already attempted is archived instead, and its results are kept.
- **4 exams are locked right now:** Programming (DSA-ZBHN), REACT MID TERM (REA-F2VG), React JS (REA-YTD2) and MidTerm (SYS-5M2Z). Students can't join them until you unlock them (Exams page → ⋮).
- **The 3 "live now" demo windows ended on 30 Nov.** Those exams now show as ended. To reopen one, set its schedule back to Anytime in the Exam Builder.

---

## 2. Known small gaps
These work today but are limited, or kept that way on purpose.

| Gap | Where | Note |
|---|---|---|
| Disconnect alerts aren't in the notification bell | Admin bell | They show in the Live Monitor only. The bell would need to poll sessions across all exams. |
| Messages and Language buttons do nothing real | Dashboard header | Kept on purpose, with no backend yet |
| The "Viva" tab is always empty | Dashboard → Upcoming Exams | There's no viva exam type |
| "Upgrade Conversion at a Glance" uses sample numbers | Results page | Kept as a mock on purpose |
| The email digest is hidden | Settings → Alerts | It comes back once an email service exists |
| Admin invites send no email | Settings → Team | The invited person has to sign in with Google using that exact email |
| Recordings are public links | Cloudinary | Anyone with the link can watch. Better: signed or expiring links. |
| Live Monitor receives alerts for every exam | `src/hooks/useRealtimeExamActivity.js` | It filters in the browser. Filtering by exam on the server would scale better. |
| Video tiles use full quality | Live Monitor | With many students, use low-quality video for tiles and full quality only in the focus panel |
| The student video name can start with a placeholder | `src/Pages/ExamAttempt.jsx` (~line 650) | If the ids aren't loaded yet it uses `attempt` / `unknown`. Wait for the real ids. |
| The landing page isn't the home page | `src/App.jsx` | It's at `/landing`; `/` still sends visitors to `/login`. `src/Pages/homepage.jsx` is unused. |
| Large JavaScript files | `npm run build` | Vite warns about chunk size. Split the routes into separate chunks. |
| 1 lint warning | `src/Pages/ExamAttempt.jsx` | An old warning, not an error |

---

## 3. Polish (from `docs/admin-v2/improvements/dashboard-improvements.md`)
- [ ] The cards under the live-exam carousel flicker when it moves.
- [ ] The carousel should slide smoothly instead of jumping.
- [ ] Attendance vs Pass chart: smooth hover between months.
- [ ] The same easing and timing everywhere, and respect for "reduce motion".

---

## 4. Future features (planned, not started)
1. **Email invites.** Full plan in `docs/ROADMAP.md` → "Future feature":
   - an invite wizard: pick an exam → classes → students → preview → send;
   - personal one-time join links;
   - sending through Resend from an edge function, with a verified domain;
   - tracking: sent / opened / joined, reminders and resend.
2. **Class management page:** rename or merge classes, and move students between them. Today the class is a text field on each student (bulk "Set class" and CSV).
3. **Proctor role:** a helper who can watch Live Monitor and review cases, but can't edit exams or settings.
4. **Later:** result-release emails, WhatsApp/SMS invites, and comparing classes in Results.

---

## 5. Housekeeping
- **Old local branches:** `ui-revamp`, `landing-page`, `fix/issue-4-tab-switch-realtime` and `fix/stop-monitoring-on-submit` can be deleted. Their work is already in `backend-wiring` or `main`.
- `fix/issue-5-screen-share-enforcement` stays local and private. Don't push or reuse it.
- **`ui-revamp` on GitHub** (with PR #9) is outdated. Close or delete it after the new pull request is open.
- `docs/test-students.csv` is a local test file, not committed on purpose.
- **Older notes are out of date.** The "Backend work needed" lists in `docs/admin-v2/improvements/live-monitor-improvements.md` and `student-profile-improvements.md`, and the "Next goals" section of `docs/ROADMAP.md`, are mostly done. This file is the current list.
- **Supabase CLI:** v2.117 is installed and v3.5 is available. Updating is optional.

---

## Working on this branch (for collaborators)
1. Get the code: `git fetch origin && git checkout backend-wiring`.
2. Make your own branch: `git checkout -b <your-feature>`. Open your pull requests **into `backend-wiring`**, never into `main`.
3. Create `.env` from `.env.example`. Ask the owner for the Supabase URL and anon key. **Never commit `.env`.**
4. Run `npm install && npm run dev`. Sign in with Google once, then ask the owner to add you in **Settings → Team**.
5. Before pushing, run `npm test`, `npm run lint` and `npm run build`.
6. **The database is shared and real.** Data you create or delete affects everyone. Agree any database change (table, column or function) with the owner first. The rules are in `CLAUDE.md` → *Admin*.
