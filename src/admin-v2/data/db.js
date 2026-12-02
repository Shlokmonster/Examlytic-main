/**
 * Shared Supabase access for the admin v2 data layer.
 *
 * - rpc(name, args) / run(query) unwrap Supabase's { data, error } and throw a
 *   DataError with a `kind`, so pages can show a clear message:
 *     missing_rpc  - the database migration for this feature isn't applied yet
 *     forbidden    - not an admin / blocked by a database rule
 *     not_found    - no matching row
 *     conflict     - unique value already taken (e.g. exam code)
 *     network      - offline / request failed
 *     invalid      - bad input; `message` is the database's explanation
 *     rule         - a database rule refused it; `message` explains why and
 *                    `rule` is its code (raised as 'CODE: message')
 *     unknown
 */
import supabase from '../../SupabaseClient';

export class DataError extends Error {
  constructor(kind, message, cause) {
    super(message);
    this.name = 'DataError';
    this.kind = kind;
    this.cause = cause;
  }
}

const FRIENDLY = {
  missing_rpc: 'This feature needs a database update that is not applied yet.',
  forbidden: "You don't have permission to do that.",
  not_found: 'Not found. It may have been removed.',
  conflict: 'That value is already in use.',
  network: "Couldn't reach the server. Check your connection and try again.",
  unknown: 'Something went wrong. Please try again.',
};

export function toDataError(error) {
  if (!error) return null;
  if (error instanceof DataError) return error;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  // A database rule ("NO_ELIGIBLE_STUDENTS: nobody can join ...") keeps its own explanation.
  const rule = code === 'P0001' ? msg.match(/^([A-Z][A-Z_]+):\s*(\S[\s\S]*)$/) : null;
  if (rule) {
    const out = new DataError('rule', rule[2].charAt(0).toUpperCase() + rule[2].slice(1), error);
    out.rule = rule[1];
    return out;
  }
  // Invalid input: the database message says what was wrong ("That is not an email address.").
  if (code === '22023' && msg) return new DataError('invalid', msg, error);
  let kind = 'unknown';
  if (code === 'PGRST202' || code === '42883' || /could not find the function/i.test(msg)) kind = 'missing_rpc';
  else if (code === '42501' || code === '401' || code === '403' || /permission denied|admin access required/i.test(msg)) kind = 'forbidden';
  else if (code === 'PGRST116') kind = 'not_found';
  else if (code === '23505') kind = 'conflict';
  else if (error instanceof TypeError || /failed to fetch|network/i.test(msg)) kind = 'network';
  return new DataError(kind, FRIENDLY[kind], error);
}

/** Call a Postgres function. Returns its data or throws DataError. */
export async function rpc(name, args) {
  let result;
  try {
    result = await supabase.rpc(name, args);
  } catch (err) {
    throw toDataError(err);
  }
  if (result.error) throw toDataError(result.error);
  return result.data;
}

/** Await a supabase query builder. Returns data or throws DataError. */
export async function run(query) {
  let result;
  try {
    result = await query;
  } catch (err) {
    throw toDataError(err);
  }
  if (result.error) throw toDataError(result.error);
  return result.data;
}

export const db = supabase;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

export async function currentUserId() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id ?? null;
}
