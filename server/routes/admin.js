import crypto from 'node:crypto';
import { Router } from 'express';
import { Audit, Config, Lead, User, View, audit } from '../lib/models.js';
import { requireRole, requireUser } from '../lib/auth.js';
import { applyStage, setConsent } from '../lib/leads.js';
import { BLANKS, OWNER_BLANKS } from '../lib/journeys.js';
import { bringEmails, bringJourneys, bringSetup, bringWhatsApp } from '../lib/amplifeed.js';
import { Batch, addRegistration, announce, courseInterest, intake } from '../lib/intake.js';
import { getSettings, saveSettings, stageOf } from '../lib/settings.js';
import { syncOnce } from '../lib/sync.js';
import { emailKey, fail, isId, list, phoneKey, str, toDate } from '../lib/util.js';

/* ── Settings ───────────────────────────────────────────────────────────── */

export const settings = Router();
settings.use(requireUser);

settings.get('/', async (req, res) => {
  const { inboundKey, assignment, ...open } = await getSettings();
  res.json({ settings: req.user.role === 'admin' ? { ...open, assignment, inboundKey } : open });
});

const KINDS = ['open', 'won', 'lost', 'invalid'];
// Stages the CRM itself moves leads to. They can be renamed and recoloured, not removed.
const FIXED = { created: 'open', won: 'won', closed: 'lost', invalid: 'invalid' };

async function cleanStages(input, now) {
  if (!Array.isArray(input) || input.length < 4 || input.length > 30) throw fail(400, 'Keep between 4 and 30 stages.');
  const keys = new Set();
  const out = input.map((s) => {
    const label = str(s?.label, 40);
    if (!label) throw fail(400, 'Every stage needs a name.');
    const key = str(s.key, 40) || `s_${crypto.randomBytes(4).toString('hex')}`;
    if (!/^[a-z0-9_]+$/.test(key) || keys.has(key)) throw fail(400, `There is a problem with the stage "${label}".`);
    keys.add(key);
    const kind = FIXED[key] || (KINDS.includes(s.kind) ? s.kind : 'open');
    return {
      key, label, kind, color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#6d5ae6',
      funnel: key === 'created' || kind === 'won' ? true : kind === 'open' && !!s.funnel,
      stale: Math.min(Math.max(Math.round(Number(s.stale) || 0), 0), 365),
    };
  });
  for (const k of Object.keys(FIXED)) if (!keys.has(k)) throw fail(400, `The "${stageOf(now, k)?.label || k}" stage is used by the CRM and cannot be removed.`);
  if (out.filter((s) => s.kind === 'won').length > 1) throw fail(400, 'Keep one "won" stage.');
  if (out[0].key !== 'created') throw fail(400, 'New leads start in the first stage, so it has to stay first.');
  for (const s of now.stages.filter((x) => !keys.has(x.key))) {
    const n = await Lead.countDocuments({ stage: s.key });
    if (n) throw fail(400, `${n} leads are in "${s.label}". Move them to another stage first.`);
  }
  return out;
}

/** A name that can be written inside { } in a message. */
export const fieldKey = (label) => { const k = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40); return k || 'field'; };
export function cleanFields(input, now) {
  if (input.length > 60) throw fail(400, 'Keep to 60 fields or fewer.');
  const taken = new Set([...BLANKS, ...OWNER_BLANKS]);
  return input.map((f) => {
    const label = str(f?.label, 60);
    if (!label) throw fail(400, 'Every field needs a name.');
    // The key never changes once it is made: what is written on leads, and in messages, hangs on it.
    let key = (now.fields || []).some((x) => x.key === f.key) ? f.key : fieldKey(label);
    for (let i = 2; taken.has(key); i++) key = `${fieldKey(label).slice(0, 36)}_${i}`;
    taken.add(key);
    const type = ['text', 'number', 'date', 'choice'].includes(f.type) ? f.type : 'text';
    const options = type === 'choice' ? [...new Set((Array.isArray(f.options) ? f.options : String(f.options || '').split('\n')).map((x) => str(x, 100)).filter(Boolean))].slice(0, 60) : [];
    if (type === 'choice' && !options.length) throw fail(400, `Add the choices for “${label}”.`);
    return { key, label, type, options };
  });
}

