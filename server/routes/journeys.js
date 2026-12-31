import express, { Router } from 'express';
import { Config, Journey, JourneyRun, JourneyStep, Lead, audit } from '../lib/models.js';
import { requireRole, requireUser } from '../lib/auth.js';
import { connected } from '../lib/channels.js';
import { log, setConsent } from '../lib/leads.js';
import { STARTERS, TYPES, compose, deliver, eventKey, formMatch, hydrate, moveWaits, portsOf, problems, sampleFile, triggerOf, tryOut, validSignature, valuesFor } from '../lib/journeys.js';
import { readAttendance } from '../lib/attendance.js';
import { getSettings } from '../lib/settings.js';
import { DAY, fail, isId, str, toDate } from '../lib/util.js';
import { cleanAction } from './automations.js';

export const journeys = Router();
journeys.use(requireUser, requireRole('admin'));

/* ── What is on the canvas ──────────────────────────────────────────────── */

const minutes = (v) => Math.min(Math.max(Math.round(Number(v) || 0), 0), 365 * 1440);
// Unfinished boxes are saved as they are: publishing is where they have to be complete.
/** What goes into each of a message's own blanks: { 1: '{first_name}', link_url: 'https://…' }. */
const cleanValues = (v) => Object.fromEntries(Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? v : {}).filter(([k]) => /^\w{1,40}$/.test(k) && k !== '__proto__').slice(0, 40).map(([k, x]) => [k, str(x, 1000)]));
const three = (v, n = 3, size = 20) => (Array.isArray(v) ? v : []).slice(0, n).map((x) => str(x, size));
/** A WhatsApp or email message, as typed. Campaigns use the same. */
export const cleanMessage = {
  whatsapp: (d) => (d.mode === 'chat' ? { mode: 'chat', text: str(d.text, 1024), buttons: three(d.buttons).filter(Boolean) } : {
    template: str(d.template, 200), lang: str(d.lang, 10) || 'en', text: str(d.text, 1024), values: cleanValues(d.values),
    ...(d.category ? { category: str(d.category, 20) } : {}), ...(Array.isArray(d.buttons) ? { buttons: three(d.buttons, 10, 30) } : {}),
    ...(d.needsHeader || d.header ? { needsHeader: d.needsHeader === true, header: str(d.header, 600), headerType: ['image', 'video', 'document'].includes(d.headerType) ? d.headerType : 'image' } : {}),
    ...(d.needsButton || d.buttonValue ? { needsButton: d.needsButton === true, buttonValue: str(d.buttonValue, 600), buttonIndex: Math.min(Math.max(Number(d.buttonIndex) || 0, 0), 9) } : {}),
  }),
  email: (d) => (isId(d.templateId) ? { templateId: str(d.templateId), subject: str(d.subject, 200), values: cleanValues(d.values) } : { subject: str(d.subject, 200), text: str(d.text, 8000), button: str(d.button, 60), url: str(d.url, 500) }),
};
const cleanData = {
  trigger: (d) => ({ type: str(d.type, 30), ...Object.fromEntries(['campaign', 'program', 'stage'].map((k) => [k, str(d[k], 160)])), small: d.small === true, ...(str(d.label) ? { label: str(d.label, 160), labelHas: d.labelHas === true } : {}), ...(Number(d.amount) > 0 ? { amount: Math.round(Number(d.amount)) } : {}) }),
  zoom: (d) => ({ meetingId: (/(?:\/(?:j|w|s|register)\/)?(\d[\d\s-]{7,})/.exec(str(d.meetingId, 300))?.[1] || '').replace(/\D/g, ''), kind: d.kind === 'webinar' ? 'webinar' : 'meeting' }),
  ...cleanMessage,
  alert: (d) => ({ to: ['owner', 'manager', 'admins'].includes(d.to) ? d.to : 'owner', via: d.via === 'whatsapp' ? 'whatsapp' : 'email', ...cleanMessage.whatsapp({ ...d, mode: '' }), subject: str(d.subject, 200) }),
  reply: (d) => ({ minutes: Math.min(minutes(d.minutes), 30 * 1440), choices: three(d.choices, 10, 60) }),
  field: (d) => ({ key: str(d.key, 40), value: str(d.value, 300) }),
  untag: (d) => ({ tag: str(d.tag, 40).toLowerCase() }),
  wait: (d) => ({ mode: ['for', 'before', 'after', 'at'].includes(d.mode) ? d.mode : 'for', minutes: minutes(d.minutes), at: toDate(d.at)?.toISOString() || '' }),
  if: (d) => ({ field: str(d.field, 30), value: str(d.value, 160), ...(d.field === 'custom' ? { key: str(d.key, 40) } : {}) }),
};
async function clean(b, settings) {
  const name = str(b.name, 80);
  if (!name) throw fail(400, 'Give this journey a name.');
  if (!Array.isArray(b.nodes) || !Array.isArray(b.edges) || b.nodes.length > 80 || b.edges.length > 200) throw fail(400, 'Keep to 80 steps or fewer.');
  const nodes = [];
  for (const n of b.nodes) {
    const type = str(n?.type, 20);
    const id = str(n?.id, 40);
    if (!/^[\w-]+$/.test(id) || nodes.some((x) => x.id === id) || !TYPES.includes(type)) throw fail(400, 'One of the steps could not be read. Reload the page and try again.');
    const d = n.data && typeof n.data === 'object' ? n.data : {};
    let data;
    if (cleanData[type]) data = cleanData[type](d);
    else {
      try { data = await cleanAction({ ...d, action: type }, '', settings); } catch { data = { action: type, stage: '', tag: '', user: '' }; }
    }
    const at = (v) => Math.min(Math.max(Math.round(Number(v) || 0), -20000), 20000);
    nodes.push({ id, type, x: at(n.x), y: at(n.y), data });
  }
  if (nodes.filter((n) => n.type === 'trigger').length > 1) throw fail(400, 'A journey has one trigger.');
  const by = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const edges = b.edges.map((e) => ({ from: str(e?.from, 40), port: str(e?.port, 10), to: str(e?.to, 40) })).filter((e) => {
    const k = `${e.from}|${e.port}|${e.to}`;
    const ok = by.has(e.from) && by.has(e.to) && e.from !== e.to && by.get(e.to).type !== 'trigger' && portsOf(by.get(e.from)).includes(e.port) && !seen.has(k);
    seen.add(k);
    return ok;
  });
  const link = str(b.event?.link, 500);
  if (link && !/^https?:\/\/[^\s"'<>]+$/i.test(link)) throw fail(400, 'The Zoom link should start with https://');
  return {
    name, nodes, edges,
    event: { title: str(b.event?.title, 160), startsAt: toDate(b.event?.startsAt)?.toISOString() || '', link },
    options: { repeat: b.options?.repeat === true, stopWhenPaid: b.options?.stopWhenPaid === true, evenIfOptedOut: b.options?.evenIfOptedOut === true },
  };
}
const plain = (j) => (j.toObject ? j.toObject() : j);
const show = async (doc) => {
  const { published, ...j } = plain(doc);
  const settings = await getSettings();
  const full = await hydrate(j); // with the library emails in it; too big to send to the screen
  const graph = (x) => JSON.stringify([x.nodes.map(({ x: _x, y: _y, ...n }) => n), x.edges, x.event, x.options]);
  return { ...j, changed: !!published && graph(full) !== graph(published), problems: problems(full, settings), liveProblems: problems(full, settings, true), eventKey: eventKey(j) };
};
const one = async (req) => {
  const j = isId(req.params.id) && await Journey.findById(req.params.id);
  if (!j) throw fail(404, 'That journey was not found.');
  return j;
};

/* ── The list ───────────────────────────────────────────────────────────── */

journeys.get('/', async (_req, res) => {
  const [rows, counts, tests, sent, state] = await Promise.all([
    Journey.find().select('-published').sort({ updatedAt: -1 }).lean(),
    JourneyRun.aggregate([{ $match: { test: false } }, { $group: { _id: '$journey', people: { $addToSet: '$lead' } } }, { $project: { n: { $size: '$people' } } }]),
    JourneyRun.aggregate([{ $match: { test: true } }, { $group: { _id: '$journey', people: { $addToSet: '$lead' } } }, { $project: { n: { $size: '$people' } } }]),
    JourneyStep.aggregate([{ $match: { test: false, status: 'done', type: { $in: ['whatsapp', 'email'] } } }, { $group: { _id: '$journey', n: { $sum: 1 } } }]),
    Config.findById('journeys').lean(),
  ]);
  const of = (list, id) => list.find((c) => String(c._id) === String(id))?.n || 0;
  res.json({
    journeys: rows.map(({ nodes, edges, ...j }) => ({ ...j, trigger: triggerOf({ nodes })?.data || null, steps: nodes.length - 1, people: of(counts, j._id), tested: of(tests, j._id), sent: of(sent, j._id) })),
    connected: connected(), server: { on: process.env.AUTOMATIONS !== 'off', lastError: state?.value?.lastError || '' },
  });
});

/** The campaigns and products people have really signed up and paid for. */
journeys.get('/options', async (_req, res) => {
  const top = (path, match) => Lead.aggregate([
    { $match: { deletedAt: null } }, { $unwind: `$${path}` }, ...(match ? [{ $match: match }] : []),
    { $group: { _id: `$${path}.${path === 'payments' ? 'program' : 'campaign'}`, n: { $sum: 1 }, last: { $max: `$${path}.at` } } },
    { $match: { _id: { $nin: ['', null] } } }, { $sort: { last: -1 } }, { $limit: 300 },
  ]).then((r) => r.map((x) => ({ value: x._id, n: x.n })));
  const labels = Lead.aggregate([
    { $match: { deletedAt: null } }, { $unwind: '$registrations' }, { $group: { _id: { $trim: { input: { $ifNull: ['$registrations.label', ''] } } }, n: { $sum: 1 }, last: { $max: '$registrations.at' } } },
    { $match: { _id: { $ne: '' } } }, { $sort: { last: -1 } }, { $limit: 300 },
  ]).then((r) => r.map((x) => ({ value: x._id, n: x.n })));
  const [campaigns, programs, forms] = await Promise.all([top('registrations'), top('payments', { 'payments.status': 'PAID' }), labels]);
  res.json({ campaigns, programs, forms, connected: connected() });
});

// menler.in thanks these people itself (its applicationEmail.js): the apply forms.
const SITE_ANSWERS = /^(apply\b|express interest|book a call|join menler)/i;
/** Every form and button on the website people have used, and which journeys answer it. */
journeys.get('/forms', async (_req, res) => {
  const since = new Date(Date.now() - 90 * DAY);
  const [rows, all] = await Promise.all([
    Lead.aggregate([
      { $match: { deletedAt: null, 'registrations.at': { $gte: since } } }, { $unwind: '$registrations' }, { $match: { 'registrations.at': { $gte: since } } },
      { $group: { _id: { $trim: { input: { $ifNull: ['$registrations.label', ''] } } }, n: { $sum: 1 }, last: { $max: '$registrations.at' }, campaign: { $last: '$registrations.campaign' }, page: { $last: '$registrations.page' }, file: { $max: '$registrations.file' } } },
      { $match: { _id: { $ne: '' } } }, { $sort: { n: -1, last: -1 } }, { $limit: 300 },
    ]),
    Journey.find().select('name status live nodes published').lean(),
  ]);
  // What is running is what was published, not what is on the canvas now.
  const waiting = all.map((j) => ({ _id: j._id, name: j.name, status: j.status, live: j.live, on: triggerOf(j.status === 'active' ? j.published : j)?.data })).filter((j) => j.on?.type === 'download' || (j.on?.type === 'signup' && j.on.label));
  const used = new Set();
  const forms = rows.map((r) => {
    const named = waiting.filter((j) => j.on.type === 'signup' && formMatch(j.on).test(r._id));
    // The one for every free PDF stands back only for a journey that is really running.
    const mine = named.concat(r.file && !named.some((j) => j.status === 'active' && j.live) ? waiting.filter((j) => j.on.type === 'download') : []);
    mine.forEach((j) => used.add(String(j._id)));
    return { label: r._id, n: r.n, last: r.last, campaign: r.campaign || '', page: r.page || '', ready: r.file ? 'download' : /aptitude report/i.test(r._id) ? 'report' : /newsletter/i.test(r._id) ? 'newsletter' : '', site: SITE_ANSWERS.test(r._id), journeys: mine.map(({ on, ...j }) => j) };
  });
  res.json({ forms, idle: waiting.filter((j) => j.on.type === 'signup' && !used.has(String(j._id))).map(({ on, ...j }) => ({ ...j, label: on.label })) });
});

/** An email to whoever sends this form, ready to be written. */
const forForm = (label) => ({
  name: label, event: {}, options: {},
  nodes: [{ id: 't', type: 'trigger', x: 260, y: 0, data: { type: 'signup', label } }, { id: 'e1', type: 'email', x: 260, y: 180, data: { subject: '', text: 'Hi {first_name},\n\n', button: '', url: '' } }],
  edges: [{ from: 't', port: 'next', to: 'e1' }],
});

journeys.post('/', async (req, res) => {
  const form = str(req.body?.form, 160);
  const from = isId(req.body?.copy) ? await Journey.findById(req.body.copy).lean() : null;
  const start = from ? { ...from, name: `${from.name} copy`.slice(0, 80) } : form ? forForm(form) : STARTERS[Object.hasOwn(STARTERS, req.body?.starter) ? req.body.starter : 'blank']();
  const j = await Journey.create({ ...(await clean(start, await getSettings())), createdBy: req.user._id });
  await audit(req.user, 'Made a journey', j.name);
  res.status(201).json({ journey: await show(j) });
});

/* ── One journey ────────────────────────────────────────────────────────── */

journeys.get('/:id', async (req, res) => res.json({ journey: await show(await one(req)), connected: connected() }));

journeys.put('/:id', async (req, res) => {
  const j = await one(req);
  j.set(await clean(req.body || {}, await getSettings()));
  for (const f of ['nodes', 'edges', 'event', 'options']) j.markModified(f);
  await j.save();
  res.json({ journey: await show(j) });
});

const stopAll = async (j, text, match = {}) => {
  await JourneyRun.updateMany({ journey: j._id, status: 'running', ...match }, { $set: { status: 'stopped' } });
  await JourneyStep.updateMany({ journey: j._id, status: 'waiting', ...match }, { $set: { status: 'stopped', text, at: new Date() } });
};

const eventGone = (g) => {
  if (g.event?.startsAt && new Date(g.event.startsAt) < new Date() && g.nodes.some((n) => n.type === 'wait' && n.data.mode === 'before')) throw fail(400, 'The event date has already gone. Change it under Event, then publish.');
};
const finished = (found) => { if (found.length) throw fail(400, found.length === 1 ? found[0].text : `${found.length} things to finish first. ${found[0].text}`, { problems: found }); };

journeys.post('/:id/publish', async (req, res) => {
  const j = await one(req);
  const live = req.body?.live === true;
  const full = await hydrate(plain(j));
  finished(problems(full, await getSettings(), live));
  eventGone(j);
  const start = (g) => JSON.stringify(g ? triggerOf(g)?.data : null);
  const fresh = j.status !== 'active' || j.live !== live || start(j.published) !== start(j);
  j.published = JSON.parse(JSON.stringify({ nodes: full.nodes, edges: j.edges, event: j.event, options: j.options }));
  if (j.live !== live) await stopAll(j, 'Switched between test and real sending');
  if (fresh) j.startedAt = new Date();
  j.live = live;
  j.status = 'active';
  j.publishedAt = new Date();
  await j.save();
  await moveWaits(j);
  await audit(req.user, live ? 'Published a journey, really sending' : 'Published a journey in test mode', j.name);
  res.json({ journey: await show(j) });
});

/**
 * The switch. On runs what was last published, in the same mode, for what happens
 * from now on: nobody who came while it was off is caught up with. People who were
 * part way through go on, but anything more than a day late is left out (work()).
 */
journeys.post('/:id/on', async (req, res) => {
  const j = await one(req);
  const on = req.body?.on === true;
  if (on && j.status !== 'active') {
    if (!j.published) throw fail(400, 'Publish it once first, then you can switch it on and off.');
    finished(problems(j.published, await getSettings(), j.live));
    eventGone(j.published);
    j.status = 'active';
    j.startedAt = new Date();
    await j.save();
    await audit(req.user, j.live ? 'Switched on a journey, really sending' : 'Switched on a journey in test mode', j.name);
  } else if (!on && j.status === 'active') {
    j.status = 'paused';
    await j.save();
    await audit(req.user, 'Switched off a journey', j.name);
  }
  res.json({ journey: await show(j) });
});

journeys.delete('/:id', async (req, res) => {
  const j = await one(req);
  await j.deleteOne();
  await JourneyRun.deleteMany({ journey: j._id });
  await JourneyStep.deleteMany({ journey: j._id });
  await audit(req.user, 'Deleted a journey', j.name);
  res.json({ ok: true });
});

const SAMPLE = { name: 'Asha Rao', phone: '9876543210', email: 'asha@example.com', city: 'Pune', stage: 'created', campaigns: [], tags: [], payments: [], registrations: [], optIn: true, paidCourse: 0 };
journeys.post('/:id/try', async (req, res) => {
  const j = await hydrate(plain(await one(req)));
  const lead = isId(req.body?.lead) ? await Lead.findOne({ _id: req.body.lead, deletedAt: null }).lean() : null;
  const who = lead || { ...SAMPLE, campaigns: [triggerOf(j)?.data.campaign].filter(Boolean) };
  res.json({ who: who.name || who.phone, steps: tryOut(j, who, await getSettings()) });
});

/** Really sends one message box, to an address the admin types. */
journeys.post('/:id/send-test', async (req, res) => {
  const j = await hydrate(plain(await one(req)));
  const node = j.nodes.find((n) => n.id === req.body?.node && ['whatsapp', 'email'].includes(n.type));
  if (!node) throw fail(400, 'Choose a message first.');
  if (!connected()[node.type]) throw fail(400, `${node.type === 'email' ? 'Email' : 'WhatsApp'} is not connected yet.`);
  if (node.data.mode === 'chat') throw fail(400, 'This one can only go to someone who has just written to you, so it cannot be tested here.');
  const to = str(req.body?.to, 200);
  const lead = { ...SAMPLE, name: req.user.name, phone: to, email: to, campaigns: [triggerOf(j)?.data.campaign].filter(Boolean) };
  const m = compose(node, lead, valuesFor(lead, j.event, { link: j.event?.link || 'https://zoom.us/test', answer: 'their answer', ...sampleFile(null) }, await getSettings()));
  if (m.error) throw fail(400, node.type === 'email' ? 'Type a valid email address.' : m.error);
  if (node.type === 'whatsapp' && !m.template) throw fail(400, 'Type the template name first.');
  try { await deliver(node, m, null); } catch (err) { throw fail(400, `It was not sent: ${err.message}`); }
  await audit(req.user, 'Sent a test message', `${j.name}: ${node.type}`);
  res.json({ ok: true });
});

journeys.get('/:id/activity', async (req, res) => {
  const j = await one(req);
  const [rows, counts] = await Promise.all([
    JourneyRun.find({ journey: j._id }).sort({ at: -1, _id: -1 }).limit(60).populate('lead', 'name phone deletedAt').lean(),
    JourneyStep.aggregate([{ $match: { journey: j._id, test: !j.live } }, { $group: { _id: { node: '$node', status: '$status' }, n: { $sum: 1 } } }]),
  ]);
  const steps = await JourneyStep.find({ run: { $in: rows.map((r) => r._id) } }).sort({ arrivedAt: 1, _id: 1 }).lean();
  const nodes = {};
  for (const c of counts) (nodes[c._id.node] ||= {})[c._id.status] = c.n;
  res.json({ nodes, runs: rows.map((r) => ({
    _id: r._id, at: r.at, status: r.status, test: r.test, lead: r.lead && !r.lead.deletedAt ? { _id: r.lead._id, name: r.lead.name || r.lead.phone } : null,
    steps: steps.filter((s) => String(s.run) === String(r._id)).map(({ node, type, status, dueAt, at, text, sent }) => ({ node, type, status, dueAt, at, text, sent })),
  })) });
});

/** Asks Zoom now who came, instead of waiting for the timer. */
journeys.post('/:id/attendance', async (req, res) => {
  const j = await one(req);
  const key = eventKey(j.published || j);
  if (!key) throw fail(400, 'It needs a Zoom step with a meeting ID, and the event date.');
  if (new Date((j.published || j).event.startsAt) > new Date()) throw fail(400, 'The event has not started yet.');
  if (!connected().zoom) throw fail(400, 'Zoom is not connected yet.');
  try { await readAttendance(j, key, Date.now(), true); } catch (err) { throw fail(400, `Zoom did not give the list: ${err.message}`); }
  res.json({ journey: await show(await one(req)) });
});

/* ── "Stop these emails" ────────────────────────────────────────────────── */

export const unsubscribe = Router();
const page = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${title}</title></head><body style="margin:0; min-height:100vh; display:grid; place-items:center; font:16px/1.6 system-ui, sans-serif; color:#26215c; background:#f5f4f8;"><main style="max-width:380px; padding:32px; text-align:center;"><h1 style="font-size:24px;">${title}</h1>${body}</main></body></html>`;
const person = async (req) => {
  if (!isId(req.params.id) || !validSignature(req.params.id, req.params.sig)) throw fail(404, 'This link is not valid.');
  return Lead.findById(req.params.id);
};
// Opening the link only asks: mail scanners open every link, and they must not opt people out.
unsubscribe.get('/:id/:sig', async (req, res) => {
  await person(req);
  res.type('html').send(page('Stop these emails?', '<p>You will not get any more messages from Menler.</p><form method="post"><button style="padding:12px 24px; border:0; border-radius:8px; background:#534ab7; color:#fff; font:inherit; cursor:pointer;">Yes, stop them</button></form>'));
});
unsubscribe.post('/:id/:sig', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
  for (let tries = 0; ; tries++) {
    const lead = await person(req);
    if (!lead || (!lead.optIn && lead.consentSource === 'unsubscribed')) break;
    lead.optIn = true; // so the reason below is always recorded, even over an older "no"
    setConsent(lead, false, { source: 'unsubscribed', note: 'From the link in an email' });
    try { await lead.save(); await log(lead, null, 'edit', 'Asked not to be messaged, from the link in an email'); break; } catch (err) { if (err.name !== 'VersionError' || tries >= 4) throw err; }
  }
  res.type('html').send(page('Done', '<p>We will not message you again.</p>'));
});
