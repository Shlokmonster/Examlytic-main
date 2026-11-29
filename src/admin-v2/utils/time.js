/** "Just now", "5 min ago", "3 hr ago", "Yesterday", "4 days ago" */
export function relativeTime(iso, now = Date.now()) {
  const diff = now - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'Yesterday' : `${d} days ago`;
}

export const isToday = (iso) => new Date(iso).toDateString() === new Date().toDateString();

/**
 * "13:43" / "1:02:05" / "95" -> seconds. '' -> null (not given). Anything else -> NaN.
 * Minutes and seconds after the first part must be 0–59.
 */
export function parseClock(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  if (!/^\d{1,3}(:\d{1,2}){0,2}$/.test(value)) return NaN;
  const parts = value.split(':').map(Number);
  if (parts.slice(1).some((p) => p > 59)) return NaN;
  return parts.reduce((total, p) => total * 60 + p, 0);
}

/**
 * "2026-11-29 14:05" in the given IANA timezone (Settings → Timezone), for
 * exports. Falls back to the browser's timezone for an unknown zone.
 */
export function formatDateTime(iso, timeZone) {
  if (!iso) return '';
  const opts = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone }).formatToParts(new Date(iso));
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', opts).formatToParts(new Date(iso));
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
