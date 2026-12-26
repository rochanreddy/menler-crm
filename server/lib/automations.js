import { Automation, Config, Lead, Run, Task, User, notify } from './models.js';
import { applyStage, assignLeads, log, refreshFollowUp, scoreOf } from './leads.js';
import { getSettings, stageOf, stagesOfKind } from './settings.js';
import { DAY, dayStart, istDay } from './util.js';

const MIN = 60_000;
const LEASE = 5 * MIN;
// Something due longer ago than this is left alone: after an outage, or when a
// wait is shortened, nobody should get a burst of reminders about old news.
const GRACE = 2 * DAY;
const PER_PASS = 300; // leads begun per automation per pass; the rest follow a minute later
const WEEKLY = 3; // times one automation may act on one lead in a week, so two can never chase each other in circles

const FIELDS = 'name phone email stage stageChangedAt owner assignedAt program campaigns channel createdAt registrations.at payments paidCourse nextFollowUpAt lastContactedAt lastRegisteredAt';
const ms = (d) => (d ? new Date(d).getTime() : 0);
const latest = (...dates) => Math.max(0, ...dates.map(ms));

/* ── What can start one ─────────────────────────────────────────────────── */

/** The course checkout (or any checkout, with `small`) they last left unpaid. */
function unpaid(lead, trigger) {
  const paid = new Set((lead.payments || []).filter((p) => p.status === 'PAID').map((p) => p.program));
  return (lead.payments || []).filter((p) => p.status !== 'PAID' && (p.course || trigger.small) && !paid.has(p.program))
    .sort((a, b) => ms(b.at) - ms(a.at))[0];
}

/**
 * find: a query for leads whose event falls inside `range`.
 * when: the moment it happened for this lead (0 = it has not).
 * mark: what must stay the same for the later steps still to make sense.
 */
export const TRIGGERS = {
  assigned: {
    find: (range) => ({ owner: { $ne: null }, assignedAt: range }),
    when: (l) => (l.owner ? ms(l.assignedAt) : 0),
    mark: (l) => String(l.owner || ''),
  },
  new_lead: {
    find: (range) => ({ createdAt: range }),
    when: (l) => ms(l.createdAt),
    key: () => 'new',
    mark: () => '',
  },
  payment_unfinished: {
    find: (range, t) => ({ payments: { $elemMatch: { status: { $ne: 'PAID' }, at: range, ...(t.small ? {} : { course: { $nin: ['', null] } }) } } }),
    when: (l, t) => ms(unpaid(l, t)?.at),
    // Trying five times in one evening is one reason to call, not five.
    key: (l, t) => `${unpaid(l, t).program}:${istDay(unpaid(l, t).at)}`,
    mark: (l, t) => String(!!unpaid(l, t)),
  },
  returned: {
    find: (range) => ({ lastRegisteredAt: range, 'registrations.1': { $exists: true } }),
    when: (l) => ((l.registrations || []).length > 1 ? ms(l.lastRegisteredAt) : 0),
    mark: () => '',
  },
  quiet: {
    find: (range) => ({ $or: ['lastContactedAt', 'lastRegisteredAt', 'assignedAt', 'stageChangedAt', 'nextFollowUpAt'].map((f) => ({ [f]: range })) }),
    // A planned follow-up counts as activity, so nobody is chased before the day they chose.
    when: (l) => latest(l.lastContactedAt, l.lastRegisteredAt, l.assignedAt, l.stageChangedAt, l.nextFollowUpAt, l.createdAt),
    mark: (l) => String(latest(l.lastContactedAt, l.lastRegisteredAt, l.assignedAt, l.stageChangedAt, l.nextFollowUpAt)),
  },
  followup_missed: {
    find: (range) => ({ nextFollowUpAt: range }),
    when: (l) => ms(l.nextFollowUpAt),
    mark: (l) => String(ms(l.nextFollowUpAt)),
  },
  stage: {
    find: (range, t) => ({ stage: t.stage, stageChangedAt: range }),
    when: (l, t) => (l.stage === t.stage ? ms(l.stageChangedAt) : 0),
    mark: (l) => l.stage,
  },
};
const keyOf = (lead, t) => TRIGGERS[t.type].key?.(lead, t) || String(TRIGGERS[t.type].when(lead, t));

