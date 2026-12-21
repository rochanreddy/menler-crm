import { Router } from 'express';
import mongoose from 'mongoose';
import { Activity, Lead, Notification, Target, Task, User } from '../lib/models.js';
import { leadScope, maskContact, requireUser, teamIds } from '../lib/auth.js';
import { log, refreshFollowUp } from '../lib/leads.js';
import { getSettings, stagesOfKind } from '../lib/settings.js';
import { DAY, dayEnd, dayStart, fail, isDay, isId, istDay, str, toDate, todayEnd, todayStart } from '../lib/util.js';

/* ── Follow-ups ─────────────────────────────────────────────────────────── */

export const tasks = Router();
tasks.use(requireUser);

const taskScope = async (user) => {
  const ids = await teamIds(user);
  return ids ? { owner: { $in: ids } } : {};
};
// A follow-up on a deleted lead has nothing to open, so it is left out.
async function withLeads(rows, user) {
  const found = await Lead.find({ _id: { $in: rows.map((t) => t.lead) }, deletedAt: null })
    .select('name phone email stage score owner lastOutcome callCount program campaigns optIn').lean();
  const shown = maskContact(found, user, await getSettings());
  const byId = new Map(shown.map((l) => [String(l._id), l]));
  return rows.map((t) => ({ ...t, lead: byId.get(String(t.lead)) })).filter((t) => t.lead);
}

tasks.get('/', async (req, res) => {
  const and = [await taskScope(req.user)];
  if (isId(req.query.owner)) and.push({ owner: new mongoose.Types.ObjectId(String(req.query.owner)) });
  const range = {};
  if (isDay(req.query.from)) range.$gte = dayStart(req.query.from);
  if (isDay(req.query.to)) range.$lt = dayEnd(req.query.to);
  if (Object.keys(range).length) and.push({ dueAt: range });
  if (req.query.status !== 'all') and.push({ doneAt: req.query.status === 'done' ? { $ne: null } : null });
  const rows = await Task.find({ $and: and }).sort({ dueAt: 1 }).limit(1000).lean();
  res.json({ tasks: await withLeads(rows, req.user) });
});

tasks.patch('/:id', async (req, res) => {
  const task = isId(req.params.id) && await Task.findOne({ $and: [{ _id: req.params.id }, await taskScope(req.user)] });
  if (!task) throw fail(404, 'Follow-up not found.');
  const b = req.body || {};
  if (b.done === true && !task.doneAt) {
    task.doneAt = new Date();
    task.doneBy = req.user._id;
    await log({ _id: task.lead }, req.user, 'followup', 'Follow-up done');
  }
  if (b.dueAt !== undefined) {
    const dueAt = toDate(b.dueAt);
    if (!dueAt) throw fail(400, 'Choose a date and time.');
    task.dueAt = dueAt;
    await log({ _id: task.lead }, req.user, 'followup', 'Follow-up moved', { dueAt });
  }
  if (b.note !== undefined) task.note = str(b.note, 500);
  await task.save();
  await refreshFollowUp(task.lead);
  res.json({ task });
});

/* ── Bell ───────────────────────────────────────────────────────────────── */

export const bell = Router();
bell.use(requireUser);

