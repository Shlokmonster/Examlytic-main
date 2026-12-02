import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuBell, LuBuilding2, LuClipboardList, LuImagePlus, LuUsers } from 'react-icons/lu';
import './settings/Settings.css';
import { Button, Card, ErrorState, Skeleton } from '../components/ui';
import Toggle from '../components/Toggle';
import NotificationBell from '../components/notifications/NotificationBell';
import { useToast } from '../components/toast/toastContext';
import { useData } from '../data/useData';
import { getSettings, logoProblem, saveSettings } from '../data/settings';
import TeamSection from './settings/TeamSection';

const SECTIONS = [
  { value: 'general', label: 'General', icon: LuBuilding2, description: 'Your institution and how students reach you.' },
  { value: 'exams', label: 'Exam defaults', icon: LuClipboardList, description: 'Starting values for every new exam.' },
  { value: 'alerts', label: 'Alerts & notifications', icon: LuBell, description: 'What reaches your bell and how often.' },
  { value: 'team', label: 'Team', icon: LuUsers, description: 'Who can manage exams, monitor and review.' },
];

const TIMEZONES = ['Asia/Kolkata', 'Asia/Dhaka', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'UTC'];

const NOTIFY_OPTIONS = [
  { key: 'ai_flags', label: 'AI cheating flags', description: 'No face, multiple faces, looking away, phones or books.' },
  { key: 'browser', label: 'Browser violations', description: 'Tab switches, leaving fullscreen, copy / paste.' },
  { key: 'disconnects', label: 'Disconnects', description: 'A student loses connection during an exam.' },
  { key: 'starting', label: 'Exams starting soon', description: 'A reminder before a scheduled exam opens.' },
  { key: 'submissions', label: 'Submissions', description: 'Every time a student submits.' },
];

function Row({ label, hint, children }) {
  return (
    <div className="v2-setting-row">
      <div className="v2-setting-row__text">
        <span className="v2-setting-row__label">{label}</span>
        {hint && <span className="v2-setting-row__hint">{hint}</span>}
      </div>
      <div className="v2-setting-row__control">{children}</div>
    </div>
  );
}

