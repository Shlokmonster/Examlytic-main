# Anti-cheating build plan

The single source for the anti-cheating work: phases, their status, what was built and where, and the agreed design for what's next. **Read this before working on proctoring.**

Last updated: 4 December 2026. Branch: `backend-wiring`.

Related docs:
- `docs/ISSUES.md`: the problems found in testing (M1–M6), with per-phase status notes.
- `docs/proctoring/data-collection-catalog.md`: the research behind the signals.
- `docs/WHATS-LEFT.md`: everything else that's left in the project.

---

## Rules for anyone working on this

1. **New database objects** (tables, columns, functions, triggers):
   - agree them with the owner first;
   - trial them in a rolled-back SQL test (`supabase/sql-tests/NN_*.test.sql`, run with `psql "service=examlytic" -X -f …`);
   - pass `tests/migrations-contract.test.js`;
   - push only after the owner says yes.
2. **Keep the RPC fallbacks** in `src/services/examService.js`. Deployed databases may lack a migration.
3. **Every student event goes through `logExamEvent`** (`src/services/examActivity.js`). It must never throw or block submission.
4. **The owner tests every phase by hand.** After a phase, ask: "Good to move on, or fixes?"
5. **Commit only when the owner asks. Never merge or push to `main`.**
6. **Fairness in college conditions.** The owner's college has these conditions:
   - everyone is on the same campus Wi-Fi (one IP);
   - everyone uses identical college-issued Mac M2s;
   - friends share phone hotspots.

   So:
   - **A shared network never flags on its own.** It is grey context: no badge, no queue, no score change.
   - **"Same device" means the random per-browser device id, never the hardware model.**
     - A shared lab computer used at **different times** is grey.
     - Two accounts on the **same computer at the same time in the same exam** is red.
   - **Matching correct answers never count.**
   - **A red flag needs two independent kinds of evidence**, or near-proof.
   - **Nothing is decided automatically.** A human reviewer decides, and the student can explain.
7. **Admin UI** follows `CLAUDE.md` → *Admin*: `v2-` classes, only the 12 palette colors, Inter Tight, `useData` plus pure tested mappers.

---

## Status

| Phase | What | Status |
|---|---|---|
| 1 | Webcam detection that doesn't miss | ✅ Done, owner tested |
| 2 | Flag times that match the recording | ✅ Done, migration pushed |
| 3 | Server-side recording (LiveKit Egress) | ⏸️ Deferred (cost) |
| 4 | Browser lock + pre-exam checks | ✅ Done, owner tested |
| 5 | Protect the questions (shuffle, watermark, code limit) | 🟡 Built + migration pushed, **waiting for the owner's test** |
| 6 | Telemetry, tamper signals, consent, Attempt insights panel | 🟡 Built + migration pushed, **waiting for the owner's test** |
| 7 | Group cheating: fair similarity check | ▶️ **Next.** Design agreed in principle, see below; not started |
| 7b | Question variants (different numbers per student) | Planned after 7 |
| 8 | Identity checks + native desktop app | Later |
| 9 | Risk score, then a trained model | Later |

> **Uncommitted work:** as of 4 Dec 2026, Phases 4, 5 and 6 are in the owner's working tree and **not committed yet**. Their migrations are already applied on the shared Supabase. Check `git status` / `git log` before starting.

---

## Phase 1: Webcam detection that doesn't miss (M1). Done

**Problems found:**
- Object detection almost never ran (a double cooldown).
- A 30 s cooldown per flag type dropped repeat events.
- Single-frame decisions.
- The loop stopped in a hidden tab.
- `saveFlag` made 2 network calls per flag, with no retry.
- Tab switches were logged only when `strict_tabs` was on.

**Built:**
- **Episodes** (`src/services/proctoring/episodes.js`, tests `tests/proctoring-episodes.test.js`):
  - a sliding-window confirmation;
  - one flag at the real start of each episode;
  - `PROCTOR_EPISODE_ENDED` logs `duration_ms`.
- **Rules** (`src/services/proctoring/webcamRules.js`):
  - eye gaze combines head pose, iris position and blendshapes, with a per-student baseline;
  - one tracker per direction;
  - lowered lids are not counted as blinks.
