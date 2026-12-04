import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SETTINGS_DEFAULTS,
  brandingPath,
  logoProblem,
  mapSettings,
  mapTeamMember,
  toSettingsPayload,
} from '../src/admin-v2/data/mappers/settings.js';
import { withCooldown } from '../src/admin-v2/pages/live-monitor/helpers.js';
import { formatDateTime } from '../src/admin-v2/utils/time.js';
import { mapResultRow, resultCsvRows } from '../src/admin-v2/data/mappers/results.js';

describe('settings mapping', () => {
  const row = {
    institution: 'Sunrise School',
    logo_url: 'https://x.supabase.co/storage/v1/object/public/branding/logo-1.png',
    timezone: 'Europe/London',
    support_email: 'help@sunrise.edu',
    exam_defaults: { duration_minutes: 90, webcam_proctoring: false, strict_tabs: true, availability: 'window' },
    alerts: { cooldown_seconds: 45, sound: true, notify: { ai_flags: false, submissions: true } },
  };

  it('row -> page shape, filling missing values with defaults', () => {
    const s = mapSettings(row);
    assert.equal(s.general.logo, row.logo_url);
    assert.deepEqual(s.examDefaults, { duration_minutes: 90, webcam_proctoring: false, strict_tabs: true, availability: 'window' });
    assert.deepEqual(s.alerts.notify, { ai_flags: false, browser: true, disconnects: true, starting: true, submissions: true });
    assert.deepEqual(mapSettings(null), SETTINGS_DEFAULTS);
    assert.equal(mapSettings({ exam_defaults: { duration_minutes: 2 } }).examDefaults.duration_minutes, 5);
  });

  it('page shape -> save payload (trimmed; uploaded logo wins)', () => {
    const s = mapSettings(row);
    s.general.institution = '  Sunrise  ';
    const p = toSettingsPayload(s, 'https://x/storage/v1/object/public/branding/new.png');
    assert.equal(p.institution, 'Sunrise');
    assert.equal(p.logo_url, 'https://x/storage/v1/object/public/branding/new.png');
    assert.equal(toSettingsPayload(mapSettings({ ...row, logo_url: null })).logo_url, null);
    assert.equal('digest' in p.alerts, false); // email digest is hidden until email exists
  });

  it('logo checks and storage paths', () => {
    assert.equal(logoProblem({ type: 'image/png', size: 2048 }), '');
    assert.match(logoProblem({ type: 'image/gif', size: 10 }), /PNG/);
    assert.match(logoProblem({ type: 'image/png', size: 2 * 1024 * 1024 }), /1 MB/);
    assert.equal(brandingPath(row.logo_url), 'logo-1.png');
    assert.equal(brandingPath('https://elsewhere.example/logo.png'), null);
  });

  it('team members', () => {
    const admin = mapTeamMember({ kind: 'admin', user_id: 'u1', user_name: 'Asha', email: 'a@x.co', is_me: true });
    assert.deepEqual([admin.id, admin.kind, admin.is_me], ['u1', 'admin', true]);
    const invite = mapTeamMember({ kind: 'invite', user_id: null, email: 'new@x.co', invited_by_name: 'Asha' });
    assert.deepEqual([invite.id, invite.kind, invite.name, invite.invited_by], ['invite:new@x.co', 'invite', 'new', 'Asha']);
  });
});

describe('alert cooldown (Live Monitor)', () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 29, 10, 0, s)).toISOString();
  const alerts = [
    { id: '5', attempt_id: 'a', type: 'TAB_SWITCH', created_at: at(50) },
    { id: '4', attempt_id: 'b', type: 'TAB_SWITCH', created_at: at(20) },
    { id: '3', attempt_id: 'a', type: 'LOOKING_AWAY', created_at: at(15) },
    { id: '2', attempt_id: 'a', type: 'TAB_SWITCH', created_at: at(10) },
    { id: '1', attempt_id: 'a', type: 'TAB_SWITCH', created_at: at(0) },
  ];

  it('groups repeats of the same alert for the same student within the cooldown', () => {
    const shown = withCooldown(alerts, 30);
    // the group of 1 + 2 shows the newest (2, at 0:10)
    assert.deepEqual(shown.map((a) => [a.id, a.repeats]), [['5', 0], ['4', 0], ['3', 0], ['2', 1]]);
  });

  it('0 = off', () => {
    assert.equal(withCooldown(alerts, 0), alerts);
  });
});

describe('dates in the workspace timezone', () => {
  it('formats in the given zone, falls back on an unknown one', () => {
    assert.equal(formatDateTime('2026-11-29T20:30:00Z', 'Asia/Kolkata'), '2026-11-30 02:00');
    assert.equal(formatDateTime('2026-11-29T20:30:00Z', 'UTC'), '2026-11-29 20:30');
    assert.match(formatDateTime('2026-11-29T20:30:00Z', 'Mars/Olympus'), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(formatDateTime(null, 'UTC'), '');
  });

  it('results CSV uses it', () => {
    const [row] = resultCsvRows([mapResultRow({ attempt_id: 'x', started_at: '2026-11-29T20:00:00Z', submitted_at: '2026-11-29T20:30:00Z', score: 50 })], 'Asia/Kolkata');
    assert.equal(row.date, '2026-11-30 02:00');
  });
});

describe('alert cooldown shows the newest repeat (Phase 2)', () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 29, 10, 0, s)).toISOString();
  it('the group carries the newest id and time, moves to the top, and keeps when it began', () => {
    const shown = withCooldown([
      { id: '3', attempt_id: 'a', type: 'TAB_SWITCH', created_at: at(25) },
      { id: '2', attempt_id: 'b', type: 'LOOKING_AWAY', created_at: at(20) },
      { id: '1', attempt_id: 'a', type: 'TAB_SWITCH', created_at: at(0) },
    ], 30);
    assert.deepEqual(shown.map((a) => [a.id, a.repeats]), [['3', 1], ['2', 0]]);
    assert.equal(shown[0].created_at, at(25));
    assert.equal(shown[0].first_at, at(0));
  });
});
