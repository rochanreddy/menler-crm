import { Activity, Lead, Task, User, notify } from './models.js';
import { courseOf, stageOf } from './settings.js';
import { DAY, emailKey, phoneKey } from './util.js';

export const log = (lead, user, type, text, data = {}, at = new Date()) =>
  Activity.create({ lead: lead._id, user: user?._id || null, type, text, data, at });

/**
 * How likely someone is to buy, 0-100, from things they actually did. The parts
 * are returned so the screen can say why, rather than showing a bare number.
 */
export function scoreParts(lead, settings) {
  const parts = [];
  const add = (points, why) => parts.push({ points, why });
  const regs = lead.registrations || [];
  const pays = lead.payments || [];
  if (lead.paidCourse > 0) add(60, 'Paid for a course');
  else if (pays.some((p) => p.course && p.status !== 'PAID')) add(45, 'Started paying for a course');
  else if (lead.paidTotal > 0) add(25, 'Paid for a workshop or playbook');
  if (lead.program && courseOf(settings, lead.program)) add(20, 'Chose a course');
  if (regs.some((r) => r.answers?.timeline || r.answers?.funding)) add(15, 'Answered the application questions');
  if (regs.length > 1) add(Math.min(20, (regs.length - 1) * 7), `Came back, ${regs.length} sign-ups`);
  if (regs.some((r) => r.checkout)) add(5, 'Finished a workshop checkout');
  if (regs.some((r) => r.verified)) add(5, 'Phone or email verified');
  if (['l3', 'l4'].includes(lead.stage)) add(20, 'Marked interested by sales');
  const last = lead.lastRegisteredAt ? (Date.now() - new Date(lead.lastRegisteredAt)) / DAY : Infinity;
  if (last <= 3) add(15, 'Active in the last 3 days');
  else if (last <= 14) add(8, 'Active in the last 2 weeks');
  return parts;
}
export const scoreOf = (lead, settings) => Math.min(100, scoreParts(lead, settings).reduce((n, p) => n + p.points, 0));

export function setTotals(lead) {
  const paid = (lead.payments || []).filter((p) => p.status === 'PAID');
  const net = (rows) => rows.reduce((n, p) => n + (p.amount || 0) - (p.refunded || 0), 0);
  lead.paidTotal = net(paid);
  lead.paidCourse = net(paid.filter((p) => p.course));
}

/** Moves a lead to a stage, with every date and field that depends on it. Does not save. */
export function applyStage(lead, key, settings, { user = null, at = new Date(), lostReason, dealValue } = {}) {
  const stage = stageOf(settings, key);
  if (!stage) return false;
  if (stage.kind === 'lost' && lostReason) lead.lostReason = lostReason;
  if (stage.kind === 'won' && dealValue) lead.dealValue = dealValue;
  if (lead.stage === key) return false;
  lead.stage = key;
  lead.stageChangedAt = at;
  if (!lead.stagesReached.includes(key)) lead.stagesReached.push(key);
  lead.wonAt = stage.kind === 'won' ? at : null;
  lead.wonBy = stage.kind === 'won' ? lead.owner || user?._id || null : null;
  lead.closedAt = ['lost', 'invalid'].includes(stage.kind) ? at : null;
  if (stage.kind !== 'lost') lead.lostReason = '';
  if (stage.kind !== 'won') lead.dealValue = null;
  return true;
}

/** A finished lead has nothing left to follow up. Call before saving. */
export async function finishTasks(lead, settings, user) {
  if (stageOf(settings, lead.stage)?.kind === 'open') return;
  await Task.updateMany({ lead: lead._id, doneAt: null }, { $set: { doneAt: new Date(), doneBy: user?._id || null } });
  lead.nextFollowUpAt = null;
}

/**
 * Closes the open follow-ups on leads that have just finished. Used where the
 * lead is saved by a batch rather than by hand, so nobody is left with a
 * callback for a customer who has already paid.
 */
export async function closeFollowUps(leadIds) {
  if (!leadIds.length) return;
  await Task.updateMany({ lead: { $in: leadIds }, doneAt: null }, { $set: { doneAt: new Date() } });
  await Lead.updateMany({ _id: { $in: leadIds } }, { $set: { nextFollowUpAt: null } });
}

