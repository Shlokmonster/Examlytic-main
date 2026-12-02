# Landing page plan

Branch: `landing-page` (created from `ui-revamp`). Started 2026-11-28.
References: agentwork.com (storytelling, honest security section, bookend CTA) and gumloop.com (light theme, the product as live HTML demos instead of video).

## Audience
We sell Examlytic as SaaS to **institutes**: schools, colleges, coaching institutes, and certification or recruitment tests.

| Reader | What the page must answer |
|---|---|
| Decision maker (director, principal, dean) | Does it stop cheating? Does it protect our reputation? What does it cost? |
| Exam controller (daily user) | Is it easy to use and to monitor many students? |
| IT | What do students need? Is the data safe? What happens on a disconnect? |
| Students | Where do I enter my exam code? |

## Decisions (user-approved)
- **Theme: fully light.** All sections are light, separated by soft gray bands. No dark section.
- **Design system:** Inter Tight plus the admin palette (teal #174E4F accent), plus the **teal family**: teal-light #2F7F80 (icons and lines), mint #CFE9E4 (soft highlight) and sand #F5F1EA (warm section bands). Red, yellow and green appear only for alerts inside the product demos.
- **Logo: "Sealed E"** (approved 2026-11-28). A solid teal squircle with two slots cut in, which form an E, plus the Inter Tight Semibold wordmark.
  - Files in `public/`: `logo.svg` (full logo, text outlined), `logo-mark.svg`, `favicon.svg` (lightens to teal-light on dark tabs), `favicon.ico`, `apple-touch-icon.png`.
  - In the app it's `src/admin-v2/components/Logo.jsx`: same mark path, text = 0.69 × the mark size.
  - Rejected: a bubble-grid tick (it looked like a phone unlock pattern), Slider E, Score e, a focus frame (looked like a QR-scan icon) and a bar-chart E.
- **Headline:** "Online exams you can trust." Subline: "AI proctoring, a locked-down browser and live monitoring, so every result holds up."
- **First customers:** colleges and universities, coaching institutes, and schools. **Region: India first** (₹ pricing, Indian examples, privacy wording that keeps the DPDP Act in mind).
- **Motion: live product demos (Gumloop level).**
  - Hero windows and each feature card have a small looping demo built from real UI: typing, alerts popping in, checks ticking.
  - Scroll fade-ins.
  - Animate only transform and opacity, with one easing curve.
  - Pause demos when off screen.
  - Provide a still version for reduced motion.
  - No video files.
- **Calls to action:** **Book a demo** (primary) and **Start a free pilot**, plus small links for **Enter exam code** (students) and **Sign in**.
- **Process:** build one section at a time. After each one, share the localhost link and wait for approval before the next.

## Still to decide
- [ ] Pricing model, and whether prices appear on the page
- [ ] The route: the page is previewed at `/landing` while it's built. At the end, `/` shows it to logged-out visitors, and logged-in users keep redirecting.
- [ ] Where "Book a demo" leads: for now it scrolls to the final CTA section (`#book-demo`). A form or calendar link is still to choose.

## Sections (build in this order)
1. [x] Navigation (approved): sticky, translucent with blur. Product · How it works · Security · Pricing · FAQ · Enter exam code · Sign in · [Book a demo]
2. [x] Hero (approved):
   - the headline fades in line by line;
   - two CTAs;
   - layered windows from the real UI: Live Monitor wall with a pulsing LIVE dot and a "Phone detected" chip, an alerts feed whose older rows fade and blur, and an integrity score that counts up.
3. [x] "Every trick in the book. Caught." as a **bento of live mini-demos** (approved).
   - Attempts the user rejected:
     - (1) a scroll story with a student-seat grid, because it repeated the hero;
     - (2) a fan of flip cards, because the cards hid each other and the text couldn't be read without flipping.
   - Five cards, text always visible, each with a CSS keyframe loop:
     - phone into the webcam frame, then an AI box and a flag, then a log row;
     - a cursor switches tab, then a "Tab switch · Logged" toast;
     - text selected, then Ctrl+C, then "Copy blocked" (with a shake);
     - a second person slides in, then 2 face boxes and a flag;
     - the Back button is clicked, then "Exam submitted" (auto-submit).
   - Plus a row of "Also caught" chips.
   - The loops pause off screen. Reduced-motion users see the "caught" frame.
   - **Lessons:**
     - each section needs its own visual idea;
     - text must always be readable without interaction;
     - showcase the product the way Gumloop and Agentwork do.
4. [x] How it works (approved): a **step player**, a different pattern from both the hero and the bento.
   - Left: the steps Create, Proctor and Review. The active step has a progress bar, auto-advances every 7s, and can be clicked.
   - Right: one product window plays a scene for each step:
     - Create: AI prompt typing, a "Generating…" shimmer, questions sliding in, Publish;
     - Proctor: exam code typing, then the system check spinners turn to ticks, then "Exam started in fullscreen";
     - Review: the recording playhead passes three markers, then a cursor clicks "Clean", then "Marked clean by Priya".
5. [x] Product (approved): "Every result, explained." It's now an **editorial report spread with no cards**.
   - A big annotated score distribution is drawn straight on the sand band: 20 bars grow in, a "Class average 72%" marker, and notes with leader lines ("7 students below 40%", "4 students scored 90%+").
   - Below it, an insights row split by hairlines (Q4 hardest, 86% clean, 3 weak topics, 1-click reports).
   - The first carousel version was rejected because every section had become rounded white cards.
6. [x] Fair to students (approved): "Strict on cheating. Fair to every student."
   - **One student's exam as a single timeline**, no cards.
   - The line draws itself on scroll, a marker travels along it, and six moments light up as they're reached: system check, exam starts, Wi-Fi drops, back in, looked away twice, submitted and reviewed.
   - The two offline minutes show as a dashed yellow stretch.
   - Ends with a pull quote: "Flags start a conversation. They never decide a result on their own."
   - On phones it becomes a vertical timeline.
7. [~] Security & privacy (built): "Results that can't be quietly changed."
   - A **spec sheet** on a mint-wash band: a sticky title block on the left; on the right, grouped hairline rows (Exam integrity / Data & access / Student privacy), each with a monospace tag (SERVER, LOCKED, READ-ONLY, ON DEVICE…). The rows and hairlines draw in on scroll.
   - Claims are verified against the migrations and code.
   - **Not claimed on purpose:**
     - RLS policies (none in the repo's migrations);
     - private recordings;
     - certifications.
8. [~] Who it's for (built): a **big typographic switcher**. "Colleges & universities / Coaching institutes / Schools" are huge words; the active one is black with a teal dot. Below it: a one-line use case, three benefits, and "typical exams" chips.
9. [~] Pricing (built): **one comparison table**. Free pilot (₹0, first exam) vs Institute ("Per student · billed yearly · quote after a demo"), with the paid column as one white strip and every feature row checked. **No real prices yet** (owner to decide); edit `PLANS` in `Pricing.jsx`.
10. [~] Founding institutes (built): a **big slow marquee** ("Founding institutes ✦ Free pilot ✦ Founding pricing ✦ Shape the roadmap ✦ Set up with us"), alternating solid and outlined teal, then one offer line plus a button. **The perks are offers the owner must confirm.**
11. [~] FAQ (built): **centered heading plus two columns of numbered accordion questions** (8 questions), with a "+" that turns into a teal "×".
12. [~] Final CTA + footer (built): "Run your next exam on Examlytic." on a **dotted seat-grid texture** where a few seats softly flash red or yellow (the hero echo). Buttons, then "Taking an exam? Enter your exam code". The footer has the brand, Product / Get started / Students columns, © and Back to top.

## Owner to-do before launch
- `src/landing/config.js`: set `DEMO_LINK` (a calendar booking link) or `CONTACT_EMAIL`. Until then every demo or pilot button scrolls to the final CTA.
- Decide pricing and update `Pricing.jsx`.
- Confirm the founding-institute perks and the "30-minute demo" wording.
- Switch `/` to show the landing page for logged-out visitors (it's at `/landing` now).
- Footer: add Privacy / Terms pages once they exist.

## Rules
- **Every section needs its own visual pattern.** Don't wrap each one in rounded white cards with borders and shadows (user feedback, 2026-11-28). Patterns already used:
  - hero: layered product windows;
  - tricks: bento of mini-demos;
  - how it works: step player;
  - product: borderless annotated chart;
  - fair: single-line timeline plus a pull quote;
  - security: spec sheet with hairline rows and monospace tags;
  - who: typographic switcher;
  - pricing: one comparison table;
  - founding: big marquee;
  - FAQ: two-column numbered accordion;
  - final: dotted texture band plus footer.
- Section titles stay clearly below the hero H1 (max 44px vs 72px). Vary the header layout instead of always centering it.
- Never claim "100% cheat-proof". Say "detects and flags; you decide".
- Only show features that will actually work at launch (admin v2 is still on mock data, see `docs/ROADMAP.md`).
- No fake logos, testimonials or usage numbers.
