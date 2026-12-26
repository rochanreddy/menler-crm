import { Router } from 'express';
import { Automation, Config, Run, User, audit } from '../lib/models.js';
import { requireRole, requireUser } from '../lib/auth.js';
import { TRIGGERS, addReadyMade } from '../lib/automations.js';
import { getSettings, stageOf } from '../lib/settings.js';
import { DAY, fail, isId, str } from '../lib/util.js';

export const automations = Router();
automations.use(requireUser, requireRole('admin'));

const MAX_WAIT = 90 * 1440;
const minutes = (v) => Math.min(Math.max(Math.round(Number(v) || 0), 0), MAX_WAIT);

/** Checks one thing the CRM is asked to do. Shared with the boxes of a message journey. */
export async function cleanAction(s, where, settings) {
  const step = { action: str(s?.action) };
  if (step.action === 'followup') {
    step.kind = ['call', 'whatsapp', 'meeting', 'email', 'other'].includes(s.kind) ? s.kind : 'call';
    step.due = minutes(s.due);
    step.note = str(s.note, 300);
  } else if (step.action === 'notify') {
    step.to = ['owner', 'manager', 'admins'].includes(s.to) ? s.to : 'owner';
    step.text = str(s.text, 200);
  } else if (step.action === 'stage') {
    if (stageOf(settings, str(s.stage))?.kind !== 'open') throw fail(400, `${where}choose a stage. Won, Closed and Invalid are left for people to decide.`);
    step.stage = str(s.stage);
  } else if (step.action === 'assign') {
    step.user = str(s.user);
    if (step.user && !(isId(step.user) && await User.exists({ _id: step.user, active: true }))) throw fail(400, `${where}choose an active person.`);
  } else if (step.action === 'tag') {
    step.tag = str(s.tag, 40).toLowerCase();
    if (!step.tag) throw fail(400, `${where}type a tag.`);
  } else throw fail(400, `${where}choose what to do.`);
  return step;
}

async function clean(b) {
  const settings = await getSettings();
  const name = str(b.name, 80);
  if (!name) throw fail(400, 'Give this automation a name.');
  const type = str(b.trigger?.type);
  if (!Object.hasOwn(TRIGGERS, type)) throw fail(400, 'Choose what starts it.');
  const trigger = { type };
  if (type === 'stage') {
    if (!stageOf(settings, str(b.trigger.stage))) throw fail(400, 'Choose which stage starts it.');
    trigger.stage = str(b.trigger.stage);
  }
  if (type === 'payment_unfinished') trigger.small = b.trigger.small === true;
  const only = {};
  if (settings.courses.some((c) => c.key === b.only?.program)) only.program = b.only.program;
  if (str(b.only?.campaign, 160)) only.campaign = str(b.only.campaign, 160);

  if (!Array.isArray(b.steps) || !b.steps.length) throw fail(400, 'Add at least one step.');
  if (b.steps.length > 10) throw fail(400, 'Keep to 10 steps or fewer.');
  const steps = [];
  for (const [i, s] of b.steps.entries()) steps.push({ wait: minutes(s?.wait), ...(await cleanAction(s, `Step ${i + 1}: `, settings)) });
  return { name, trigger, only, steps, stopOnContact: b.stopOnContact !== false, includeOld: b.includeOld === true };
}

const one = async (req) => {
  const a = isId(req.params.id) && await Automation.findById(req.params.id);
  if (!a) throw fail(404, 'That automation was not found.');
  return a;
};
const stopWaiting = (id, text) => Run.updateMany({ automation: id, status: 'waiting' }, { $set: { status: 'stopped', nextAt: null }, $push: { results: { at: new Date(), text, ok: false } } });

automations.get('/', async (_req, res) => {
  await addReadyMade();
  const [rows, counts, state] = await Promise.all([
    Automation.find().sort({ createdAt: 1, _id: 1 }).lean(),
    Run.aggregate([{ $group: {
      _id: '$automation', last: { $max: '$at' },
      week: { $sum: { $cond: [{ $gt: ['$at', new Date(Date.now() - 7 * DAY)] }, 1, 0] } },
      waiting: { $sum: { $cond: [{ $eq: ['$status', 'waiting'] }, 1, 0] } },
    } }]),
    Config.findById('automations').lean(),
  ]);
  const by = new Map(counts.map((c) => [String(c._id), c]));
  res.json({
    automations: rows.map((a) => ({ ...a, last: by.get(String(a._id))?.last || null, week: by.get(String(a._id))?.week || 0, waiting: by.get(String(a._id))?.waiting || 0 })),
    server: { on: process.env.AUTOMATIONS !== 'off', lastRunAt: state?.value?.lastRunAt || null, lastError: state?.value?.lastError || '' },
  });
});

automations.get('/runs', async (req, res) => {
  const match = isId(req.query.automation) ? { automation: req.query.automation } : {};
  const rows = await Run.find(match).sort({ at: -1, _id: -1 }).limit(100)
    .populate('lead', 'name phone deletedAt').populate('automation', 'name').lean();
  res.json({ runs: rows.map((r) => ({
    _id: r._id, at: r.at, status: r.status, nextAt: r.nextAt, results: r.results, automation: r.automation?.name || '',
    lead: r.lead && !r.lead.deletedAt ? { _id: r.lead._id, name: r.lead.name || r.lead.phone } : null,
  })) });
});

automations.post('/', async (req, res) => {
  if (await Automation.countDocuments() >= 50) throw fail(400, 'There are already 50 automations. Delete one first.');
  const a = await Automation.create({ ...(await clean(req.body || {})), on: false, createdBy: req.user._id });
  await audit(req.user, 'Made an automation', a.name);
  res.status(201).json({ automation: a });
});

automations.put('/:id', async (req, res) => {
  const a = await one(req);
  const next = await clean(req.body || {});
  // Widening who it is for starts the clock again, so it never reaches back in time.
  const who = (x) => JSON.stringify([x.trigger.type, x.trigger.stage || '', !!x.trigger.small, x.only?.program || '', x.only?.campaign || '', x.includeOld]);
  const changed = who(a) !== who(next);
  a.set(next);
  if (changed) {
    if (a.on) a.startedAt = new Date();
    await stopWaiting(a._id, 'The automation was changed');
  }
  await a.save();
  await audit(req.user, 'Changed an automation', a.name);
  res.json({ automation: a });
});

automations.post('/:id/on', async (req, res) => {
  const a = await one(req);
  const on = req.body?.on === true;
  if (on !== a.on) {
    a.on = on;
    a.startedAt = on ? new Date() : null;
    await a.save();
    if (!on) await stopWaiting(a._id, 'The automation was switched off');
    await audit(req.user, on ? 'Switched on an automation' : 'Switched off an automation', a.name);
  }
  res.json({ automation: a });
});

automations.delete('/:id', async (req, res) => {
  const a = await one(req);
  await a.deleteOne();
  await Run.deleteMany({ automation: a._id });
  await audit(req.user, 'Deleted an automation', a.name);
  res.json({ ok: true });
});