/** Why this lead should be left alone, or ''. Checked again before every step. */
function whyNot(lead, rule, settings, eventAt) {
  if (!lead || lead.deletedAt) return 'The lead was deleted or joined with another';
  const stage = stageOf(settings, lead.stage);
  const wanted = rule.trigger.type === 'stage' && rule.trigger.stage === lead.stage;
  if (lead.paidCourse > 0 && !(wanted && stage?.kind === 'won')) return 'They paid for a course';
  if (stage?.kind !== 'open' && !wanted) return `The lead is in ${stage?.label || lead.stage}`;
  if (rule.stopOnContact && ms(lead.lastContactedAt) > ms(eventAt)) return 'They were contacted';
  return '';
}

/* ── What it can do ─────────────────────────────────────────────────────── */

/** Follow-ups land between 10 am and 7 pm: a sign-up at 2 am is a call at 10. */
export function workTime(date) {
  const open = dayStart(istDay(date)).getTime() + 10 * 60 * MIN;
  const t = ms(date);
  if (t < open) return new Date(open);
  return t >= open + 9 * 60 * MIN ? new Date(open + DAY) : new Date(t);
}
const who = (lead) => lead.name || lead.phone || lead.email;

async function changeLead(id, change) {
  for (let tries = 0; ; tries++) {
    const lead = await Lead.findById(id);
    if (!lead || !change(lead)) return null;
    lead.updatedAt = new Date();
    try { return await lead.save(); } catch (err) { if (err.name !== 'VersionError' || tries >= 4) throw err; }
  }
}

// Each returns [did it, what happened], in words for the history.
export const ACTIONS = {
  async followup(lead, step, { rule, now }) {
    if (!lead.owner) return [false, 'No follow-up set: nobody has this lead yet'];
    const dueAt = workTime(new Date(now + (step.due || 0) * MIN));
    // What a person planned stays. One already due by then does the same job.
    if (await Task.exists({ lead: lead._id, doneAt: null, dueAt: { $lte: dueAt } })) return [false, 'There was already a follow-up due by then'];
    await Task.create({ lead: lead._id, owner: lead.owner, kind: step.kind, note: step.note || rule.name, dueAt });
    await refreshFollowUp(lead._id);
    await log(lead, null, 'followup', `Follow-up set by automation: ${step.note || rule.name}`, { dueAt, kind: step.kind });
    return [true, 'Set a follow-up'];
  },

  async notify(lead, step, { rule, tell }) {
    let ids = [];
    if (step.to === 'admins') ids = (await User.find({ role: 'admin', active: true }).select('_id').lean()).map((u) => u._id);
    else if (!lead.owner) return [false, 'Nobody to tell: the lead is not assigned'];
    else if (step.to === 'manager') ids = [(await User.findById(lead.owner).select('manager').lean())?.manager].filter(Boolean);
    else ids = [lead.owner];
    if (!ids.length) return [false, 'Nobody to tell: this salesperson has no manager'];
    ids.forEach((id) => tell(id, step.text || rule.name, lead));
    const name = { admins: 'the admins', manager: 'the manager', owner: 'the salesperson' }[step.to];
    await log(lead, null, 'auto', `Automation told ${name}: ${step.text || rule.name}`);
    return [true, `Told ${name}`];
  },

  async stage(lead, step, { rule, settings }) {
    const stage = stageOf(settings, step.stage);
    if (stage?.kind !== 'open') return [false, 'Stage not changed: that stage no longer exists'];
    const from = lead.stage;
    const saved = await changeLead(lead._id, (l) => {
      if (!applyStage(l, stage.key, settings)) return false;
      l.score = scoreOf(l, settings);
      return true;
    });
    if (!saved) return [false, `Already in ${stage.label}`];
    await log(lead, null, 'stage', `Moved to ${stage.label} by the automation “${rule.name}”`, { from, to: stage.key });
    return [true, `Moved to ${stage.label}`];
  },

  async assign(lead, step) {
    let to;
    if (step.user) to = await User.findOne({ _id: step.user, active: true });
    else {
      to = await User.findOneAndUpdate(
        { active: true, available: true, role: 'sales', _id: { $ne: lead.owner } },
        { $set: { lastAutoAssignedAt: new Date() } }, { sort: { lastAutoAssignedAt: 1, _id: 1 }, new: true },
      );
    }
    if (!to) return [false, 'Not reassigned: nobody is available'];
    if (!(await assignLeads([lead], to, null))) return [false, `${to.name} already has it`];
    return [true, `Gave the lead to ${to.name}`];
  },

  async tag(lead, step) {
    const saved = await changeLead(lead._id, (l) => !l.tags.includes(step.tag) && !!l.tags.push(step.tag));
    if (!saved) return [false, `Already tagged “${step.tag}”`];
    await log(lead, null, 'auto', `Automation added the tag “${step.tag}”`);
    return [true, `Added the tag “${step.tag}”`];
  },
};

