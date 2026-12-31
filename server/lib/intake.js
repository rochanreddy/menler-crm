import { Activity, Lead, User, notify } from './models.js';
import { applyStage, assignLeads, nextOwner, scoreOf, setConsent, setContact, setTotals } from './leads.js';
import { courseOf, getSettings } from './settings.js';
import { emailKey, phoneKey, str } from './util.js';

/**
 * A set of incoming records, matched against the leads already here.
 *
 * Everything that brings people in (website sync, file import, other tools)
 * goes through this, so "the same phone or email is the same person" is decided
 * in one place. Existing leads are fetched in one query per batch, and records
 * inside the batch match each other too.
 */
export class Batch {
  constructor(settings) {
    this.settings = settings;
    this.byPhone = new Map();
    this.byEmail = new Map();
    this.byRef = new Map();
    this.fresh = new Set();
    this.changed = new Set();
    this.failed = new Set();
    this.binned = new Set(); // ids of sign-ups and orders belonging to deleted leads
    this.activities = [];
  }

  static async load(records) {
    const batch = new Batch(await getSettings());
    const phones = [...new Set(records.map((r) => phoneKey(r.phone)).filter(Boolean))];
    const emails = [...new Set(records.map((r) => emailKey(r.email)).filter(Boolean))];
    const refs = [...new Set(records.map((r) => r.ref).filter(Boolean))];
    const found = await Lead.find({
      deletedAt: null,
      $or: [{ phoneKey: { $in: phones } }, { emailKey: { $in: emails } }, { 'registrations.ref': { $in: refs } }],
    }).sort({ createdAt: -1 });
    const orderIds = records.map((r) => r.orderId).filter(Boolean);
    const gone = await Lead.find({
      deletedAt: { $ne: null }, $or: [{ 'registrations.ref': { $in: refs } }, { 'payments.orderId': { $in: orderIds } }],
    }).select('registrations.ref payments.orderId').lean();
    for (const l of gone) {
      for (const r of l.registrations || []) batch.binned.add(r.ref);
      for (const p of l.payments || []) batch.binned.add(p.orderId);
    }
    found.forEach((l) => batch.index(l)); // oldest last, so the oldest record wins a tie
    return batch;
  }

  index(lead) {
    if (lead.phoneKey) this.byPhone.set(lead.phoneKey, lead);
    if (lead.emailKey) this.byEmail.set(lead.emailKey, lead);
    for (const r of lead.registrations) if (r.ref) this.byRef.set(r.ref, lead);
  }

  find({ ref, phone, email }) {
    return (ref && this.byRef.get(ref)) || this.byPhone.get(phoneKey(phone)) || this.byEmail.get(emailKey(email)) || null;
  }

  /** The matching lead, or a new one. Empty details on a match are filled in, never replaced. */
  take(person, { channel, createdAt = new Date() }) {
    let lead = this.find(person);
    const isNew = !lead;
    if (isNew) {
      lead = new Lead({ channel, createdAt, updatedAt: new Date(), stageChangedAt: createdAt });
      this.fresh.add(lead);
    } else if (!this.fresh.has(lead)) {
      this.changed.add(lead);
    }
    if (!lead.phoneKey && phoneKey(person.phone)) setContact(lead, { phone: str(person.phone, 30) });
    if (!lead.emailKey && emailKey(person.email)) setContact(lead, { email: str(person.email, 200) });
    for (const f of ['name', 'city', 'background', 'college', 'program', 'source', 'utm_source', 'utm_medium', 'utm_campaign', 'reportUrl']) {
      if (!lead[f] && person[f]) lead[f] = str(person[f], 200);
    }
    // Someone's first sign-up is when they became a lead, even if it is read second.
    if (createdAt < lead.createdAt) lead.createdAt = createdAt;
    this.index(lead);
    return { lead, isNew };
  }

  note(lead, type, text, at, data = {}, user = null) {
    this.activities.push({ lead: lead._id, user, type, text, at, data });
  }

