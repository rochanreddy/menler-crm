import { Router } from 'express';
import { Campaign, CampaignPerson, Message, Template, audit } from '../lib/models.js';
import { requireRole, requireUser } from '../lib/auth.js';
import { counts, goodHour } from '../lib/campaigns.js';
import { connected } from '../lib/channels.js';
import { compose, deliver, hydrate, messageProblems, valuesFor } from '../lib/journeys.js';
import { getSettings } from '../lib/settings.js';
import { fail, isId, str, toDate } from '../lib/util.js';
import { cleanMessage } from './journeys.js';

export const campaigns = Router();
campaigns.use(requireUser, requireRole('admin'));

const one = async (req) => {
  const c = isId(req.params.id) && await Campaign.findById(req.params.id);
  if (!c) throw fail(404, 'That campaign was not found.');
  return c;
};
function clean(b) {
  const name = str(b.name, 80);
  if (!name) throw fail(400, 'Give this campaign a name.');
  const channel = b.channel === 'email' ? 'email' : 'whatsapp';
  const filters = {};
  for (const [k, v] of Object.entries(b.filters || {})) if (/^\w{1,20}$/.test(k) && str(v, 2000)) filters[k] = str(v, 2000);
  return {
    name, channel, filters, data: cleanMessage[channel]({ ...(b.data || {}), mode: '' }),
    options: { skipPaid: b.options?.skipPaid !== false, gapDays: Math.min(Math.max(Math.round(Number(b.options?.gapDays) || 0), 0), 30), perMinute: [60, 300, 600].includes(Number(b.options?.perMinute)) ? Number(b.options.perMinute) : 60 },
  };
}
const full = async (c) => (await hydrate({ nodes: [{ type: c.channel, data: c.data }] })).nodes[0];
async function whatIsWrong(c, settings, live) {
  const node = await full(c);
  const out = messageProblems(c.channel, node.data, settings, { link: true, start: 1 }).filter(Boolean);
  if (/\{(zoom_link|event_name|event_date|event_time|event_clock|event_day)\}/.test(JSON.stringify(node.data))) out.push('A campaign has no event of its own. Type the event’s name, date and link into the message.');
  if (live) {
    const up = connected();
    if (c.channel === 'email' ? !up.bulkEmail : !up.whatsapp) out.push(c.channel === 'email' ? 'Email for campaigns is not connected yet. It needs Brevo or Resend.' : 'WhatsApp is not connected yet.');
    if (c.channel === 'whatsapp') {
      const t = await Template.findOne({ channel: 'whatsapp', name: c.data.template, lang: c.data.lang }).lean();
      if (!c.data.template) out.push('Choose a template Meta has approved.');
      else if (t && t.status !== 'APPROVED') out.push('Meta has not approved this template.');
    }
  }
  return out;
}
const result = async (ids) => {
  const [people, sent, back] = await Promise.all([
    CampaignPerson.aggregate([{ $match: { campaign: { $in: ids } } }, { $group: { _id: { c: '$campaign', s: '$status' }, n: { $sum: 1 } } }]),
    Message.aggregate([{ $match: { 'from.id': { $in: ids.map(String) }, dir: 'out' } }, { $group: { _id: { c: '$from.id', s: '$status' }, n: { $sum: 1 } } }]),
    Message.aggregate([{ $match: { 'from.id': { $in: ids.map(String) }, dir: 'in' } }, { $group: { _id: { c: '$from.id', l: '$lead' } } }, { $group: { _id: '$_id.c', n: { $sum: 1 } } }]),
  ]);
  const of = (rows, id) => Object.fromEntries(rows.filter((r) => String(r._id.c) === String(id)).map((r) => [r._id.s, r.n]));
  return (id) => ({ people: of(people, id), messages: of(sent, id), replies: back.find((b) => b._id === String(id))?.n || 0 });
};
const show = async (c) => {
  const settings = await getSettings();
  const plain = c.toObject ? c.toObject() : c;
  return { ...plain, ...(await result([c._id]))(c._id), problems: await whatIsWrong(c, settings, false), liveProblems: await whatIsWrong(c, settings, true) };
};