export async function refreshFollowUp(leadId) {
  const next = await Task.findOne({ lead: leadId, doneAt: null }).sort({ dueAt: 1 }).select('dueAt').lean();
  await Lead.updateOne({ _id: leadId }, { $set: { nextFollowUpAt: next?.dueAt || null } });
  return next?.dueAt || null;
}

export function markContacted(lead, at = new Date()) {
  lead.firstContactedAt = lead.firstContactedAt || at;
  lead.lastContactedAt = at;
}

export function setContact(lead, { phone, email }) {
  if (phone !== undefined) { lead.phone = phone; lead.phoneKey = phoneKey(phone); }
  if (email !== undefined) { lead.email = email; lead.emailKey = emailKey(email); }
}

/**
 * Records whether we may message someone, and where that answer came from.
 * An opt-out has to survive a move, a merge and an export, so the reason is
 * kept beside the flag rather than only in the timeline. Does not save.
 */
export function setConsent(lead, optIn, { source, by = null, note = '' } = {}) {
  if (lead.optIn === optIn && lead.consentSource) return false;
  lead.optIn = optIn;
  lead.consentAt = new Date();
  lead.consentBy = by?._id || null;
  lead.consentSource = source;
  lead.consentNote = note;
  return true;
}

/** The lead already holding this phone or email, if any. */
export async function findDuplicate({ phone, email }, exceptId = null) {
  const not = exceptId ? { _id: { $ne: exceptId } } : {};
  const pk = phoneKey(phone);
  const ek = emailKey(email);
  return (pk && await Lead.findOne({ phoneKey: pk, deletedAt: null, ...not }))
    || (ek && await Lead.findOne({ emailKey: ek, deletedAt: null, ...not }))
    || null;
}

/**
 * Gives leads to one person (or nobody). Open follow-ups move with the lead, so
 * nothing promised to a customer stays on a list its new owner cannot see.
 */
export async function assignLeads(leads, owner, by) {
  const moving = leads.filter((l) => String(l.owner || '') !== String(owner?._id || ''));
  if (!moving.length) return 0;
  const ids = moving.map((l) => l._id);
  const at = new Date();
  await Lead.updateMany({ _id: { $in: ids } }, { $set: { owner: owner?._id || null, assignedAt: owner ? at : null, updatedAt: at }, $inc: { __v: 1 } });
  await Task.updateMany({ lead: { $in: ids }, doneAt: null }, { $set: { owner: owner?._id || null } });
  await Activity.insertMany(ids.map((lead) => ({
    lead,
    user: by?._id || null,
    type: 'assign',
    at,
    text: owner ? `Assigned to ${owner.name}` : 'Moved to unassigned',
    data: { to: owner?._id || null },
  })));
  if (owner && String(owner._id) !== String(by?._id || '')) {
    const one = moving.length === 1 ? moving[0] : null;
    await notify(owner._id, 'assigned', one ? `New lead: ${one.name || one.phone || one.email}` : `${ids.length} new leads assigned to you`, one?._id || null);
  }
  return ids.length;
}

/**
 * Picks who gets a new lead when sharing is automatic: the first matching
 * rule's people, else the whole sales team; whoever was given one longest ago
 * goes next. The update is the claim, so two leads arriving together go to two
 * people.
 */
export async function nextOwner(lead, settings) {
  if (settings.assignment.mode !== 'auto') return null;
  const values = { source: [lead.source], campaign: lead.campaigns, utm_source: [lead.utm_source], program: [lead.program] };
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const rule = settings.assignment.rules.find((r) => r.users?.length && (values[r.field] || []).some((v) => v && same(v, r.value)));
  const base = { active: true, available: true };
  const take = (f) => User.findOneAndUpdate(f, { $set: { lastAutoAssignedAt: new Date() } }, { sort: { lastAutoAssignedAt: 1, _id: 1 }, new: true });
  return (rule && await take({ ...base, _id: { $in: rule.users } })) || take({ ...base, role: 'sales' });
}
