/* ── Talking to the server ──────────────────────────────────────────────── */

const KEY = 'menler-crm-token';
export const getToken = () => localStorage.getItem(KEY);
export const setToken = (t) => (t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY));

async function request(path, { method = 'GET', body, raw } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }
  if (res.ok && raw) return res.blob();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') { setToken(null); window.dispatchEvent(new Event('signed-out')); }
    throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status, data });
  }
  return data;
}
export const api = {
  get: (p) => request(p),
  post: (p, body = {}) => request(p, { method: 'POST', body }),
  put: (p, body) => request(p, { method: 'PUT', body }),
  patch: (p, body) => request(p, { method: 'PATCH', body }),
  del: (p) => request(p, { method: 'DELETE' }),
  blob: (p) => request(p, { raw: true }),
  async download(p, name) {
    const url = URL.createObjectURL(await request(p, { raw: true }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
};

/** Any change to a lead, so the lists behind the panel can refresh themselves. */
export const leadChanged = () => window.dispatchEvent(new Event('lead-changed'));

export const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined && v !== null)).toString();

/* ── Dates: always India time, whatever the computer is set to ──────────── */

const TZ = 'Asia/Kolkata';
const DAY = 86400_000;
const IST = 5.5 * 3600_000;
export const istDay = (d = new Date()) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
export const dayStart = (day) => new Date(`${day}T00:00:00+05:30`);
export const addDays = (day, n) => istDay(dayStart(day).getTime() + n * DAY + 1000);

/**
 * A day in a filter is either a fixed date or one counted from today ("today",
 * "-6d"). The relative ones are what let a saved filter still mean "the last 7
 * days" a month after it was saved; the server works them out as it runs.
 */
export const relative = (v) => v === 'today' || /^[+-]\d{1,4}d$/.test(String(v || ''));
export const dayValue = (v) => {
  if (!v) return '';
  if (v === 'today') return istDay();
  const m = /^([+-]\d{1,4})d$/.exec(String(v));
  return m ? addDays(istDay(), Number(m[1])) : v;
};
const f = (opts) => { const x = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, ...opts }); return (d) => (d ? x.format(new Date(d)) : ''); };
export const fmtDate = f({ day: 'numeric', month: 'short', year: 'numeric' });
export const fmtShort = f({ day: 'numeric', month: 'short' });
export const fmtTime = f({ hour: 'numeric', minute: '2-digit' });
export const fmtWeekday = f({ weekday: 'short' });

/** How a filter's day reads on its chip: "today", "6 days ago", or the date. */
export function dayLabel(v) {
  if (!v) return '…';
  if (v === 'today') return 'today';
  const m = /^([+-])(\d{1,4})d$/.exec(String(v));
  if (m) return `${m[2]} ${m[2] === '1' ? 'day' : 'days'} ${m[1] === '-' ? 'ago' : 'ahead'}`;
  return fmtShort(`${v}T12:00:00+05:30`);
}
export const fmtMonth = f({ month: 'long', year: 'numeric' });

/** "Today, 4:30 pm", "Tomorrow, 11:00 am", "12 Dec, 5:00 pm" */
export function fmtWhen(d) {
  if (!d) return '';
  const gap = Math.round((dayStart(istDay(d)) - dayStart(istDay())) / DAY);
  const day = { 0: 'Today', 1: 'Tomorrow', [-1]: 'Yesterday' }[gap] || (istDay(d).slice(0, 4) === istDay().slice(0, 4) ? fmtShort(d) : fmtDate(d));
  return `${day}, ${fmtTime(d)}`;
}
export function ago(d) {
  if (!d) return '';
  const m = Math.max(0, (Date.now() - new Date(d)) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.floor(m)} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  if (m < 1440 * 30) return `${Math.floor(m / 1440)}d ago`;
  return fmtDate(d);
}
export const daysSince = (d) => (d ? Math.floor((Date.now() - new Date(d)) / DAY) : 0);
export const waitText = (min) => (min === null || min === undefined ? '–' : min < 1 ? 'under 1 min' : min < 60 ? `${Math.round(min)} min` : min < 1440 ? `${(min / 60).toFixed(1)} h` : `${(min / 1440).toFixed(1)} days`);

