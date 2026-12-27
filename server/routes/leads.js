import { Router } from 'express';
import { Activity, CampaignPerson, Lead, Message, Task, User, Visitor, audit, notify } from '../lib/models.js';
import { canSeeContact, leadScope, maskContact, requireRole, requireUser, teamIds } from '../lib/auth.js';
import { ORIGINS, cityKey, leadFilter } from '../lib/filters.js';
import { applyStage, assignLeads, findDuplicate, finishTasks, log, markContacted, refreshFollowUp, scoreOf, scoreParts, setConsent, setContact, setTotals } from '../lib/leads.js';
import { Batch } from '../lib/intake.js';
import { moveRuns } from '../lib/journeys.js';
import { getSettings, stageOf } from '../lib/settings.js';
import { emailKey, fail, isId, istDay, list, phoneKey, str, toDate } from '../lib/util.js';

export const leads = Router();
leads.use(requireUser);

const BULK_MAX = 5000;
const CARD = 'name phone email stage stageChangedAt owner score tags campaigns source utm_source city program createdAt nextFollowUpAt lastContactedAt lastRegisteredAt lastOutcome callCount paidCourse paidTotal paymentFailedAt lostReason dealValue firstContactedAt optIn';
const SORTS = ['createdAt', 'name', 'score', 'nextFollowUpAt', 'lastContactedAt', 'lastRegisteredAt', 'stageChangedAt', 'callCount', 'paidTotal', 'stage'];

const where = async (req, q) => {
  const settings = await getSettings();
  return { $and: [await leadScope(req.user, settings), leadFilter(q, settings)] };
};

async function ownLead(req) {
  const settings = await getSettings();
  const lead = isId(req.params.id) && await Lead.findOne({ $and: [{ _id: req.params.id }, await leadScope(req.user, settings)] });
  if (!lead) throw fail(404, 'This lead is not on your list. It may have been moved to someone else.');
  return lead;
}

/** Hides phone and email the signed-in person is not allowed to see. */
const hide = async (req, rows) => maskContact(rows, req.user, await getSettings());

/**
 * Loads, changes and saves a lead. If the website sync saved it in between, the
 * change is made again on the fresh copy, so neither side is lost.
 */
async function edit(req, change) {
  for (let tries = 0; ; tries++) {
    const lead = await ownLead(req);
    const result = await change(lead);
    lead.updatedAt = new Date();
    try {
      await lead.save();
      return { lead, result };
    } catch (err) {
      if (err.name !== 'VersionError' || tries >= 4) throw err;
    }
  }
}

async function assignee(req, id) {
  if (!id || id === 'none') return null;
  const user = isId(id) && await User.findOne({ _id: id, active: true });
  if (!user) throw fail(400, 'Choose an active person.');
  const ids = await teamIds(req.user);
  if (ids && !ids.some((t) => String(t) === String(user._id))) throw fail(403, 'You can only assign to people in your team.');
  return user;
}

/* ── Lists ──────────────────────────────────────────────────────────────── */

