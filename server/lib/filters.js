import mongoose from 'mongoose';
import { DAY, dayEnd, dayStart, escapeRe, filterDay, isId, list, phoneKey, str, todayEnd, todayStart } from './util.js';
import { stagesOfKind } from './settings.js';

const DATE_FIELDS = ['createdAt', 'lastRegisteredAt', 'assignedAt', 'lastContactedAt', 'stageChangedAt', 'wonAt', 'nextFollowUpAt'];
export const HOT = 60;
export const WARM = 30;

/* Where a lead came from, for the switch above the list. Each lead is in exactly
 * one group, so the counts add up. Someone who ever signed up through an ad
 * counts as that ad's lead, even if they also came to the website directly.
 * An ad is a paid link ("facebook / paid_social"), or a form filled in on the
 * platform itself and sent to us ("in:" sign-ups). Unpaid posts are not ads. */
const META = /^(facebook|fb|instagram|ig|meta|messenger|msg|audience_network|an)([ _-]?ads?)?$/i;
const GOOGLE = /^(google|adwords|youtube|yt)([ _-]?ads?)?$/i;
const PAID = /paid|cpc|ppc|cpm|display|^ads?$/i;
const NAMED_AD = /[ _-]ads?$|^adwords$/i;
const adFrom = (platform) => ({
  registrations: { $elemMatch: { $and: [
    ...(platform ? [{ utm_source: platform }] : []),
    { $or: [{ utm_medium: PAID }, { utm_source: NAMED_AD }, ...(platform ? [{ ref: /^in:/ }] : [])] },
  ] } },
});
const not = (...conditions) => ({ $nor: conditions });
const isMeta = adFrom(META);
const isGoogle = { $and: [adFrom(GOOGLE), not(isMeta)] };
const isSite = { $and: [{ channel: 'website' }, not(isMeta, adFrom(GOOGLE), adFrom(null))] };
export const ORIGINS = { website: isSite, meta: isMeta, google: isGoogle, other: not(isMeta, isGoogle, isSite) };

/* What people do, from the many ways the forms have worded it over time. Checked
 * in this order; each person is in the first group that fits. */