// For <input type="datetime-local">, which knows nothing about time zones.
export const toInput = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 16);
export const fromInput = (v) => (v ? new Date(`${v}:00+05:30`).toISOString() : '');
/** A time on a day relative to today, in India. */
export const at = (daysAhead, hour, minute = 0) => new Date(dayStart(addDays(istDay(), daysAhead)).getTime() + (hour * 60 + minute) * 60_000);

/* ── Small things ───────────────────────────────────────────────────────── */

export const num = (n) => Number(n || 0).toLocaleString('en-IN');
export const rupees = (n) => `₹${num(Math.round(n || 0))}`;
export const shortRupees = (n) => (n >= 1e7 ? `₹${+(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `₹${+(n / 1e5).toFixed(2)} L` : rupees(n));
export const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
export const nice = (s) => String(s || '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\b(ai|rag|utm|llm)\b/gi, (w) => w.toUpperCase());

export function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return d.length >= 10 ? d : '';
}
export const telLink = (phone) => (waNumber(phone) ? `tel:+${waNumber(phone)}` : undefined);

export function fillTemplate(body, lead, me, settings) {
  const campaign = lead.campaigns?.[lead.campaigns.length - 1];
  const course = settings.courses.find((c) => c.key === lead.program)?.label;
  const values = {
    first_name: String(lead.name || '').trim().split(/\s+/)[0] || 'there',
    name: lead.name || '',
    my_name: String(me.name || '').split(' ')[0],
    interest: course || (campaign ? `our "${nice(campaign)}" session` : 'our AI courses'),
    course: course || 'our AI courses',
    city: lead.city || '',
  };
  return body.replace(/\{(\w+)\}/g, (m, k) => values[k] ?? m);
}

/**
 * What usually happens next after a call, so most calls are logged in two taps.
 * The person can change every part of it before saving.
 */
export function suggestAfterCall(outcome, lead, settings) {
  const keys = settings.stages.map((s) => s.key);
  const early = lead.stage === 'created' || lead.stage === 'contacted' || lead.stage.startsWith('dnr');
  const has = (k) => (keys.includes(k) ? k : lead.stage);
  const hourNow = new Date(Date.now() + IST).getUTCHours();
  if (outcome === 'wrong_number') return { stage: has('invalid'), dueAt: null };
  if (outcome === 'connected') return { stage: early ? has('l1') : lead.stage, dueAt: at(1, 11) };
  if (outcome === 'call_back') return { stage: early ? has('contacted') : lead.stage, dueAt: hourNow < 16 ? new Date(Date.now() + 2 * 3600_000) : at(1, 11) };
  const dnrs = keys.filter((k) => k.startsWith('dnr'));
  if (!early || !dnrs.length) return { stage: lead.stage, dueAt: at(1, 11) };
  const next = Math.min(dnrs.indexOf(lead.stage) + 1, dnrs.length - 1);
  // First miss: later the same day. After that, give it longer each time.
  const dueAt = next === 0 ? (hourNow < 15 ? at(0, 18) : at(1, 11)) : at(next === 1 ? 1 : 2, next === 1 ? 18 : 12);
  return { stage: dnrs[next], dueAt };
}

export const OUTCOMES = [
  { key: 'connected', label: 'Connected', tone: 'good' },
  { key: 'no_answer', label: 'Did not answer', tone: 'wait' },
  { key: 'busy', label: 'Busy', tone: 'wait' },
  { key: 'switched_off', label: 'Switched off', tone: 'wait' },
  { key: 'call_back', label: 'Call back later', tone: 'wait' },
  { key: 'wrong_number', label: 'Wrong number', tone: 'bad' },
];
export const outcomeLabel = (k) => OUTCOMES.find((o) => o.key === k)?.label || '';

/** Reads a CSV, including quoted cells with commas and line breaks inside. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  const first = t.split('\n', 1)[0];
  const sep = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
