import { Router } from 'express';
import { Campaign, Journey, Lead, Message, Template, audit } from '../lib/models.js';
import { canSeeContact, leadScope, maskContact, requireRole, requireUser } from '../lib/auth.js';
import { connected, whatsAppMedia, whatsAppTemplates } from '../lib/channels.js';
import { compose, deliver, messageProblems, valuesFor } from '../lib/journeys.js';
import { log } from '../lib/leads.js';
import { chatOpen } from '../lib/messages.js';
import { getSettings } from '../lib/settings.js';
import { saveWhatsApp } from '../lib/templates.js';
import { DAY, escapeRe, fail, isId, phoneKey, str, toDate } from '../lib/util.js';
import { cleanMessage } from './journeys.js';

export const messages = Router();
messages.use(requireUser);

const CARD = 'name phone email stage owner optIn consentSource waAt waInAt waText waUnread program tags';
const mine = async (req, id) => {
  const settings = await getSettings();
  const lead = isId(id) && await Lead.findOne({ $and: [{ _id: id }, await leadScope(req.user, settings)] }).lean();
  if (!lead) throw fail(404, 'This lead is not on your list. It may have been moved to someone else.');
  return { lead, settings };
};

/* ── The inbox ──────────────────────────────────────────────────────────── */

messages.get('/chats', async (req, res) => {
  const settings = await getSettings();
  const scope = await leadScope(req.user, settings);
  const and = [scope, { waInAt: { $type: 'date' } }];
  if (req.query.show === 'unread') and.push({ waUnread: { $gt: 0 } });
  if (req.query.show === 'open') and.push({ waInAt: { $gte: new Date(Date.now() - DAY) } });
  const q = str(req.query.q, 80);
  if (q) and.push({ $or: [{ name: { $regex: escapeRe(q), $options: 'i' } }, ...(q.replace(/\D/g, '').length >= 4 ? [{ phoneKey: { $regex: phoneKey(q) || q.replace(/\D/g, '') } }] : [])] });
  const before = toDate(req.query.before);
  const [rows, unread] = await Promise.all([
    Lead.find({ $and: before ? [...and, { waAt: { $lt: before } }] : and }).select(CARD).sort({ waAt: -1 }).limit(41).lean(),
    Lead.countDocuments({ $and: [scope, { waInAt: { $type: 'date' }, waUnread: { $gt: 0 } }] }),
  ]);
  res.json({ chats: maskContact(rows.slice(0, 40), req.user, settings).map((l) => ({ ...l, open: chatOpen(l) })), more: rows.length > 40, unread, connected: connected() });
});
messages.get('/unread', async (req, res) => {
  res.json({ unread: await Lead.countDocuments({ $and: [await leadScope(req.user, await getSettings()), { waInAt: { $type: 'date' }, waUnread: { $gt: 0 } }] }) });
});

const thread = async (req, lead, settings) => ({
  lead: { ...maskContact(lead, req.user, settings), open: chatOpen(lead) },
  messages: (await Message.find({ lead: lead._id }).sort({ at: -1, _id: -1 }).limit(200).select('-waId').populate('user', 'name').lean()).reverse(),
});
messages.get('/chats/:id', async (req, res) => { const { lead, settings } = await mine(req, req.params.id); res.json(await thread(req, lead, settings)); });
messages.post('/chats/:id/read', async (req, res) => {
  const { lead } = await mine(req, req.params.id);
  await Lead.updateOne({ _id: lead._id }, { $set: { waUnread: 0 } });
  res.json({ ok: true });
});