leads.get('/', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const field = SORTS.includes(req.query.sort) ? req.query.sort : 'createdAt';
  const match = await where(req, req.query);
  // Sorting by a date some leads do not have: the empty ones go last, not first.
  if (field === 'nextFollowUpAt' && req.query.dir === 'asc') match.$and.push({ nextFollowUpAt: { $ne: null } });
  const [rows, total] = await Promise.all([
    Lead.find(match).select(CARD).sort({ [field]: req.query.dir === 'asc' ? 1 : -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Lead.countDocuments(match),
  ]);
  res.json({ leads: await hide(req, rows), total, page, limit });
});

leads.get('/board', async (req, res) => {
  const per = Math.min(Math.max(Number(req.query.per) || 20, 5), 100);
  const match = await where(req, req.query);
  const { stages } = await getSettings();
  const counts = new Map((await Lead.aggregate([
    { $match: match }, { $group: { _id: '$stage', n: { $sum: 1 }, value: { $sum: '$paidCourse' } } },
  ])).map((r) => [r._id, r]));
  const columns = await Promise.all(stages.map(async (s) => ({
    key: s.key,
    count: counts.get(s.key)?.n || 0,
    value: counts.get(s.key)?.value || 0,
    leads: counts.has(s.key) ? await hide(req, await Lead.find({ $and: [match, { stage: s.key }] }).select(CARD).sort({ stageChangedAt: -1 }).limit(per).lean()) : [],
  })));
  res.json({ columns, total: columns.reduce((n, c) => n + c.count, 0) });
});

// The choices in the filter bar, from what is really on this person's leads.
// How many leads each side of the switch holds, with the other filters applied.
leads.get('/origins', async (req, res) => {
  const base = await where(req, { ...req.query, origin: '' });
  const keys = Object.keys(ORIGINS);
  const counts = await Promise.all(keys.map((k) => Lead.countDocuments({ $and: [base, ORIGINS[k]] })));
  const origins = Object.fromEntries(keys.map((k, i) => [k, counts[i]]));
  res.json({ origins: { '': counts.reduce((a, b) => a + b, 0), ...origins } });
});

leads.get('/facets', async (req, res) => {
  const scope = await leadScope(req.user);
  const top = (path, unwind) => Lead.aggregate([
    { $match: scope }, ...(unwind ? [{ $unwind: `$${path}` }] : []),
    { $group: { _id: `$${path}`, n: { $sum: 1 } } }, { $match: { _id: { $nin: ['', null] } } }, { $sort: { n: -1, _id: 1 } }, { $limit: 200 },
  ]).then((rows) => rows.map((r) => ({ value: r._id, n: r.n })));
  // Typed by hand in many ways, so spellings that differ only in case are added together.
  const typed = async (path, key) => {
    const rows = await Lead.aggregate([{ $match: { $and: [scope, { [path]: { $nin: ['', null] } }] } }, { $group: { _id: `$${path}`, n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
    const out = new Map();
    for (const r of rows) {
      const k = key(r._id);
      if (!k) continue;
      const seen = out.get(k);
      if (seen) seen.n += r.n; else out.set(k, { value: k, label: String(r._id).split(path === 'city' ? ',' : '\n')[0].trim(), n: r.n });
    }
    return [...out.values()].sort((a, b) => b.n - a.n).slice(0, 300);
  };
  const answer = (name) => Lead.aggregate([
    { $match: { $and: [scope, { [`registrations.answers.${name}`]: { $exists: true } }] } }, { $unwind: '$registrations' },
    { $group: { _id: { v: `$registrations.answers.${name}`, lead: '$_id' } } }, { $group: { _id: '$_id.v', n: { $sum: 1 } } },
    { $match: { _id: { $nin: ['', null] } } }, { $sort: { n: -1 } }, { $limit: 30 },
  ]).then((rows) => rows.map((r) => ({ value: String(r._id), n: r.n })));
  const [source, utm_source, campaign, tag, utm_campaign, city, college, start, funding] = await Promise.all([
    top('source'), top('utm_source'), top('campaigns', true), top('tags', true), top('utm_campaign'),
    typed('city', cityKey), typed('college', (c) => String(c).trim().toLowerCase()), answer('timeline'), answer('funding'),
  ]);
  res.json({ source, utm_source, campaign, tag, utm_campaign, city, college, start, funding });
});

const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  // A cell starting with = + - @ runs as a formula in Excel. Names come from public forms.
  if (/^[=+\-@\t\r]/.test(s) && !/^\+?\d[\d\s-]*$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

leads.get('/export', requireRole('admin'), async (req, res) => {
  const settings = await getSettings();
  const match = await where(req, req.query);
  const names = new Map((await User.find().select('name').lean()).map((u) => [String(u._id), u.name]));
  const day = (d) => (d ? `${istDay(d)} ${new Date(new Date(d).getTime() + 19800_000).toISOString().slice(11, 16)}` : '');
  const columns = [
    ['Name', (l) => l.name], ['Phone', (l) => l.phone], ['Email', (l) => l.email], ['City', (l) => l.city], ['Background', (l) => l.background],
    ['Stage', (l) => stageOf(settings, l.stage)?.label || l.stage], ['Owner', (l) => names.get(String(l.owner)) || ''], ['Score', (l) => l.score],
    ['Source', (l) => l.source], ['UTM Source', (l) => l.utm_source], ['Campaigns', (l) => l.campaigns.join('; ')], ['Tags', (l) => l.tags.join('; ')],
    ['Course', (l) => l.program], ['Created', (l) => day(l.createdAt)], ['Last contacted', (l) => day(l.lastContactedAt)], ['Calls', (l) => l.callCount],
    ['Next follow-up', (l) => day(l.nextFollowUpAt)], ['Paid for courses', (l) => l.paidCourse], ['Paid in total', (l) => l.paidTotal], ['Lost reason', (l) => l.lostReason],
    // An opt-out has to travel with the row, or the next tool to read this file will message them.
    ['Messages allowed', (l) => (l.optIn ? 'Yes' : 'No')], ['Consent recorded', (l) => day(l.consentAt)], ['Consent from', (l) => l.consentSource],
    ['Webinars attended', (l) => l.attendedCount || 0], ...(settings.fields || []).map((f) => [f.label, (l) => l.custom?.[f.key] ?? '']),
  ];
  const rows = await hide(req, await Lead.find(match).sort({ createdAt: -1 }).limit(50_000).lean());
  await audit(req.user, 'Exported leads', `${rows.length} leads`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="menler-leads-${istDay()}.csv"`);
  // The mark at the start is what makes Excel read names in Indian scripts correctly.
  res.send(`\uFEFF${[columns.map((c) => c[0]), ...rows.map((l) => columns.map((c) => c[1](l)))].map((r) => r.map(csvCell).join(',')).join('\r\n')}`);
});

/* ── Many at once ───────────────────────────────────────────────────────── */

leads.post('/bulk', requireRole('admin', 'manager'), async (req, res) => {
  const { ids, filters, action, value } = req.body || {};
  const settings = await getSettings();
  const match = Array.isArray(ids)
    ? { $and: [await leadScope(req.user), { _id: { $in: ids.filter(isId) } }] }
    : await where(req, filters || {});
  // The assign window: only leads nobody has, and only the first so many of them.
  if (req.body?.unassignedOnly === true) match.$and.push({ owner: null });
  const limit = Math.min(Math.max(Math.floor(Number(req.body?.limit)) || 0, 0), BULK_MAX);
  const order = { newest: { createdAt: -1, _id: -1 }, oldest: { createdAt: 1, _id: 1 }, score: { score: -1, createdAt: -1, _id: -1 } }[req.body?.order] || { createdAt: -1, _id: -1 };
  const count = limit || await Lead.countDocuments(match);
  if (count > BULK_MAX) throw fail(400, `That is ${count} leads. Narrow it to ${BULK_MAX} or fewer at a time.`);
  const rows = await Lead.find(match).sort(order).limit(limit);
  let changed = 0;

  if (action === 'assign') {
    changed = await assignLeads(rows, await assignee(req, value), req.user);
  } else if (action === 'share') {
    // Split evenly between several people, in turn.
    const people = await Promise.all(list(value).map((id) => assignee(req, id)));
    if (!people.length || people.includes(null)) throw fail(400, 'Choose who to share these with.');
    const piles = people.map(() => []);
    rows.forEach((l, i) => piles[i % people.length].push(l));
    for (let i = 0; i < people.length; i++) changed += await assignLeads(piles[i], people[i], req.user);
  } else if (action === 'stage') {
    const stage = stageOf(settings, str(value?.stage));
    if (!stage) throw fail(400, 'Choose a stage.');
    if (stage.kind === 'lost' && !str(value.lostReason)) throw fail(400, 'Choose why these were lost.');
    if (stage.kind === 'won') throw fail(400, 'Mark sales as won one at a time, with the amount.');
    const move = async (lead) => {
      const from = lead.stage;
      if (!applyStage(lead, stage.key, settings, { user: req.user, lostReason: str(value.lostReason, 100) })) return;
      lead.score = scoreOf(lead, settings);
      lead.updatedAt = new Date();
      if (stage.kind !== 'open') lead.nextFollowUpAt = null;
      // Someone is saving this one right now; leave it as they have it.
      try { await lead.save(); } catch (err) { if (err.name === 'VersionError') return; throw err; }
      await finishTasks(lead, settings, req.user);
      await log(lead, req.user, 'stage', `Moved to ${stage.label}`, { from, to: stage.key });
      changed += 1;
    };
    for (let i = 0; i < rows.length; i += 20) await Promise.all(rows.slice(i, i + 20).map(move));
  } else if (action === 'tag' || action === 'untag') {
    const tag = str(value, 40).toLowerCase();
    if (!tag) throw fail(400, 'Type a tag.');
    const r = await Lead.updateMany({ _id: { $in: rows.map((l) => l._id) } }, {
      ...(action === 'tag' ? { $addToSet: { tags: tag } } : { $pull: { tags: tag } }), $inc: { __v: 1 },
    });
    changed = r.modifiedCount;
  } else if (action === 'delete') {
    if (req.user.role !== 'admin') throw fail(403, 'Only an admin can delete leads.');
    const now = new Date();
    await Lead.updateMany({ _id: { $in: rows.map((l) => l._id) } }, { $set: { deletedAt: now, nextFollowUpAt: null }, $inc: { __v: 1 } });
    await Task.updateMany({ lead: { $in: rows.map((l) => l._id) }, doneAt: null }, { $set: { doneAt: now } });
    changed = rows.length;
  } else throw fail(400, 'Unknown action.');

  await audit(req.user, `Bulk: ${action}`, `${changed} leads`);
  res.json({ changed, matched: rows.length });
});

// The bin: deleted leads can be brought back.
leads.get('/deleted', requireRole('admin'), async (_req, res) => {
  res.json({ leads: await Lead.find({ deletedAt: { $ne: null } }).select('name phone email deletedAt owner stage').sort({ deletedAt: -1 }).limit(200).lean() });
});
leads.post('/:id/restore', requireRole('admin'), async (req, res) => {
  const lead = isId(req.params.id) && await Lead.findOne({ _id: req.params.id, deletedAt: { $ne: null } });
  if (!lead) throw fail(404, 'Not found in the bin.');
  const dup = await findDuplicate(lead, lead._id);
  if (dup) throw fail(409, `${dup.name || 'Someone'} already has this phone or email. Open that lead instead.`);
  lead.deletedAt = null;
  await lead.save();
  await audit(req.user, 'Restored a lead', lead.name);
  res.json({ ok: true });
});

/* ── One lead ───────────────────────────────────────────────────────────── */

async function detail(req, lead) {
  const settings = await getSettings();
  const browsers = [...new Set((lead.registrations || []).map((r) => r.visitor).filter(Boolean))];
  const [visits, activities, tasks] = await Promise.all([
    browsers.length ? Visitor.find({ _id: { $in: browsers } }).sort({ firstAt: 1 }).lean() : [],
    Activity.find({ lead: lead._id }).sort({ at: -1, _id: -1 }).limit(200).lean(),
    Task.find({ lead: lead._id, doneAt: null }).sort({ dueAt: 1 }).lean(),
  ]);
  const out = lead.toObject ? lead.toObject() : lead;
  return { lead: maskContact({ ...out, scoreParts: scoreParts(out, settings) }, req.user, settings), activities, tasks, visits: visits.length ? {
    views: visits.reduce((n, v) => n + v.views, 0), first: { at: visits[0].firstAt, ...visits[0].from },
    pages: visits.flatMap((v) => v.pages).sort((a, b) => b.at - a.at).slice(0, 30),
  } : null };
}

leads.get('/:id', async (req, res) => res.json(await detail(req, await ownLead(req))));

leads.post('/', async (req, res) => {
  const b = req.body || {};
  const settings = await getSettings();
  if (!str(b.name) || (!phoneKey(b.phone) && !emailKey(b.email))) throw fail(400, 'A name and a valid phone or email are needed.');
  if (str(b.email) && !emailKey(b.email)) throw fail(400, 'That email is not valid.');
  const dup = await findDuplicate(b);
  if (dup) {
    const visible = await Lead.exists({ $and: [{ _id: dup._id }, await leadScope(req.user)] });
    const holder = dup.owner ? (await User.findById(dup.owner).select('name').lean())?.name : null;
    // A salesperson learns who to ask, not what is in someone else's lead.
    throw fail(409, `This person is already in the CRM${holder ? `, with ${holder}` : ', not assigned yet'}.`, visible ? { leadId: String(dup._id) } : undefined);
  }
  const owner = req.user.role === 'sales' ? req.user : await assignee(req, b.owner);
  const lead = new Lead({
    name: str(b.name, 120), city: str(b.city, 100), background: str(b.background, 100), college: str(b.college, 200),
    program: settings.courses.some((c) => c.key === b.program) ? b.program : '',
    source: str(b.source, 120) || 'added-by-hand', channel: 'manual', tags: list(b.tags).map((t) => t.toLowerCase()),
    owner: owner?._id || null, assignedAt: owner ? new Date() : null,
  });
  setContact(lead, { phone: str(b.phone, 30), email: str(b.email, 200) });
  setTotals(lead);
  lead.score = scoreOf(lead, settings);
  await lead.save();
  await log(lead, req.user, 'created', 'Added by hand');
  if (str(b.note)) await log(lead, req.user, 'note', str(b.note, 4000));
  if (owner && String(owner._id) !== String(req.user._id)) await notify(owner._id, 'assigned', `New lead: ${lead.name}`, lead._id);
  res.status(201).json(await detail(req, lead));
});

const EDITABLE = { name: 'Name', phone: 'Phone', email: 'Email', city: 'City', background: 'Background', college: 'College', program: 'Course' };

leads.patch('/:id', async (req, res) => {
  const b = req.body || {};
  const settings = await getSettings();
  if (b.program && !settings.courses.some((c) => c.key === b.program)) throw fail(400, 'Choose a course from the list.');
  const { lead, result: changes } = await edit(req, async (l) => {
    if (b.phone !== undefined || b.email !== undefined) {
      // Their screen shows these hidden, so a save would write the dots back over the real thing.
      if (!canSeeContact(req.user, settings) && String(l.owner || '') !== String(req.user._id)) {
        throw fail(403, 'You cannot change the phone or email of a lead that is not yours.');
      }
      if (b.email && !emailKey(b.email)) throw fail(400, 'That email is not valid.');
      if (b.phone && !phoneKey(b.phone)) throw fail(400, 'That phone number is not valid.');
      const phone = b.phone ?? l.phone;
      const email = b.email ?? l.email;
      if (!phoneKey(phone) && !emailKey(email)) throw fail(400, 'Keep at least a phone or an email.');
      // Only a value being changed is checked: an old clash should not block fixing a typo in the name.
      const dup = await findDuplicate({ phone: phoneKey(phone) !== l.phoneKey ? phone : '', email: emailKey(email) !== l.emailKey ? email : '' }, l._id);
      if (dup) throw fail(409, 'Another lead already has that phone or email.');
    }
    const diff = [];
    for (const [f, label] of Object.entries(EDITABLE)) {
      if (b[f] === undefined || str(b[f], 200) === l[f]) continue;
      diff.push(`${label}: ${l[f] || 'empty'} → ${str(b[f], 200) || 'empty'}`);
      if (f === 'phone' || f === 'email') setContact(l, { [f]: str(b[f], 200) });
      else l[f] = str(b[f], 200);
    }
    if (b.custom && typeof b.custom === 'object') {
      const own = { ...(l.custom || {}) };
      for (const f of settings.fields || []) {
        if (!Object.hasOwn(b.custom, f.key) || str(b.custom[f.key], 500) === String(own[f.key] ?? '')) continue;
        const v = str(b.custom[f.key], 500);
        if (v && f.type === 'number' && !Number.isFinite(Number(v))) throw fail(400, `${f.label} should be a number.`);
        diff.push(`${f.label}: ${own[f.key] || 'empty'} → ${v || 'empty'}`);
        own[f.key] = v;
      }
      l.custom = own;
      l.markModified('custom');
    }
    if (b.tags !== undefined) l.tags = [...new Set(list(b.tags).map((t) => t.toLowerCase().slice(0, 40)))];
    if (typeof b.optIn === 'boolean' && b.optIn !== l.optIn) {
      setConsent(l, b.optIn, { source: req.user.role === 'sales' ? 'sales' : 'admin', by: req.user, note: str(b.consentNote, 200) });
      diff.push(b.optIn ? 'Messages allowed' : 'Asked not to be messaged');
    }
    l.score = scoreOf(l, settings);
    return diff;
  });
  if (changes.length) await log(lead, req.user, 'edit', changes.join('\n'));
  res.json(await detail(req, lead));
});

/** Adds the next follow-up, replacing any still open: one person, one next step. */
async function setFollowUp(lead, user, followUp) {
  const dueAt = toDate(followUp?.dueAt);
  if (!dueAt) return;
  const kind = ['call', 'whatsapp', 'meeting', 'email', 'other'].includes(followUp.kind) ? followUp.kind : 'call';
  const note = str(followUp.note, 500);
  await Task.updateMany({ lead: lead._id, doneAt: null }, { $set: { doneAt: new Date(), doneBy: user._id } });
  await Task.create({ lead: lead._id, owner: lead.owner || user._id, kind, note, dueAt, createdBy: user._id });
  await log(lead, user, 'followup', note ? `Follow-up set: ${note}` : 'Follow-up set', { dueAt, kind });
}

function checkStage(settings, b, lead) {
  const stage = stageOf(settings, str(b.stage));
  if (!stage) throw fail(400, 'Choose a stage.');
  if (stage.key !== lead.stage) {
    if (stage.kind === 'lost' && !str(b.lostReason)) throw fail(400, 'Choose why this lead was lost.');
    if (stage.kind === 'won' && !(Number(b.dealValue) > 0) && !(lead.paidCourse > 0)) throw fail(400, 'Enter the amount agreed for the course.');
  }
  return stage;
}
const stageOptions = (b, lead, user) => ({ user, lostReason: str(b.lostReason, 100), dealValue: Number(b.dealValue) || lead.paidCourse || null });

leads.post('/:id/stage', async (req, res) => {
  const b = req.body || {};
  const settings = await getSettings();
  const { lead, result } = await edit(req, async (l) => {
    const stage = checkStage(settings, b, l);
    const from = l.stage;
    const moved = applyStage(l, stage.key, settings, stageOptions(b, l, req.user));
    if (moved) await finishTasks(l, settings, req.user);
    l.score = scoreOf(l, settings);
    return { moved, from, stage };
  });
  if (result.moved) {
    await log(lead, req.user, 'stage', `Moved to ${result.stage.label}${lead.lostReason ? `: ${lead.lostReason}` : ''}`, { from: result.from, to: lead.stage });
    if (result.stage.kind === 'won') {
      const admins = await User.find({ role: 'admin', active: true, _id: { $ne: req.user._id } }).select('_id').lean();
      await Promise.all(admins.map((a) => notify(a._id, 'won', `${req.user.name} marked ${lead.name} as won`, lead._id)));
    }
  }
  res.json(await detail(req, lead));
});

/* ── Money taken outside the website checkout ───────────────────────────── */

// Written as they read inside a sentence: "Recorded ₹500 received for X by UPI".
export const METHODS = { upi: 'UPI', card: 'card', bank: 'bank transfer', link: 'payment link', cash: 'cash', other: '' };

leads.post('/:id/payment', async (req, res) => {
  const b = req.body || {};
  const settings = await getSettings();
  const amount = Math.round(Number(b.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw fail(400, 'Enter how much was received.');
  if (amount > 10_000_000) throw fail(400, 'That amount looks wrong. Check it and try again.');
  const method = Object.hasOwn(METHODS, b.method) ? b.method : 'other';
  const at = toDate(b.at) || new Date();
  if (at > new Date(Date.now() + 86400_000)) throw fail(400, 'A payment cannot be in the future.');
  // Either one of our courses, or anything else they paid for, written in.
  const course = settings.courses.some((c) => c.key === b.program) ? b.program : '';
  const program = course || str(b.program, 120);
  if (!program) throw fail(400, 'Say what the payment is for.');

  const { lead, result } = await edit(req, async (l) => {
    l.payments.push({
      orderId: `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      program, course, status: 'PAID', amount, refunded: 0,
      dealPrice: Number(b.dealPrice) > 0 ? Math.round(Number(b.dealPrice)) : null,
      at, owner: l.owner, manual: true, method, reference: str(b.reference, 80), by: req.user._id, note: str(b.note, 300),
    });
    setTotals(l);
    const won = settings.autoWin && course && applyStage(l, 'won', settings, { at, user: req.user, dealValue: Number(b.dealPrice) > 0 ? Math.round(Number(b.dealPrice)) : amount });
    if (won) await finishTasks(l, settings, req.user);
    l.score = scoreOf(l, settings);
    return { won };
  });

  const what = settings.courses.find((c) => c.key === course)?.label || program;
  await log(lead, req.user, 'payment', `Recorded ₹${amount.toLocaleString('en-IN')} received for ${what}${METHODS[method] ? ` by ${METHODS[method]}` : ''}${b.reference ? `, ref ${str(b.reference, 80)}` : ''}`, { manual: true, amount, method });
  if (result.won) await log(lead, req.user, 'stage', 'Moved to Won because a course payment was recorded', { to: 'won' });
  // Money that nobody can check against a website order: the admins should see it go in.
  const admins = await User.find({ role: 'admin', active: true, _id: { $ne: req.user._id } }).select('_id').lean();
  await Promise.all(admins.map((a) => notify(a._id, 'payment', `${req.user.name} recorded ₹${amount.toLocaleString('en-IN')} from ${lead.name || lead.phone} by hand`, lead._id)));
  await audit(req.user, 'Recorded a payment by hand', `${lead.name || lead.phone}: ₹${amount} for ${what}`);
  res.json(await detail(req, lead));
});

leads.delete('/:id/payment/:orderId', requireRole('admin'), async (req, res) => {
  const { lead, result } = await edit(req, async (l) => {
    const row = l.payments.find((p) => p.orderId === req.params.orderId);
    if (!row) throw fail(404, 'That payment is not on this lead.');
    if (!row.manual) throw fail(400, 'This one came from the website, so it cannot be removed here.');
    l.payments = l.payments.filter((p) => p.orderId !== req.params.orderId);
    setTotals(l);
    l.score = scoreOf(l, await getSettings());
    return { amount: row.amount, program: row.program };
  });
  await log(lead, req.user, 'payment', `Removed a payment recorded by hand: ₹${result.amount.toLocaleString('en-IN')} for ${result.program}`, { manual: true, removed: true });
  await audit(req.user, 'Removed a payment recorded by hand', `${lead.name || lead.phone}: ₹${result.amount}`);
  res.json(await detail(req, lead));
});

export const OUTCOMES = {
  connected: 'Connected', no_answer: 'Did not answer', busy: 'Busy', switched_off: 'Switched off', call_back: 'Asked to call back', wrong_number: 'Wrong number',
};

leads.post('/:id/call', async (req, res) => {
  const b = req.body || {};
  const settings = await getSettings();
  const outcome = Object.hasOwn(OUTCOMES, b.outcome) ? b.outcome : null;
  if (!outcome) throw fail(400, 'Choose how the call went.');
  const at = new Date();
  const { lead, result } = await edit(req, async (l) => {
    const stage = b.stage ? checkStage(settings, b, l) : null;
    const from = l.stage;
    l.callCount += 1;
    l.lastOutcome = outcome;
    markContacted(l, at);
    const moved = stage ? applyStage(l, stage.key, settings, stageOptions(b, l, req.user)) : false;
    l.score = scoreOf(l, settings);
    return { moved, from, stage };
  });
  await log(lead, req.user, 'call', str(b.note, 4000), { outcome, minutes: Math.min(Math.max(Number(b.minutes) || 0, 0), 600) }, at);
  if (result.moved) await log(lead, req.user, 'stage', `Moved to ${result.stage.label}${lead.lostReason ? `: ${lead.lostReason}` : ''}`, { from: result.from, to: lead.stage });
  // The call is the follow-up that was due, so it is ticked off with it.
  await Task.updateMany({ lead: lead._id, doneAt: null, dueAt: { $lt: new Date(at.getTime() + 3600_000) } }, { $set: { doneAt: at, doneBy: req.user._id } });
  if (stageOf(settings, lead.stage)?.kind === 'open') await setFollowUp(lead, req.user, b.followUp);
  else await finishTasks(lead, settings, req.user);
  lead.nextFollowUpAt = await refreshFollowUp(lead._id);
  res.json(await detail(req, lead));
});

leads.post('/:id/note', async (req, res) => {
  const text = str(req.body?.text, 4000);
  if (!text) throw fail(400, 'Type a note first.');
  const lead = await ownLead(req);
  await log(lead, req.user, 'note', text);
  res.json(await detail(req, lead));
});

// WhatsApp and email open in their own app; this records that it was used.
leads.post('/:id/message', async (req, res) => {
  const via = ['whatsapp', 'email', 'sms'].includes(req.body?.via) ? req.body.via : 'whatsapp';
  const { lead } = await edit(req, async (l) => markContacted(l));
  await log(lead, req.user, 'message', str(req.body?.text, 2000), { via });
  res.json(await detail(req, lead));
});

leads.post('/:id/followup', async (req, res) => {
  const lead = await ownLead(req);
  if (!toDate(req.body?.dueAt)) throw fail(400, 'Choose a date and time.');
  await setFollowUp(lead, req.user, req.body);
  lead.nextFollowUpAt = await refreshFollowUp(lead._id);
  res.json(await detail(req, lead));
});

leads.post('/:id/assign', requireRole('admin', 'manager'), async (req, res) => {
  const lead = await ownLead(req);
  await assignLeads([lead], await assignee(req, req.body?.owner), req.user);
  res.json(await detail(req, await Lead.findById(lead._id)));
});

/** Joins a second record of the same person into this one. */
leads.post('/:id/merge', requireRole('admin', 'manager'), async (req, res) => {
  const settings = await getSettings();
  const otherId = str(req.body?.other);
  if (!isId(otherId) || otherId === req.params.id) throw fail(400, 'Choose another lead to join.');
  const other = await Lead.findOne({ $and: [{ _id: otherId }, await leadScope(req.user)] });
  if (!other) throw fail(404, 'The other lead was not found.');
  const { lead } = await edit(req, async (l) => {
    const batch = new Batch(settings);
    batch.index(l);
    batch.take({ ...other.toObject(), ref: l.registrations[0]?.ref, phone: l.phone || other.phone, email: l.email || other.email }, { channel: l.channel, createdAt: other.createdAt });
    const refs = new Set(l.registrations.map((r) => r.ref));
    const orders = new Set(l.payments.map((p) => p.orderId));
    l.registrations.push(...other.registrations.filter((r) => !refs.has(r.ref)));
    l.payments.push(...other.payments.filter((p) => !orders.has(p.orderId)));
    l.campaigns = [...new Set([...l.campaigns, ...other.campaigns])];
    l.tags = [...new Set([...l.tags, ...other.tags])];
    l.callCount += other.callCount;
    l.custom = { ...(other.custom || {}), ...Object.fromEntries(Object.entries(l.custom || {}).filter(([, v]) => v !== '' && v != null)) };
    l.markModified('custom');
    const came = other.attended.filter((a) => !l.attended.some((x) => x.key === a.key));
    // Counts brought in from a file have no list behind them, so the larger one stands.
    l.attendedCount = Math.max(l.attendedCount + came.length, other.attendedCount);
    l.attended.push(...came);
    // If either record said no, the joined one says no, and keeps the reason it was given.
    if (!other.optIn && l.optIn) {
      setConsent(l, false, { source: other.consentSource || 'merge', note: other.consentNote });
      if (other.consentAt) l.consentAt = other.consentAt;
      l.consentBy = other.consentBy;
    }
    const pick = (f, fn) => { const v = [l[f], other[f]].filter(Boolean).map(Number); l[f] = v.length ? new Date(fn(...v)) : null; };
    pick('firstContactedAt', Math.min);
    pick('lastContactedAt', Math.max);
    pick('lastRegisteredAt', Math.max);
    pick('paymentFailedAt', Math.max);
    setTotals(l);
    l.score = scoreOf(l, settings);
  });
  await Activity.updateMany({ lead: other._id }, { $set: { lead: lead._id } });
  await Task.updateMany({ lead: other._id }, { $set: { lead: lead._id, owner: lead.owner } });
  await moveRuns(other._id, lead._id);
  await Message.updateMany({ lead: other._id }, { $set: { lead: lead._id } });
  for (const p of await CampaignPerson.find({ lead: other._id }).select('_id').lean()) {
    await CampaignPerson.updateOne({ _id: p._id }, { $set: { lead: lead._id } }).catch(async (err) => { if (err.code !== 11000) throw err; await CampaignPerson.deleteOne({ _id: p._id }); });
  }
  if (other.waAt) {
    const newer = !lead.waAt || other.waAt > lead.waAt;
    await Lead.updateOne({ _id: lead._id }, { $max: { waInAt: other.waInAt }, $inc: { waUnread: other.waUnread || 0 }, ...(newer ? { $set: { waAt: other.waAt, waText: other.waText } } : {}) });
  }
  await Lead.deleteOne({ _id: other._id });
  await log(lead, req.user, 'merge', `Joined with another record: ${[other.name, other.phone, other.email].filter(Boolean).join(', ')}`);
  lead.nextFollowUpAt = await refreshFollowUp(lead._id);
  await audit(req.user, 'Joined two leads', lead.name);
  res.json(await detail(req, lead));
});

leads.get('/:id/duplicates', requireRole('admin', 'manager'), async (req, res) => {
  const lead = await ownLead(req);
  const or = [];
  if (lead.phoneKey) or.push({ phoneKey: lead.phoneKey });
  if (lead.emailKey) or.push({ emailKey: lead.emailKey });
  if (lead.name.trim().includes(' ')) or.push({ name: lead.name });
  const rows = await Lead.find({ $and: [await leadScope(req.user), { _id: { $ne: lead._id } }, { $or: or.length ? or : [{ _id: null }] }] })
    .select('name phone email stage owner createdAt').limit(10).lean();
  res.json({ leads: rows });
});