- **Hook** (`src/services/proctoring/useWebcamProctoring.js`): MediaPipe FaceLandmarker plus an ObjectDetector (EfficientDet-Lite2, GPU with CPU fallback, adaptive interval). TF.js and coco-ssd are out of the bundle.
- **Tab and window switches:**
  - always logged as `TAB_SWITCH` with `kind` set to `tab` or `window`;
  - `WINDOW_FOCUS` carries `away_ms`;
  - native permission prompts are not counted.

## Phase 2: Flag times that match the recording (M2). Done

- Each event keeps when it happened (`client_timestamp`). The server trusts it only within the window [created_at − 10 min, created_at + 5 s].
- Marker offsets are measured from the latest `RECORDING_STARTED`. Events from before the recording are marked "before recording".
- Episodes show as ranges in `RecordingPlayer.jsx` and in the Review case.
- Migration `20261206000100_recording_aligned_events.sql`; SQL test `16_*`.
- Late admin alerts were fixed:
  - the sessions refetch;
  - the cooldown now shows the newest alert;
  - a 15 s history poll runs while Realtime is down.

## Phase 3: Server-side recording (M5.1, M5.2). Deferred

LiveKit's free Build plan allows 60 track-egress minutes a month and 2 concurrent egresses. The Ship plan costs $50 a month plus $0.001 a minute. The owner skipped this phase for now.

The cheaper alternative, if needed: safe browser recording, uploading 10 s chunks during the exam to a private bucket.

Original plan:
- LiveKit Track Egress to private storage, driven by a `livekit-webhook` edge function;
- an `attempt_recordings` table;
- admin playback through signed URLs (`admin_recording_url_v1`);
- the student page stops recording and uploading;
- a `protect_*` trigger blocks client writes to `recording_url`.

## Phase 4: Lock the browser + pre-exam checks (M3, M4). Done

- **Per-exam Block / Flag policy** for each device check, stored as `device_checks` in the `---CONFIG---` JSON (`src/utils/examConfig.js`).
  - Default to **block:** second monitor, sharing less than the whole screen, virtual camera.
  - Default to **flag:** everything else.
  - The Exam Builder's *Device checks* section sets it.
- **Checks** (`src/services/proctoring/checks.js`, tests `tests/proctoring-checks.test.js`):
  - desktop Chrome or Edge;
  - `screen.isExtended`;
  - a whole-screen share;
  - virtual camera or mic labels;
  - automation;
  - VM hints from the WebGL renderer.

  They run on the Diagnostics page and again during the exam.
- **Lockdown** (`src/services/proctoring/useExamLockdown.js`):
  - re-checks every 15 s;
  - DevTools detection, by the window-gap baseline;
  - an extension / DOM-injection watcher;
  - `navigator.keyboard.lock()` in fullscreen.
- **`LockOverlay`** (`src/Components/exam/LockOverlay.jsx`) hides the questions until the problem is fixed.
- A web page can't block extension shortcuts. It hides the exam and logs the event; the desktop app (Phase 8) would block them for real.

## Phase 5: Protect the questions (M5.3, M5.5, M5.7). Built, waiting for test

Migration `20261207000100_question_protection.sql`; SQL test `17_*` (17/17).

- **Shuffle questions and options** (Exam Builder toggle; on for new exams, off for existing ones until switched on):
  - `get_student_exam_questions_v1` orders questions by `md5(attempt_id || question_id)`;
  - each MCQ gets an `option_order`;
  - nothing extra is stored, and a refresh keeps the same order;
  - **answers keep the original letter**: the page shows position labels A–D but saves the option's own letter. Grading, the answer sheet, Results and the stats are unchanged.
- **Watermark** (`src/Components/exam/QuestionWatermark.jsx`): name, roll number and short attempt id, faint and drifting over the question card. An invisible watermark is still open.
- **Exam-code limit:** 10 wrong codes per 10 minutes per student. The lookup then returns `availability: 'rate_limited'` with `retry_after_seconds`. Misses are stored in `exam_code_misses` (server-only).

## Phase 6: Telemetry, tamper signals, consent (M4.9–M4.14, M5.8, M5.10). Built, waiting for test

Migration `20261208000100_exam_telemetry.sql`; SQL test `18_*` (25/25).