settings.put('/', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  const now = await getSettings();
  const patch = {};
  if (b.stages) patch.stages = await cleanStages(b.stages, now);
  if (b.lostReasons) {
    patch.lostReasons = [...new Set(list(b.lostReasons))].slice(0, 30);
    if (!patch.lostReasons.length) throw fail(400, 'Keep at least one reason.');
  }
  if (b.tags) patch.tags = [...new Set(list(b.tags).map((t) => t.toLowerCase().slice(0, 40)))].slice(0, 60);
  if (Array.isArray(b.templates)) {
    patch.templates = b.templates.map((t) => ({ name: str(t?.name, 60), body: str(t?.body, 1500) })).filter((t) => t.name && t.body).slice(0, 40);
  }
  if (Array.isArray(b.courses)) {
    patch.courses = b.courses.map((c) => ({ key: str(c?.key, 40), label: str(c?.label, 80), match: list(c?.match).map((m) => m.toLowerCase()) }))
      .filter((c) => c.key && c.label && c.match.length);
    if (!patch.courses.length) throw fail(400, 'Keep at least one course.');
  }
  if (Array.isArray(b.fields)) patch.fields = cleanFields(b.fields, now);
  if (typeof b.autoWin === 'boolean') patch.autoWin = b.autoWin;
  if (['assigned', 'team', 'all'].includes(b.leadVisibility)) patch.leadVisibility = b.leadVisibility;
  if (['everyone', 'manager', 'admin'].includes(b.contactMasking)) patch.contactMasking = b.contactMasking;
  if (b.assignment) {
    const rules = (Array.isArray(b.assignment.rules) ? b.assignment.rules : []).slice(0, 50).map((r) => ({
      field: ['source', 'campaign', 'utm_source', 'program'].includes(r?.field) ? r.field : 'campaign',
      value: str(r?.value, 160), users: list(r?.users).filter(isId),
    })).filter((r) => r.value && r.users.length);
    patch.assignment = { mode: b.assignment.mode === 'auto' ? 'auto' : 'manual', rules };
  }
  if (b.newInboundKey === true) patch.inboundKey = crypto.randomBytes(24).toString('base64url');
  if (b.newInboundKey === false) patch.inboundKey = '';
  const saved = await saveSettings(patch);
  await audit(req.user, 'Changed settings', Object.keys(patch).join(', '));
  res.json({ settings: saved });
});

/* ── Saved filters ──────────────────────────────────────────────────────── */

export const views = Router();
views.use(requireUser);
const canShare = (u) => u.role !== 'sales';

views.get('/', async (req, res) => {
  const rows = await View.find({ $or: [{ owner: req.user._id }, { shared: true }] }).sort({ name: 1 }).lean();
  res.json({ views: rows });
});
views.post('/', async (req, res) => {
  const name = str(req.body?.name, 60);
  if (!name) throw fail(400, 'Give this filter a name.');
  const filters = {};
  for (const [k, v] of Object.entries(req.body?.filters || {})) if (/^\w{1,20}$/.test(k) && str(v, 2000)) filters[k] = str(v, 2000);
  res.status(201).json({ view: await View.create({ name, filters, owner: req.user._id, shared: canShare(req.user) && !!req.body?.shared }) });
});
views.delete('/:id', async (req, res) => {
  const r = isId(req.params.id) ? await View.deleteOne({ _id: req.params.id, ...(req.user.role === 'admin' ? {} : { owner: req.user._id }) }) : { deletedCount: 0 };
  if (!r.deletedCount) throw fail(404, 'You can only delete filters you saved.');
  res.json({ ok: true });
});

/* ── Website sync, history of admin actions ─────────────────────────────── */

export const system = Router();
system.use(requireUser, requireRole('admin'));

const syncState = async () => {
  const v = (await Config.findById('sync').lean())?.value || {};
  return {
    on: process.env.WEBSITE_SYNC !== 'off', lastRunAt: v.lastRunAt || null, lastResult: v.lastResult || null,
    lastError: v.lastError || '', historyDone: !!v.ready, running: !!v.leaseUntil && new Date(v.leaseUntil) > new Date(),
  };
};
system.get('/sync', async (_req, res) => res.json(await syncState()));
system.post('/sync', async (_req, res) => {
  if (process.env.WEBSITE_SYNC === 'off') throw fail(400, 'Reading from the website is switched off on this server.');
  const result = await syncOnce();
  res.json({ ...(await syncState()), result });
});
system.get('/audit', async (_req, res) => {
  res.json({ rows: await Audit.find().sort({ at: -1 }).limit(200).populate('user', 'name').lean() });
});

/* ── Bringing leads in from a file ──────────────────────────────────────── */

const plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** "15/03/2026 10:08" is how Amplifeed and Indian spreadsheets write it; Date() would read that as a US date. */
export function sheetDate(v) {
  const m = /^\s*(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?)?/i.exec(String(v || ''));
  if (!m) return toDate(v);
  const [, d, mo, y, h = '0', mi = '0', ap] = m;
  let hour = Number(h);
  if (ap) hour = (hour % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0);
  if (+mo > 12 || +d > 31 || hour > 23) return null;
  const p = (n) => String(n).padStart(2, '0');
  return toDate(`${y}-${p(mo)}-${p(d)}T${p(hour)}:${p(mi)}:00+05:30`);
}

system.post('/import', async (req, res) => {
  const b = req.body || {};
  const rows = Array.isArray(b.rows) ? b.rows.slice(0, 1000) : [];
  if (!rows.length) throw fail(400, 'There are no rows to bring in.');
  const cfg = await getSettings();
  const people = await User.find({ active: true }).lean();
  const ownerOf = (v) => people.find((u) => plain(u.name) === plain(v) || u.email === emailKey(v));
  const stageFor = (v) => cfg.stages.find((s) => plain(s.label) === plain(v) || s.key === plain(v));
  const unknown = { stages: {}, owners: {} };
  const miss = (bag, v) => { bag[str(v, 60)] = (bag[str(v, 60)] || 0) + 1; };

  const records = [];
  let skipped = 0;
  for (const r of rows) {
    if (!phoneKey(r?.phone) && !emailKey(r?.email)) { skipped += 1; continue; }
    const stage = str(r.stage) ? stageFor(r.stage) : null;
    const owner = str(r.owner) ? ownerOf(r.owner) : null;
    if (str(r.stage) && !stage) miss(unknown.stages, r.stage);
    if (str(r.owner) && !owner) miss(unknown.owners, r.owner);
    records.push({
      name: str(r.name, 120), phone: str(r.phone, 30), email: str(r.email, 200), city: str(r.city, 100), background: str(r.background, 100), college: str(r.college, 200),
      program: courseInterest(cfg, r.program), source: str(r.source, 120) || str(b.source, 120) || 'import', utm_source: str(r.utm_source, 120),
      campaigns: list(r.campaign), tags: list(String(r.tags || '').replace(/[;|]/g, ',')).map((t) => t.toLowerCase().slice(0, 40)),
      optIn: str(r.optIn) ? !/^(no|n|false|0|opted[\s_-]?out|unsubscribed|blocked)$/i.test(str(r.optIn)) : null,
      attended: Math.max(0, Math.round(Number(r.attended) || 0)),
      custom: Object.fromEntries((cfg.fields || []).map((f) => [f.key, str(r[`custom_${f.key}`], 500)]).filter(([, v]) => v)),
      note: str(r.note, 4000), lostReason: str(r.lostReason, 100), at: sheetDate(r.createdAt) || new Date(), changedAt: sheetDate(r.changedAt), stage, owner,
    });
  }

  const work = (batch, r) => {
    const { lead, isNew } = batch.take(r, { channel: 'import', createdAt: r.at });
    // On someone already here, the file's stage and owner win only if asked to.
    const replace = isNew || b.overwrite === true;
    if (r.owner && (replace || !lead.owner) && String(lead.owner || '') !== String(r.owner._id)) {
      lead.owner = r.owner._id;
      lead.assignedAt = new Date();
      lead.payments.forEach((p) => { if (!p.owner) p.owner = r.owner._id; });
      batch.note(lead, 'assign', `Assigned to ${r.owner.name} (from a file)`, new Date(), { to: r.owner._id }, req.user._id);
    }
    if (r.stage && (replace || lead.stage === 'created') && !(lead.paidCourse > 0 && r.stage.kind !== 'won')) {
      const at = r.changedAt || (isNew ? r.at : new Date());
      if (applyStage(lead, r.stage.key, cfg, { at, lostReason: r.lostReason || 'Other' })) {
        batch.note(lead, 'stage', `Moved to ${r.stage.label} (from a file)`, new Date(), { to: r.stage.key }, req.user._id);
      }
      // Past the first stage means somebody has already spoken to them.
      if (r.stage.key !== 'created' && !lead.firstContactedAt) { lead.firstContactedAt = at; lead.lastContactedAt = at; }
    }
    // A "no" in the file always counts. A "yes" never undoes a "no" given here.
    if (r.optIn === false && (lead.optIn || !lead.consentSource)) setConsent(lead, false, { source: 'import', by: req.user, note: 'From a file' });
    if (r.attended > (lead.attendedCount || 0)) lead.attendedCount = r.attended;
    if (Object.keys(r.custom).length) {
      const had = Object.fromEntries(Object.entries(lead.custom || {}).filter(([, v]) => v !== '' && v != null));
      lead.custom = b.overwrite === true ? { ...had, ...r.custom } : { ...r.custom, ...had };
      lead.markModified('custom');
    }
    for (const c of r.campaigns) if (!lead.campaigns.includes(c)) lead.campaigns.push(c);
    for (const t of r.tags) if (!lead.tags.includes(t)) lead.tags.push(t);
    if (isNew) batch.note(lead, 'created', 'Brought in from a file', new Date(), {}, req.user._id);
    if (r.note) batch.note(lead, 'note', r.note, r.changedAt || r.at, {}, req.user._id);
    return { lead, isNew };
  };

  let results;
  if (b.dryRun) {
    const batch = await Batch.load(records);
    results = records.map((r) => work(batch, r));
  } else {
    results = await intake(records, work);
    await audit(req.user, 'Brought in leads from a file', `${results.length} rows`);
  }
  const added = new Set(results.filter((r) => r.isNew).map((r) => String(r.lead._id)));
  const updated = new Set(results.map((r) => String(r.lead._id)).filter((x) => !added.has(x)));
  res.json({ added: added.size, updated: updated.size, skipped, unknown });
});

