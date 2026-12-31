import mongoose from 'mongoose';
import { Config, Lead } from './models.js';
import { addPayment, addRegistration, announce, intake } from './intake.js';
import { closeFollowUps } from './leads.js';
import { DAY, emailKey, phoneKey, str } from './util.js';

const PAGE = 500;
const OVERLAP = 2 * 60_000; // re-read the last two minutes; records are matched by id, so twice is harmless
const ABANDONED = 20 * 60_000; // an unpaid checkout is "not finished" after this long
const LEASE = 5 * 60_000;

// Never copied into the CRM: spent one-time codes, the spam trap, file paths.
const PRIVATE = /^(otp|hp_field|pdf$|visitor_id$|resource_pdf|items$|order_id$|leadId$|password|token)/i;

// Some campaign pages do not send their name, but the page address has it.
const campaignFromPage = (page) => /\/campaign\/([\w-]+)/.exec(String(page || ''))?.[1] || '';

const FREE_FILE = /^https:\/\/(menler\.in\/(pdfs|question_banks|free)\/|cdn\.sanity\.io\/files\/)[^\s"'<>]+$/i;
/** The free PDF someone asked for. The form is public, so only links to our own files count: this address gets emailed. */
export function fileOf(doc) {
  if (/^enrol/i.test(doc.source || '')) return ''; // on its way to paying for it
  const path = doc.source === 'PDF page' ? doc.page : doc.extra?.pdf || doc.resource_pdf;
  if (typeof path !== 'string' || !path || path.includes('..')) return '';
  const url = path.startsWith('/') ? `https://menler.in${encodeURI(path)}` : path;
  return url.length <= 600 && FREE_FILE.test(url) ? url : '';
}

/** A document from the website's `leads` collection, in the CRM's own words. */
export function fromWebsiteLead(doc) {
  const extra = doc.extra && typeof doc.extra === 'object' ? doc.extra : {};
  const answers = {};
  for (const [k, v] of Object.entries(extra)) {
    if (PRIVATE.test(k) || ['campaign', 'city', 'college', 'workshop'].includes(k)) continue;
    const text = Array.isArray(v) ? v.filter((x) => typeof x !== 'object').join(', ') : str(v, 300);
    if (text) answers[k.replace(/[.$]/g, '_')] = text;
  }
  if (doc.message) answers.message = str(doc.message, 1000);
  if (doc.resource) answers.resource = str(doc.resource, 300);
  return {
    ref: String(doc._id),
    at: doc.createdAt || doc._id.getTimestamp(),
    name: str(doc.name, 120),
    phone: str(doc.phone, 30),
    email: str(doc.email, 200),
    city: str(extra.city, 100),
    college: str(extra.college, 200),
    background: str(doc.background, 100),
    program: str(doc.program || doc.track, 120),
    source: str(doc.source, 120) || 'website',
    campaign: str(extra.campaign, 160) || campaignFromPage(doc.page_url) || campaignFromPage(doc.page),
    label: str(extra.workshop || doc.cta_label || doc.section, 200),
    page: str(doc.page_url || doc.page, 400),
    utm_source: str(doc.utm_source, 120),
    utm_medium: str(doc.utm_medium, 120),
    utm_campaign: str(doc.utm_campaign, 160),
    utm_content: str(doc.utm_content, 160),
    reportUrl: str(doc.report_url, 400),
    file: fileOf(doc),
    resource: str(doc.resource, 200),
    visitor: str(extra.visitor_id, 60),
    checkout: !!doc.checkout_completed,
    verified: !!doc.verified,
    optIn: doc.communication_optin !== false,
    answers,
  };
}

/** What the website has emailed for an order, by itself. */
function sentFor(o) {
  const x = o.extra || {};
  const files = Number(x.resources_count) || 0;
  return [
    x.resources_sent_at && { what: files ? `Playbooks (${files} files)` : 'Playbooks', at: new Date(x.resources_sent_at) },
    x.delivered_pdf && { what: str(x.delivered_pdf, 200).split('/').pop().replace(/\.pdf$/i, '').replace(/_/g, ' '), at: new Date(x.delivered_at || o.paid_at || o.createdAt) },
    o.enrol_email_at && { what: 'Payment confirmation', at: new Date(o.enrol_email_at) },
  ].filter(Boolean);
}

/** A document from the website's `orders` collection. */
export function fromWebsiteOrder(o) {
  return {
    orderId: String(o.order_id || o._id),
    ref: o.leadId ? String(o.leadId) : '',
    program: str(o.program, 120),
    amount: Number(o.amount) || 0,
    refunded: Number(o.extra?.refunded_amount) || 0,
    dealPrice: Number(o.extra?.sold_price) || null,
    status: str(o.status, 20) || 'CREATED',
    at: o.paid_at || o.createdAt || o._id.getTimestamp(),
    name: str(o.customer_name, 120),
    email: str(o.customer_email, 200),
    phone: str(o.customer_phone, 30),
    sent: sentFor(o),
  };
}

const usable = (r) => (phoneKey(r.phone) || emailKey(r.email)) && String(r.program).toLowerCase() !== 'test';

/** Reads a collection forward from `since`, a page at a time, oldest change first. */
async function* changed(collection, since) {
  let last = null;
  for (;;) {
    const match = last
      ? { $or: [{ updatedAt: { $gt: last.updatedAt } }, { updatedAt: last.updatedAt, _id: { $gt: last._id } }] }
      : since ? { updatedAt: { $gte: new Date(since - OVERLAP) } } : { updatedAt: { $type: 'date' } };
    const docs = await collection.find(match).sort({ updatedAt: 1, _id: 1 }).limit(PAGE).toArray();
    if (docs.length) yield docs;
    if (docs.length < PAGE) return;
    last = docs[docs.length - 1];
  }
}

async function run(state) {
  const db = mongoose.connection.db;
  const live = !!state.ready; // until history is in: no bell, no sharing out
  const startedAt = new Date();
  const news = { newLeads: new Map(), returning: new Map(), payments: [] };
  let leads = 0;
  let payments = 0;

  for await (const docs of changed(db.collection('leads'), state.leadsAt)) {
    const records = docs.map(fromWebsiteLead).filter(usable);
    for (const r of await intake(records, (batch, rec) => addRegistration(batch, rec, { channel: 'website' }))) {
      if (!r.isNewRegistration) continue;
      leads += 1;
      if (r.isNew) news.newLeads.set(String(r.lead._id), r.lead);
      else if (!news.newLeads.has(String(r.lead._id))) news.returning.set(String(r.lead._id), r.lead);
    }
    state.leadsAt = docs[docs.length - 1].updatedAt;
    await Config.updateOne({ _id: 'sync' }, { $set: { 'value.leadsAt': state.leadsAt } });
  }

  const takeOrders = async (docs) => {
    const old = Date.now() - ABANDONED;
    const records = docs.filter((o) => o.status !== 'CREATED' || o.createdAt < old).map(fromWebsiteOrder).filter(usable);
    if (!records.length) return;
    const all = await intake(records, (batch, rec) => addPayment(batch, rec, { live }));
    // Paying ends the chase: whoever owns the lead should not still be told to call them.
    await closeFollowUps(all.filter((r) => r.won).map((r) => r.lead._id));
    const done = all.filter((r) => r.events.length);
    payments += done.length;
    news.payments.push(...done);
  };
  for await (const docs of changed(db.collection('orders'), state.ordersAt)) {
    await takeOrders(docs);
    state.ordersAt = docs[docs.length - 1].updatedAt;
    await Config.updateOne({ _id: 'sync' }, { $set: { 'value.ordersAt': state.ordersAt } });
  }
  // Once: what was emailed for orders read before the CRM kept note of it.
  if (!state.sentRead) {
    await takeOrders(await db.collection('orders').find({ $or: [{ 'extra.resources_sent_at': { $exists: true } }, { 'extra.delivered_pdf': { $exists: true } }] }).toArray());
    await Config.updateOne({ _id: 'sync' }, { $set: { 'value.sentRead': true } });
  }
  // Checkouts too new to judge when they were first read.
  const waiting = await db.collection('orders')
    .find({ status: 'CREATED', createdAt: { $gt: new Date(Date.now() - DAY), $lt: new Date(Date.now() - ABANDONED) } }).toArray();
  const known = new Set(await Lead.distinct('payments.orderId', { 'payments.orderId': { $in: waiting.map((o) => o.order_id) } }));
  await takeOrders(waiting.filter((o) => !known.has(o.order_id)));

  // Set only once history is fully in, so a restart half way through does not
  // treat the rest of it as thousands of new leads.
  if (!live) {
    await Config.updateOne({ _id: 'sync' }, { $set: { 'value.ready': true, 'value.leadsAt': state.leadsAt || startedAt, 'value.ordersAt': state.ordersAt || startedAt } });
  }
  if (live) await announce({ newLeads: [...news.newLeads.values()], returning: [...news.returning.values()], payments: news.payments });
  return { leads, people: news.newLeads.size, payments };
}

/**
 * One pass over the website's new leads and payments. Safe to call from the
 * timer, the button and two servers at once: whoever takes the lease runs, the
 * rest return null.
 */
export async function syncOnce() {
  const now = new Date();
  await Config.updateOne({ _id: 'sync' }, { $setOnInsert: { value: {} } }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
  const doc = await Config.findOneAndUpdate(
    { _id: 'sync', $or: [{ 'value.leaseUntil': { $exists: false } }, { 'value.leaseUntil': { $lt: now } }] },
    { $set: { 'value.leaseUntil': new Date(now.getTime() + LEASE) } },
    { new: true },
  ).lean();
  if (!doc) return null;
  try {
    const result = await run({ ...doc.value });
    await Config.updateOne({ _id: 'sync' }, { $set: { 'value.leaseUntil': new Date(0), 'value.lastRunAt': new Date(), 'value.lastError': '', ...(result.leads || result.payments ? { 'value.lastResult': result } : {}) } });
    return result;
  } catch (err) {
    await Config.updateOne({ _id: 'sync' }, { $set: { 'value.leaseUntil': new Date(0), 'value.lastError': err.message, 'value.lastErrorAt': new Date() } });
    throw err;
  }
}

export function startSync(everyMs = 30_000) {
  const tick = async () => {
    try {
      const r = await syncOnce();
      if (r && (r.leads || r.payments)) console.log(`[sync] ${r.leads} sign-ups, ${r.people} new people, ${r.payments} payment changes`);
    } catch (err) {
      console.error('[sync] failed:', err.message);
    }
    setTimeout(tick, everyMs).unref();
  };
  tick();
}
