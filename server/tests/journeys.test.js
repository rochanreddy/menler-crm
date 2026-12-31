// Runs against a throwaway database on this computer:  npm test
// Zoom, WhatsApp and the mail service are stood in for here, so nothing leaves.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { createApp } from '../app.js';
import { Activity, Journey, JourneyRun, JourneyStep, Lead, Message, Notification, User } from '../lib/models.js';
import { hashPassword } from '../lib/auth.js';
import { runJourneys, unsubscribeLink } from '../lib/journeys.js';

const DB = `menler_crm_test_jour_${process.pid}`;
const H = 3600_000;
let server; let base; let token; let n = 0;
let out = []; // every request that would have left this computer
let reply = {}; // how a service answers, by name
const real = globalThis.fetch;
const KEYS = { ZOOM_ACCOUNT_ID: 'a', ZOOM_CLIENT_ID: 'b', ZOOM_CLIENT_SECRET: 'c', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '55', RESEND_API_KEY: 'r', CRM_APP_URL: 'https://crm.test' };
const connect = (on) => { for (const [k, v] of Object.entries(KEYS)) if (on) process.env[k] = v; else delete process.env[k]; };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return real(url, init);
  if (u.includes('/oauth/token')) return Response.json({ access_token: 'z', expires_in: 3600 });
  const via = u.includes('graph.facebook') ? 'whatsapp' : u.includes('api.zoom.us') ? 'zoom' : 'email';
  const body = JSON.parse(init.body);
  out.push({ via, url: u, body });
  const r = reply[via]?.(body);
  if (r) return Response.json(r.body || {}, { status: r.status });
  return Response.json(via === 'zoom' ? { join_url: `https://zoom.us/w/${body.first_name}` } : via === 'whatsapp' ? { messages: [{ id: `wa${++n}` }] } : { id: 'em1' });
};