/** The messages, filters and journeys that were set up in Amplifeed. Sent in pieces, as the files are large. */
system.post('/amplifeed', async (req, res) => {
  const b = req.body || {};
  const [what, work] = Array.isArray(b.emails) ? ['emails', bringEmails] : Array.isArray(b.whatsapp) ? ['WhatsApp templates', bringWhatsApp] : Array.isArray(b.journeys) ? ['journeys', bringJourneys] : b.setup && typeof b.setup === 'object' ? ['fields and filters', bringSetup] : [];
  if (!work) throw fail(400, 'This is not a file from Amplifeed that we know.');
  const r = await work(b.emails || b.whatsapp || b.journeys || b.setup, req.user, cleanFields);
  if (r.added) await audit(req.user, 'Brought in from Amplifeed', `${r.added} ${what}`);
  res.json(r);
});

/* ── Leads posted by other tools (Meta lead forms through Zapier, etc.) ─── */

export const inbound = Router();

inbound.post('/:key', async (req, res) => {
  const { inboundKey } = await getSettings();
  const given = crypto.createHash('sha256').update(String(req.params.key)).digest();
  const right = crypto.createHash('sha256').update(String(inboundKey)).digest();
  if (!inboundKey || !crypto.timingSafeEqual(given, right)) throw fail(404, 'Not found.');
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const get = (...names) => { for (const n of names) if (str(b[n])) return str(b[n], 300); return ''; };
  const rec = {
    name: get('name', 'full_name') || [get('first_name'), get('last_name')].filter(Boolean).join(' '),
    phone: get('phone', 'phone_number', 'mobile'), email: get('email', 'email_address'), city: get('city'),
    background: get('background'), program: get('program', 'course'), source: get('source', 'lead_source') || 'inbound',
    campaign: get('campaign', 'campaign_name'), label: get('form_name', 'label'),
    utm_source: get('utm_source', 'platform'), utm_medium: get('utm_medium'), utm_campaign: get('utm_campaign'), utm_content: get('utm_content', 'ad_name'),
    at: new Date(), answers: {},
  };
  if (!phoneKey(rec.phone) && !emailKey(rec.email)) throw fail(400, 'A valid phone or email is needed.');
  // Senders retry. The same lead within the same ten minutes is one lead.
  const tag = get('id', 'lead_id', 'leadgen_id') || `${phoneKey(rec.phone)}|${emailKey(rec.email)}|${rec.campaign}|${Math.floor(Date.now() / 600_000)}`;
  rec.ref = `in:${crypto.createHash('sha256').update(tag).digest('hex').slice(0, 24)}`;
  const [r] = await intake([rec], (batch, x) => addRegistration(batch, x, { channel: 'inbound' }));
  if (r?.isNewRegistration) await announce({ newLeads: r.isNew ? [r.lead] : [], returning: r.isNew ? [] : [r.lead], payments: [] });
  res.status(201).json({ ok: true });
});