- **Consent:** "Enter Exam Room" opens *Before you start* (`src/Pages/ExamIntro.jsx`). `record_exam_consent_v1` saves the version, time, IP and browser in `attempt_consents`. The version is `CONSENT_VERSION` in `telemetry.js`; bump it when the list changes.
- **Collectors** (`src/services/proctoring/telemetry.js`, tests `tests/proctoring-telemetry.test.js`):
  - `deviceSnapshot()`, once per page load: browser and client hints, screens, GPU, CPU and memory, timezone and languages, media devices, permissions, a random device id kept in localStorage, and page-vs-Web-Worker mismatches;
  - `createTypingTracker()` per question: keys, inserted / deleted characters, time on the question, fast bursts, a lot of text after a long pause, and machine-even typing;
  - `tamperSignals()`: browser functions that were replaced.
- **Sending:** `record_attempt_telemetry_v1`. One `snapshot` per page load, then a numbered `tick` every 15 s, in `attempt_telemetry` (64 KB max per row; students can only write to their own open attempt).
- **Paste attempts:** `COPY_CUT_PASTE` logs keep `pasted_text` (the first 2,000 characters) and `pasted_length`.
- **Admin summary** `admin_attempt_summary_v1(attempt)`:
  - counts and episode time;
  - time away;
  - pastes and typing;
  - tamper signals;
  - **gaps**: more than 60 s without a tick. `alive_during` means other events still arrived, so the checks were blocked;
  - device and IP;
  - linked students;
  - consent.
- **Admin UI: Attempt insights panel**
  - Files: `src/admin-v2/pages/student-profile/AttemptInsights.jsx` + `.css`, data in `data/insights.js`, mapper in `data/mappers/insights.js`, tests in `tests/admin-v2-insights-mappers.test.js`.
  - It appears in the Review queue case and the Student profile attempt review.
  - Layout: 5 number tiles, a "worth a look" list, and the Device & network and Pasted text panels.
  - ⚠️ **Must be changed in Phase 7 (step 1):**
    - "Same network" is still a yellow signal;
    - "same device" in another exam is still red.

    Both break rule 6.

---

## Phase 7: Group cheating, a fair similarity check. Next

### Why the simple idea isn't enough
"Flag students with the same wrong answers, plus the same network" fails in these cases:

| # | Problem | Fix in this design |
|---|---|---|
| 1 | Copying from the topper gives all-correct answers, which are ignored | "Unusual pattern" check, timing, variants (7b) |
| 2 | Weak students share trap answers just by guessing | Compare each pair only with students of the **same score level** |
| 3 | 100 students make 4,950 pairs, so some coincidences are certain | Each exam's own baseline, and a stricter bar when there are more pairs |
| 4 | Small classes and short quizzes give too little data | Show "Not enough data to judge" |
| 5 | Studying together gives the same misconceptions | Red needs a second, independent clue (e.g. timing) |
| 6 | ChatGPT answers look alike across students | A separate "close to an AI-written answer" check |
| 7 | Short factual answers are naturally similar | Count only rare shared wording or mistakes, never text from the question or the model answer |
| 8 | Everyone starts at the same moment | Shuffle (Phase 5) plus each exam's own baseline |
| 9 | In a hall, the student copied from may be innocent | Flag the pair, judge each student separately; timing shows who answered first |

### Design: four layers
**Layer 1: Prevent copying from working.** Shuffle is done. Question variants are Phase 7b. Question pools are optional.

**Layer 2: Independent clues.** Each is scored as "how likely by luck":
1. **Shared rare wrong answers.** Compare by the original option letter, so shuffling doesn't matter. Weight each shared wrong answer by how many students *of the same score level* picked it. Correct answers never count.
2. **Unusual pattern** (person-fit): the hardest questions right and easy ones wrong, or far above the student's own past scores. Supporting evidence only.
3. **Answer timing (new data).** Record when each answer was picked or changed; add it to the Phase 6 tick payload, which needs no new table. Look for the same question answered or changed by both students within seconds, repeatedly, even though their question orders differ. Measure the baseline by shifting a student's timeline. Earlier answers suggest the source.
4. **Written answers.** Look for shared rare phrases and shared unusual mistakes, ignoring question and model-answer text and phrases that many students use. Add a separate check for **closeness to an AI-written reference answer** (generated with Groq).
5. **Variant mismatch** (when 7b is on).
6. **Network and device:** supporting evidence only (rule 6).

