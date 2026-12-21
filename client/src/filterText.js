// Turns a filter written in plain words into the same filters the buttons set:
//   "students from hyderabad last 7 days not assigned"
// Nothing is guessed silently: whatever was not understood is handed back.
import { addDays, dayStart, dayValue, istDay, nice } from './lib.js';

const FIXED = [
  ['owner', 'none', 'Not assigned', 'not assigned|unassigned|not yet assigned|nobody has|no owner|without owner|free leads'],
  ['contact', 'untouched', 'Not contacted yet', 'not contacted|never contacted|uncontacted|not called|never called|untouched|not called yet|not contacted yet'],
  ['contact', 'touched', 'Contacted', 'contacted|already contacted|already called'],
  ['work', 'student', 'Student', 'student|students'],
  ['work', 'graduate', 'Graduate', 'graduate|graduates|fresher|freshers'],
  ['work', 'tech', 'Working, tech', 'tech|tech professional|tech professionals|working in tech|engineers|engineer|developers|developer|software'],
  ['work', 'professional', 'Working, non-tech', 'non tech|non-tech|nontech|non tech professionals|non-tech professionals|working in non tech'],
  ['work', 'tech,professional', 'Working professional', 'working professional|working professionals|professional|professionals|working|employed|job holders'],
  ['work', 'owner', 'Business owner or freelancer', 'business owner|business owners|founder|founders|entrepreneur|entrepreneurs|freelancer|freelancers'],
  ['work', 'unknown', 'Profession not given', 'no profession|profession not given|no background'],
  ['origin', 'meta', 'Meta ads', 'meta|meta ads|meta ad|meta leads|facebook|facebook ads|fb|fb ads|instagram|instagram ads|insta|insta ads'],
  ['origin', 'google', 'Google ads', 'google|google ads|google ad|youtube ads'],
  ['origin', 'website', 'menler.in', 'menler.in|menler in|website|menler website|website leads|organic'],
  ['origin', 'other', 'Other sources', 'other sources|other source'],
  ['heat', 'hotwarm', 'Hot and warm', 'hot and warm|hot or warm|hot warm|warm and hot'],
  ['heat', 'hot', 'Hot', 'hot|hot leads'], ['heat', 'warm', 'Warm', 'warm|warm leads'], ['heat', 'cold', 'Cold', 'cold|cold leads'],
  ['paid', 'failed', 'Payment not finished', 'payment not finished|payment failed|failed payment|failed payments|incomplete payment|payment pending|pending payment'],
  ['paid', 'course', 'Paid for a course', 'paid for a course|paid for course|bought a course|course paid'],
  ['paid', 'none', 'Paid nothing', 'not paid|unpaid|paid nothing|no payment|never paid'],
  ['paid', 'any', 'Paid anything', 'paid|paid anything|paid something'],
  ['signups', '1', 'Signed up once', 'signed up once|one time'],
  ['signups', '2', 'Signed up 2 or more times', 'signed up 2 times|signed up twice|twice|signed up again|repeat|repeated|2+ times|2 or more times|signed up 2 or more times|signed up more than once|more than once|multiple times|signed up multiple times'],
  ['signups', '3', 'Signed up 3 or more times', 'signed up 3 times|3+ times|3 or more times|signed up 3 or more times|thrice'],
  ['calls', '0', 'No calls made', 'no calls|0 calls|zero calls'], ['calls', '1', '1 or 2 calls', '1 call|2 calls|1 or 2 calls|one call|two calls'], ['calls', '3', '3 or more calls', '3 calls|3+ calls|3 or more calls|many calls'],
  ['test', 'no', 'Did not take the aptitude test', 'no test|no aptitude test|did not take the test|did not take test|not taken test|test not taken'],
  ['test', 'yes', 'Took the aptitude test', 'aptitude test|aptitude|took test|took the test|took aptitude test|took the aptitude test|test taken'],
  ['reach', 'email', 'Email only', 'email only|only email|no phone|no phone number|without phone|no number|without number'],
  ['reach', 'phone', 'Has a phone number', 'has phone|with phone|has a phone number|with phone number|has number'],
  ['reach', 'abroad', 'Number outside India', 'abroad|outside india|foreign|nri|international'],
  ['followup', 'overdue', 'Follow-up overdue', 'overdue|follow up overdue|follow-up overdue|late follow ups|missed follow up|missed follow ups'],
  ['followup', 'today', 'Follow-up due today', 'follow up today|follow-up today|due today|follow ups today|follow up due today'],
  ['followup', 'none', 'No follow-up set', 'no follow up|no follow-up|without follow up|no follow ups'],
  ['stuck', '1', 'Stuck', 'stuck'],
  ['start', 'Immediately', 'Wants to start immediately', 'immediately|start immediately|wants to start immediately|want to start immediately|ready to start|start now|urgent'],
];
const FILLER = new Set('a an the all any and or also from in of on at to for by with who whose that which is are was were has have had their them they me my please show give get find list only lead leads people person persons guys those these came come coming signed up sign ups signup signups campaign campaigns page pages college colleges university city cities stage course courses looking but because wants want live lives living based assigned owner source sources ad ads did do be been'.split(' '));
const NEGATIVE = new Set(['not', 'no', 'except', 'without', 'excluding', 'exclude', 'excluded', 'other', 'non', "don't", "didn't", 'never']);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const COUNT = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fifteen: 15, thirty: 30 };