  /**
   * Writes everything. False means a salesperson saved one of these leads at the
   * same moment: those are in `failed`, untouched, and the caller runs the same
   * records again (the ones that did save are recognised and skipped).
   */
  async save() {
    for (const lead of [...this.fresh, ...this.changed]) {
      setTotals(lead);
      lead.score = scoreOf(lead, this.settings);
      lead.updatedAt = new Date();
    }
    if (this.fresh.size) await Lead.insertMany([...this.fresh]);
    const changed = [...this.changed];
    for (let i = 0; i < changed.length; i += 10) {
      await Promise.all(changed.slice(i, i + 10).map((l) => l.save().catch((err) => {
        if (err.name !== 'VersionError') throw err;
        this.failed.add(l);
      })));
    }
    const lost = new Set([...this.failed].map((l) => String(l._id)));
    const keep = this.activities.filter((a) => !lost.has(String(a.lead)));
    if (keep.length) await Activity.insertMany(keep);
    return this.failed.size === 0;
  }
}

/** Free text from a form ("Claude AI Generalist") to one of our course keys, or ''. */
export function courseInterest(settings, text) {
  const t = String(text || '').toLowerCase();
  return settings.courses.find((c) => (c.match || []).some((m) => t.includes(m)))?.key || '';
}

/**
 * Runs records through a batch and saves it, trying again for any lead someone
 * was editing. Returns what `work` reported for each record that was saved.
 */
export async function intake(records, work) {
  const results = [];
  for (let tries = 0; tries < 5; tries++) {
    const batch = await Batch.load(records);
    const out = records.map((rec) => work(batch, rec)).filter(Boolean);
    const ok = await batch.save();
    results.push(...out.filter((r) => !batch.failed.has(r.lead)));
    if (ok) return results;
  }
  throw new Error('Some of these leads are being edited right now. Try again in a minute.');
}

/** Adds one sign-up to the batch. `rec` is the plain shape built by the callers. */
export function addRegistration(batch, rec, { channel }) {
  if (batch.binned.has(rec.ref)) return null;
  const program = courseInterest(batch.settings, rec.program);
  const { lead, isNew } = batch.take({ ...rec, program }, { channel, createdAt: rec.at });
  const known = lead.registrations.find((r) => r.ref === rec.ref);
  const row = {
    ref: rec.ref, at: rec.at, source: rec.source, campaign: rec.campaign, label: rec.label, program, page: rec.page,
    utm_source: rec.utm_source, utm_medium: rec.utm_medium, utm_campaign: rec.utm_campaign, utm_content: rec.utm_content,
    reportUrl: rec.reportUrl, file: rec.file || '', resource: rec.resource || '', visitor: rec.visitor || '', checkout: !!rec.checkout, verified: !!rec.verified, answers: rec.answers || {},
  };
  // A second number on a later sign-up is worth keeping: it may be the one that gets answered.
  if (phoneKey(rec.phone) && phoneKey(rec.phone) !== lead.phoneKey) row.answers.other_phone = rec.phone;

  if (rec.campaign && !lead.campaigns.includes(rec.campaign)) lead.campaigns.push(rec.campaign);

  if (known) {
    Object.assign(known, row);
    lead.markModified('registrations');
    return { lead, isNew, isNewRegistration: false };
  }
  lead.registrations.push(row);
  batch.byRef.set(rec.ref, lead);
  if (rec.reportUrl) lead.reportUrl = rec.reportUrl;
  if (rec.optIn === false) setConsent(lead, false, { source: channel, note: rec.label || rec.source || '' });
  if (!lead.lastRegisteredAt || rec.at > lead.lastRegisteredAt) lead.lastRegisteredAt = rec.at;
  batch.note(lead, 'registration', rec.label || rec.campaign || rec.source || 'Signed up', rec.at, { source: rec.source, campaign: rec.campaign });
  return { lead, isNew, isNewRegistration: true };
}

