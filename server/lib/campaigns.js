import { Campaign, CampaignPerson, Config, Lead, Message, User, notify } from './models.js';
import { compose, deliver, hydrate, valuesFor } from './journeys.js';
import { leadFilter } from './filters.js';
import { log } from './leads.js';
import { getSettings } from './settings.js';
import { DAY } from './util.js';

const MIN = 60_000;
const TICK = 10_000;
const LEASE = 5 * MIN;
/** What Meta charges for one message in India, before 18% GST. */
export const PRICE = { MARKETING: 0.8631, UTILITY: 0.115, AUTHENTICATION: 0.115 };
/** Nobody is sent a promotion at night. */
export const goodHour = (now) => { const h = new Date(now + 5.5 * 3600_000).getUTCHours(); return h >= 8 && h < 21; };
// Trouble with the account or the template, not with one person: carrying on would fail for everybody.
const STOPS = [131048, 368, 131031, 131042, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 190, 10, 200, 401, 403];

/** Who a campaign would go to, and who is left out and why. */
export async function audience(c, settings) {
  const contact = c.channel === 'email' ? 'emailKey' : 'phoneKey';
  const base = { $and: [{ deletedAt: null }, leadFilter(c.filters, settings)] };
  const can = { $and: [base, { optIn: true, [contact]: { $ne: '' } }, ...(c.options?.skipPaid ? [{ paidCourse: { $lte: 0 } }] : [])] };
  const gap = Number(c.options?.gapDays) || 0;
  const recent = gap ? await Message.distinct('lead', { dir: 'out', channel: c.channel, status: { $ne: 'failed' }, 'from.kind': 'campaign', at: { $gte: new Date(Date.now() - gap * DAY) } }) : [];
  return { base, can, contact, match: recent.length ? { $and: [can, { _id: { $nin: recent } }] } : can };
}
export async function counts(c, settings) {
  const { base, can, contact, match } = await audience(c, settings);
  const n = (q) => Lead.countDocuments(q);
  const [total, optedOut, noContact, able, send] = await Promise.all([n(base), n({ $and: [base, { optIn: false }] }), n({ $and: [base, { optIn: true, [contact]: '' }] }), n(can), n(match)]);
  const each = c.channel === 'whatsapp' ? PRICE[c.data?.category] ?? PRICE.MARKETING : 0;
  return { total, optedOut, noContact, paid: total - optedOut - noContact - able, recent: able - send, send, cost: Math.round(send * each * 1.18) };
}

async function pause(c, why) {
  const r = await Campaign.updateOne({ _id: c._id, status: 'sending' }, { $set: { status: 'paused', why } });
  if (!r.modifiedCount) return;
  const admins = await User.find({ role: 'admin', active: true }).select('_id').lean();
  await Promise.all(admins.map((a) => notify(a._id, 'campaign', `“${c.name}” paused itself: ${why}`)));
}

/** Fixes the list of people, then starts. If the server stops half way, it is simply done again: nobody is added twice. */
async function start(c, settings) {
  const { match } = await audience(c, settings);
  let part = [];
  const put = async () => {
    if (part.length) await CampaignPerson.insertMany(part, { ordered: false }).catch((err) => { if (err.code !== 11000) throw err; });
    part = [];
  };
  for await (const l of Lead.find(match).select('_id').lean().cursor()) { part.push({ campaign: c._id, lead: l._id }); if (part.length >= 1000) await put(); }
  await put();
  const total = await CampaignPerson.countDocuments({ campaign: c._id });
  await Campaign.updateOne({ _id: c._id, status: 'scheduled' }, { $set: { status: 'sending', startedAt: new Date(), total } });
}

