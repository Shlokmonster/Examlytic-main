/**
 * Admin v2 Students page data layer (Supabase).
 *
 * Reads (admin-only RPCs, migration 20261129000700_students_profile.sql):
 *  - admin_list_students_v1(types)      one row per student (role = 'student'):
 *                                       exams taken, average %, integrity, 30-day flags,
 *                                       last active, live / active / inactive
 *  - admin_students_overview_v1(types)  stat cards (with 30-day changes) + top violations
 *  - admin_list_pending_students_v1()   students imported but not signed in yet
 *  - users (id, class_name, roll_no)    light roster lookup, admin RLS
 * Writes:
 *  - admin_update_roster_v1(rows)       name / class / roll number, one student or a CSV
 *                                       import; new emails become "Not signed in yet"
 *  - admin_update_pending_email_v1 / admin_remove_pending_student_v1
 * Migrations 20261129000700_students_profile.sql, 20261129000900_roster_exam_access.sql
 *
 * Event types come from ../utils/alerts, the same list the Review Queue and
 * Live Monitor use, so every page counts the same flags.
 */
import { ALERT_TYPES } from '../utils/alerts';
import { db, rpc, run } from './db';
import { defineQuery, fetchCached, invalidate } from './useData';
import {
  integrityBands,
  mapPendingStudent,
  mapStudent,
  mapStudentStats,
  mapViolations,
  topPerformers,
} from './mappers/students';
import { pctChange } from './mappers/exams';

const ALERT_KEYS = Object.keys(ALERT_TYPES);
const TAGS = ['students', 'attempts'];

const listPendingStudents = defineQuery(
  async function listPendingStudents() {
    return ((await rpc('admin_list_pending_students_v1')) || []).map(mapPendingStudent);
  },
  { tags: ['students'] },
);

/** Signed-in students, then the ones imported but not signed in yet (`pending: true`). */
export const listStudents = defineQuery(
  async function listStudents() {
    const [rows, pending] = await Promise.all([
      rpc('admin_list_students_v1', { p_types: ALERT_KEYS }),
      fetchCached(listPendingStudents),
    ]);
    return [...(rows || []).map(mapStudent), ...pending];
  },
  { tags: TAGS },
);

const getStudentsOverview = defineQuery(
  async function getStudentsOverview() {
    return rpc('admin_students_overview_v1', { p_types: ALERT_KEYS });
  },
  { tags: TAGS, ttlMs: 60_000 },
);

/** Stat cards. "Total Students" also counts students imported but not signed in yet. */
export const getStudentStats = defineQuery(
  async () => {
    const [overview, pending] = await Promise.all([fetchCached(getStudentsOverview), fetchCached(listPendingStudents)]);
    const stats = mapStudentStats(overview);
    const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const total = stats.total.value + pending.length;
    const totalBefore =
      (Number(overview?.total_students_30d_ago) || 0) + pending.filter((p) => new Date(p.created_at).getTime() < monthAgo).length;
    return { ...stats, total: { value: total, changePct: pctChange(total, totalBefore) } };
  },
  { tags: TAGS },
);
// The other widgets share the requests above through the cache.
export const getTopViolations = defineQuery(async () => mapViolations((await fetchCached(getStudentsOverview))?.violations), { tags: TAGS });
export const getIntegrityOverview = defineQuery(async () => integrityBands(await fetchCached(listStudents)), { tags: TAGS });
export const getTopPerformers = defineQuery(async () => topPerformers(await fetchCached(listStudents)), { tags: TAGS });

/** Student id -> { class_name, roll_no }, for pages that show students outside this one. */
export const getRoster = defineQuery(
  async function getRoster() {
    const rows = await run(db.from('users').select('id, class_name, roll_no').eq('role', 'student'));
    return new Map((rows || []).map((r) => [r.id, { class_name: r.class_name || '', roll_no: r.roll_no || '' }]));
  },
  { tags: ['students'], ttlMs: 60_000 },
);

/**
 * Save name / class / roll number.
 * rows: [{ id | email, user_name?, class_name?, roll_no? }]; a missing key keeps
 * the value, '' clears class / roll. An email nobody signed in with yet creates
 * a "Not signed in yet" student.
 * Returns { updated, created, unmatched: [email or id] } (unmatched: admins, invalid emails).
 */
export async function updateRoster(rows) {
  const result = await rpc('admin_update_roster_v1', { p_rows: rows });
  invalidate('students');
  return {
    updated: Number(result?.updated) || 0,
    created: Number(result?.created) || 0,
    unmatched: Array.isArray(result?.unmatched) ? result.unmatched : [],
  };
}

/** Fix the email of a student who hasn't signed in yet. Resolves the saved (lowercase) email. */
export async function updatePendingEmail(email, newEmail) {
  const result = await rpc('admin_update_pending_email_v1', { p_email: email, p_new_email: newEmail });
  invalidate('students', 'exam-access');
  return result?.email || newEmail.trim().toLowerCase();
}

/** Remove a student who hasn't signed in yet (they have no exams). */
export async function removePendingStudent(email) {
  await rpc('admin_remove_pending_student_v1', { p_email: email });
  invalidate('students', 'exam-access');
}