async function call(method, path, body) {
  const res = await real(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
}
const signUp = (over = {}, at = new Date(), campaign = 'rag') => { n += 1; return Lead.create({ name: `Asha${n} Rao`, phone: `98000${10000 + n}`, phoneKey: `98000${10000 + n}`, email: `a${n}@x.com`, emailKey: `a${n}@x.com`, channel: 'website', campaigns: [campaign], registrations: [{ ref: `r${n}`, at, campaign }], ...over }); };
/** The ready-made webinar journey, set up for an event some hours away, and published. */
async function webinar({ hours = 72, live = true, link = '', meetingId = '858 1234 5678', options = {} } = {}) {
  const { journey: j } = (await call('POST', '/journeys', { starter: 'webinar' })).data;
  j.nodes.find((x) => x.type === 'trigger').data.campaign = 'rag';
  j.nodes.find((x) => x.type === 'zoom').data.meetingId = meetingId;
  j.event = { title: 'Build a RAG app', startsAt: new Date(Date.now() + hours * H).toISOString(), link };
  j.options = options;
  assert.equal((await call('PUT', `/journeys/${j._id}`, j)).status, 200);
  const r = await call('POST', `/journeys/${j._id}/publish`, { live });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return j._id;
}
const count = (via) => out.filter((x) => x.via === via).length;

before(async () => {
  await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const passwordHash = await hashPassword('password1');
  await User.create({ name: 'admin', email: 'admin@x.in', role: 'admin', passwordHash, mustChangePassword: false });
  await User.create({ name: 'riya', email: 'riya@x.in', role: 'sales', passwordHash, mustChangePassword: false });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  token = (await call('POST', '/auth/login', { email: 'admin@x.in', password: 'password1' })).data.token;
});
beforeEach(async () => { out = []; reply = {}; connect(true); await Promise.all([Activity, Journey, JourneyRun, JourneyStep, Lead, Message, Notification].map((m) => m.deleteMany())); });
after(async () => {
  if (DB.startsWith('menler_crm_test_')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
});

test('registering for a webinar sends the person their own Zoom link on WhatsApp and email, then the reminders', async () => {
  await webinar();
  const lead = await signUp();
  await signUp({}, new Date(), 'other-campaign');
  await runJourneys(Date.now() + 1000);
  await runJourneys(Date.now() + 2000);
  assert.deepEqual([count('zoom'), count('whatsapp'), count('email')], [1, 1, 1]);
  assert.match(out.find((x) => x.via === 'zoom').url, /meetings\/85812345678\/registrants$/);
  const wa = out.find((x) => x.via === 'whatsapp').body;
  assert.equal(wa.to, `91${lead.phone}`);
  assert.equal(wa.template.name, 'webinar_registered');
  const blanks = wa.template.components[0].parameters.map((p) => p.text);
  assert.equal(blanks[1], 'Build a RAG app');
  assert.match(blanks.at(-1), /^https:\/\/zoom\.us\/w\/Asha/);
  const mail = out.find((x) => x.via === 'email').body;
  assert.deepEqual(mail.to, [lead.email]);
  assert.match(mail.html, /https:\/\/zoom\.us\/w\/Asha/);
  assert.doesNotMatch(mail.html + mail.subject, /\{\w+\}/);
  await runJourneys(Date.now() + 47 * H);
  assert.equal(count('whatsapp'), 1);
  await runJourneys(Date.now() + 48.1 * H);
  assert.deepEqual([count('whatsapp'), count('email')], [2, 2]);
  await runJourneys(Date.now() + 71.1 * H);
  assert.deepEqual([count('whatsapp'), count('email')], [3, 3]);
  await runJourneys(Date.now() + 80 * H);
  assert.equal(out.length, 7);
  assert.equal((await JourneyRun.findOne()).status, 'done');
});

test('test mode works everything out and sends nothing', async () => {
  await webinar({ live: false });
  await signUp();
  await runJourneys(Date.now() + 1000);
  assert.equal(out.length, 0);
  const sent = await JourneyStep.find({ type: { $in: ['whatsapp', 'email'] } });
  assert.equal(sent.length, 2);
  assert.match(sent[0].sent.body + sent[1].sent.body, /Build a RAG app/);
  assert.equal(await Activity.countDocuments(), 0);
});

test('someone who registers late skips the reminders that have gone, and nothing goes out after it starts', async () => {
  await webinar({ hours: 0.5 });
  await signUp();
  await runJourneys(Date.now() + 1000);
  assert.deepEqual([count('whatsapp'), count('email')], [1, 1]);
  out = [];
  await Journey.deleteMany();
  await webinar({ hours: 5 });
  await signUp();
  await runJourneys(Date.now() + 1000);
  assert.equal(count('whatsapp'), 1);
  await runJourneys(Date.now() + 5.5 * H); // asleep through the one-hour reminder
  assert.equal(count('whatsapp'), 1);
  await runJourneys(Date.now() + 5.6 * H);
  await signUp({}, new Date(Date.now() + 8.9 * H)); // the page was still open after it finished
  await runJourneys(Date.now() + 9 * H);
  assert.equal(count('whatsapp'), 1);
  assert.ok(await JourneyStep.exists({ text: 'The event is over' }));
});

test('people from before it was published are not messaged, and nobody is messaged twice', async () => {
  await signUp({}, new Date(Date.now() - H));
  const id = await webinar();
  const lead = await signUp();
  await Promise.all([1, 2, 3].map(() => runJourneys(Date.now() + 1000)));
  await Lead.updateOne({ _id: lead._id }, { $push: { registrations: { ref: 'again', at: new Date(), campaign: 'rag' } } });
  await runJourneys(Date.now() + 2000);
  // Publishing again after a change does not start anyone over.
  await call('POST', `/journeys/${id}/publish`, { live: true });
  await runJourneys(Date.now() + 3000);
  assert.deepEqual([count('whatsapp'), count('email')], [1, 1]);
});

test('moving the event moves the reminders of people already waiting', async () => {
  const id = await webinar({ hours: 72 });
  await signUp();
  await runJourneys(Date.now() + 1000);
  const { journey: j } = (await call('GET', `/journeys/${id}`)).data;
  j.event.startsAt = new Date(Date.now() + 120 * H).toISOString();
  await call('PUT', `/journeys/${id}`, j);
  await runJourneys(Date.now() + 2000);
  assert.equal((await call('GET', `/journeys/${id}`)).data.journey.changed, true);
  await call('POST', `/journeys/${id}/publish`, { live: true });
  await runJourneys(Date.now() + 49 * H);
  assert.equal(count('whatsapp'), 1);
  await runJourneys(Date.now() + 96.1 * H);
  assert.equal(count('whatsapp'), 2);
});

test('when Zoom fails the event link is used; with none, no message goes out without a link', async () => {
  reply.zoom = () => ({ status: 400, body: { message: 'Registration has not been enabled' } });
  await webinar({ link: 'https://zoom.us/j/123' });
  await signUp();
  await runJourneys(Date.now() + 1000);
  assert.match(out.find((x) => x.via === 'email').body.html, /zoom\.us\/j\/123/);
  await Journey.deleteMany(); out = [];
  await webinar();
  await signUp();
  await runJourneys(Date.now() + 2000);
  assert.equal(count('zoom'), 1);
  assert.deepEqual([count('whatsapp'), count('email')], [0, 0]);
  assert.match((await JourneyStep.findOne({ type: 'zoom', status: 'failed' })).text, /Registration/);
});

test('a refusal is not retried, a busy service is, and an unclear answer is never sent again', async () => {
  let tries = 0;
  reply.whatsapp = () => { tries += 1; return tries < 3 ? { status: 429, body: { error: { message: 'Slow down' } } } : null; };
  reply.email = () => ({ status: 422, body: { message: 'Bad address' } });
  await webinar();
  await signUp();
  for (const m of [0, 3, 8, 20]) await runJourneys(Date.now() + 1000 + m * 60_000);
  assert.equal(tries, 3);
  assert.equal(count('email'), 1);
  assert.equal((await JourneyStep.findOne({ type: 'whatsapp' })).status, 'done');
  assert.match((await JourneyStep.findOne({ type: 'email' })).text, /Bad address/);
  // Cut off while sending.
  await JourneyStep.updateOne({ type: 'whatsapp' }, { status: 'working', at: new Date(Date.now() - H) });
  await runJourneys(Date.now() + 30 * 60_000);
  assert.equal(tries, 3);
});

test('people who said no are not messaged, and the link in the email stops everything', async () => {
  await webinar({ options: { evenIfOptedOut: true } });
  const lead = await signUp();
  await runJourneys(Date.now() + 1000);
  assert.equal(count('email'), 1);
  const path = unsubscribeLink(lead._id).replace('https://crm.test/api', '');
  assert.equal((await call('GET', path)).status, 200);
  assert.equal((await Lead.findById(lead._id)).optIn, true); // opening it is not enough
  assert.equal((await call('POST', `${path}x`)).status, 404);
  assert.equal((await real(base + path, { method: 'POST', body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }) })).status, 200);
  await runJourneys(Date.now() + 48.1 * H);
  assert.deepEqual([count('email'), count('whatsapp')], [1, 1]);
  await Journey.deleteMany(); out = [];
  await webinar();
  await signUp({ optIn: false });
  await runJourneys(Date.now() + 2000);
  assert.equal(count('email'), 0);
});