const WORK = [
  ['student', /^student/i],
  ['graduate', /^(graduate|phd)/i],
  ['owner', /business owner|^founder$|freelanc/i],
  ['tech', /^(working professional \()?(tech|engineering|software|it|analyst|data.*)\)?$/i],
  ['professional', /^working professional|^(marketing|program|product|operations|finance|founder's office|human)/i],
];
const work = (key) => {
  if (key === 'unknown') return { background: { $in: ['', null] } };
  const i = WORK.findIndex(([k]) => k === key);
  const before = (i < 0 ? WORK : WORK.slice(0, i)).map(([, re]) => ({ background: re }));
  return { $and: [{ background: i < 0 ? { $nin: ['', null] } : WORK[i][1] }, ...(before.length ? [not(...before)] : [])] };
};

// One city, several names. "Pune, Maharashtra" and "PUNE" are both Pune.
const CITY = { bengaluru: 'bangalore', banglore: 'bangalore', 'new delhi': 'delhi', bombay: 'mumbai', gurgaon: 'gurugram', calcutta: 'kolkata', madras: 'chennai' };
export const cityKey = (c) => { const k = String(c || '').split(',')[0].trim().toLowerCase(); return CITY[k] || k; };
const cityMatch = (key) => ({ city: new RegExp(`^\\s*(${[key, ...Object.keys(CITY).filter((k) => CITY[k] === key)].map(escapeRe).join('|')})\\s*(,.*)?$`, 'i') });

/* ── Finer conditions ───────────────────────────────────────────────────── */

// Groups joined by "and" or "or": [['and', [['campaign', 'contains', 'rag'], …]], …]. Every group must hold.
export const MORE_FIELDS = ['campaign', 'city', 'source', 'utm_source', 'utm_medium', 'utm_campaign', 'background', 'college', 'attended'];
export const MORE_OPS = ['contains', 'not_contains', 'is', 'is_not', 'empty', 'not_empty', 'gte', 'lte'];
export function readMore(text) {
  try {
    const groups = JSON.parse(String(text || '[]'));
    return (Array.isArray(groups) ? groups : []).slice(0, 10).map((g) => [g?.[0] === 'or' ? 'or' : 'and', (Array.isArray(g?.[1]) ? g[1] : []).slice(0, 20).map((c) => (Array.isArray(c) ? c : []).slice(0, 3).map((x) => str(x, 200)))]).filter(([, c]) => c.length);
  } catch { return []; }
}
function condition([field, op, value = ''], settings) {
  const own = (settings.fields || []).find((f) => f.key === field);
  if ((!MORE_FIELDS.includes(field) && !own) || !MORE_OPS.includes(op)) return null;
  if (!['empty', 'not_empty'].includes(op) && !value) return null;
  if (field === 'attended' || ['gte', 'lte'].includes(op)) {
    const n = Number(value);
    if (field !== 'attended') return !Number.isFinite(n) ? null : { $expr: { [`$${op}`]: [{ $convert: { input: `$${own ? `custom.${field}` : field}`, to: 'double', onError: op === 'gte' ? -Infinity : Infinity, onNull: op === 'gte' ? -Infinity : Infinity } }, n] } };
    if (op === 'empty' || op === 'not_empty') return { attendedCount: op === 'empty' ? { $not: { $gt: 0 } } : { $gt: 0 } };
    if (!Number.isFinite(n)) return null;
    // Leads from before this was counted have nothing here, which means none.
    if (op === 'gte') return n > 0 ? { attendedCount: { $gte: n } } : {};
    if (op === 'lte') return { attendedCount: { $not: { $gt: n } } };
    const is = n ? { attendedCount: n } : { attendedCount: { $not: { $gt: 0 } } };
    return op === 'is' ? is : not(is);
  }
  // A campaign is written "Build your first RAG app" in one place and "build-your-first-rag-app" in another.
  const paths = own ? [`custom.${field}`] : field === 'campaign' ? ['campaigns', 'registrations.label'] : [field];
  const words = field === 'campaign' ? value.trim().split(/[\s_-]+/).filter(Boolean).map(escapeRe).join('[\\s_-]+') : escapeRe(value.trim());
  const any = (v) => ({ $or: paths.map((p) => ({ [p]: v })) });
  const none = field === 'campaign' ? { 'campaigns.0': { $exists: false } } : { [paths[0]]: { $in: ['', null] } };
  return {
    contains: () => any(new RegExp(words, 'i')), not_contains: () => not(...paths.map((p) => ({ [p]: new RegExp(words, 'i') }))),
    is: () => any(new RegExp(`^\\s*${words}\\s*$`, 'i')), is_not: () => not(...paths.map((p) => ({ [p]: new RegExp(`^\\s*${words}\\s*$`, 'i') }))),
    empty: () => none, not_empty: () => not(none),
  }[op]();
}

/** Turns the filter bar into a Mongo query. The list, board, export and bulk actions all use this one. */
export function leadFilter(q = {}, settings) {
  const and = [];
  const inList = (field, key = field) => { const v = list(q[key]); if (v.length) and.push({ [field]: { $in: v } }); };
  for (const f of ['stage', 'source', 'utm_source', 'channel', 'program', 'lostReason', 'utm_campaign']) inList(f);
  const anyOf = (key, make) => { const v = list(q[key]).map(make); if (v.length) and.push({ $or: v }); };
  anyOf('work', work);
  anyOf('city', (c) => cityMatch(cityKey(c)));
  anyOf('college', (c) => ({ college: new RegExp(`^\\s*${escapeRe(c)}\\s*$`, 'i') }));
  anyOf('start', (v) => ({ 'registrations.answers.timeline': v }));
  anyOf('funding', (v) => ({ 'registrations.answers.funding': v }));
  inList('campaigns', 'campaign');
  inList('tags', 'tag');

  if (Object.hasOwn(ORIGINS, str(q.origin))) and.push(ORIGINS[str(q.origin)]);

  const owners = list(q.owner);
  if (owners.length) and.push({ owner: { $in: owners.map((o) => (isId(o) ? new mongoose.Types.ObjectId(o) : null)) } });

  const field = DATE_FIELDS.includes(q.dateField) ? q.dateField : 'createdAt';
  const range = {};
  const from = filterDay(q.from);
  const to = filterDay(q.to);
  if (from) range.$gte = dayStart(from);
  if (to) range.$lt = dayEnd(to);
  if (Object.keys(range).length) and.push({ [field]: range });

  const open = stagesOfKind(settings, 'open');
  if (q.followup === 'overdue') and.push({ nextFollowUpAt: { $ne: null, $lt: new Date() } });
  if (q.followup === 'today') and.push({ nextFollowUpAt: { $gte: todayStart(), $lt: todayEnd() } });
  if (q.followup === 'upcoming') and.push({ nextFollowUpAt: { $gte: todayEnd() } });
  if (q.followup === 'none') and.push({ nextFollowUpAt: null, stage: { $in: open } });

  if (q.heat === 'hotwarm') and.push({ score: { $gte: WARM } });
  if (q.heat === 'hot') and.push({ score: { $gte: HOT } });
  if (q.heat === 'warm') and.push({ score: { $gte: WARM, $lt: HOT } });
  if (q.heat === 'cold') and.push({ score: { $lt: WARM } });

  if (q.paid === 'course') and.push({ paidCourse: { $gt: 0 } });
  if (q.paid === 'any') and.push({ paidTotal: { $gt: 0 } });
  if (q.paid === 'none') and.push({ paidTotal: { $lte: 0 } });
  if (q.paid === 'failed') and.push({ paymentFailedAt: { $ne: null } });

  if (q.signups === '1') and.push({ 'registrations.1': { $exists: false } });
  if (q.signups === '2') and.push({ 'registrations.1': { $exists: true } });
  if (q.signups === '3') and.push({ 'registrations.2': { $exists: true } });

  if (q.calls === '0') and.push({ callCount: { $lte: 0 } });
  if (q.calls === '1') and.push({ callCount: { $gte: 1, $lte: 2 } });
  if (q.calls === '3') and.push({ callCount: { $gte: 3 } });

  if (q.test === 'yes') and.push({ reportUrl: { $nin: ['', null] } });
  if (q.test === 'no') and.push({ reportUrl: { $in: ['', null] } });

  if (q.reach === 'phone') and.push({ phoneKey: { $ne: '' } });
  if (q.reach === 'email') and.push({ phoneKey: '' });
  if (q.reach === 'abroad') and.push({ phoneKey: { $ne: '', $not: /^[6-9]\d{9}$/ } });

  if (q.contact === 'untouched') and.push({ firstContactedAt: null, stage: { $in: open } });
  if (q.contact === 'touched') and.push({ firstContactedAt: { $ne: null } });
  if (q.stuck === '1') {
    const stages = settings.stages.filter((s) => s.kind === 'open' && s.stale > 0);
    and.push({ $or: stages.map((s) => ({ stage: s.key, stageChangedAt: { $lt: new Date(Date.now() - s.stale * DAY) } })) });
  }

  for (const [join, rows] of readMore(q.more)) {
    const c = rows.map((r) => condition(r, settings)).filter(Boolean);
    if (c.length) and.push({ [`$${join}`]: c });
  }

  const text = str(q.q, 100);
  if (text) {
    const or = [{ name: { $regex: escapeRe(text), $options: 'i' } }];
    const digits = text.replace(/\D/g, '');
    if (digits.length >= 4 && !/[a-z]/i.test(text)) or.push({ phoneKey: { $regex: escapeRe(phoneKey(text) || digits) } });
    if (/[a-z@]/i.test(text)) or.push({ emailKey: { $regex: escapeRe(text.toLowerCase()) } });
    and.push({ $or: or });
  }
  return and.length ? { $and: and } : {};
}
