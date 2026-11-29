/**
 * Pure mappers for Settings (no Supabase imports; unit-tested).
 * Row: public.workspace_settings (migration 20261129001300).
 */

export const SETTINGS_DEFAULTS = {
  general: { institution: '', logo: null, timezone: 'Asia/Kolkata', support_email: '' },
  examDefaults: { duration_minutes: 60, webcam_proctoring: true, strict_tabs: true, availability: 'anytime' },
  alerts: {
    cooldown_seconds: 30,
    sound: false,
    notify: { ai_flags: true, browser: true, disconnects: true, starting: true, submissions: false },
  },
};

const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const clamp = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** workspace_settings row (or admin_save_settings_v1 result) -> the page's shape. */
export function mapSettings(row) {
  const d = SETTINGS_DEFAULTS;
  const ed = row?.exam_defaults || {};
  const al = row?.alerts || {};
  const notify = al.notify || {};
  return {
    general: {
      institution: row?.institution || '',
      logo: row?.logo_url || null,
      timezone: row?.timezone || d.general.timezone,
      support_email: row?.support_email || '',
    },
    examDefaults: {
      duration_minutes: clamp(ed.duration_minutes, 5, 600, d.examDefaults.duration_minutes),
      webcam_proctoring: bool(ed.webcam_proctoring, d.examDefaults.webcam_proctoring),
      strict_tabs: bool(ed.strict_tabs, d.examDefaults.strict_tabs),
      availability: ed.availability === 'window' ? 'window' : 'anytime',
    },
    alerts: {
      cooldown_seconds: clamp(al.cooldown_seconds, 0, 300, d.alerts.cooldown_seconds),
      sound: bool(al.sound, d.alerts.sound),
      notify: Object.fromEntries(Object.entries(d.alerts.notify).map(([k, v]) => [k, bool(notify[k], v)])),
    },
  };
}

/** Page shape -> admin_save_settings_v1 payload. `logoUrl` overrides the draft's logo (after an upload). */
export function toSettingsPayload(s, logoUrl = s.general.logo) {
  return {
    institution: s.general.institution.trim(),
    logo_url: logoUrl || null,
    timezone: s.general.timezone,
    support_email: s.general.support_email.trim(),
    exam_defaults: { ...s.examDefaults },
    alerts: { cooldown_seconds: s.alerts.cooldown_seconds, sound: s.alerts.sound, notify: { ...s.alerts.notify } },
  };
}

/** admin_list_team_v1 row -> team member. */
export function mapTeamMember(row) {
  const email = row.email || '';
  return {
    id: row.kind === 'invite' ? `invite:${email}` : row.user_id,
    kind: row.kind === 'invite' ? 'invite' : 'admin',
    user_id: row.user_id || null,
    name: row.user_name || email.split('@')[0] || 'Admin',
    email,
    avatar: row.user_avatar || null,
    since: row.since || null,
    invited_by: row.invited_by_name || '',
    is_me: row.is_me === true,
  };
}

/** Storage path of a logo URL in the branding bucket, or null. */
export function brandingPath(url) {
  const m = String(url || '').match(/\/storage\/v1\/object\/public\/branding\/(.+)$/);
  return m ? decodeURIComponent(m[1].split('?')[0]) : null;
}

export const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/webp': 'webp' };
export const LOGO_MAX_BYTES = 1024 * 1024;

/** Why a file can't be the logo, or '' when it can. */
export function logoProblem(file) {
  if (!file) return 'Choose an image.';
  if (!LOGO_TYPES[file.type]) return 'Use a PNG, JPG, SVG or WebP image.';
  if (file.size > LOGO_MAX_BYTES) return 'The logo must be under 1 MB.';
  return '';
}