test('a branch goes one way, and the CRM steps work', async () => {
  const { journey: j } = (await call('POST', '/journeys', { starter: 'campaign' })).data;
  await call('PUT', `/journeys/${j._id}`, { ...j, options: {} });
  assert.equal((await call('POST', `/journeys/${j._id}/publish`, { live: true })).status, 200);
  const riya = await User.findOne({ name: 'riya' });
  await signUp({ owner: riya._id });
  await signUp({ owner: riya._id, firstContactedAt: new Date() });
  await runJourneys(Date.now() + 1000);
  await runJourneys(Date.now() + 24.1 * H);
  assert.equal(await Notification.countDocuments({ user: riya._id }), 1);
});

test('publishing is refused until it is complete, and trying it out saves nothing', async () => {
  connect(false);
  const { journey: j } = (await call('POST', '/journeys', { starter: 'webinar' })).data;
  assert.equal((await call('POST', `/journeys/${j._id}/publish`, {})).status, 400);
  const day = new Date(Date.now() + 72 * H).toISOString();
  await call('PUT', `/journeys/${j._id}`, { ...j, event: { title: 'X', startsAt: day, link: 'https://zoom.us/j/1' } });
  const live = await call('POST', `/journeys/${j._id}/publish`, { live: true });
  assert.equal(live.status, 400);
  assert.ok(live.data.problems.some((p) => /WhatsApp is not connected/.test(p.text)));
  const tried = (await call('POST', `/journeys/${j._id}/try`, {})).data.steps;
  assert.equal(tried.filter((s) => s.sent).length, 6);
  assert.equal(await JourneyRun.countDocuments(), 0);
  assert.equal((await call('POST', `/journeys/${j._id}/publish`, {})).status, 200);
  assert.equal((await call('PUT', `/journeys/${j._id}`, { ...j, event: { link: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await call('PUT', `/journeys/${j._id}`, { ...j, nodes: [{ id: 'a', type: 'constructor' }] })).status, 400);
  const loop = await call('PUT', `/journeys/${j._id}`, { ...j, edges: [...j.edges, { from: 'w3', port: 'ok', to: 'z' }] });
  assert.ok(loop.data.journey.problems.some((p) => /lead back/.test(p.text)));
  const riya = (await real(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'riya@x.in', password: 'password1' }) }).then((r) => r.json())).token;
  assert.equal((await real(`${base}/journeys`, { headers: { Authorization: `Bearer ${riya}` } })).status, 403);
});

test('what people type is never run as code in an email', async () => {
  await webinar();
  await signUp({ name: '<img src=x onerror=alert(1)>' });
  await runJourneys(Date.now() + 1000);
  assert.doesNotMatch(out.find((x) => x.via === 'email').body.html, /<img src=x/);
});

