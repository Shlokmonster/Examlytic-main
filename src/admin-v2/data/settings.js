/**
 * Admin v2 workspace settings + team (Supabase, migration 20261129001300).
 *
 *  - workspace_settings (one row, admin RLS read)   general, exam defaults, alerts
 *  - admin_save_settings_v1(settings)               validated save
 *  - Storage bucket `branding` (public read, admin write)   the logo
 *  - admin_list_team_v1 / admin_invite_admin_v1 / admin_cancel_invite_v1 / admin_remove_admin_v1
 *
 * The admin layout loads the settings once, so the synchronous readers below
 * (new exam defaults, support email, timezone, institution) see saved values.
 * Until then they return the built-in defaults.
 */
import supabase from '../../SupabaseClient';
import { DataError, db, rpc, run } from './db';
import { defineQuery, invalidate } from './useData';
import {
  LOGO_TYPES,
  SETTINGS_DEFAULTS,
  brandingPath,
  logoProblem,
  mapSettings,
  mapTeamMember,
  toSettingsPayload,
} from './mappers/settings';

export { logoProblem };

let latest = null; // last loaded / saved settings

export const getSettings = defineQuery(
  async function getSettings() {
    latest = mapSettings(await run(db.from('workspace_settings').select('*').single()));
    return latest;
  },
  { tags: ['settings'], ttlMs: 5 * 60_000 },
);

/** Upload a logo to the branding bucket. Resolves its public URL. */
async function uploadLogo(file) {
  const problem = logoProblem(file);
  if (problem) throw new DataError('invalid', problem);
  const path = `logo-${Date.now()}.${LOGO_TYPES[file.type]}`;
  const { error } = await supabase.storage.from('branding').upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new DataError('unknown', `Couldn't upload the logo. ${error.message || ''}`.trim(), error);
  return supabase.storage.from('branding').getPublicUrl(path).data.publicUrl;
}

/** The old logo file is removed after a successful save (best effort: a leftover file is harmless). */
function removeLogoFile(url) {
  const path = brandingPath(url);
  if (path) supabase.storage.from('branding').remove([path]).catch(() => {});
}

/**
 * Save settings. `logoFile` (a File) is uploaded first and becomes the logo.
 * Resolves the saved settings.
 */
export async function saveSettings(next, logoFile = null) {
  const previousLogo = latest?.general.logo || null;
  const logoUrl = logoFile ? await uploadLogo(logoFile) : next.general.logo;
  let saved;
  try {
    saved = mapSettings(await rpc('admin_save_settings_v1', { p_settings: toSettingsPayload(next, logoUrl) }));
  } catch (err) {
    if (logoFile) removeLogoFile(logoUrl); // don't leave the new upload behind
    throw err;
  }
  if (previousLogo && previousLogo !== saved.general.logo) removeLogoFile(previousLogo);
  latest = saved;
  invalidate('settings');
  return saved;
}

/* ---- Synchronous readers (built-in defaults until the settings load) ---- */

const current = () => latest || SETTINGS_DEFAULTS;
export const currentExamDefaults = () => ({ ...current().examDefaults });
export const currentSupportEmail = () => current().general.support_email;
export const currentTimezone = () => (latest ? latest.general.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone);
export const currentInstitution = () => current().general.institution;
export const currentAlertSettings = () => current().alerts;

/* ---- Team ---- */

export const listTeam = defineQuery(
  async function listTeam() {
    return ((await rpc('admin_list_team_v1')) || []).map(mapTeamMember);
  },
  { tags: ['team'] },
);

/**
 * Invite an admin by email. Resolves { status, name } where status is
 * 'invited' | 'promoted' | 'needs_confirm' (an existing student; call again
 * with promoteExisting) | 'already_admin'.
 */
export async function inviteAdmin(email, promoteExisting = false) {
  const result = await rpc('admin_invite_admin_v1', { p_email: email, p_promote_existing: promoteExisting });
  if (result?.status === 'invited' || result?.status === 'promoted') invalidate('team', 'students');
  return { status: result?.status, name: result?.name || email };
}

export async function cancelInvite(email) {
  await rpc('admin_cancel_invite_v1', { p_email: email });
  invalidate('team');
}

/** The admin becomes a student again. Not allowed for yourself or the last admin. */
export async function removeAdmin(userId) {
  await rpc('admin_remove_admin_v1', { p_user_id: userId });
  invalidate('team', 'students');
}