messages.post('/chats/:id/send', async (req, res) => {
  const { lead, settings } = await mine(req, req.params.id);
  if (!canSeeContact(req.user, settings) && String(lead.owner || '') !== String(req.user._id)) throw fail(403, 'You cannot message a lead that is not yours.');
  if (!connected().whatsapp) throw fail(400, 'WhatsApp is not connected yet.');
  const b = req.body || {};
  let node;
  if (b.template) {
    const t = isId(b.template) && await Template.findOne({ _id: b.template, channel: 'whatsapp' }).lean();
    if (!t || t.status !== 'APPROVED') throw fail(400, 'Choose a template Meta has approved.');
    node = { type: 'whatsapp', data: cleanMessage.whatsapp({ ...b, mode: '', template: t.name, lang: t.lang, text: t.body }) };
    const [wrong] = messageProblems('whatsapp', node.data, settings);
    if (wrong) throw fail(400, wrong);
  } else {
    if (!str(b.text)) throw fail(400, 'Type a message first.');
    if (!chatOpen(lead)) throw fail(400, 'They have not written in the last 24 hours, so WhatsApp only allows an approved template.');
    // As typed: braces in a chat are just braces.
    node = null;
  }
  const words = str(b.text, 4000);
  // Someone who said "stop" and then wrote to us again can be answered, but not sent a template.
  const m = node ? compose(node, lead, valuesFor(lead, {}, {}, settings)) : { ...compose({ type: 'whatsapp', data: { mode: 'chat', text: '' } }, { ...lead, optIn: true }, {}), body: words };
  if (m.error) throw fail(400, m.error);
  try { await deliver({ type: 'whatsapp' }, m, lead._id, { from: { kind: 'person', id: String(req.user._id) }, user: req.user._id }); } catch (err) { throw fail(400, `It was not sent: ${err.message}`); }
  const at = new Date();
  await Lead.updateOne({ _id: lead._id, firstContactedAt: null }, { $set: { firstContactedAt: at } });
  await Lead.updateOne({ _id: lead._id }, { $set: { lastContactedAt: at, updatedAt: at, waUnread: 0 }, $inc: { __v: 1 } });
  await log(lead, req.user, 'message', m.body.slice(0, 2000), { via: 'whatsapp', sent: true }, at);
  res.json(await thread(req, await Lead.findById(lead._id).lean(), settings));
});

// Only pictures and sound are shown in the page. Anything else is saved, never opened, since a stranger sent it.
const SHOWN = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/(mp4|3gpp))$/;
messages.get('/media/:id', async (req, res) => {
  const m = isId(req.params.id) && await Message.findById(req.params.id).lean();
  if (!m?.media?.id) throw fail(404, 'That file was not found.');
  await mine(req, m.lead);
  let file;
  try { file = await whatsAppMedia(m.media.id); } catch (err) { throw fail(400, err.message); }
  res.setHeader('Content-Type', SHOWN.test(file.type) ? file.type : 'application/octet-stream');
  if (!SHOWN.test(file.type)) res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(m.media.name || 'file')}"`);
  res.send(file.data);
});

/* ── The library ────────────────────────────────────────────────────────── */

export const templates = Router();
templates.use(requireUser);