test('one journey emails every free PDF: once each, several in one visit, and not where a form has its own journey', async () => {
  const file = (name) => ({ file: `https://menler.in/pdfs/${name}.pdf`, resource: name });
  const reg = (label, extra = {}) => ({ ref: `f${n += 1}`, at: new Date(), label, ...extra });
  const make = async (body, over) => {
    const { journey: j } = (await call('POST', '/journeys', body)).data;
    if (over) { Object.assign(j.nodes.find((x) => x.type === 'email').data, over); await call('PUT', `/journeys/${j._id}`, j); }
    const r = await call('POST', `/journeys/${j._id}/publish`, { live: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  await make({ starter: 'download' });
  await make({ form: 'Download: Own' }, { subject: 'Own email', text: 'Hello' });
  const lead = await signUp({ registrations: [reg('Download: A', file('A')), reg('Download: B', file('B')), reg('Download: A', file('A')), reg('Download: Own', file('Own')), reg('Apply Now')] });
  await runJourneys(Date.now() + 1000);
  await Lead.updateOne({ _id: lead._id }, { $push: { registrations: reg('Download: A', file('A')) } });
  await runJourneys(Date.now() + 2000);
  assert.deepEqual(out.map((x) => x.body.subject).sort(), ['Own email', 'Your PDF: A', 'Your PDF: B']);
  assert.ok(out.find((x) => x.body.subject === 'Your PDF: A').body.html.includes('href="https://menler.in/pdfs/A.pdf"'));
  const { forms } = (await call('GET', '/journeys/forms')).data;
  const row = (l) => forms.find((f) => f.label === l);
  assert.deepEqual([row('Download: A').journeys.map((j) => j.name), row('Download: Own').journeys.map((j) => j.name), row('Apply Now').site], [['Free PDF by email'], ['Download: Own'], true]);
});

test('every ready-made journey can be made and published', async () => {
  for (const starter of ['download', 'report', 'newsletter', 'unpaid']) {
    const { journey: j } = (await call('POST', '/journeys', { starter })).data;
    const r = await call('POST', `/journeys/${j._id}/publish`, { live: true });
    assert.equal(r.status, 200, `${starter}: ${JSON.stringify(r.data)}`);
    assert.equal((await call('POST', `/journeys/${j._id}/try`, {})).data.steps.length, 2);
  }
});

test('a journey can be switched off, kept, copied and switched on again', async () => {
  const { journey: j } = (await call('POST', '/journeys', { starter: 'newsletter' })).data;
  const no = await call('POST', `/journeys/${j._id}/on`, { on: true });
  assert.equal(no.status, 400, 'nothing to run before it has been published once');
  connect(true);
  assert.equal((await call('POST', `/journeys/${j._id}/publish`, { live: true })).status, 200);
  const off = (await call('POST', `/journeys/${j._id}/on`, { on: false })).data.journey;
  assert.equal(off.status, 'paused');
  const label = 'Newsletter signup';
  const early = await signUp({ registrations: [{ campaign: '', label, at: new Date() }] });
  await runJourneys();
  assert.equal(out.length, 0, 'nothing goes out while it is off');
  await new Promise((r) => setTimeout(r, 15));

  const copy = (await call('POST', '/journeys', { copy: j._id })).data.journey;
  assert.equal(copy.status, 'draft');
  assert.equal(copy.live, false);
  assert.equal(copy.name, `${j.name} copy`);
  assert.deepEqual(copy.nodes, off.nodes);

  // Drawn on while it was off: what was published is still what runs.
  await call('PUT', `/journeys/${j._id}`, { ...off, nodes: off.nodes.map((n) => (n.type === 'email' ? { ...n, data: { ...n.data, subject: 'Not published' } } : n)) });
  const on = (await call('POST', `/journeys/${j._id}/on`, { on: true })).data.journey;
  assert.deepEqual([on.status, on.live, on.changed], ['active', true, true]);
  await new Promise((r) => setTimeout(r, 15));
  const late = await signUp({ registrations: [{ campaign: '', label, at: new Date() }] });
  await runJourneys();
  assert.equal(await JourneyRun.countDocuments({ journey: j._id, lead: early._id }), 0, 'nobody from while it was off');
  assert.equal(await JourneyRun.countDocuments({ journey: j._id, lead: late._id }), 1);
  assert.equal(out.length, 1);
  assert.doesNotMatch(JSON.stringify(out[0].body), /Not published/);
  assert.equal((await Journey.findById(copy._id)).status, 'draft', 'the copy is its own journey');
});
