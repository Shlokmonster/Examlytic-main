import { useMemo, useState } from 'react';
import { LuCheck, LuCopy } from 'react-icons/lu';
import Toggle from '../../components/Toggle';
import { CHECK_KEYS, CHECK_MODES, DEVICE_CHECKS } from '../../../services/proctoring/checks.js';
import { useData } from '../../data/useData';
import { listStudents } from '../../data/students';
import { classesOf } from '../../data/mappers/students';

/** One line under the class: who can join this exam. */
function accessHint(exam, students) {
  if (exam.access_mode === 'open') return 'Open exam: anyone with the code can join. Change it in Exams ⋮ → Who can join.';
  if (!exam.class_name) return 'Pick a class: only its students can join this exam.';
  const key = exam.class_name.trim().toLowerCase();
  const n = students.filter((s) => s.class_name.trim().toLowerCase() === key).length;
  const who = n ? `${n} student${n === 1 ? '' : 's'} in ${exam.class_name} can join` : `No students in ${exam.class_name} yet`;
  return `${who}. Add more cohorts or students in Exams ⋮ → Who can join.`;
}

function Section({ title, children }) {
  return (
    <section className="v2-settings__section">
      <h2 className="v2-settings__title">{title}</h2>
      {children}
    </section>
  );
}