/* ── Running ────────────────────────────────────────────────────────────── */

/** Does the next step of a run that has already been claimed, then plans the one after. */
async function advance(run, rule, ctx) {
  const lead = await Lead.findById(run.lead).lean();
  const trigger = TRIGGERS[rule.trigger.type];
  const why = whyNot(lead, rule, ctx.settings, run.eventAt)
    || (run.step > 0 && trigger.mark(lead, rule.trigger) !== run.mark ? 'The lead has moved on since' : '');
  if (why) {
    await Run.updateOne({ _id: run._id }, { $set: { status: 'stopped', nextAt: null }, $push: { results: { at: new Date(), text: why, ok: false } } });
    return false;
  }
  const step = run.steps[run.step];
  const next = run.steps[run.step + 1];
  // Moved on first, then done. A crash in between skips a step; the other way round it would repeat one.
  const mine = await Run.updateOne({ _id: run._id, step: run.step, status: 'waiting' }, {
    $set: { step: run.step + 1, status: next ? 'waiting' : 'done', nextAt: next ? new Date(ctx.now + next.wait * MIN) : null },
  });
  if (!mine.modifiedCount) return false;
  let done;
  try { done = await ACTIONS[step.action](lead, step, { ...ctx, rule }); } catch (err) {
    console.error(`[automations] ${rule.name}:`, err.message);
    done = [false, 'This step failed. The next one still runs'];
  }
  const after = next ? await Lead.findById(run.lead).lean() : null;
  await Run.updateOne({ _id: run._id }, { $set: after ? { mark: trigger.mark(after, rule.trigger) } : {}, $push: { results: { at: new Date(), text: done[1], ok: done[0] } } });
  return done[0];
}

/** Finds leads whose first wait has just ended, and starts them. */
async function begin(rule, ctx) {
  const trigger = TRIGGERS[rule.trigger.type];
  if (!trigger || !rule.steps.length) return 0;
  const due = ctx.now - rule.steps[0].wait * MIN;
  const from = Math.max(ms(rule.startedAt), due - GRACE);
  if (from > due) return 0;
  const inTime = (t) => t >= from && t <= due;
  const stages = [...stagesOfKind(ctx.settings, 'open'), ...(rule.trigger.type === 'stage' ? [rule.trigger.stage] : [])];
  const found = await Lead.find({ $and: [
    { deletedAt: null, stage: { $in: stages } },
    trigger.find({ $gte: new Date(from), $lte: new Date(due) }, rule.trigger),
    // A file of old contacts brought in today is not a set of new leads.
    rule.includeOld ? {} : { createdAt: { $gte: rule.startedAt }, channel: { $ne: 'import' } },
    rule.only?.program ? { program: rule.only.program } : {},
    rule.only?.campaign ? { campaigns: rule.only.campaign } : {},
  ] }).select(FIELDS).lean();
  const ready = found.map((lead) => ({ lead, at: trigger.when(lead, rule.trigger) }))
    .filter((x) => inTime(x.at) && !whyNot(x.lead, rule, ctx.settings, x.at)).sort((a, b) => a.at - b.at);
  if (!ready.length) return 0;

  const past = await Run.find({ automation: rule._id, lead: { $in: ready.map((x) => x.lead._id) } }).select('lead key at').lean();
  const seen = new Set(past.map((r) => `${r.lead}|${r.key}`));
  const week = new Map();
  for (const r of past) if (ms(r.at) > ctx.now - 7 * DAY) week.set(String(r.lead), (week.get(String(r.lead)) || 0) + 1);

  let did = 0;
  let started = 0;
  for (const { lead, at } of ready) {
    const key = keyOf(lead, rule.trigger);
    if (seen.has(`${lead._id}|${key}`) || week.get(String(lead._id)) >= WEEKLY) continue;
    if (++started > PER_PASS) break;
    // Whatever was still waiting for this lead belonged to the event before this one.
    await Run.updateMany({ automation: rule._id, lead: lead._id, status: 'waiting' }, { $set: { status: 'stopped', nextAt: null }, $push: { results: { at: new Date(), text: 'Started again from a newer event', ok: false } } });
    let run;
    try {
      run = await Run.create({ automation: rule._id, lead: lead._id, key, eventAt: new Date(at), steps: rule.steps, nextAt: new Date(ctx.now), at: new Date(ctx.now) });
    } catch (err) { if (err.code === 11000) continue; throw err; }
    if (await advance(run.toObject(), rule, ctx)) did += 1;
  }
  return did;
}