function SettingsForm({ initial }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const section = SECTIONS.some((s) => s.value === params.get('section')) ? params.get('section') : 'general';
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  // A new logo waits here (with a local preview) and is uploaded on Save.
  const [logoFile, setLogoFile] = useState(null);
  const [logoPreview, setLogoPreview] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => () => logoPreview && URL.revokeObjectURL(logoPreview), [logoPreview]);

  const dirty = useMemo(() => Boolean(logoFile) || JSON.stringify(saved) !== JSON.stringify(draft), [saved, draft, logoFile]);
  const set = (group, patch) => setDraft((d) => ({ ...d, [group]: { ...d[group], ...patch } }));

  const pickLogo = (file) => {
    setLogoFile(file);
    setLogoPreview(file ? URL.createObjectURL(file) : null);
  };

  const discard = () => {
    setDraft(saved);
    pickLogo(null);
  };

  const save = async () => {
    setSaving(true);
    try {
      const result = await saveSettings(draft, logoFile);
      setSaved(result);
      setDraft(result);
      pickLogo(null);
      toast({ message: 'Settings saved' });
    } catch (err) {
      toast({ message: `Couldn't save the settings. ${err?.message || 'Please try again.'}`, tone: 'danger' });
    } finally {
      setSaving(false);
    }
  };

  const onLogo = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = logoProblem(file);
    if (problem) {
      toast({ message: problem, tone: 'danger' });
      return;
    }
    pickLogo(file);
  };

  const removeLogo = () => {
    pickLogo(null);
    set('general', { logo: null });
  };

  const current = SECTIONS.find((s) => s.value === section);
  const { general, examDefaults, alerts } = draft;
  const shownLogo = logoPreview || general.logo;

  return (
    <div className="v2-settings-page">
      <Card className="v2-page-header">
        <div>
          <h1 className="h1">Settings</h1>
          <p className="v2-dateline">Manage your workspace, exam defaults, alerts and team.</p>
        </div>
        <div className="v2-page-header__actions">
          <NotificationBell />
        </div>
      </Card>

      <div className="v2-settings-page__grid">
        <Card className="v2-settings-nav">
          <nav aria-label="Settings sections">
            {SECTIONS.map((s) => {
              const Icon = s.icon;
              return (
                <button
                  key={s.value}
                  type="button"
                  className={`v2-settings-nav__item ${section === s.value ? 'is-active' : ''}`}
                  aria-current={section === s.value ? 'page' : undefined}
                  onClick={() => setParams({ section: s.value }, { replace: true })}
                >
                  <Icon aria-hidden="true" />
                  {s.label}
                </button>
              );
            })}
          </nav>
        </Card>

        <Card className="v2-settings-body" key={section}>
          <header className="v2-settings-body__head">
            <h2 className="h2">{current.label}</h2>
            <p>{current.description}</p>
          </header>

          {section === 'general' && (
            <>
              <Row label="Logo" hint="Shown on the student login and exam pages. PNG, JPG, SVG or WebP, under 1 MB.">
                <div className="v2-logo-field">
                  <span className="v2-logo-field__preview">
                    {shownLogo ? <img src={shownLogo} alt="Institution logo" /> : <LuImagePlus aria-hidden="true" />}
                  </span>
                  <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                    {shownLogo ? 'Replace' : 'Upload'}
                  </Button>
                  {shownLogo && (
                    <Button variant="outline" size="sm" onClick={removeLogo}>
                      Remove
                    </Button>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/svg+xml,image/jpeg,image/webp"
                    hidden
                    onChange={onLogo}
                  />
                </div>
              </Row>
              <Row label="Institution name" hint="Appears on reports, answer sheets and student pages.">
                <input
                  className="v2-input"
                  value={general.institution}
                  maxLength={120}
                  placeholder="e.g. Sunrise Public School"
                  onChange={(e) => set('general', { institution: e.target.value })}
                />
              </Row>
              <Row label="Timezone" hint="Dates in reports, answer sheets and CSV exports use this timezone.">
                <select className="v2-input" value={general.timezone} onChange={(e) => set('general', { timezone: e.target.value })}>
                  {!TIMEZONES.includes(general.timezone) && <option value={general.timezone}>{general.timezone}</option>}
                  {TIMEZONES.map((t) => (
                    <option key={t} value={t}>
                      {t.replace('_', ' ')}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Support email" hint="Default contact shown to students in new exams and on the Help page.">
                <input
                  className="v2-input"
                  type="email"
                  value={general.support_email}
                  placeholder="exams@school.edu"
                  onChange={(e) => set('general', { support_email: e.target.value })}
                />
              </Row>
            </>
          )}

          {section === 'exams' && (
            <>
              <Row label="Default duration" hint="Pre-filled when you create an exam.">
                <span className="v2-input-suffix">
                  <input
                    className="v2-input"
                    type="number"
                    min={5}
                    max={600}
                    value={examDefaults.duration_minutes}
                    onChange={(e) => set('examDefaults', { duration_minutes: Math.max(0, Number(e.target.value) || 0) })}
                  />
                  <span>minutes</span>
                </span>
              </Row>
              <Row label="Default availability" hint="Whether new exams open anytime or in a set window.">
                <div className="v2-tabs" role="radiogroup" aria-label="Default availability">
                  {[
                    { value: 'anytime', label: 'Open anytime' },
                    { value: 'window', label: 'Time window' },
                  ].map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      role="radio"
                      aria-checked={examDefaults.availability === m.value}
                      className={`v2-tab ${examDefaults.availability === m.value ? 'is-active' : ''}`}
                      onClick={() => set('examDefaults', { availability: m.value })}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </Row>
              <div className="v2-setting-toggles">
                <Toggle
                  id="def-webcam"
                  label="AI webcam proctoring on by default"
                  description="You can still turn it off for a single exam."
                  checked={examDefaults.webcam_proctoring}
                  onChange={(v) => set('examDefaults', { webcam_proctoring: v })}
                />
                <Toggle
                  id="def-tabs"
                  label="Strict tab mode on by default"
                  description="Records tab switches and leaving fullscreen as violations."
                  checked={examDefaults.strict_tabs}
                  onChange={(v) => set('examDefaults', { strict_tabs: v })}
                />
              </div>
            </>
          )}

          {section === 'alerts' && (
            <>
              <div className="v2-setting-toggles">
                <span className="v2-setting-row__label">Send to my notification bell</span>
                {NOTIFY_OPTIONS.map((o) => (
                  <Toggle
                    key={o.key}
                    id={`notify-${o.key}`}
                    label={o.label}
                    description={o.description}
                    checked={alerts.notify[o.key]}
                    onChange={(v) => set('alerts', { notify: { ...alerts.notify, [o.key]: v } })}
                  />
                ))}
              </div>
              <Row label="Alert cooldown" hint="In the Live Monitor, repeats of the same alert for the same student within this time are grouped.">
                <div className="v2-range">
                  <input
                    type="range"
                    min={0}
                    max={300}
                    step={10}
                    value={alerts.cooldown_seconds}
                    onChange={(e) => set('alerts', { cooldown_seconds: Number(e.target.value) })}
                    aria-label="Alert cooldown in seconds"
                  />
                  <span className="v2-range__value">{alerts.cooldown_seconds ? `${alerts.cooldown_seconds}s` : 'Off'}</span>
                </div>
              </Row>
              <div className="v2-setting-toggles">
                <Toggle
                  id="alert-sound"
                  label="Play a sound for new cheating flags"
                  description="In the Live Monitor, for serious alerts like no face, multiple faces or a phone."
                  checked={alerts.sound}
                  onChange={(v) => set('alerts', { sound: v })}
                />
              </div>
            </>
          )}

          {section === 'team' && <TeamSection />}
        </Card>
      </div>

      <div className={`v2-savebar ${dirty ? 'is-visible' : ''}`} role="region" aria-label="Unsaved changes">
        <span>You have unsaved changes</span>
        <Button variant="outline" size="sm" onClick={discard} disabled={saving} tabIndex={dirty ? 0 : -1}>
          Discard
        </Button>
        <Button size="sm" onClick={save} disabled={saving} tabIndex={dirty ? 0 : -1}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}

export default function Settings() {
  const { data, loading, error, refetch } = useData(getSettings);
  if (error && !data) {
    return (
      <div className="v2-settings-page">
        <ErrorState error={error} onRetry={refetch} />
      </div>
    );
  }
  if (loading || !data) {
    return (
      <div className="v2-settings-page">
        <Skeleton height={96} style={{ borderRadius: 16 }} />
        <Skeleton height={420} style={{ borderRadius: 16 }} />
      </div>
    );
  }
  return <SettingsForm initial={data} />;
}