campaigns.get('/', async (_req, res) => {
  const rows = await Campaign.find().sort({ updatedAt: -1 }).limit(200).lean();
  const of = await result(rows.map((r) => r._id));
  res.json({ campaigns: rows.map((r) => ({ ...r, ...of(r._id) })), connected: connected(), on: process.env.AUTOMATIONS !== 'off' });
});
campaigns.post('/', async (req, res) => {
  const from = isId(req.body?.copy) ? await Campaign.findById(req.body.copy).lean() : null;
  const c = await Campaign.create({ ...clean(from ? { ...from, name: `${from.name} copy` } : req.body || {}), createdBy: req.user._id });
  await audit(req.user, 'Made a campaign', c.name);
  res.status(201).json({ campaign: await show(c) });
});
/** Who it would reach. Works on what is on the screen, before it is saved. */
campaigns.post('/count', async (req, res) => res.json(await counts(clean({ name: 'x', ...(req.body || {}) }), await getSettings())));
campaigns.get('/:id', async (req, res) => {
  const c = await one(req);
  const trouble = await CampaignPerson.aggregate([{ $match: { campaign: c._id, status: { $in: ['failed', 'skipped'] } } }, { $group: { _id: { s: '$status', t: '$text' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]);
  const later = await Message.aggregate([{ $match: { 'from.id': String(c._id), dir: 'out', status: 'failed' } }, { $group: { _id: '$error', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]);
  res.json({ campaign: await show(c), skipped: trouble.filter((t) => t._id.s === 'skipped').map((t) => ({ text: t._id.t, n: t.n })), failed: later.map((t) => ({ text: t._id || 'No reason given', n: t.n })), connected: connected() });
});
campaigns.put('/:id', async (req, res) => {
  const c = await one(req);
  if (c.status !== 'draft') throw fail(400, 'This one has already been set to go. Make a copy to change it.');
  c.set(clean(req.body || {}));
  for (const f of ['filters', 'data', 'options']) c.markModified(f);
  await c.save();
  res.json({ campaign: await show(c) });
});
campaigns.delete('/:id', async (req, res) => {
  const c = await one(req);
  if (['sending', 'scheduled'].includes(c.status)) throw fail(400, 'Stop it first.');
  await CampaignPerson.deleteMany({ campaign: c._id });
  await c.deleteOne();
  await audit(req.user, 'Deleted a campaign', c.name);
  res.json({ ok: true });
});

campaigns.post('/:id/test', async (req, res) => {
  const c = await one(req);
  const settings = await getSettings();
  const [wrong] = await whatIsWrong(c, settings, true);
  if (wrong) throw fail(400, wrong);
  const to = str(req.body?.to, 200);
  const lead = { name: req.user.name, phone: to, email: to, optIn: true, city: 'Pune', custom: {} };
  const node = await full(c);
  const m = compose(node, lead, valuesFor(lead, {}, { campaign: 'your course' }, settings));
  if (m.error) throw fail(400, c.channel === 'email' ? 'Type a valid email address.' : m.error);
  try { await deliver(node, m, null, { bulk: true }); } catch (err) { throw fail(400, `It was not sent: ${err.message}`); }
  await audit(req.user, 'Sent a test message', c.name);
  res.json({ ok: true });
});

/** `expect` is the number the admin saw and agreed to. */
campaigns.post('/:id/start', async (req, res) => {
  const c = await one(req);
  if (c.status !== 'draft') throw fail(400, 'This one has already been set to go.');
  const settings = await getSettings();
  const [wrong] = await whatIsWrong(c, settings, true);
  if (wrong) throw fail(400, wrong);
  const n = await counts(c, settings);
  if (!n.send) throw fail(400, 'Nobody matches, so there is nobody to send to.');
  if (Number(req.body?.expect) !== n.send) throw fail(409, `The number has changed to ${n.send}. Look again, then send.`, { counts: n });
  const at = toDate(req.body?.sendAt) || new Date();
  if (at < new Date(Date.now() - 60_000)) throw fail(400, 'That time has already gone.');
  if (req.body?.sendAt && !goodHour(at.getTime())) throw fail(400, 'Choose a time between 8 am and 9 pm.');
  const r = await Campaign.updateOne({ _id: c._id, status: 'draft' }, { $set: { status: 'scheduled', sendAt: at, why: '', guarded: true } });
  if (!r.modifiedCount) throw fail(400, 'This one has already been set to go.');
  await audit(req.user, 'Set a campaign to go', `${c.name}: ${n.send} people`);
  res.json({ campaign: await show(await one(req)) });
});
const move = (path, from, set, words) => campaigns.post(`/:id/${path}`, async (req, res) => {
  const c = await one(req);
  const to = typeof set === 'function' ? set(c) : set;
  const r = await Campaign.updateOne({ _id: c._id, status: { $in: from } }, { $set: to });
  if (!r.modifiedCount) throw fail(400, 'It has moved on since you opened it. Look again.');
  if (to.status === 'stopped') await CampaignPerson.updateMany({ campaign: c._id, status: 'queued' }, { $set: { status: 'skipped', text: 'The campaign was stopped' } });
  await audit(req.user, words, c.name);
  res.json({ campaign: await show(await one(req)) });
});
move('pause', ['sending'], { status: 'paused', why: '' }, 'Paused a campaign');
// Someone looked at why it stopped and chose to go on, so it does not stop itself for the same reason again.
move('resume', ['paused'], (c) => ({ status: 'sending', why: '', guarded: c.why ? false : c.guarded }), 'Carried on with a campaign');
move('cancel', ['scheduled'], { status: 'draft', sendAt: null }, 'Took back a campaign before it went');
move('stop', ['sending', 'paused'], () => ({ status: 'stopped', finishedAt: new Date() }), 'Stopped a campaign');