/** Bells are gathered during a pass, so fifty leads at once is one bell and not fifty. */
export function notices() {
  const bag = new Map();
  return {
    tell(user, text, lead) {
      const k = `${user}|${text}`;
      if (!bag.has(k)) bag.set(k, { user, text, leads: [] });
      bag.get(k).leads.push(lead);
    },
    async send() {
      for (const { user, text, leads } of bag.values()) {
        if (leads.length <= 3) for (const l of leads) await notify(user, 'automation', `${who(l)}: ${text}`, l._id);
        else await notify(user, 'automation', `${leads.length} leads: ${text}`);
      }
    },
  };
}

/** One pass. Safe from two servers at once: whoever takes the lease runs, the other returns null. */
export async function runAutomations(now = Date.now()) {
  const id = 'automations';
  await Config.updateOne({ _id: id }, { $setOnInsert: { value: {} } }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
  const real = Date.now();
  const mine = await Config.findOneAndUpdate(
    { _id: id, $or: [{ 'value.leaseUntil': { $exists: false } }, { 'value.leaseUntil': { $lt: new Date(real) } }] },
    { $set: { 'value.leaseUntil': new Date(real + LEASE) } },
  );
  if (!mine) return null;
  const bells = notices();
  const errors = [];
  let did = 0;
  try {
    const rules = await Automation.find({ on: true }).lean();
    const ctx = { now, settings: await getSettings(), tell: bells.tell };
    for (const rule of rules) {
      try {
        // Later steps first, so one begun in this pass is not moved on in the same pass.
        const waiting = await Run.find({ automation: rule._id, status: 'waiting', nextAt: { $lte: new Date(now) } }).sort({ nextAt: 1 }).limit(PER_PASS).lean();
        for (const run of waiting) if (await advance(run, rule, ctx)) did += 1;
        did += await begin(rule, ctx);
      } catch (err) {
        // One broken automation must not stop the others.
        console.error(`[automations] ${rule.name}:`, err.stack);
        errors.push(`${rule.name}: ${err.message}`);
      }
      await Config.updateOne({ _id: id }, { $set: { 'value.leaseUntil': new Date(Date.now() + LEASE) } });
    }
  } finally {
    await bells.send().catch((err) => errors.push(err.message));
    await Config.updateOne({ _id: id }, { $set: { 'value.leaseUntil': new Date(0), 'value.lastRunAt': new Date(), 'value.lastError': errors.join('; ').slice(0, 500) } });
  }
  return did;
}

export function startAutomations(everyMs = MIN) {
  const tick = async () => {
    try {
      const n = await runAutomations();
      if (n) console.log(`[automations] ${n} steps done`);
    } catch (err) { console.error('[automations] failed:', err.message); }
    setTimeout(tick, everyMs).unref();
  };
  setTimeout(tick, 10_000).unref(); // after the first look at the website
}

/* ── Ready-made ones ────────────────────────────────────────────────────── */

const H = 60;
export const READY_MADE = [
  { name: 'Call every new lead', trigger: { type: 'assigned' }, steps: [{ wait: 0, action: 'followup', kind: 'call', due: 0, note: 'New lead, call now' }] },
  { name: 'Not contacted in 24 hours', trigger: { type: 'assigned' }, steps: [
    { wait: 24 * H, action: 'notify', to: 'owner', text: 'not contacted for 24 hours' },
    { wait: 24 * H, action: 'notify', to: 'admins', text: 'not contacted for 48 hours' },
  ] },
  { name: 'Payment started but not finished', trigger: { type: 'payment_unfinished' }, steps: [{ wait: 30, action: 'followup', kind: 'call', due: 0, note: 'Urgent: course payment not finished' }] },
  { name: 'No activity for 7 days', trigger: { type: 'quiet' }, steps: [{ wait: 7 * 24 * H, action: 'notify', to: 'owner', text: 'no activity for 7 days' }] },
];

/** Puts the ready-made ones in place once, switched off. Deleting one keeps it deleted. */
export async function addReadyMade() {
  try { await Config.create({ _id: 'automations-ready-made', value: { at: new Date() } }); } catch (err) { if (err.code === 11000) return; throw err; }
  await Automation.insertMany(READY_MADE.map((a) => ({ ...a, only: {}, on: false })));
}
