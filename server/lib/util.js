// India has one time zone and no daylight saving, so every "today" in the CRM
// is worked out with a fixed offset, wherever the server happens to run.
const IST = 5.5 * 3600_000;
export const DAY = 86400_000;

export const istDay = (d = new Date()) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
export const dayStart = (day) => new Date(`${day}T00:00:00.000+05:30`);
export const dayEnd = (day) => new Date(dayStart(day).getTime() + DAY);
export const todayStart = () => dayStart(istDay());
export const todayEnd = () => dayEnd(istDay());
export const addDays = (day, n) => istDay(new Date(dayStart(day).getTime() + n * DAY + 1000));
export const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(dayStart(s).getTime());

/**
 * A day in a filter: either a fixed date, or one counted from today — "today",
 * "-6d", "+30d". A saved filter has to keep meaning "the last 7 days" when it is
 * opened again a month later, so the counting is done when the filter runs, not
 * when it is saved.
 */
export function filterDay(v) {
  const s = str(v, 20);
  if (isDay(s)) return s;
  if (s === 'today') return istDay();
  const m = /^([+-]\d{1,4})d$/.exec(s);
  return m ? addDays(istDay(), Number(m[1])) : '';
}
export const isFilterDay = (s) => !!filterDay(s);
export const isId = (s) => /^[a-f\d]{24}$/i.test(String(s || ''));

export const fail = (status, message, extra) => Object.assign(new Error(message), { status, extra });
export const str = (v, max = 500) => (v === undefined || v === null || typeof v === 'object' ? '' : String(v).trim().slice(0, max));
export const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => str(x, 200)).filter(Boolean);
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A parsed date, or null when the value is not one. */
export function toDate(v) {
  if (!v || (typeof v === 'object' && !(v instanceof Date))) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The form of a phone number two records are compared on. Indian mobiles are
 * typed every way ("98765 43210", "+91…", "098…"), so they reduce to their last
 * ten digits. Anything too short to be a number gives '' and matches nobody.
 */
export function phoneKey(phone) {
  let d = String(phone ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length < 8 || /^(\d)\1+$/.test(d)) return '';
  return d;
}

export function emailKey(email) {
  const e = String(email ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}