async function send(c, person, node, settings) {
  // Claimed first, then sent, so a restart never sends it twice.
  const mine = await CampaignPerson.updateOne({ _id: person._id, status: 'queued' }, { $set: { status: 'sending', at: new Date() } });
  if (!mine.modifiedCount) return true;
  const end = (status, text = '') => CampaignPerson.updateOne({ _id: person._id }, { $set: { status, text, at: new Date() } });
  const lead = await Lead.findById(person.lead).lean();
  if (!lead || lead.deletedAt) { await end('skipped', 'The lead was deleted'); return true; }
  if (c.options?.skipPaid && lead.paidCourse > 0) { await end('skipped', 'They paid for a course'); return true; }
  const m = compose(node, lead, valuesFor(lead, {}, {}, settings));
  if (m.error) { await end('skipped', m.error); return true; }
  try {
    await deliver(node, m, lead._id, { from: { kind: 'campaign', id: String(c._id) }, bulk: true });
  } catch (err) {
    if (STOPS.includes(err.code) || /not connected/.test(err.message)) {
      await CampaignPerson.updateOne({ _id: person._id }, { $set: { status: 'queued', at: null } });
      // It never went out, so it must not be counted as one that failed for this person.
      await Message.deleteOne({ lead: lead._id, 'from.id': String(c._id), dir: 'out', status: 'failed' });
      await pause(c, err.message);
      return false;
    }
    if (err.retry && person.tries < 5) { await CampaignPerson.updateOne({ _id: person._id }, { $set: { status: 'queued', at: null }, $inc: { tries: 1 } }); await Message.deleteOne({ lead: lead._id, 'from.id': String(c._id), dir: 'out', status: 'failed' }); return false; }
    await end('failed', err.message);
    return true;
  }
  await end('sent');
  await log(lead, null, 'auto', `${c.channel === 'email' ? 'Email' : 'WhatsApp'} sent by the campaign “${c.name}”`).catch(() => {});
  return true;
}

async function step(c, settings, now) {
  const id = String(c._id);
  const out = await Message.aggregate([{ $match: { 'from.id': id, dir: 'out' } }, { $group: { _id: null, n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } } } }]);
  // When this many fail, something is wrong, and sending on hurts the number's standing with Meta.
  if (c.guarded && out[0]?.n >= 50 && out[0].failed / out[0].n > 0.4) { await pause(c, `${out[0].failed} of the first ${out[0].n} did not get through`); return 0; }
  const some = Math.max(1, Math.round((Number(c.options?.perMinute) || 60) * TICK / MIN));
  const people = await CampaignPerson.find({ campaign: c._id, status: 'queued' }).sort({ _id: 1 }).limit(some).lean();
  const { nodes: [node] } = await hydrate({ nodes: [{ type: c.channel, data: c.data }] });
  for (let i = 0; i < people.length; i += 5) {
    const still = await Campaign.exists({ _id: c._id, status: 'sending' });
    if (!still || (await Promise.all(people.slice(i, i + 5).map((p) => send(c, p, node, settings)))).includes(false)) break;
  }
  if (!(await CampaignPerson.exists({ campaign: c._id, status: { $in: ['queued', 'sending'] } }))) await Campaign.updateOne({ _id: c._id, status: 'sending' }, { $set: { status: 'done', finishedAt: new Date(now) } });
  return people.length;
}

/** One pass. One server at a time, like the journeys. */
export async function runCampaigns(now = Date.now()) {
  const id = 'campaigns';
  await Config.updateOne({ _id: id }, { $setOnInsert: { value: {} } }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
  const mine = await Config.findOneAndUpdate({ _id: id, $or: [{ 'value.leaseUntil': { $exists: false } }, { 'value.leaseUntil': { $lt: new Date() } }] }, { $set: { 'value.leaseUntil': new Date(Date.now() + LEASE) } });
  if (!mine) return null;
  let did = 0;
  try {
    await CampaignPerson.updateMany({ status: 'sending', at: { $lt: new Date(Date.now() - 10 * MIN) } }, { $set: { status: 'failed', text: 'Interrupted, so it may or may not have gone out' } });
    if (!goodHour(now)) return 0;
    const settings = await getSettings();
    for (const c of await Campaign.find({ status: 'scheduled', sendAt: { $lte: new Date(now) } }).lean()) await start(c, settings);
    for (const c of await Campaign.find({ status: 'sending' }).lean()) did += await step(c, settings, now).catch((err) => { console.error(`[campaigns] ${c.name}:`, err.stack); return 0; });
  } finally {
    await Config.updateOne({ _id: id }, { $set: { 'value.leaseUntil': new Date(0) } });
  }
  return did;
}
export function startCampaigns() {
  const tick = async () => {
    const at = Date.now();
    try { await runCampaigns(); } catch (err) { console.error('[campaigns] failed:', err.message); }
    setTimeout(tick, Math.max(1000, TICK - (Date.now() - at))).unref();
  };
  setTimeout(tick, 15_000).unref();
}