**Layer 3: Decide fairly.**
- Each exam is its own baseline. A pair counts only if it is far above the exam's other pairs, with a stricter bar as the number of pairs grows.
- Levels:
  - ⚪ **Context:** one weak clue. Never flagged.
  - 🟡 **Worth a look:** one strong clue.
  - 🔴 **Likely copying:** two independent clues, or near-proof (a variant mismatch on several questions, or the same computer at the same time).
- Linked pairs are grouped, so a WhatsApp group of 4 shows as one case.
- The admin sees both students' answers side by side, the timeline, and plain-language reasons. Each student can be cleared with a note.

**Layer 4: Prove it works.**
- **Fake-cheater test:** make synthetic copiers from real attempts and measure how many are caught.
- **False-alarm test:** mix answers between random students, so no real copying exists, and count the flags.
- Set the cut-offs so false alarms are extremely rare. Missing a cheater is better than accusing an honest student.

### Build steps
1. **Network and device fix** (database change; needs the owner's OK):
   - the summary reports how many students share each IP: campus/many vs. a small group;
   - it reports whether a shared device id was used **at the same time**;
   - the Attempt insights panel and its mapper and tests are updated to rule 6.
2. **Answer timing:** add per-answer change times to the telemetry tick (`src/Pages/ExamAttempt.jsx`, `telemetry.js`).
3. **Data access:** an admin-only RPC, `admin_similarity_v1(exam)`, that returns the exam's attempts with answers, answer times, scores, written answers and the device / IP groups. The math runs in a pure, unit-tested JS module (`src/admin-v2/data/mappers/similarity.js`), so it can be tested and tuned without database changes.
4. **The "Similar answers" view** in Results (exam drawer): pairs and groups, levels, plain reasons, and a side-by-side comparison.
5. **Per-answer signals** in the answer sheet: pasted, a burst after a long pause, close to an AI answer, or instructions aimed at the AI grader. `supabase/functions/grade-written/index.ts` already tells the model to ignore instructions inside answers; add a flag for the admin.
6. **The fake-cheater and false-alarm tests**, with the results reported to the owner.

### Owner's examples (expected results)
| Situation | Result |
|---|---|
| Same hotspot, both answer correctly | Nothing |
| Studied together, 2 shared wrong answers | Nothing (normal for the class, independent timing) |
| Two weak students fall for the same traps | Nothing (normal among weak pairs) |
| Friend sends answers on WhatsApp | 🔴 Timing plus shared rare mistakes |
| Copies the topper (all correct) | 🟡/🔴 Unusual pattern plus timing; with variants, matches the topper's version |
| 30 students use ChatGPT | Each gets "close to an AI answer", not hundreds of "copied" pairs |
| Neighbour reads your screen | Pair flagged; timing shows who answered first, so the innocent student is cleared |

### Limits that remain
- A student who copies only 1–2 answers gets through.
- Timing exists only for exams taken after step 2.
- Small exams will often show "Not enough data".
- The result is evidence for a human, never a verdict.

## Phase 7b: Question variants. Planned

- The same question with different numbers or values per student; the AI generator creates them.
- Grading must know each student's version.
- If a student's answer is right for **another student's version**, and that happens on several questions, it is near-proof of copying.
- Optional: question pools, so each student gets N of M questions.

## Phase 8: Identity checks + native desktop app. Later

- **Identity:** an ID photo and a face snapshot at the start, then periodic face matching.
- **Desktop app** (Tauri / Rust, Windows and macOS):
  - process and window lists, with capture-exclusion, topmost and transparent flags;
  - VM, remote-desktop and display detection;
  - closes prohibited apps;
  - a signed attestation with each heartbeat.

  It gets its own plan when this phase starts.

## Phase 9: Risk score, then a trained model. Later

1. A rule-based, explainable risk score per attempt, from the Phase 6 and 7 signals. It sorts the Review queue and never punishes on its own.
2. After a few hundred reviewed attempts, train a small, explainable model on the signals and verdicts. Keep it only if it beats the rules.
3. A custom vision model (phone, earbuds, watch, notes), only if the webcam still misses things.

---

## Before going live (from `docs/WHATS-LEFT.md`)
- M0: one attempt per exam, enforced on the server.
- Set `is_tester` to false on the test accounts.
- Rotate the Groq key and reset the database password.