export default function SettingsPanel({ exam, onChange, showIssues }) {
  const [copied, setCopied] = useState(false);
  const studentsQ = useData(listStudents);
  const students = useMemo(() => studentsQ.data || [], [studentsQ.data]);
  const classes = useMemo(() => classesOf(students), [students]);
  const set = (patch) => onChange(patch);
  const titleMissing = showIssues && !exam.title.trim();
  const passInvalid =
    exam.pass_percentage !== '' && exam.pass_percentage !== null && exam.pass_percentage !== undefined &&
    !(Number(exam.pass_percentage) >= 0 && Number(exam.pass_percentage) <= 100);
  const windowInvalid =
    showIssues && exam.schedule.mode === 'window' && (!exam.schedule.start_at || !exam.schedule.end_at || exam.schedule.end_at <= exam.schedule.start_at);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(exam.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard can be blocked; the code is still visible */
    }
  };

  return (
    <aside className="v2-settings" aria-label="Exam settings">
      <Section title="Details">
        <label className={`v2-field ${titleMissing ? 'has-error' : ''}`}>
          <span className="v2-field__label">
            Title <span className="v2-field__req">*</span>
          </span>
          <input className="v2-input" value={exam.title} placeholder="e.g. Physics Final" onChange={(e) => set({ title: e.target.value })} />
          {titleMissing && <span className="v2-field__error">A title is required to publish.</span>}
        </label>

        <div className="v2-field-row">
          <label className="v2-field">
            <span className="v2-field__label">Subject</span>
            <input className="v2-input" value={exam.subject} placeholder="Physics" onChange={(e) => set({ subject: e.target.value })} />
          </label>
          <label className="v2-field">
            <span className="v2-field__label">Class</span>
            <select className="v2-input" value={exam.class_name || ''} onChange={(e) => set({ class_name: e.target.value })}>
              <option value="">No class</option>
              {exam.class_name && !classes.includes(exam.class_name) && <option value={exam.class_name}>{exam.class_name}</option>}
              {classes.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="v2-field__hint v2-settings__access">{accessHint(exam, students)}</p>

        <label className="v2-field">
          <span className="v2-field__label">Duration</span>
          <span className="v2-input-suffix">
            <input
              className="v2-input"
              type="number"
              min={5}
              max={600}
              value={exam.duration_minutes}
              onChange={(e) => set({ duration_minutes: Math.max(0, Number(e.target.value) || 0) })}
            />
            <span>minutes</span>
          </span>
        </label>

        <label className="v2-field">
          <span className="v2-field__label">Instructions</span>
          <textarea
            className="v2-input"
            rows={4}
            value={exam.instructions}
            placeholder="Shown to students before they start…"
            onChange={(e) => set({ instructions: e.target.value })}
          />
        </label>

        <label className="v2-field">
          <span className="v2-field__label">
            Support email <span className="v2-field__hint">Students can contact this address for help.</span>
          </span>
          <input
            className="v2-input"
            type="email"
            value={exam.support_email}
            placeholder="exams@school.edu"
            onChange={(e) => set({ support_email: e.target.value })}
          />
        </label>
      </Section>

      <Section title="Proctoring">
        <Toggle
          label="AI webcam proctoring"
          description="Flags no face, multiple faces, looking away, and phones or books."
          checked={exam.settings.webcam_proctoring}
          onChange={(v) => set({ settings: { ...exam.settings, webcam_proctoring: v } })}
        />
        <Toggle
          label="Strict tab mode"
          description="Records tab switches and leaving fullscreen as violations."
          checked={exam.settings.strict_tabs}
          onChange={(v) => set({ settings: { ...exam.settings, strict_tabs: v } })}
        />
        <Toggle
          label="Shuffle questions and options"
          description="Each student gets their own order, so answers can't be passed by number. Grading is unchanged."
          checked={Boolean(exam.settings.shuffle_questions)}
          onChange={(v) => set({ settings: { ...exam.settings, shuffle_questions: v } })}
        />
      </Section>

      <Section title="Device checks">
        <p className="v2-settings__note">
          Checked before the exam starts and again during it. <strong>Block</strong> stops the student (or hides the
          questions) until it&apos;s fixed; <strong>Flag</strong> lets them continue and marks it for review.
        </p>
        {CHECK_KEYS.map((key) => {
          const check = DEVICE_CHECKS[key];
          const mode = exam.settings.device_checks?.[key] || check.default;
          return (
            <div key={key} className="v2-check-row">
              <div className="v2-check-row__text">
                <span className="v2-check-row__label">{check.label}</span>
                <span className="v2-check-row__desc">{check.description}</span>
              </div>
              <div className="v2-tabs v2-check-row__mode" role="radiogroup" aria-label={check.label}>
                {CHECK_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    className={`v2-tab ${mode === m ? 'is-active' : ''}`}
                    onClick={() =>
                      set({ settings: { ...exam.settings, device_checks: { ...exam.settings.device_checks, [key]: m } } })
                    }
                  >
                    {m === 'block' ? 'Block' : 'Flag'}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </Section>

      <Section title="Grading & results">
        <label className={`v2-field ${passInvalid ? 'has-error' : ''}`}>
          <span className="v2-field__label">
            Pass percentage <span className="v2-field__hint">Leave empty for no pass mark.</span>
          </span>
          <span className="v2-input-suffix">
            <input
              className="v2-input"
              type="number"
              min={0}
              max={100}
              step={1}
              placeholder="e.g. 40"
              value={exam.pass_percentage ?? ''}
              onChange={(e) => set({ pass_percentage: e.target.value === '' ? '' : Number(e.target.value) })}
            />
            <span>%</span>
          </span>
          {passInvalid && <span className="v2-field__error">Enter a number from 0 to 100.</span>}
        </label>
        <label className="v2-field">
          <span className="v2-field__label">Students see their result</span>
          <select
            className="v2-input"
            value={exam.results_visibility || 'immediate'}
            onChange={(e) => set({ results_visibility: e.target.value })}
          >
            <option value="immediate">Right after submitting</option>
            <option value="after_release">Only after I release results</option>
            <option value="hidden">Never (score hidden from students)</option>
          </select>
        </label>
        <p className="v2-settings__note">
          MCQs are marked instantly. Written answers are marked by AI right after submission; you can change those marks later.
        </p>
      </Section>

      <Section title="Schedule">
        <div className="v2-tabs v2-settings__mode" role="radiogroup" aria-label="Availability">
          {[
            { value: 'anytime', label: 'Open anytime' },
            { value: 'window', label: 'Time window' },
          ].map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={exam.schedule.mode === m.value}
              className={`v2-tab ${exam.schedule.mode === m.value ? 'is-active' : ''}`}
              onClick={() => set({ schedule: { ...exam.schedule, mode: m.value } })}
            >
              {m.label}
            </button>
          ))}
        </div>
        {exam.schedule.mode === 'window' ? (
          <div className={`v2-settings__window ${windowInvalid ? 'has-error' : ''}`}>
            <label className="v2-field">
              <span className="v2-field__label">Opens</span>
              <input
                className="v2-input"
                type="datetime-local"
                value={exam.schedule.start_at}
                onChange={(e) => set({ schedule: { ...exam.schedule, start_at: e.target.value } })}
              />
            </label>
            <label className="v2-field">
              <span className="v2-field__label">Closes</span>
              <input
                className="v2-input"
                type="datetime-local"
                value={exam.schedule.end_at}
                onChange={(e) => set({ schedule: { ...exam.schedule, end_at: e.target.value } })}
              />
            </label>
            {windowInvalid && <span className="v2-field__error">Pick an opening time and a later closing time.</span>}
          </div>
        ) : (
          <p className="v2-settings__note">Students can start whenever the exam is published and unlocked.</p>
        )}
      </Section>

      <Section title="Exam code">
        {exam.code ? (
          <div className="v2-code">
            <span className="v2-code__value">{exam.code}</span>
            <button type="button" className="v2-code__copy" onClick={copyCode} aria-label="Copy exam code">
              {copied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        ) : (
          <p className="v2-settings__note">A short join code (like PHY-7K2Q) is created when you first save.</p>
        )}
      </Section>
    </aside>
  );
}