const clean = (s) => ` ${String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[–—]/g, '-').replace(/[,;:!?()"|&]+/g, ' ').replace(/\.(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim()} `;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How many single-letter slips apart two words are (a swap of neighbours counts as one). */
function slips(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/* ── Dates ──────────────────────────────────────────────────────────────── */

const pad = (n) => String(n).padStart(2, '0');
const valid = (s) => (Number.isNaN(dayStart(s).getTime()) || istDay(dayStart(s).getTime() + 1000) !== s ? '' : s);
const monthOf = (w) => MONTHS.indexOf(w.slice(0, 3)) + 1;
const monthEnd = (y, m) => addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`, -1);
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY = `(?:\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MON}(?: \\d{4})?|${MON} \\d{1,2}(?:st|nd|rd|th)?(?: \\d{4})?|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|today|yesterday)`;

function oneDay(text, today) {
  const t = text.trim();
  if (t === 'today') return today;
  if (t === 'yesterday') return addDays(today, -1);
  if (/^\d{4}-/.test(t)) return valid(t);
  const n = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(t); // day first, as written in India
  if (n) return valid(`${n[3].length === 2 ? `20${n[3]}` : n[3]}-${pad(n[2])}-${pad(n[1])}`);
  const m = monthOf(new RegExp(MON).exec(t)[0]);
  const d = /\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(t)[1];
  const given = /\b(\d{4})\b/.exec(t)?.[1];
  const year = Number(today.slice(0, 4));
  const day = valid(`${given || year}-${pad(m)}-${pad(d)}`);
  // "5 dec" typed in January means last December.
  return !given && day > today ? valid(`${year - 1}-${pad(m)}-${pad(d)}`) : day;
}

/** Finds one date or range. Returns { from, to, rest } or null. */
function dates(text, today) {
  const tries = [
    [new RegExp(` (?:between |from )?(${DAY}) (?:to|till|until|and|-) (${DAY}) `), (m) => [oneDay(m[1], today), oneDay(m[m.slice(2).findIndex((x) => x && x.length > 4 && new RegExp(`^${DAY}$`).test(x)) + 2], today)]],
    [/ (?:in |from |during )?(?:the )?(?:last|past|previous) (?:(\d{1,3}|a|one|two|three|four|five|six|seven|ten|fifteen|thirty) )?(day|week|month|year)s? /, (m) => {
      const n = m[1] ? COUNT[m[1]] || Number(m[1]) : 1;
      if (!m[1] && m[2] === 'month') { const [y, mo] = today.split('-').map(Number); const [yy, mm] = mo === 1 ? [y - 1, 12] : [y, mo - 1]; return [`${yy}-${pad(mm)}-01`, monthEnd(yy, mm)]; }
      // A rolling window is kept as an offset, so saving "last 7 days" and
      // opening it next month still means the 7 days before that day.
      return n ? [`${1 - n * { day: 1, week: 7, month: 30, year: 365 }[m[2]]}d`, 'today'] : null;
    }],
    [/ (?:this month) /, () => [`${today.slice(0, 7)}-01`, today]],
    [/ (?:this week) /, () => [addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)), today]],
    [new RegExp(` (?:since|after|from) (${DAY}) `), (m) => [oneDay(m[1], today), today]],
    [new RegExp(` (?:before|until|till|up to|upto) (${DAY}) `), (m) => ['', / before /.test(m[0]) ? addDays(oneDay(m[1], today), -1) : oneDay(m[1], today)]],
    [new RegExp(` (?:on )?(${DAY}) `), (m) => { const d = oneDay(m[1], today); return [d, d]; }],
    [new RegExp(` (?:in |from |during )?${MON}(?: (\\d{4}))? `), (m) => {
      const mo = monthOf(m[1]); let y = Number(m[2] || today.slice(0, 4));
      if (!m[2] && `${y}-${pad(mo)}-01` > today) y -= 1;
      return [`${y}-${pad(mo)}-01`, monthEnd(y, mo)];
    }],
  ];
  for (const [re, read] of tries) {
    const m = re.exec(text);
    const r = m && read(m);
    if (r && (r[0] || r[1])) {
      const [from, to] = r[0] && r[1] && r[0] > r[1] ? [r[1], r[0]] : r;
      return { from, to, rest: `${text.slice(0, m.index)} ~ ${text.slice(m.index + m[0].length)}` };
    }
  }
  return null;
}

/* ── Reading it ─────────────────────────────────────────────────────────── */

/**
 * `ctx`: { settings, users, facets }, the same lists the filter buttons use.
 * Returns { filters, understood: [label], unknown: [words], negative: bool }.
 */
export function readFilter(input, { settings, users = [], facets = {} }, today = istDay()) {
  const filters = {};
  const understood = [];
  const add = (key, value, label) => {
    const many = ['owner', 'stage', 'work', 'city', 'college', 'campaign', 'program', 'source', 'utm_source', 'utm_campaign', 'tag', 'start', 'funding', 'lostReason'].includes(key);
    if (key === 'heat' && filters.heat && filters.heat !== value) value = [filters.heat, value].includes('cold') ? value : 'hotwarm';
    const had = many && filters[key] ? filters[key].split(',') : [];
    filters[key] = many ? [...new Set([...had, ...value.split(',')])].join(',') : value;
    understood.push({ key, label });
  };

  // Anything in quotes, a phone number or an email is looked for as it is.
  let raw = String(input || '');
  const exact = /"([^"]+)"|([^\s@]+@[^\s@]+\.[^\s@]+)|((?:\+?\d[\s-]?){10,13})(?!\d)/.exec(raw);
  if (exact) { const q = (exact[1] || exact[2] || exact[3]).trim(); filters.q = q; understood.push({ key: 'q', label: `“${q}”` }); raw = raw.replace(exact[0], ' , '); }

  let text = clean(raw).replace(/ (?:leads|people|students) named /, ' named ').replace(/ interested in /, ' ~ ');
  const name = / (?:named|name is|called) ([a-z][a-z.']*(?: [a-z][a-z.']*)?) $/.exec(text);
  if (name && !filters.q) { filters.q = name[1]; understood.push({ key: 'q', label: `“${name[1]}”` }); text = `${text.slice(0, name.index)} `; }

  // Every phrase we know, longest first, so "hot and warm" beats "hot". A few
  // people type their college as their city: the use most people mean wins.
  const words = [];
  const put = (phrase, key, value, label, rank, n = 0) => { const p = clean(phrase).trim(); if (p.length > 1 && !p.split(' ').every((w) => FILLER.has(w))) words.push({ p, key, value, label, rank, n }); };
  for (const [key, value, label, phrases] of FIXED) for (const p of phrases.split('|')) put(p, key, value, label, 0);
  for (const s of settings.stages) { put(s.label, 'stage', s.key, s.label, 1); put(s.label.replace(/\s*\(.*\)/, ''), 'stage', s.key, s.label, 1); put(/\((.+)\)/.exec(s.label)?.[1] || '', 'stage', s.key, s.label, 1); put(s.label.replace(/^.* - /, ''), 'stage', s.key, s.label, 1); }
  const dnr = settings.stages.filter((s) => /dnr/i.test(s.label));
  if (dnr.length) for (const p of ['dnr', 'did not respond', 'not responding', 'no answer', 'not picking', 'not picked']) put(p, 'stage', dnr.map((s) => s.key).join(','), dnr.length === 1 ? dnr[0].label : 'Any DNR stage', 1);
  const lost = settings.stages.find((s) => s.kind === 'lost');
  if (lost) put('lost', 'stage', lost.key, lost.label, 1);
  for (const c of settings.courses) { put(c.label, 'program', c.key, c.label, 1); put(c.key, 'program', c.key, c.label, 1); }
  for (const r of settings.lostReasons || []) put(r, 'lostReason', r, `Lost because: ${r}`, 2);
  for (const u of users) {
    const first = u.name.split(' ')[0];
    const full = u.name.toLowerCase();
    put(u.name, 'owner', u.id, `With ${u.name}`, 1);
    const alone = users.filter((x) => x.name.toLowerCase().split(' ')[0] === first.toLowerCase()).length === 1;
    for (const n of alone && first.toLowerCase() !== full ? [full, first] : [full]) for (const lead of ['assigned to', 'owned by', 'owner', 'with']) put(`${lead} ${n}`, 'owner', u.id, `With ${u.name}`, 1);
  }
  for (const x of facets.city || []) if (x.value.length > 2) put(x.value, 'city', x.value, `City: ${x.label || nice(x.value)}`, 2, x.n);
  for (const x of facets.college || []) if (x.value.length > 2 && !x.value.includes(',')) put(x.value, 'college', x.value, `College: ${x.label || x.value}`, 2, x.n);
  for (const x of facets.campaign || []) { put(x.value, 'campaign', x.value, nice(x.value), 2); put(nice(x.value), 'campaign', x.value, nice(x.value), 2); }
  for (const k of ['utm_campaign', 'utm_source', 'tag', 'start', 'funding', 'source']) for (const x of facets[k] || []) if (!x.value.includes(',')) { put(x.value, k, x.value, k === 'tag' ? `Tag: ${x.value}` : k === 'source' ? nice(x.value) : x.value, 3); if (k === 'source') put(nice(x.value), k, x.value, nice(x.value), 3); }
  for (const [alias, city] of [['bengaluru', 'bangalore'], ['new delhi', 'delhi'], ['bombay', 'mumbai'], ['gurgaon', 'gurugram'], ['calcutta', 'kolkata'], ['madras', 'chennai']]) if ((facets.city || []).some((c) => c.value === city)) put(alias, 'city', city, `City: ${nice(city)}`, 2);
  words.sort((a, b) => b.p.length - a.p.length || a.rank - b.rank || b.n - a.n);

  const eat = () => {
    for (const w of words) {
      const at = text.indexOf(` ${w.p} `);
      if (at < 0) continue;
      if (w.key === 'city' && / (?:not|except|excluding|without)(?: from| in)? $/.test(`${text.slice(0, at)} `)) continue; // reported as "not", below
      add(w.key, w.value, w.label);
      text = `${text.slice(0, at)} ~ ${text.slice(at + w.p.length + 2)}`.replace(/\s+/g, ' ');
      return true;
    }
    return false;
  };
  // Phrases first where they hold a date word ("follow up today"), then dates, then the rest.
  for (const w of words) if (w.key === 'followup' && text.includes(` ${w.p} `)) { add(w.key, w.value, w.label); text = text.replace(` ${w.p} `, ' ~ '); break; }
  const d = dates(text, today);
  if (d) {
    Object.assign(filters, { from: d.from, to: d.to });
    const say = (v) => { const x = dayValue(v); return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: x.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric', timeZone: 'Asia/Kolkata' }).format(dayStart(x)); };
    // A rolling window is described as one, not as the two dates it happens to mean today.
    const back = /^-(\d+)d$/.exec(d.from || '');
    const label = back && d.to === 'today' ? `Came in the last ${Number(back[1]) + 1} days`
      : d.from === d.to ? `Came in ${say(d.from)}`
        : !d.from ? `Came in up to ${say(d.to)}` : `Came in ${say(d.from)} to ${say(d.to)}`;
    understood.push({ key: 'from', label });
    text = d.rest.replace(/\s+/g, ' ');
  }
  while (eat()) { /* until nothing more is recognised */ }

  const unknown = [];
  let negative = false;
  // What is left, in runs of words that were next to each other.
  for (const run of text.split('~')) {
    const left = run.trim().split(' ').filter(Boolean);
    if (left.some((w) => NEGATIVE.has(w))) negative = true;
    const rest = left.filter((w) => !FILLER.has(w) && !NEGATIVE.has(w) && w !== '-' && w !== '+');
    if (!rest.length) continue;
    const phrase = rest.join(' ');
    // Part of a campaign, ad or college name: "portfolio", "rag", "iit".
    const part = new RegExp(`(^|[^a-z0-9])${esc(phrase)}($|[^a-z0-9])`);
    const hit = phrase.length > 2 && [['campaign', 'Campaign'], ['college', 'College'], ['utm_campaign', 'Ad or message']].map(([k, l]) => [k, l, (facets[k] || []).filter((x) => !x.value.includes(',') && part.test(nice(x.value).toLowerCase())).slice(0, 40)]).find(([, , rows]) => rows.length);
    if (hit) { add(hit[0], hit[2].map((x) => x.value).join(','), hit[2].length === 1 ? `${hit[1]}: ${nice(hit[2][0].value)}` : `${hit[1]}: ${hit[2].length} with “${phrase}”`); continue; }
    // A small spelling slip: "hyderbad", "studnet".
    for (const w of rest) {
      const close = w.length < 5 ? [] : words.filter((x) => (x.rank === 0 || x.key === 'city') && !x.p.includes(' ') && x.p.length >= 5 && x.p[0] === w[0]).map((x) => ({ x, n: slips(w, x.p) })).filter((c) => c.n <= (w.length >= 8 ? 2 : 1)).sort((a, b) => a.n - b.n);
      if (close.length) add(close[0].x.key, close[0].x.value, close[0].x.label); else unknown.push(w);
    }
  }
  return { filters, understood: [...new Map(understood.map((u) => [u.label, u])).values()].map((u) => u.label), unknown, negative };
}