export function addPayment(batch, order, { live }) {
  const { settings } = batch;
  if (batch.binned.has(order.orderId)) return null;
  const course = courseOf(settings, order.program);
  const { lead } = batch.take({ ...order, program: course, source: 'website-payment' }, { channel: 'website', createdAt: order.at });
  let row = lead.payments.find((p) => p.orderId === order.orderId);
  const before = row ? { status: row.status, amount: row.amount, refunded: row.refunded } : null;
  if (!row) {
    lead.payments.push({ orderId: order.orderId, owner: lead.owner });
    row = lead.payments[lead.payments.length - 1];
  }
  // Credit goes to whoever had the lead at the time, even if it moves later.
  if (order.status === 'PAID' && before?.status !== 'PAID') row.owner = lead.owner;
  Object.assign(row, {
    program: order.program, course, status: order.status, amount: order.amount, refunded: order.refunded, dealPrice: order.dealPrice, at: order.at,
  });
  // The website may send again (from the admin): each sending is noted once.
  for (const s of order.sent || []) {
    if (row.sent.some((x) => x.what === s.what && +x.at === +s.at)) continue;
    row.sent.push(s);
    batch.note(lead, 'auto', `The website emailed: ${s.what}`, s.at, { orderId: order.orderId });
  }
  const paidFor = new Set(lead.payments.filter((p) => p.status === 'PAID').map((p) => p.program));
  const missed = lead.payments.filter((p) => p.status !== 'PAID' && !paidFor.has(p.program)).map((p) => p.at);
  lead.paymentFailedAt = missed.length ? new Date(Math.max(...missed)) : null;

  const money = `₹${Number(order.amount || 0).toLocaleString('en-IN')}`;
  const what = settings.courses.find((c) => c.key === course)?.label || order.program.replace(/-/g, ' ');
  const events = [];
  if (before?.status !== order.status) {
    const text = order.status === 'PAID' ? `Paid ${money} for ${what}`
      : order.status === 'FAILED' ? `Payment of ${money} failed for ${what}` : `Started but did not finish paying ${money} for ${what}`;
    batch.note(lead, 'payment', text, order.at, { orderId: order.orderId, status: order.status, amount: order.amount });
    events.push(text);
  } else if (order.status === 'PAID' && order.amount > before.amount) {
    const text = `Another payment received for ${what}: total now ${money}`;
    batch.note(lead, 'payment', text, new Date(), { orderId: order.orderId });
    events.push(text);
  }
  if (order.refunded > (before?.refunded || 0)) {
    batch.note(lead, 'payment', `Refunded ₹${order.refunded.toLocaleString('en-IN')} for ${what}`, live ? new Date() : order.at, { orderId: order.orderId });
    events.push('refund');
  }
  const newlyPaid = order.status === 'PAID' && before?.status !== 'PAID';
  let won = false;
  if (settings.autoWin && course && newlyPaid && order.refunded < order.amount) {
    if (applyStage(lead, 'won', settings, { at: order.at, dealValue: order.dealPrice || order.amount })) {
      batch.note(lead, 'stage', 'Moved to Won because a course payment came in', order.at, { to: 'won' });
      won = true;
    }
  }
  return { lead, course, events, won };
}

/** Auto-sharing and the bell, for records that arrived just now (never for history). */
export async function announce({ newLeads, returning, payments }) {
  const settings = await getSettings();
  const admins = await User.find({ role: 'admin', active: true }).select('_id').lean();
  let unassigned = 0;
  for (const lead of newLeads) {
    const owner = lead.owner ? null : await nextOwner(lead, settings);
    if (owner) await assignLeads([lead], owner, null);
    else if (!lead.owner) unassigned += 1;
  }
  if (unassigned) {
    const text = unassigned === 1 ? '1 new lead is waiting to be assigned' : `${unassigned} new leads are waiting to be assigned`;
    await Promise.all(admins.map((a) => notify(a._id, 'unassigned', text)));
  }
  for (const lead of returning) {
    if (lead.owner) await notify(lead.owner, 'returned', `${lead.name || lead.phone} signed up again`, lead._id);
  }
  for (const { lead, course, events } of payments) {
    const text = events.filter((e) => e !== 'refund')[0];
    if (!text) continue;
    const who = new Set([lead.owner, ...(course ? admins.map((a) => a._id) : [])].filter(Boolean).map(String));
    await Promise.all([...who].map((id) => notify(id, 'payment', `${lead.name || lead.phone}: ${text}`, lead._id)));
  }
}