templates.get('/', async (req, res) => {
  const admin = req.user.role === 'admin';
  const rows = await Template.find(admin ? {} : { channel: 'whatsapp', status: 'APPROVED' }).select('-html').sort({ name: 1 }).limit(2000).lean();
  res.json({ templates: rows, connected: connected() });
});
templates.use(requireRole('admin'));
templates.post('/sync', async (req, res) => {
  let rows;
  try { rows = await whatsAppTemplates(); } catch (err) { throw fail(400, `Meta did not give the list: ${err.message}`); }
  await saveWhatsApp(rows, 'meta');
  // Ones that are no longer on the account cannot be sent any more.
  const gone = await Template.updateMany({ channel: 'whatsapp', status: { $ne: 'REMOVED' }, $nor: rows.length ? rows.map((t) => ({ name: t.name, lang: t.language })) : [{ name: null }] }, { $set: { status: 'REMOVED' } });
  await audit(req.user, 'Read the WhatsApp templates from Meta', `${rows.length} found`);
  res.json({ found: rows.length, gone: gone.modifiedCount });
});
const one = async (req) => {
  const t = isId(req.params.id) && await Template.findById(req.params.id);
  if (!t) throw fail(404, 'That template was not found.');
  return t;
};
const cleanEmail = (b) => {
  const out = { name: str(b.name, 160), folder: str(b.folder, 60), subject: str(b.subject, 200), html: typeof b.html === 'string' ? b.html.slice(0, 400_000) : '' };
  if (!out.name) throw fail(400, 'Give this email a name.');
  if (!out.html.trim()) throw fail(400, 'Paste the email’s HTML.');
  if (/<script\b/i.test(out.html)) throw fail(400, 'Emails cannot contain scripts. Remove them first.');
  return out;
};
const twice = (err) => { if (err.code === 11000) throw fail(409, 'There is already an email with that name.'); throw err; };
templates.get('/:id', async (req, res) => res.json({ template: await one(req) }));
templates.post('/', async (req, res) => {
  const t = await Template.create({ ...cleanEmail(req.body || {}), channel: 'email', source: 'here' }).catch(twice);
  await audit(req.user, 'Added an email design', t.name);
  res.status(201).json({ template: t });
});
templates.put('/:id', async (req, res) => {
  const t = await one(req);
  if (t.channel !== 'email') throw fail(400, 'WhatsApp templates are changed in Meta, then read again here.');
  t.set(cleanEmail(req.body || {}));
  await t.save().catch(twice);
  await audit(req.user, 'Changed an email design', t.name);
  res.json({ template: t });
});
templates.delete('/:id', async (req, res) => {
  const t = await one(req);
  const used = [await Journey.findOne({ 'nodes.data.templateId': String(t._id) }).select('name').lean(), await Campaign.findOne({ 'data.templateId': String(t._id), status: { $in: ['draft', 'scheduled', 'sending', 'paused'] } }).select('name').lean()].find(Boolean);
  if (used) throw fail(400, `“${used.name}” uses this. Change it there first.`);
  await t.deleteOne();
  await audit(req.user, 'Deleted a template', t.name);
  res.json({ ok: true });
});

/* ── How it is going ────────────────────────────────────────────────────── */

messages.get('/results', requireRole('admin'), async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const since = { at: { $gte: new Date(Date.now() - days * DAY) } };
  const day = { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } };
  const [status, reasons, daily, replies, from] = await Promise.all([
    Message.aggregate([{ $match: { ...since, dir: 'out' } }, { $group: { _id: { channel: '$channel', status: '$status' }, n: { $sum: 1 } } }]),
    Message.aggregate([{ $match: { ...since, dir: 'out', status: 'failed' } }, { $group: { _id: { channel: '$channel', error: '$error' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 12 }]),
    Message.aggregate([{ $match: { ...since, dir: 'out' } }, { $group: { _id: { day, channel: '$channel' }, n: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } } } }, { $sort: { '_id.day': 1 } }]),
    Message.aggregate([{ $match: { ...since, dir: 'in' } }, { $group: { _id: '$lead', n: { $sum: 1 } } }, { $group: { _id: null, people: { $sum: 1 }, n: { $sum: '$n' } } }]),
    Message.aggregate([{ $match: { ...since, 'from.kind': { $in: ['journey', 'campaign'] } } }, { $group: { _id: '$from', out: { $sum: { $cond: [{ $eq: ['$dir', 'out'] }, 1, 0] } }, read: { $sum: { $cond: [{ $eq: ['$status', 'read'] }, 1, 0] } }, failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } }, back: { $sum: { $cond: [{ $eq: ['$dir', 'in'] }, 1, 0] } } } }, { $sort: { out: -1 } }, { $limit: 30 }]),
  ]);
  const ids = (kind) => from.filter((f) => f._id.kind === kind && isId(f._id.id)).map((f) => f._id.id);
  const names = new Map([...await Journey.find({ _id: { $in: ids('journey') } }).select('name').lean(), ...await Campaign.find({ _id: { $in: ids('campaign') } }).select('name').lean()].map((x) => [String(x._id), x.name]));
  res.json({
    days, status: status.map((s) => ({ ...s._id, n: s.n })), reasons: reasons.map((r) => ({ ...r._id, n: r.n })), daily: daily.map((d) => ({ ...d._id, n: d.n, failed: d.failed })),
    replies: { people: replies[0]?.people || 0, n: replies[0]?.n || 0 }, from: from.map((f) => ({ ...f, _id: f._id.id, kind: f._id.kind, name: names.get(String(f._id.id)) || 'Deleted' })),
  });
});
