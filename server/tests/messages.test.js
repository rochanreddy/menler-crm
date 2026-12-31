// WhatsApp replies, campaigns, codes and everything moved over from Amplifeed.
// Meta, Zoom and the mail service are stood in for here, so nothing leaves.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { createApp } from '../app.js';
import * as M from '../lib/models.js';
import { hashPassword } from '../lib/auth.js';
import { runJourneys as onePass } from '../lib/journeys.js';
import { runCampaigns } from '../lib/campaigns.js';
import { dropSettingsCache } from '../lib/settings.js';

const { Campaign, CampaignPerson, Journey, JourneyRun, JourneyStep, Lead, Message, Notification, Otp, Template, User, View } = M;
const DB = `menler_crm_test_msg_${process.pid}`;
const H = 3600_000;
let server; let base; let admin; let riya; let n = 0;
let out = []; let reply = {};
const real = globalThis.fetch;
const KEYS = { ZOOM_ACCOUNT_ID: 'a', ZOOM_CLIENT_ID: 'b', ZOOM_CLIENT_SECRET: 'c', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '55', WHATSAPP_ACCOUNT_ID: '77', RESEND_API_KEY: 'r', META_APP_SECRET: 'shh', META_VERIFY_TOKEN: 'hello', META_PAGE_TOKEN: 'p', WHATSAPP_OTP_TEMPLATE: 'login_code', OTP_SITES: 'https://menler.in', CRM_APP_URL: 'https://crm.test', AUTOMATIONS: 'on' };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1')) return real(url, init);
  if (u.includes('/oauth/token')) return Response.json({ access_token: 'z', expires_in: 3600 });
  const via = u.includes('/participants') ? 'attendance' : u.includes('message_templates') ? 'library' : u.includes('field_data') ? 'form' : u.includes('graph.facebook') ? 'whatsapp' : u.includes('api.zoom.us') ? 'zoom' : u.includes('msg91') ? 'sms' : 'email';
  const body = init.body ? JSON.parse(init.body) : null;
  out.push({ via, url: u, body });
  const r = reply[via]?.(body, u);
  if (r) return Response.json(r.body || {}, { status: r.status || 200 });
  n += 1;
  return Response.json(via === 'zoom' ? { join_url: 'https://zoom.us/w/own' } : via === 'whatsapp' ? { messages: [{ id: `wamid.${n}` }] } : { id: `em${n}` });
};
const sent = (via) => out.filter((x) => x.via === via);
async function call(method, path, body, token = admin, headers = {}) {
  const res = await real(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* plain words */ }
  return { status: res.status, data, headers: res.headers };
}
const person = (over = {}) => { n += 1; return Lead.create({ name: `Asha${n} Rao`, phone: `98000${10000 + n}`, phoneKey: `98000${10000 + n}`, email: `a${n}@x.com`, emailKey: `a${n}@x.com`, channel: 'website', ...over }); };
async function meta(value, field = 'messages', secret = 'shh') {
  const raw = JSON.stringify({ entry: [{ changes: [{ field, value: field === 'messages' ? { metadata: { phone_number_id: '55' }, ...value } : value }] }] });
  return (await real(`${base}/webhooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}` }, body: raw })).status;
}
let sms = 0;
const writes = (phone, text, extra = {}) => { sms += 1; return meta({ contacts: [{ wa_id: `91${phone}`, profile: { name: 'Ravi K' } }], messages: [{ id: `in.${sms}`, from: `91${phone}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text }, ...extra }] }); };
const quiet = async (fn) => { for (let i = 0; i < 60; i++) { const v = await fn(); if (v) return v; await new Promise((r) => { setTimeout(r, 50); }); } return fn(); };
// A reply starts a pass of its own. Only one runs at a time, so a test's own pass waits its turn (null means it did not get one).
const runJourneys = (now) => quiet(async () => { const r = await onePass(now); return r === null ? null : { did: r }; }).then((r) => { assert.ok(r, 'never got a turn'); return r.did; });
const noon = () => { const d = new Date(); d.setUTCHours(6, 30, 0, 0); return d.getTime() < Date.now() ? d.getTime() + 24 * H : d.getTime(); };

before(async () => {
  Object.assign(process.env, KEYS);
  await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const passwordHash = await hashPassword('password1');
  for (const [name, role] of [['admin', 'admin'], ['riya', 'sales']]) await User.create({ name, email: `${name}@x.in`, phone: '9811111111', role, passwordHash, mustChangePassword: false });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  const login = async (name) => (await call('POST', '/auth/login', { email: `${name}@x.in`, password: 'password1' }, '')).data.token;
  admin = await login('admin'); riya = await login('riya');
});
beforeEach(async () => {
  out = []; reply = {};
  await Promise.all([M.Activity, Campaign, CampaignPerson, Journey, JourneyRun, JourneyStep, Lead, Message, Notification, Otp, Template, View, M.Config, M.Task, M.Visitor].map((m) => m.deleteMany()));
  dropSettingsCache();
});
after(async () => {
  if (DB.startsWith('menler_crm_test_')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
});

test('only Meta can post to the webhook', async () => {
  assert.equal((await call('GET', '/webhooks/meta?hub.mode=subscribe&hub.verify_token=hello&hub.challenge=42', null, '')).data, 42);
  assert.equal((await call('GET', '/webhooks/meta?hub.verify_token=no&hub.challenge=42', null, '')).status, 403);
  assert.equal(await meta({ messages: [] }, 'messages', 'wrong'), 403);
  assert.equal(await meta({ metadata: { phone_number_id: 'other' }, messages: [{ id: 'x', from: '919811122233', type: 'text', text: { body: 'hi' } }] }), 200);
  assert.equal(await Lead.countDocuments(), 0); // someone else's number
});

test('a WhatsApp message lands in the inbox once, tells the owner, and a stranger becomes a lead', async () => {
  const boss = await User.findOne({ name: 'riya' });
  const lead = await person({ owner: boss._id });
  await writes(lead.phoneKey, 'Is there an EMI?');
  await writes(lead.phoneKey, 'Hello?');
  sms -= 1; await writes(lead.phoneKey, 'Hello?'); // Meta sends the same one again
  const now = await Lead.findById(lead._id);
  assert.deepEqual([now.waUnread, now.waText, await Message.countDocuments({ lead: lead._id })], [2, 'Hello?', 2]);
  assert.equal(await Notification.countDocuments({ user: boss._id }), 1); // one bell, not one a message
  await Promise.all([writes('9700011122', 'Hi'), writes('9700011122', 'I want to join')]);
  const fresh = await Lead.find({ phoneKey: '9700011122' });
  assert.equal(fresh.length, 1);
  assert.deepEqual([fresh[0].name, fresh[0].source, fresh[0].waUnread], ['Ravi K', 'Direct WhatsApp', 2]);

  assert.deepEqual((await call('GET', '/messages/chats', null, riya)).data.chats.map((c) => c.name), [lead.name]); // only her own
  assert.equal((await call('GET', `/messages/chats/${fresh[0]._id}`, null, riya)).status, 404);
  const r = await call('POST', `/messages/chats/${lead._id}/send`, { text: 'Yes {there} is' }, riya);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(sent('whatsapp').at(-1).body.text.body, 'Yes {there} is');
  assert.deepEqual([r.data.lead.waUnread, r.data.messages.length], [0, 3]);
  assert.ok((await Lead.findById(lead._id)).firstContactedAt);
});

test('after 24 hours only an approved template can be sent, and never to someone who said stop', async () => {
  const lead = await person({ waAt: new Date(Date.now() - 30 * H), waInAt: new Date(Date.now() - 30 * H) });
  const url = `/messages/chats/${lead._id}/send`;
  assert.match((await call('POST', url, { text: 'Hi' })).data.error, /24 hours/);
  const t = await Template.create({ channel: 'whatsapp', name: 'hello', lang: 'en', status: 'APPROVED', body: 'Hi {{1}}, about {{2}}' });
  assert.match((await call('POST', url, { template: t._id, values: { 1: '{first_name}' } })).data.error, /\{\{2\}\}/);
  assert.equal((await call('POST', url, { template: t._id, values: { 1: '{first_name}', 2: 'fees' } })).status, 200);
  assert.deepEqual(sent('whatsapp')[0].body.template.components[0].parameters.map((p) => p.text), [lead.name.split(' ')[0], 'fees']);
  await writes(lead.phoneKey, 'STOP');
  const no = await Lead.findById(lead._id);
  assert.deepEqual([no.optIn, no.consentSource], [false, 'unsubscribed']);
  assert.equal((await call('POST', url, { template: t._id, values: { 1: 'a', 2: 'b' } })).status, 400);
  assert.equal((await call('POST', url, { text: 'Done, we will not message you.' })).status, 200);
  await writes(lead.phoneKey, 'start');
  assert.equal((await Lead.findById(lead._id)).optIn, true);
});

test('deliveries only move forward, and a failure says why', async () => {
  const lead = await person({ waInAt: new Date() });
  await call('POST', `/messages/chats/${lead._id}/send`, { text: 'Hi' });
  const { waId } = await Message.findOne();
  const tell = (status, extra) => meta({ statuses: [{ id: waId, status, ...extra }] });
  await tell('read'); await tell('delivered');
  assert.equal((await Message.findOne()).status, 'read');
  await Message.updateOne({}, { status: 'sent' });
  await tell('failed', { errors: [{ code: 131026, title: 'Undeliverable' }] });
  assert.deepEqual([(await Message.findOne()).status, (await Message.findOne()).error], ['failed', 'Undeliverable']);
  const r = (await call('GET', '/messages/results')).data;
  assert.deepEqual(r.reasons, [{ channel: 'whatsapp', error: 'Undeliverable', n: 1 }]);
  assert.equal((await call('GET', '/messages/results', null, riya)).status, 403);
});

test('a Facebook lead form becomes a lead, and Meta is asked to send it again when it cannot be read', async () => {
  reply.form = () => ({ status: 500, body: {} });
  assert.equal(await meta({ leadgen_id: '900' }, 'leadgen'), 500);
  reply.form = () => ({ body: { created_time: new Date().toISOString(), campaign_name: 'FDE Dec', ad_name: 'Reel 2', platform: 'ig', field_data: [{ name: 'full_name', values: ['Meera S'] }, { name: 'phone_number', values: ['+919822233344'] }, { name: 'email', values: ['m@x.com'] }, { name: 'what.is_$your goal?', values: ['Switch jobs'] }] } });
  assert.equal(await meta({ leadgen_id: '900' }, 'leadgen'), 200);
  await meta({ leadgen_id: '900' }, 'leadgen');
  const [lead, other] = await Lead.find();
  assert.equal(other, undefined);
  assert.deepEqual([lead.name, lead.phoneKey, lead.utm_source, lead.registrations.length, lead.registrations[0].answers.what_is_your_goal], ['Meera S', '9822233344', 'instagram', 1, 'Switch jobs']);
  assert.equal((await call('GET', '/leads?origin=meta')).data.total, 1);
  assert.equal(lead.program, 'engineering'); // from the campaign's name
  reply.form = () => ({ body: { created_time: new Date().toISOString(), campaign_name: 'Meta_Pan_India_Leads', platform: 'fb', field_data: [{ name: 'full_name', values: ['Arun K'] }, { name: 'phone_number', values: ['+919822233355'] }, { name: 'which_city_are_you_from?', values: ['Pune'] }, { name: 'what_best_describes_your_current_profile?', values: ['Student'] }, { name: 'program', values: ['AI Generalist Fellowship'] }] } });
  assert.equal(await meta({ leadgen_id: '901' }, 'leadgen'), 200);
  const second = await Lead.findOne({ phoneKey: '9822233355' });
  assert.deepEqual([second.city, second.background, second.program], ['Pune', 'Student', 'generalist']);
});

/** Two taps, then the salesperson is told. */
async function outreach() {
  await call('PUT', '/settings', { fields: [{ label: 'Goal', type: 'text' }] });
  const { journey: j } = (await call('POST', '/journeys', { starter: 'outreach' })).data;
  const boss = await User.findOne({ name: 'riya' });
  j.nodes.find((x) => x.id === 'w1').data.template = 'opener';
  j.nodes.push({ id: 'f', type: 'field', x: 0, y: 0, data: { key: 'goal', value: '{answer}' } }, { id: 'm', type: 'alert', x: 0, y: 0, data: { to: 'owner', via: 'email', subject: '{name} answered', text: 'Hi {owner_name}, {name} wants: {answer}' } });
  j.edges.push({ from: 'r1', port: 'c1', to: 'f' }, { from: 'f', port: 'next', to: 'm' });
  assert.equal((await call('PUT', `/journeys/${j._id}`, j)).status, 200);
  const p = await call('POST', `/journeys/${j._id}/publish`, { live: true });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  return boss;
}
test('a journey waits for a tap, goes the way they chose, and tells the salesperson', async () => {
  const boss = await outreach();
  const lead = await person({ owner: boss._id });
  await runJourneys(Date.now() + 1000);
  assert.equal(sent('whatsapp').length, 1);
  assert.equal(await JourneyStep.countDocuments({ type: 'reply', status: 'waiting' }), 1);
  await writes(lead.phoneKey, '', { type: 'button', button: { text: 'switch careers' } });
  await quiet(async () => sent('whatsapp').length === 2 && sent('email').length === 1);
  assert.equal(sent('whatsapp')[1].body.interactive.action.buttons.length, 3);
  assert.equal((await Lead.findById(lead._id)).custom.goal, 'switch careers');
  assert.deepEqual([sent('email')[0].body.to, sent('email')[0].body.text.includes(`${lead.name} wants: switch careers`)], [['riya@x.in'], true]);
  await quiet(() => JourneyStep.exists({ node: 'r2', status: 'waiting' }));
  await runJourneys(Date.now() + H); // no answer to the second question
  assert.equal((await JourneyStep.findOne({ node: 'r2' })).text, 'No answer in time');
  assert.ok(await Message.exists({ lead: lead._id, dir: 'in', 'from.kind': 'journey' })); // the reply counts for the journey
});
test('no reply goes down the "no answer" line, and other words down their own', async () => {
  await outreach();
  const [a, b] = [await person(), await person()];
  await runJourneys(Date.now() + 1000);
  await writes(b.phoneKey, 'who is this');
  await quiet(async () => (await JourneyStep.findOne({ lead: b._id, node: 'r1' })).status === 'done');
  await runJourneys(Date.now() + 25 * H);
  assert.deepEqual([(await Lead.findById(a._id)).tags, (await Lead.findById(b._id)).tags], [['no-reply'], []]);
});

test('a library email starts from one form, is filled in safely, and a later edit waits for publishing', async () => {
  const t = (await call('POST', '/templates', { name: 'Glossary', subject: 'Here it is, {first_name}', html: '<html><body><p>Hi {first_name}</p><a href="{link_here}">Open</a> <a href="{unsubscribe}">Stop</a></body></html>' })).data.template;
  assert.equal((await call('POST', '/templates', { name: 'Bad', html: '<script>x</script>' })).status, 400);
  const { journey: j } = (await call('POST', '/journeys', { starter: 'blank' })).data;
  j.nodes[0].data = { type: 'signup', label: 'Download: AI glossary' };
  j.nodes.push({ id: 'e', type: 'email', x: 0, y: 0, data: { templateId: t._id, values: {} } });
  j.edges = [{ from: 't', port: 'next', to: 'e' }];
  let r = (await call('PUT', `/journeys/${j._id}`, j)).data.journey;
  assert.match(r.problems[0].text, /link_here/);
  assert.equal(JSON.stringify(r).includes('<body>'), false); // the design is not sent back each time
  j.nodes[1].data.values = { link_here: 'https://menler.in/pdfs/a.pdf' };
  await call('PUT', `/journeys/${j._id}`, j);
  r = await call('POST', `/journeys/${j._id}/publish`, { live: true });
  assert.deepEqual([r.status, r.data.journey.changed], [200, false]);
  await call('PUT', `/templates/${t._id}`, { ...t, html: '<p>New {link_here}</p>' });
  assert.equal((await call('GET', `/journeys/${j._id}`)).data.journey.changed, true);
  const reg = (label) => ({ registrations: [{ ref: `r${label}`, at: new Date(), label }] });
  await person({ name: '<b>Eve</b> X', ...reg('Download:  AI Glossary ') });
  await person(reg('Download: AI stack map'));
  await runJourneys(Date.now() + 1000);
  assert.equal(sent('email').length, 1);
  const { html, subject } = sent('email')[0].body;
  assert.ok(html.includes('Hi &lt;b&gt;Eve&lt;/b&gt;') && html.includes('href="https://menler.in/pdfs/a.pdf"') && /https:\/\/crm\.test\/api\/unsubscribe\//.test(html) && !html.includes('New'), html);
  assert.equal(subject, 'Here it is, <b>Eve</b>');
  assert.equal((await call('DELETE', `/templates/${t._id}`)).status, 400); // in use
});

test('who really came is read from Zoom, and a branch waits for it', async () => {
  const start = Date.now() + 2 * H;
  const { journey: j } = (await call('POST', '/journeys', { starter: 'blank' })).data;
  j.nodes[0].data = { type: 'signup', campaign: 'rag' };
  j.nodes.push({ id: 'z', type: 'zoom', x: 0, y: 0, data: { meetingId: '85812345678' } }, { id: 'd', type: 'wait', x: 0, y: 0, data: { mode: 'after', minutes: 180 } }, { id: 'i', type: 'if', x: 0, y: 0, data: { field: 'attended' } }, { id: 'y', type: 'tag', x: 0, y: 0, data: { tag: 'came' } }, { id: 'o', type: 'tag', x: 0, y: 0, data: { tag: 'missed' } });
  j.edges = [['t', 'next', 'z'], ['z', 'ok', 'd'], ['d', 'next', 'i'], ['i', 'yes', 'y'], ['i', 'no', 'o']].map(([from, port, to]) => ({ from, port, to }));
  j.event = { title: 'RAG', startsAt: new Date(start).toISOString() };
  await call('PUT', `/journeys/${j._id}`, j);
  assert.equal((await call('POST', `/journeys/${j._id}/publish`, { live: true })).status, 200);
  const reg = () => ({ registrations: [{ ref: `z${n}`, at: new Date(), campaign: 'rag' }] });
  const [a, b] = [await person(reg()), await person(reg())];
  await runJourneys(Date.now() + 1000);
  reply.attendance = () => ({ status: 404, body: { message: 'Report not ready' } });
  await runJourneys(start + 3 * H + 60_000);
  assert.deepEqual((await Lead.find().sort({ _id: 1 })).map((l) => l.tags.length), [0, 0]); // not knowing is not "no"
  reply.attendance = () => ({ body: { participants: [{ user_email: a.email.toUpperCase(), duration: 1200 }, { user_email: a.email, duration: 600 }, { user_email: '', duration: 5 }] } });
  await runJourneys(start + 4 * H);
  await runJourneys(start + 5 * H);
  assert.deepEqual([(await Lead.findById(a._id)).tags, (await Lead.findById(b._id)).tags], [['came'], ['missed']]);
  const came = await Lead.findById(a._id);
  assert.deepEqual([came.attendedCount, came.attended[0].minutes], [1, 30]);
  const more = (x) => call('GET', `/leads?more=${encodeURIComponent(JSON.stringify([['and', [x]]]))}`).then((r) => r.data.total);
  assert.deepEqual([await more(['attended', 'gte', '1']), await more(['attended', 'empty', '']), await more(['attended', 'is', '0'])], [1, 1, 1]);
});

/* ── Campaigns ──────────────────────────────────────────────────────────── */

const promo = async (over = {}) => {
  await Template.create({ channel: 'whatsapp', name: 'promo', lang: 'en', status: 'APPROVED', category: 'MARKETING', body: 'Hi {{1}}' });
  return (await call('POST', '/campaigns', { name: 'December', channel: 'whatsapp', filters: { tag: 'dec' }, data: { template: 'promo', lang: 'en', text: 'Hi {{1}}', category: 'MARKETING', values: { 1: '{first_name}' } }, ...over })).data.campaign;
};
test('a campaign goes once to the right people, in the day, and only after the number was agreed', async () => {
  const c = await promo({ options: { skipPaid: true, gapDays: 3 } });
  await Promise.all([person({ tags: ['dec'] }), person({ tags: ['dec'] }), person({ tags: ['dec'], optIn: false }), person({ tags: ['dec'], paidCourse: 100 }), person({ tags: ['dec'], phone: '', phoneKey: '' }), person()]);
  const { data: k } = await call('POST', '/campaigns/count', c);
  assert.deepEqual([k.total, k.optedOut, k.paid, k.noContact, k.send, k.cost], [5, 1, 1, 1, 2, 2]);
  assert.equal((await call('POST', `/campaigns/${c._id}/start`, { expect: 5 })).status, 409);
  assert.equal((await call('POST', `/campaigns/${c._id}/start`, { expect: 2 })).status, 200);
  await runCampaigns(noon() + 14 * H); // the middle of the night
  assert.equal(sent('whatsapp').length, 0);
  await runCampaigns(noon()); await runCampaigns(noon());
  assert.equal(sent('whatsapp').length, 2);
  const done = (await call('GET', `/campaigns/${c._id}`)).data.campaign;
  assert.deepEqual([done.status, done.total, done.messages.sent], ['done', 2, 2]);
  const copy = (await call('POST', '/campaigns', { copy: c._id })).data.campaign;
  const again = (await call('POST', '/campaigns/count', copy)).data;
  assert.deepEqual([again.recent, again.send], [2, 0]); // they have just had one
  const one = await Lead.findOne({ tags: 'dec', optIn: true, paidCourse: 0, phoneKey: { $ne: '' } });
  await writes(one.phoneKey, 'Tell me more');
  assert.equal((await call('GET', `/campaigns/${c._id}`)).data.campaign.replies, 1);
  assert.equal((await call('GET', '/campaigns', null, riya)).status, 403);
});
test('a campaign pauses itself when the account has a problem or most of it fails', async () => {
  const c = await promo({ options: { perMinute: 600 } });
  for (let i = 0; i < 60; i++) await person({ tags: ['dec'] });
  await call('POST', `/campaigns/${c._id}/start`, { expect: 60 });
  reply.whatsapp = () => ({ status: 400, body: { error: { code: 131042, message: 'Payment method missing' } } });
  await runCampaigns(noon());
  let now = await Campaign.findById(c._id);
  assert.deepEqual([now.status, now.why, await CampaignPerson.countDocuments({ status: 'queued' }), await Message.countDocuments()], ['paused', 'Payment method missing', 60, 0]);
  // A bad number is about one person, so it goes on until too many have failed.
  await Campaign.updateOne({ _id: c._id }, { status: 'sending', 'options.perMinute': 300 });
  reply.whatsapp = () => ({ status: 400, body: { error: { code: 131026, message: 'Not on WhatsApp' } } });
  await runCampaigns(noon()); await runCampaigns(noon()); 
  now = await Campaign.findById(c._id);
  assert.match(now.why, /^50 of the first 50/);
  assert.equal(sent('whatsapp').length, 5 + 50);
  await call('POST', `/campaigns/${c._id}/resume`);
  await runCampaigns(noon());
  assert.deepEqual([(await Campaign.findById(c._id)).status, sent('whatsapp').length], ['done', 65]);
});
test('promotions by email never go through ZeptoMail', async () => {
  const c = (await call('POST', '/campaigns', { name: 'Mail', channel: 'email', filters: { tag: 'dec' }, data: { subject: 'Hi', text: 'Hello {first_name}' } })).data.campaign;
  await person({ tags: ['dec'] });
  process.env.ZEPTOMAIL_TOKEN = 'zz'; delete process.env.RESEND_API_KEY;
  assert.match((await call('POST', `/campaigns/${c._id}/start`, { expect: 1 })).data.error, /Brevo or Resend/);
  process.env.RESEND_API_KEY = 'r';
  assert.equal((await call('POST', `/campaigns/${c._id}/start`, { expect: 1 })).status, 200);
  await runCampaigns(noon());
  delete process.env.ZEPTOMAIL_TOKEN;
  assert.match(sent('email')[0].url, /resend/);
});

/* ── Codes ──────────────────────────────────────────────────────────────── */

const SITE = { Origin: 'https://menler.in' };
const otp = (path, body, headers = SITE) => call('POST', `/otp/${path}`, body, '', headers);
test('a code is sent, checked and proved, and guessing is stopped', async () => {
  const s = await otp('send', { identifier: '919811122233', channel: 'sms' });
  assert.deepEqual([s.status, s.data.channel, s.headers.get('access-control-allow-origin')], [200, 'whatsapp', 'https://menler.in']);
  const t = sent('whatsapp')[0].body.template;
  const code = t.components[0].parameters[0].text;
  assert.deepEqual([/^\d{6}$/.test(code), t.components[1].parameters[0].text], [true, code]);
  assert.equal(JSON.stringify(await Otp.find().lean()).includes(code), false);
  assert.equal((await otp('send', { identifier: '9811122233' })).status, 429); // the same number, too soon
  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await otp('check', { id: s.data.id, code: wrong })).data.code, 'WRONG');
  const ok = await otp('check', { id: s.data.id, code });
  assert.equal(ok.status, 200);
  assert.equal((await otp('check', { id: s.data.id, code })).status, 400); // once only
  assert.deepEqual((await otp('confirm', { token: ok.data.token })).data, { ok: true, to: '919811122233', channel: 'whatsapp' });
  assert.equal((await otp('confirm', { token: admin })).status, 400);
  assert.equal((await call('GET', '/leads', null, ok.data.token)).status, 401); // a code is not a sign-in
  const e = await otp('send', { identifier: 'x@y.com', channel: 'email' });
  const right = /\d{6}/.exec(sent('email')[0].body.subject)[0];
  const tries = await Promise.all(Array.from({ length: 8 }, () => otp('check', { id: e.data.id, code: right === '123456' ? '654321' : '123456' })));
  assert.equal(tries.filter((r) => r.data.code === 'WRONG').length, 5);
  assert.equal((await otp('check', { id: e.data.id, code: right })).status, 400);
  assert.equal((await otp('send', { identifier: 'z@y.com' }, { Origin: 'https://evil.test' })).headers.get('access-control-allow-origin'), null);
  const w = await call('GET', '/otp/widget.js', null, '');
  assert.match(w.headers.get('content-type'), /javascript/);
  assert.doesNotThrow(() => new Function(w.data)); // eslint-disable-line no-new-func
});

test('codes go by text in India, on WhatsApp elsewhere or when the text is refused', async () => {
  Object.assign(process.env, { MSG91_AUTH_KEY: 'k', MSG91_OTP_TEMPLATE: 'tpl' });
  try {
    const s = await otp('send', { identifier: '919811122233', channel: 'sms' });
    assert.deepEqual([s.status, s.data.channel, sent('whatsapp').length], [200, 'sms', 0]);
    const { template_id: id, recipients: [to] } = sent('sms')[0].body;
    assert.deepEqual([id, to.mobiles, /^\d{6}$/.test(to.OTP)], ['tpl', '919811122233', true]);
    const ok = await otp('check', { id: s.data.id, code: to.OTP });
    assert.equal((await otp('confirm', { token: ok.data.token })).data.channel, 'sms');
    assert.equal((await otp('send', { identifier: '14155550123' })).data.channel, 'whatsapp');
    reply.sms = () => ({ body: { type: 'error', message: 'no balance' } }); // refused, though it answers 200
    const r = await otp('send', { identifier: '919811122244' });
    assert.deepEqual([r.status, r.data.channel], [200, 'whatsapp']);
  } finally { delete process.env.MSG91_AUTH_KEY; delete process.env.MSG91_OTP_TEMPLATE; }
});

/* ── The website ────────────────────────────────────────────────────────── */

test('pages opened on the website show on the lead whose form came from that browser', async () => {
  const id = 'browser-0123456789';
  const hit = (body, headers = SITE) => call('POST', '/track', body, '', headers);
  assert.equal((await hit({ id, path: '/generalist', title: 'Generalist', utm_source: 'facebook' })).status, 204);
  await quiet(() => M.Visitor.findById(id));
  await hit({ id, path: '/resources', utm_source: 'late' });
  await quiet(async () => (await M.Visitor.findById(id)).views === 2);
  await hit({ id, path: '/generalist', read: true });
  await quiet(async () => (await M.Visitor.findById(id)).pages[0].read);
  await hit({ id: 'other-site-01234567', path: '/x' }, { Origin: 'https://evil.test' });
  await hit({ id: 'x', path: '/x' }); await hit({ id: 'admin-page-01234567', path: '/admin' }); await hit({ id: { $ne: 1 }, path: '/x' });
  await new Promise((r) => { setTimeout(r, 150); });
  assert.equal(await M.Visitor.countDocuments(), 1);
  const lead = await person({ registrations: [{ ref: 'r1', at: new Date(), label: 'Apply Now', visitor: id }] });
  const { visits } = (await call('GET', `/leads/${lead._id}`)).data;
  assert.deepEqual([visits.views, visits.first.page, visits.first.utm_source, visits.pages.find((p) => p.path === '/generalist').read], [2, '/generalist', 'facebook', true]);
  assert.equal((await call('GET', `/leads/${(await person())._id}`)).data.visits, null);
  const js = (await call('GET', '/track/visit.js', null, '')).data;
  assert.doesNotThrow(() => new Function(js)); // eslint-disable-line no-new-func
});

test('the website’s forms are listed with what answers each, and one can be started from there', async () => {
  const at = new Date();
  await person({ registrations: [{ ref: 'a', at, label: 'Brochure: AI FDE' }, { ref: 'b', at, label: 'Apply Now' }] });
  await person({ registrations: [{ ref: 'c', at, label: ' Apply Now ' }, { ref: 'd', at: new Date(Date.now() - 200 * 24 * H), label: 'Old form' }] });
  const on = (name, label, labelHas = false) => Journey.create({ name, nodes: [{ id: 't', type: 'trigger', data: { type: 'signup', label, labelHas } }], edges: [] });
  await on('Applied', 'apply', true); await on('Old brochure', 'Brochure: Engineering');
  const { forms, idle } = (await call('GET', '/journeys/forms')).data;
  assert.deepEqual(forms.map((f) => [f.label, f.n, f.journeys.map((j) => j.name)]), [['Apply Now', 2, ['Applied']], ['Brochure: AI FDE', 1, []]]);
  assert.deepEqual(idle.map((j) => j.name), ['Old brochure']);
  const made = await call('POST', '/journeys', { form: 'Brochure: AI FDE' });
  assert.deepEqual([made.status, made.data.journey.status, made.data.journey.nodes[0].data.label], [201, 'draft', 'Brochure: AI FDE']);
  assert.equal((await call('GET', '/journeys/forms')).data.forms[1].journeys.length, 1);
  assert.equal((await call('GET', '/journeys/forms', null, riya)).status, 403);
});

/* ── Fields, filters, files ─────────────────────────────────────────────── */

test('own fields: made, filled in, found, brought in and taken out', async () => {
  const { settings: s } = (await call('PUT', '/settings', { fields: [{ label: 'Old Program' }, { label: 'Score', type: 'number' }, { label: 'Email' }] })).data;
  assert.deepEqual(s.fields.map((f) => f.key), ['old_program', 'score', 'email_2']); // {email} already means something
  const lead = await person();
  assert.equal((await call('PATCH', `/leads/${lead._id}`, { custom: { score: 'high' } })).status, 400);
  await call('PATCH', `/leads/${lead._id}`, { custom: { old_program: 'PGA Lite', score: '72', $bad: 1 } });
  assert.deepEqual((await Lead.findById(lead._id)).custom, { old_program: 'PGA Lite', score: '72' });
  await person({ optIn: true });
  const find = async (...groups) => (await call('GET', `/leads?more=${encodeURIComponent(JSON.stringify(groups))}`)).data.total;
  assert.equal(await find(['and', [['old_program', 'contains', 'pga'], ['score', 'gte', '70']]]), 1);
  assert.equal(await find(['or', [['old_program', 'contains', 'pga'], ['old_program', 'empty', '']]]), 2);
  assert.equal(await find(['and', [['score', 'gte', '80']]]), 0);
  assert.equal(await find(['and', [['passwordHash', 'contains', 'a']]]), 2); // not a field anyone can search
  await Lead.updateOne({ _id: lead._id }, { campaigns: ['build-your-first-rag-app'] });
  assert.equal(await find(['and', [['campaign', 'contains', 'Build your  first RAG']]]), 1);
  assert.equal(await find(['and', [['campaign', 'not_contains', 'rag']]]), 1);

  const gone = await person({ optIn: false, consentSource: 'unsubscribed' });
  await call('POST', '/system/import', { rows: [
    { name: 'New', phone: '9700000001', optIn: 'No', attended: '3', custom_old_program: 'DMPRO' }, { name: 'x', phone: gone.phone, optIn: 'Yes' }, { phone: lead.phone, custom_old_program: 'Other', custom_score: '1' },
  ] });
  const fresh = await Lead.findOne({ phoneKey: '9700000001' });
  assert.deepEqual([fresh.optIn, fresh.attendedCount, fresh.custom.old_program], [false, 3, 'DMPRO']);
  assert.equal((await Lead.findById(gone._id)).optIn, false);
  assert.equal((await Lead.findById(lead._id)).custom.old_program, 'PGA Lite'); // what is here is not written over
  const csv = (await call('GET', '/leads/export')).data;
  assert.ok(csv.includes('Old Program') && csv.includes('PGA Lite'));
});
test('joining two leads brings their chat along', async () => {
  const [a, b] = [await person({ custom: { x: '1' } }), await person({ custom: { x: '2', y: '3' }, attendedCount: 2 })];
  await writes(b.phoneKey, 'Hello');
  assert.equal((await call('POST', `/leads/${a._id}/merge`, { other: b._id })).status, 200);
  const now = await Lead.findById(a._id);
  assert.deepEqual([now.custom, now.attendedCount, now.waText, now.waUnread, await Message.countDocuments({ lead: a._id })], [{ x: '1', y: '3' }, 2, 'Hello', 1, 1]);
});

test('the Amplifeed setup comes over as drafts, and twice changes nothing', async () => {
  const wa = (name, vars, extra = []) => ({ name, language: 'en_US', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: Array.from({ length: vars }, (_, i) => `{{${i + 1}}}`).join(' ') || 'Hello' }, ...extra] });
  const node = (nodeType, config = {}) => ({ data: { nodeType, config } });
  const W = 'https://pub-1.r2.dev/x/website-resources/';
  const files = {
    emails: [{ id: 'e1', name: 'Glossary', subject: 'Hi {{first_name}}', html: `<p>{{webinar_date}}, {{webinar_day}} <a href="${W}Menler_AI_Glossary_AtoZ.pdf">a</a> <a href="${W}Menler_AI_Kickstarter_Brochure.pdf">b</a> <%unsubscribe%></p>` }, { id: 'e2', name: 'Addon', subject: 's', html: '<p>{{webinar_title}} {{addon_name}}</p>' }, { id: 'e3', name: 'Empty', html: '' }],
    whatsapp: [wa('menler_webinar_confirmationv4_utility', 5), wa('menler_reminder_1day_v3', 5), ...['menler_reminder_1hr_utility', 'menler_reminder_30min_utility', 'menler_reminder_3min_utility'].map((x) => wa(x, 4)), wa('menler_session_started_utility', 4, [{ type: 'HEADER', format: 'IMAGE' }]), wa('menler_outreach_opener', 0, [{ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Career' }, { type: 'QUICK_REPLY', text: 'Others' }] }])],
    setup: {
      fields: [{ id: 'f-work', field_key: 'mx_Workshop', label: 'Workshop' }, { id: 'f-old', field_key: 'mx_Old_Program', label: 'Old Program', field_type: 'text' }, { id: 'f-goal', field_key: 'outreach_goal', label: 'Goal', field_type: 'select', options: ['Career', '{{message_text}}'] }, { id: 'f-slot', field_key: 'outreach_call_slot', label: 'Call slot', field_type: 'select', options: ['Tomorrow'] }, { id: 'f-ad', field_key: 'ad_id', label: 'ad_id' }],
      views: [{ name: 'PGA', config: { advancedFilter: { logic: 'AND', groups: [{ logic: 'OR', conditions: [{ field: 'custom:f-old', operator: 'contains', value: 'PGA' }, { field: 'custom:f-work', operator: 'contains', value: 'RAG' }] }] }, ownerFilter: 'someone' } }, { name: 'Nothing left', config: { ownerFilter: 'x' } }],
    },
    journeys: [
      { name: 'Library - Glossary', status: 'active', nodes: [node('trigger'), node('condition', { conditions: [{ field: 'cta_label', operator: 'eq', value: 'Download: AI glossary' }] }), node('sendEmail', { template_id: 'e1' })] },
      { name: 'Paid', status: 'active', nodes: [node('trigger', { filter: { field: 'amount', value: '99' } }), node('sendEmail', { template_id: 'e2', variable_mappings: { addon_name: { source: 'static', value: 'Bonus' } } })] },
      { name: 'Web A', status: 'active', nodes: [node('registerInZoomMeeting')] }, { name: 'Web B', status: 'paused', nodes: [node('registerInZoomMeeting')] },
      { name: 'Two taps', status: 'active', nodes: [node('waitTap')] }, { name: 'TEST - x', status: 'active', nodes: [] },
    ],
  };
  const bring = async () => { const o = []; for (const [k, v] of Object.entries(files)) { const r = await call('POST', '/system/amplifeed', { [k]: v }); assert.equal(r.status, 200, JSON.stringify(r.data)); o.push(r.data.added); } return o; };
  assert.deepEqual(await bring(), [2, 7, 4, 4]);
  assert.deepEqual(await bring(), [0, 0, 0, 0]);
  const e = await Template.findOne({ name: 'Glossary' });
  assert.ok(e.html.includes('{event_date} <a href="https://menler.in/pdfs/Menler_AI_Glossary_AtoZ.pdf"') && e.html.includes(`${W}Menler_AI_Kickstarter_Brochure.pdf`) && e.html.includes('{unsubscribe}'), e.html);
  await person({ custom: { old_program: 'PGA lite' } }); await person();
  const v = await View.findOne({ name: 'PGA' });
  assert.equal((await call('GET', `/leads?more=${encodeURIComponent(v.filters.more)}`)).data.total, 1);
  for (const j of await Journey.find()) {
    assert.deepEqual([j.status, j.live], ['draft', false]);
    const { journey } = (await call('GET', `/journeys/${j._id}`)).data;
    if (j.name !== 'Webinar reminders' && j.name !== 'Library - Glossary') assert.deepEqual(journey.liveProblems, [], j.name);
  }
  const web = (await call('GET', `/journeys/${(await Journey.findOne({ name: 'Webinar reminders' }))._id}`)).data.journey;
  web.nodes.find((x) => x.type === 'zoom').data.meetingId = '85812345678'; web.nodes[0].data.campaign = 'rag';
  web.event = { title: 'RAG', startsAt: new Date(Date.now() + 48 * H).toISOString() };
  assert.deepEqual((await call('PUT', `/journeys/${web._id}`, web)).data.journey.liveProblems, []);
});