bell.get('/', async (req, res) => {
  const [items, unread, due] = await Promise.all([
    Notification.find({ user: req.user._id }).sort({ at: -1 }).limit(40).lean(),
    Notification.countDocuments({ user: req.user._id, readAt: null }),
    Task.countDocuments({ owner: req.user._id, doneAt: null, dueAt: { $lt: new Date() } }),
  ]);
  res.json({ items, unread, due });
});
bell.post('/read', async (req, res) => {
  await Notification.updateMany({ user: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
  res.json({ ok: true });
});

/* ── Today ──────────────────────────────────────────────────────────────── */

export const today = Router();
today.use(requireUser);

today.get('/', async (req, res) => {
  const me = req.user._id;
  const lead = req.user.role !== 'sales';
  const settings = await getSettings();
  const scope = await leadScope(req.user, settings);
  const open = stagesOfKind(settings, 'open');
  const mine = lead ? scope : { ...scope, owner: me };
  const dayFrom = todayStart();
  const month = istDay().slice(0, 7);
  const ids = await teamIds(req.user);
  const people = lead ? (ids ? { $in: ids } : { $ne: null }) : me;
  const fields = 'name phone email stage score owner campaigns program source createdAt lastRegisteredAt assignedAt paymentFailedAt optIn callCount lastOutcome';

  const [overdue, due, untouched, untouchedCount, returned, failed, unassigned, acts, target] = await Promise.all([
    Task.find({ owner: people, doneAt: null, dueAt: { $lt: dayFrom } }).sort({ dueAt: 1 }).limit(100).lean().then((r) => withLeads(r, req.user)),
    Task.find({ owner: people, doneAt: null, dueAt: { $gte: dayFrom, $lt: todayEnd() } }).sort({ dueAt: 1 }).limit(100).lean().then((r) => withLeads(r, req.user)),
    Lead.find({ ...mine, owner: people, firstContactedAt: null, stage: { $in: open } }).select(fields).sort({ score: -1, createdAt: -1 }).limit(25).lean(),
    Lead.countDocuments({ ...mine, owner: people, firstContactedAt: null, stage: { $in: open } }),
    // Came back on their own after being spoken to: the warmest people on the list.
    Lead.find({ ...mine, lastRegisteredAt: { $gt: new Date(Date.now() - 3 * DAY) }, wonAt: null, $expr: { $and: [{ $ne: ['$lastContactedAt', null] }, { $gt: ['$lastRegisteredAt', '$lastContactedAt'] }] } })
      .select(fields).sort({ lastRegisteredAt: -1 }).limit(15).lean(),
    Lead.find({ ...mine, paymentFailedAt: { $gt: new Date(Date.now() - 7 * DAY) }, wonAt: null, stage: { $in: open }, $expr: { $gt: ['$paymentFailedAt', { $ifNull: ['$lastContactedAt', new Date(0)] }] } })
      .select(fields).sort({ paymentFailedAt: -1 }).limit(15).lean(),
    lead ? Lead.countDocuments({ ...scope, owner: null, stage: { $in: open } }) : 0,
    Activity.aggregate([
      { $match: { user: people, at: { $gte: dayFrom }, type: { $in: ['call', 'message'] } } },
      { $group: { _id: { type: '$type', outcome: '$data.outcome' }, n: { $sum: 1 } } },
    ]),
    lead
      ? Target.aggregate([{ $match: { month, ...(ids ? { user: people } : {}) } }, { $group: { _id: null, callsPerDay: { $sum: '$callsPerDay' } } }]).then((r) => r[0])
      : Target.findOne({ user: me, month }).lean(),
  ]);
  const count = (f) => acts.filter(f).reduce((n, a) => n + a.n, 0);
  const show = (rows) => maskContact(rows, req.user, settings);
  res.json({
    overdue, due, untouchedCount, unassigned, untouched: show(untouched), returned: show(returned), failed: show(failed),
    stats: {
      calls: count((a) => a._id.type === 'call'),
      connected: count((a) => a._id.outcome === 'connected'),
      messages: count((a) => a._id.type === 'message'),
      target: target ? { callsPerDay: target.callsPerDay } : null,
    },
  });
});

/* ── Targets ────────────────────────────────────────────────────────────── */

export const targets = Router();
targets.use(requireUser);
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));

targets.get('/', async (req, res) => {
  const month = isMonth(req.query.month) ? String(req.query.month) : istDay().slice(0, 7);
  const ids = await teamIds(req.user);
  res.json({ month, targets: await Target.find({ month, ...(ids ? { user: { $in: ids } } : {}) }).lean() });
});
targets.put('/', async (req, res) => {
  const b = req.body || {};
  if (req.user.role === 'sales') throw fail(403, 'Targets are set by your manager.');
  if (!isMonth(b.month) || !isId(b.user) || !(await User.exists({ _id: b.user }))) throw fail(400, 'Choose a person and a month.');
  const ids = await teamIds(req.user);
  if (ids && !ids.some((i) => String(i) === String(b.user))) throw fail(403, 'That person is not in your team.');
  const n = (v) => Math.max(0, Math.round(Number(v) || 0));
  const target = await Target.findOneAndUpdate(
    { user: b.user, month: b.month },
    { $set: { revenue: n(b.revenue), wins: n(b.wins), callsPerDay: n(b.callsPerDay) } },
    { upsert: true, new: true },
  ).lean();
  res.json({ target });
});
