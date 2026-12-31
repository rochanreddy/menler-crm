// Runs against a throwaway database on this computer:  npm test
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import mongoose from 'mongoose';
import { createApp } from '../app.js';
import { Activity, Config, Lead, Notification, Task, User } from '../lib/models.js';
import { hashPassword } from '../lib/auth.js';
import { courseOf, DEFAULTS, saveSettings } from '../lib/settings.js';
import { fileOf, syncOnce } from '../lib/sync.js';
import { istDay, phoneKey } from '../lib/util.js';
import { sheetDate } from '../routes/admin.js';

const DB = `menler_crm_test_${process.pid}`;
let server;
let base;
const tokens = {};
const people = {};
const raw = (name) => mongoose.connection.collection(name);
const oid = () => new mongoose.Types.ObjectId();

async function call(who, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* csv */ }
  return { status: res.status, data };
}
const websiteLead = (over = {}) => {
  const at = over.createdAt || new Date();
  return { _id: oid(), name: 'Asha Rao', phone: '98765 43210', email: 'Asha@Example.com', source: 'campaign-workshop', utm_source: 'facebook', cta_label: 'Checkout: X', createdAt: at, updatedAt: new Date(), extra: { campaign: 'camp-a', otp_token: 'SECRET', city: 'Pune' }, ...over };
};
const order = (over = {}) => ({ order_id: `O${oid()}`, program: 'generalist', amount: 45000, status: 'PAID', customer_name: 'Asha Rao', customer_phone: '9876543210', customer_email: 'asha@example.com', paid_at: new Date(), createdAt: new Date(), updatedAt: new Date(), extra: {}, ...over });

before(async () => {
  await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const passwordHash = await hashPassword('password1');
  const add = async (key, role, manager = null) => {
    people[key] = await User.create({ name: key, email: `${key}@x.in`, role, manager, passwordHash, mustChangePassword: false });
  };
  await add('admin', 'admin');
  await add('boss', 'manager');
  await add('riya', 'sales', people.boss._id);
  await add('sam', 'sales');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const k of Object.keys(people)) tokens[k] = (await call(null, 'POST', '/auth/login', { email: `${k}@x.in`, password: 'password1' })).data.token;
});
after(async () => {
  if (DB.startsWith('menler_crm_test_')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
});

test('phone numbers, dates and course names are read the way people write them', () => {
  for (const p of ['9876543210', '+91 98765-43210', '098765 43210', '919876543210']) assert.equal(phoneKey(p), '9876543210');
  assert.equal(phoneKey('0000000000'), '');
  assert.equal(phoneKey('123'), '');
  assert.equal(sheetDate('15/03/2026 10:08').toISOString(), '2026-03-15T04:38:00.000Z');
  assert.equal(sheetDate('05-04-2026 1:30 pm').toISOString(), '2026-04-05T08:00:00.000Z');
  assert.equal(courseOf(DEFAULTS, 'generalist-6w'), 'generalist');
  assert.equal(courseOf(DEFAULTS, 'ai-forward-deployed-engineering'), '');
});

test('website history comes in as one lead per person, without bells or sharing', async () => {
  await saveSettings({ assignment: { mode: 'auto', rules: [] } });
  const old = new Date(Date.now() - 10 * 86400_000);
  await raw('leads').insertMany([
    websiteLead({ createdAt: old }),
    websiteLead({ name: 'Asha R', phone: '+919876543210', email: 'other@example.com', extra: { campaign: 'camp-b' } }),
    websiteLead({ phone: '', email: 'asha@example.com', extra: {} }),
    websiteLead({ name: 'No contact', phone: '', email: '' }),
  ]);
  await syncOnce();
  const leads = await Lead.find();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].registrations.length, 3);
  assert.deepEqual([...leads[0].campaigns].sort(), ['camp-a', 'camp-b']);
  assert.equal(leads[0].createdAt.getTime(), old.getTime());
  assert.equal(leads[0].owner, null);
  assert.equal(await Notification.countDocuments(), 0);
  assert.ok(!JSON.stringify(leads).includes('SECRET'));
});

test('reading the website twice changes nothing, and never writes to it', async () => {
  const before1 = JSON.stringify(await raw('leads').find().toArray());
  await syncOnce();
  assert.equal((await Lead.findOne()).registrations.length, 3);
  assert.equal(await Activity.countDocuments({ type: 'registration' }), 3);
  assert.equal(JSON.stringify(await raw('leads').find().toArray()), before1);
});

test('new leads are shared out in turn, and their owner is told', async () => {
  await raw('leads').insertMany([1, 2, 3, 4].map((n) => websiteLead({ name: `New ${n}`, phone: `900000000${n}`, email: `n${n}@x.com` })));
  await syncOnce();
  assert.equal(await Lead.countDocuments({ owner: people.riya._id }), 2);
  assert.equal(await Lead.countDocuments({ owner: people.sam._id }), 2);
  assert.equal(await Notification.countDocuments({ user: people.riya._id, kind: 'assigned' }), 2);
  await saveSettings({ assignment: { mode: 'manual', rules: [] } });
});

test('a course payment wins the lead; a workshop payment does not', async () => {
  const workshop = order({ program: 'camp-a', amount: 99, customer_phone: '9000000001', customer_email: '' });
  const course = order({ customer_phone: '9000000002', customer_email: '', amount: 20000, extra: { sold_price: 45000 } });
  await raw('orders').insertMany([workshop, course, order({ customer_phone: '9000000003', customer_email: '', status: 'FAILED', paid_at: null })]);
  await syncOnce();
  const [a, b, c] = await Promise.all(['9000000001', '9000000002', '9000000003'].map((p) => Lead.findOne({ phoneKey: p })));
  assert.equal(a.stage, 'created');
  assert.equal(a.paidTotal, 99);
  assert.equal(a.paidCourse, 0);
  assert.equal(b.stage, 'won');
  assert.equal(b.dealValue, 45000);
  assert.equal(b.paidCourse, 20000);
  assert.equal(String(b.wonBy), String(b.owner));
  assert.ok(c.paymentFailedAt);

  // The second part of the fee, then a refund.
  await raw('orders').updateOne({ _id: course._id }, { $set: { amount: 45000, updatedAt: new Date() } });
  await syncOnce();
  assert.equal((await Lead.findById(b._id)).paidCourse, 45000);
  await raw('orders').updateOne({ _id: course._id }, { $set: { 'extra.refunded_amount': 5000, updatedAt: new Date() } });
  await syncOnce();
  await syncOnce();
  assert.equal((await Lead.findById(b._id)).paidCourse, 40000);
  assert.equal(await Activity.countDocuments({ lead: b._id, text: /Refunded/ }), 1);
});

test('sales see only their own leads, everywhere', async () => {
  const hers = await Lead.findOne({ owner: people.riya._id });
  const theirs = await Lead.findOne({ owner: people.sam._id });
  const list = await call('riya', 'GET', '/leads');
  assert.equal(list.data.total, 2);
  assert.equal((await call('riya', 'GET', `/leads?owner=${people.sam._id}`)).data.total, 0);
  assert.equal((await call('riya', 'GET', '/leads?owner=none')).data.total, 0);
  assert.equal((await call('riya', 'GET', '/leads/board')).data.total, 2);
  assert.equal((await call('riya', 'GET', `/leads/${hers._id}`)).status, 200);
  for (const [m, p, b] of [['GET', ''], ['PATCH', '', { name: 'x' }], ['POST', '/note', { text: 'x' }], ['POST', '/call', { outcome: 'connected' }], ['POST', '/stage', { stage: 'l1' }], ['POST', '/followup', { dueAt: new Date() }]]) {
    assert.equal((await call('riya', m, `/leads/${theirs._id}${p}`, b)).status, 404, `${m} ${p}`);
  }
  for (const [m, p, b] of [['GET', '/leads/export'], ['POST', '/leads/bulk', { ids: [], action: 'tag', value: 'x' }], ['POST', `/leads/${hers._id}/assign`, { owner: people.riya._id }], ['POST', '/users', {}], ['PUT', '/settings', {}], ['GET', '/system/audit'], ['POST', '/system/import', { rows: [{}] }], ['GET', `/reports?owner=${people.sam._id}`], ['PUT', '/targets', {}]]) {
    assert.equal((await call('riya', m, p, b)).status, 403, `${m} ${p}`);
  }
  assert.equal((await call('riya', 'GET', '/settings')).data.settings.inboundKey, undefined);
  const report = (await call('riya', 'GET', '/reports')).data;
  assert.deepEqual(report.team.map((t) => t.name), ['riya']);
  // Filters sent as objects must not become database operators.
  assert.equal((await call('riya', 'GET', '/leads?owner[$ne]=x&stage[$ne]=y')).data.total, 2);
  assert.equal((await call(null, 'GET', '/leads')).status, 401);
});

test('a manager works with their team and the unassigned, not other people', async () => {
  const list = (await call('boss', 'GET', '/leads?limit=200')).data.leads;
  assert.ok(list.length && list.every((l) => !l.owner || String(l.owner) === String(people.riya._id)));
  const free = await Lead.findOne({ owner: null });
  assert.equal((await call('boss', 'POST', `/leads/${free._id}/assign`, { owner: String(people.sam._id) })).status, 403);
  assert.equal((await call('boss', 'POST', `/leads/${free._id}/assign`, { owner: String(people.riya._id) })).status, 200);
  assert.equal((await call('boss', 'POST', '/leads/bulk', { ids: [String(free._id)], action: 'delete' })).status, 403);
  assert.equal((await call('boss', 'GET', '/leads/export')).status, 403);
});

test('logging a call moves the stage, sets the next step and clears the old one', async () => {
  const lead = await Lead.findOne({ phoneKey: '9876543210' });
  const id = String(lead._id);
  const tomorrow = new Date(Date.now() + 86400_000).toISOString();
  let r = await call('riya', 'POST', `/leads/${id}/call`, { outcome: 'no_answer', stage: 'dnr1', followUp: { dueAt: new Date(Date.now() + 60_000).toISOString() } });
  assert.equal(r.data.lead.stage, 'dnr1');
  assert.ok(r.data.lead.firstContactedAt);
  r = await call('riya', 'POST', `/leads/${id}/call`, { outcome: 'connected', stage: 'l2', note: 'Asked about EMI', followUp: { dueAt: tomorrow, note: 'Send plan' } });
  assert.equal(r.data.tasks.length, 1);
  assert.equal(r.data.lead.nextFollowUpAt, tomorrow);
  assert.equal(r.data.lead.callCount, 2);
  assert.equal((await call('riya', 'POST', `/leads/${id}/call`, { outcome: 'bad' })).status, 400);
  assert.equal((await call('riya', 'POST', `/leads/${id}/stage`, { stage: 'closed' })).status, 400);
  assert.equal((await call('riya', 'POST', `/leads/${id}/stage`, { stage: 'won' })).status, 400);
  r = await call('riya', 'POST', `/leads/${id}/stage`, { stage: 'closed', lostReason: 'Price too high' });
  assert.equal(r.data.lead.lostReason, 'Price too high');
  assert.equal(r.data.lead.nextFollowUpAt, null);
  assert.equal(await Task.countDocuments({ lead: id, doneAt: null }), 0);
});

test('reassigning moves the open follow-ups too', async () => {
  const lead = await Lead.findOne({ owner: people.riya._id, stage: 'created' });
  await call('riya', 'POST', `/leads/${lead._id}/followup`, { dueAt: new Date(Date.now() + 9e6) });
  await call('admin', 'POST', `/leads/${lead._id}/assign`, { owner: String(people.sam._id) });
  const task = await Task.findOne({ lead: lead._id, doneAt: null });
  assert.equal(String(task.owner), String(people.sam._id));
  assert.equal((await call('riya', 'GET', `/leads/${lead._id}`)).status, 404);
});

test('adding someone who is already here names the owner but not the details', async () => {
  const theirs = await Lead.findOne({ owner: people.sam._id });
  const r = await call('riya', 'POST', '/leads', { name: 'Dup', phone: `+91${theirs.phoneKey}` });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /with sam/);
  assert.equal(r.data.leadId, undefined);
  const ok = await call('riya', 'POST', '/leads', { name: 'Fresh', phone: '8888877777' });
  assert.equal(ok.status, 201);
  assert.equal(String(ok.data.lead.owner), String(people.riya._id));
});

test('an Amplifeed file updates people already here and reports names it does not know', async () => {
  const rows = [
    { name: 'New 3', phone: '9000000003', stage: 'Level 3 (Interested)', owner: 'Sam', createdAt: '15/03/2026 10:08' },
    { name: 'From file', phone: '7777766666', stage: 'Closed', owner: 'Someone Left', tags: 'a; b' },
    { name: 'nobody' },
  ];
  const dry = await call('admin', 'POST', '/system/import', { rows, dryRun: true });
  assert.deepEqual([dry.data.added, dry.data.updated, dry.data.skipped], [1, 1, 1]);
  assert.deepEqual(dry.data.unknown.owners, { 'Someone Left': 1 });
  assert.equal(await Lead.countDocuments({ phoneKey: '7777766666' }), 0);
  await call('admin', 'POST', '/system/import', { rows });
  await call('admin', 'POST', '/system/import', { rows }); // twice by accident
  const [a, b] = await Promise.all(['9000000003', '7777766666'].map((p) => Lead.find({ phoneKey: p })));
  assert.equal(a.length, 1);
  assert.equal(a[0].stage, 'l3');
  assert.equal(a[0].createdAt.toISOString(), '2026-03-15T04:38:00.000Z');
  assert.equal(b.length, 1);
  assert.deepEqual([...b[0].tags], ['a', 'b']);
});

test('two records of one person can be joined', async () => {
  const keep = (await call('admin', 'POST', '/leads', { name: 'Keep', phone: '8111111112' })).data.lead;
  const other = (await call('admin', 'POST', '/leads', { name: 'Other', email: 'join@x.com', note: 'hello' })).data.lead;
  const r = await call('admin', 'POST', `/leads/${keep._id}/merge`, { other: other._id });
  assert.equal(r.data.lead.email, 'join@x.com');
  assert.ok(r.data.activities.some((a) => a.text === 'hello'));
  assert.equal(await Lead.countDocuments({ _id: other._id }), 0);
});

test('a salesperson and the sync saving together lose nothing', async () => {
  const lead = await Lead.findOne({ phoneKey: '8888877777' });
  await raw('leads').insertOne(websiteLead({ phone: '8888877777', email: '' }));
  await Promise.all([
    syncOnce(),
    ...[1, 2, 3].map(() => call('riya', 'POST', `/leads/${lead._id}/call`, { outcome: 'connected' })),
  ]);
  const now = await Lead.findById(lead._id);
  assert.equal(now.callCount, 3);
  assert.equal(now.registrations.length, 1);
});

test('a deleted lead stays deleted when the website record changes, and can be restored', async () => {
  const lead = await Lead.findOne({ phoneKey: '9000000004' });
  await call('admin', 'POST', '/leads/bulk', { ids: [String(lead._id)], action: 'delete' });
  await raw('leads').updateOne({ phone: '9000000004' }, { $set: { updatedAt: new Date(), checkout_completed: true } });
  await syncOnce();
  assert.equal(await Lead.countDocuments({ phoneKey: '9000000004', deletedAt: null }), 0);
  assert.equal((await call('admin', 'POST', `/leads/${lead._id}/restore`)).status, 200);
});

test('other tools can post leads only with the secret address, and retries do not double up', async () => {
  assert.equal((await call(null, 'POST', '/inbound/', {})).status, 404);
  assert.equal((await call(null, 'POST', '/inbound/guess', { phone: '9222222221' })).status, 404);
  const { data } = await call('admin', 'PUT', '/settings', { newInboundKey: true });
  const body = { full_name: 'Meta Lead', phone_number: '+919222222221', id: 'abc' };
  for (let i = 0; i < 2; i++) assert.equal((await call(null, 'POST', `/inbound/${data.settings.inboundKey}`, body)).status, 201);
  const [l, ...rest] = await Lead.find({ phoneKey: '9222222221' });
  assert.equal(rest.length, 0);
  assert.equal(l.registrations.length, 1);
});

test('stages in use cannot be removed, and the last admin cannot be switched off', async () => {
  const { settings } = (await call('admin', 'GET', '/settings')).data;
  assert.equal((await call('admin', 'PUT', '/settings', { stages: settings.stages.filter((s) => s.key !== 'l3') })).status, 400);
  assert.equal((await call('admin', 'PUT', '/settings', { stages: settings.stages.filter((s) => s.key !== 'won') })).status, 400);
  assert.equal((await call('admin', 'PUT', '/settings', { stages: settings.stages.filter((s) => s.key !== 'dnr3') })).status, 200);
  assert.equal((await call('admin', 'PATCH', `/users/${people.admin._id}`, { active: false })).status, 400);
});

test('a new person must set their own password, and switching someone off moves their leads', async () => {
  const made = await call('admin', 'POST', '/users', { name: 'Neha', email: 'neha@x.in', role: 'sales' });
  tokens.neha = (await call(null, 'POST', '/auth/login', { email: 'neha@x.in', password: made.data.password })).data.token;
  assert.equal((await call('neha', 'GET', '/leads')).status, 403);
  const changed = await call('neha', 'POST', '/auth/password', { current: made.data.password, next: 'mynewpass1' });
  assert.equal((await call('neha', 'GET', '/leads')).status, 401); // the old sign-in stops working
  tokens.neha = changed.data.token;
  assert.equal((await call('neha', 'GET', '/leads')).status, 200);

  const open = await Lead.countDocuments({ owner: people.sam._id, deletedAt: null, wonAt: null, closedAt: null });
  assert.ok(open > 0);
  const r = await call('admin', 'PATCH', `/users/${people.sam._id}`, { active: false, moveLeadsTo: made.data.user.id });
  assert.equal(r.data.moved, open);
  assert.equal((await call('sam', 'GET', '/leads')).status, 401);
});

test('reports add up, and the export guards against formulas', async () => {
  const r = (await call('admin', 'GET', '/reports')).data;
  assert.equal(r.funnel[0].n, r.totals.leads);
  assert.ok(r.funnel.every((f, i) => !i || f.n <= r.funnel[i - 1].n));
  assert.equal(r.totals.revenue, 40000);
  assert.equal(r.series.reduce((n, d) => n + d.leads, 0), r.totals.leads);
  assert.equal(r.series.reduce((n, d) => n + d.revenue, 0), 40000);
  assert.equal(r.totals.calls, 5);
  assert.equal((await call('admin', 'GET', '/today')).status, 200);
  assert.equal((await call('riya', 'GET', '/today')).status, 200);
  await call('admin', 'POST', '/leads', { name: '=HYPERLINK("x")', phone: '8222222223' });
  const csv = await call('admin', 'GET', '/leads/export');
  assert.ok(csv.data.includes(`"'=HYPERLINK(""x"")"`));
});

test('five wrong passwords lock the door', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await call(null, 'POST', '/auth/login', { email: 'riya@x.in', password: 'nope' })).status, 401);
  assert.equal((await call(null, 'POST', '/auth/login', { email: 'riya@x.in', password: 'password1' })).status, 429);
});

test('the source switch puts every lead in exactly one group', async () => {
  const reg = (utm_source, utm_medium, ref = String(oid())) => ({ ref, utm_source, utm_medium, at: new Date() });
  const add = (name, channel, ...registrations) => Lead.create({ name, channel, registrations, tags: ['origin-test'] });
  await add('direct', 'website', reg('', ''));
  await add('whatsapp', 'website', reg('WA_DB', 'Webinar'));
  await add('insta bio', 'website', reg('ig', 'social'));
  await add('only paid', 'website');
  await add('fb ad', 'website', reg('', ''), reg('facebook', 'paid_social'));
  await add('fb form', 'inbound', reg('fb', '', 'in:1'));
  await add('google ad', 'website', reg('google', 'cpc'));
  await add('google form', 'inbound', reg('google_ads', '', 'in:2'));
  await add('both ads', 'website', reg('google', 'cpc'), reg('ig', 'paid'));
  await add('linkedin ad', 'website', reg('linkedin', 'paid'));
  await add('by hand', 'manual');
  const names = async (origin) => (await call('admin', 'GET', `/leads?tag=origin-test&limit=200&origin=${origin}`)).data.leads.map((l) => l.name).sort();
  assert.deepEqual(await names('website'), ['direct', 'insta bio', 'only paid', 'whatsapp']);
  assert.deepEqual(await names('meta'), ['both ads', 'fb ad', 'fb form']);
  assert.deepEqual(await names('google'), ['google ad', 'google form']);
  assert.deepEqual(await names('other'), ['by hand', 'linkedin ad']);
  assert.deepEqual((await call('admin', 'GET', '/leads/origins?tag=origin-test&origin=meta')).data.origins, { '': 11, website: 4, meta: 3, google: 2, other: 2 });
  assert.equal((await call('riya', 'GET', '/leads/origins?tag=origin-test')).data.origins[''], 0);
});

test('a campaign page that does not send its name is read from the address', async () => {
  await raw('leads').insertMany([
    websiteLead({ phone: '9333300001', email: '', source: 'campaign-ai-x', page: '/campaign/ai-claude-generalist/?a=1', extra: {} }),
    websiteLead({ phone: '9333300002', email: '', page: '/campaign/other', extra: { campaign: 'named' } }),
    websiteLead({ phone: '9333300003', email: '', page: '/courses', extra: {} }),
  ]);
  await syncOnce();
  const of = async (p) => [...(await Lead.findOne({ phoneKey: p })).campaigns];
  assert.deepEqual(await of('9333300001'), ['ai-claude-generalist']);
  assert.deepEqual(await of('9333300002'), ['named']);
  assert.deepEqual(await of('9333300003'), []);
});

test('the assigning filters find the right people', async () => {
  const add = (name, o) => Lead.create({ name, channel: 'website', tags: ['f-test'], ...o });
  const reg = (answers = {}) => ({ ref: String(oid()), at: new Date(), answers });
  await add('stu', { background: 'Student', city: 'Bengaluru', phoneKey: '9111100001', registrations: [reg({ timeline: 'Immediately' }), reg()] });
  await add('dev', { background: 'working professional (tech)', city: 'bangalore, Karnataka', phoneKey: '9111100002', reportUrl: 'x', callCount: 3, registrations: [reg()] });
  await add('eng', { background: 'Working Professional (Engineering)', city: 'New Delhi', college: 'IIT JAMMU', phoneKey: '442071838750', registrations: [reg(), reg(), reg()] });
  await add('ops', { background: 'Working Professional (Non-Tech)', city: 'Pune', college: 'IIT Jammu ', callCount: 1 });
  await add('own', { background: 'Founder / Business Owner', score: 40 });
  await add('odd', { background: 'Retired', score: 70 });
  await add('blank', {});
  const find = async (q) => (await call('admin', 'GET', `/leads?tag=f-test&limit=200&${q}`)).data.leads.map((l) => l.name).sort().join();
  assert.equal(await find('work=student'), 'stu');
  assert.equal(await find('work=tech'), 'dev,eng');
  assert.equal(await find('work=professional,owner'), 'ops,own');
  assert.equal(await find('work=other'), 'odd');
  assert.equal(await find('work=unknown'), 'blank');
  assert.equal(await find('city=bangalore'), 'dev,stu');
  assert.equal(await find('city=delhi,pune'), 'eng,ops');
  assert.equal(await find('college=iit jammu'), 'eng,ops');
  assert.equal(await find('city=.*'), '');
  assert.equal(await find('start=Immediately'), 'stu');
  assert.equal(await find('signups=2'), 'eng,stu');
  assert.equal(await find('signups=3'), 'eng');
  assert.equal(await find('signups=1'), 'blank,dev,odd,ops,own');
  assert.equal(await find('calls=1'), 'ops');
  assert.equal(await find('calls=3'), 'dev');
  assert.equal(await find('test=yes'), 'dev');
  assert.equal(await find('reach=abroad'), 'eng');
  assert.equal(await find('reach=email'), 'blank,odd,ops,own');
  assert.equal(await find('heat=hotwarm'), 'odd,own');
  const f = (await call('admin', 'GET', '/leads/facets')).data;
  assert.equal(f.city.find((c) => c.value === 'bangalore').n, 2);
  assert.equal(f.college.find((c) => c.value === 'iit jammu').n, 2);
  assert.deepEqual(f.start, [{ value: 'Immediately', n: 1 }]);
});

test('assigning a filtered group takes only as many as asked, and only free ones', async () => {
  await User.updateOne({ _id: people.sam._id }, { active: true }); // an earlier test switched Sam off
  for (let i = 1; i <= 7; i++) await Lead.create({ name: `share ${i}`, channel: 'website', tags: ['share-test'], score: i, createdAt: new Date(Date.now() - i * 1000), owner: i === 7 ? people.boss._id : null });
  const send = (who, body) => call(who, 'POST', '/leads/bulk', { filters: { tag: 'share-test' }, action: 'share', unassignedOnly: true, ...body });
  const r = await send('admin', { value: [String(people.riya._id), String(people.sam._id)], limit: 4, order: 'score' });
  assert.equal(r.data.changed, 4);
  const at = async (id) => (await Lead.find({ tags: 'share-test', owner: id })).map((l) => l.name).sort().join();
  assert.equal(await at(people.riya._id), 'share 4,share 6');
  assert.equal(await at(people.sam._id), 'share 3,share 5');
  assert.equal(await at(people.boss._id), 'share 7');
  assert.equal(await at(null), 'share 1,share 2');
  assert.equal((await send('boss', { value: [String(people.sam._id)], limit: 1 })).status, 403);
  assert.equal((await send('riya', { value: [String(people.riya._id)], limit: 1 })).status, 403);
  assert.equal((await send('admin', { value: [String(people.riya._id)] })).data.changed, 2);
});

test('an opt-out keeps who recorded it and where it came from, and travels into the export', async () => {
  const lead = await Lead.create({ name: 'consent one', channel: 'website', phone: '9000000011', phoneKey: '9000000011', owner: people.riya._id, tags: ['consent-test'] });
  assert.equal(lead.optIn, true);
  assert.equal(lead.consentSource, '');

  const off = await call('riya', 'PATCH', `/leads/${lead._id}`, { optIn: false, consentNote: 'Asked on the call' });
  assert.equal(off.status, 200);
  assert.equal(off.data.lead.optIn, false);
  assert.equal(off.data.lead.consentSource, 'sales');
  assert.equal(String(off.data.lead.consentBy), String(people.riya._id));
  assert.equal(off.data.lead.consentNote, 'Asked on the call');
  assert.ok(off.data.lead.consentAt, 'the time it was recorded is kept');
  assert.ok(off.data.activities.some((a) => a.text.includes('Asked not to be messaged')));

  // A sign-up that says no, read from the website, is recorded against the website.
  await raw('leads').insertOne(websiteLead({ name: 'consent two', phone: '9000000012', email: 'c2@example.com', communication_optin: false }));
  await syncOnce();
  const two = await Lead.findOne({ phoneKey: '9000000012' });
  assert.equal(two.optIn, false);
  assert.equal(two.consentSource, 'website');

  const csv = (await call('admin', 'GET', `/leads/export?tag=consent-test`)).data;
  assert.ok(csv.includes('Messages allowed'), 'the export says whether we may message them');
  assert.ok(csv.split('\r\n')[1].includes(',No,'), 'and the opt-out is in the row, not only in the CRM');
});

test('hidden contact details stay hidden in every list, and cannot be written back', async () => {
  const mine = await Lead.create({ name: 'masked mine', channel: 'website', phone: '9000000021', phoneKey: '9000000021', email: 'mine@example.com', emailKey: 'mine@example.com', owner: people.riya._id, tags: ['mask-test'] });
  const theirs = await Lead.create({ name: 'masked theirs', channel: 'website', phone: '9000000022', phoneKey: '9000000022', email: 'theirs@example.com', emailKey: 'theirs@example.com', owner: people.sam._id, tags: ['mask-test'] });
  await saveSettings({ contactMasking: 'manager', leadVisibility: 'all' });

  const list = (await call('riya', 'GET', '/leads?tag=mask-test')).data.leads;
  const seen = Object.fromEntries(list.map((l) => [l.name, l]));
  assert.equal(seen['masked mine'].phone, '9000000021', 'her own lead is hers to call');
  assert.equal(seen['masked mine'].email, 'mine@example.com');
  assert.ok(!seen['masked theirs'].phone.includes('0000022'), `someone else's number is hidden, got ${seen['masked theirs'].phone}`);
  assert.ok(seen['masked theirs'].email.startsWith('th•••'), `and so is the email, got ${seen['masked theirs'].email}`);
  assert.equal(seen['masked theirs'].contactHidden, true);

  const one = (await call('riya', 'GET', `/leads/${theirs._id}`)).data.lead;
  assert.ok(!one.phone.includes('0000022'), 'opening the lead does not reveal it either');

  // The screen shows dots, so a save must not write the dots over the real number.
  const write = await call('riya', 'PATCH', `/leads/${theirs._id}`, { phone: one.phone });
  assert.equal(write.status, 403);
  assert.equal((await Lead.findById(theirs._id)).phone, '9000000022');

  // A manager is at or above the line, so their team's leads are not hidden from them.
  const boss = (await call('boss', 'GET', '/leads?tag=mask-test')).data.leads.find((l) => l.name === 'masked mine');
  assert.equal(boss.phone, '9000000021');

  await saveSettings({ contactMasking: 'everyone' });
  const back = (await call('riya', 'GET', '/leads?tag=mask-test')).data.leads.find((l) => l.name === 'masked theirs');
  assert.equal(back.phone, '9000000022', 'turning masking off shows them again');
  assert.equal(mine.name, 'masked mine');
});

test('what a salesperson may open follows the workspace setting', async () => {
  await Lead.create({ name: 'scope sam', channel: 'website', owner: people.sam._id, tags: ['scope-test'] });
  await Lead.create({ name: 'scope riya', channel: 'website', owner: people.riya._id, tags: ['scope-test'] });
  await Lead.create({ name: 'scope boss', channel: 'website', owner: people.boss._id, tags: ['scope-test'] });
  await Lead.create({ name: 'scope nobody', channel: 'website', owner: null, tags: ['scope-test'] });
  const names = async (who) => (await call(who, 'GET', '/leads?tag=scope-test&limit=200')).data.leads.map((l) => l.name).sort().join();

  await saveSettings({ leadVisibility: 'assigned' });
  assert.equal(await names('riya'), 'scope riya', 'by default she sees only her own');

  // Riya reports to boss; Sam does not, so Sam stays out of her team.
  await saveSettings({ leadVisibility: 'team' });
  assert.equal(await names('riya'), 'scope boss,scope riya');

  await saveSettings({ leadVisibility: 'all' });
  assert.equal(await names('riya'), 'scope boss,scope nobody,scope riya,scope sam');

  await saveSettings({ leadVisibility: 'assigned' });
  assert.equal(await names('riya'), 'scope riya');
  assert.equal(await names('admin'), 'scope boss,scope nobody,scope riya,scope sam', 'an admin is never limited');
});

test('paying closes the open callback, so nobody chases a customer who has already bought', async () => {
  const lead = await Lead.create({ name: 'paid up', channel: 'website', phone: '9000000031', phoneKey: '9000000031', email: 'paidup@example.com', emailKey: 'paidup@example.com', owner: people.riya._id, stage: 'l3' });
  const due = new Date(Date.now() + 86400_000);
  await Task.create({ lead: lead._id, owner: people.riya._id, kind: 'call', dueAt: due, note: 'Call about fees' });
  await Lead.updateOne({ _id: lead._id }, { $set: { nextFollowUpAt: due } });

  await raw('orders').insertOne(order({ order_id: 'ORD-PAID-UP', program: 'kickstarter', amount: 14999, customer_phone: '9000000031', customer_email: 'paidup@example.com' }));
  await syncOnce();

  const after = await Lead.findById(lead._id);
  assert.equal(after.stage, 'won', 'the payment moves them to Won');
  assert.equal(after.nextFollowUpAt, null, 'and the lead no longer shows a next follow-up');
  assert.equal(await Task.countDocuments({ lead: lead._id, doneAt: null }), 0, 'the open callback is closed');
});

test('joining two records keeps the stricter answer about messaging', async () => {
  const keep = await Lead.create({ name: 'join keeps', channel: 'website', phone: '9000000041', phoneKey: '9000000041', optIn: true });
  const gone = await Lead.create({
    name: 'join gone', channel: 'website', email: 'joingone@example.com', emailKey: 'joingone@example.com',
    optIn: false, consentAt: new Date('2026-12-01'), consentSource: 'website', consentNote: 'Unticked the box',
  });
  const r = await call('admin', 'POST', `/leads/${keep._id}/merge`, { other: gone._id });
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 150));

  const after = await Lead.findById(keep._id);
  assert.equal(after.optIn, false, 'the one that said no wins');
  assert.equal(after.consentSource, 'website', 'and we still know where that came from');
  assert.equal(after.consentNote, 'Unticked the box', 'and why');
  assert.equal(after.consentAt.toISOString().slice(0, 10), '2026-12-01', 'and when they said it');
});

test('a payment taken outside the website can be recorded by hand, and the sync leaves it alone', async () => {
  const lead = await Lead.create({ name: 'paid by link', channel: 'website', phone: '9000000051', phoneKey: '9000000051', email: 'bylink@example.com', emailKey: 'bylink@example.com', owner: people.riya._id, stage: 'l3' });
  await Task.create({ lead: lead._id, owner: people.riya._id, kind: 'call', dueAt: new Date(Date.now() + 86400_000), note: 'Chase the payment' });
  await Lead.updateOne({ _id: lead._id }, { $set: { nextFollowUpAt: new Date(Date.now() + 86400_000) } });

  assert.equal((await call('riya', 'POST', `/leads/${lead._id}/payment`, { amount: 0, program: 'kickstarter' })).status, 400, 'an amount is needed');
  assert.equal((await call('riya', 'POST', `/leads/${lead._id}/payment`, { amount: 5000 })).status, 400, 'and what it is for');

  const r = await call('riya', 'POST', `/leads/${lead._id}/payment`, {
    amount: 14999, program: 'kickstarter', method: 'upi', reference: '443712289011', note: 'Link sent on WhatsApp',
  });
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 150));

  const after = await Lead.findById(lead._id);
  assert.equal(after.payments.length, 1);
  const row = after.payments[0];
  assert.equal(row.manual, true, 'it is marked as recorded by hand');
  assert.equal(row.method, 'upi');
  assert.equal(row.reference, '443712289011');
  assert.equal(String(row.by), String(people.riya._id), 'and who recorded it is kept');
  assert.equal(String(row.owner), String(people.riya._id), 'the sale is credited to whoever holds the lead');
  assert.equal(after.paidCourse, 14999, 'the money counts towards courses');
  assert.equal(after.stage, 'won', 'and a course payment wins the lead');
  assert.equal(await Task.countDocuments({ lead: lead._id, doneAt: null }), 0, 'the open callback is closed, as with a website payment');

  // The website sync must not touch, double or wipe a row it did not write.
  await raw('leads').insertOne(websiteLead({ name: 'paid by link', phone: '9000000051', email: 'bylink@example.com' }));
  await syncOnce();
  const synced = await Lead.findById(lead._id);
  assert.equal(synced.payments.length, 1, 'still one payment after the sync runs');
  assert.equal(synced.payments[0].manual, true);
  assert.equal(synced.paidCourse, 14999);

  // Only an admin may take it back out, and only one that was added by hand.
  assert.equal((await call('riya', 'DELETE', `/leads/${lead._id}/payment/${row.orderId}`)).status, 403);
  const gone = await call('admin', 'DELETE', `/leads/${lead._id}/payment/${row.orderId}`);
  assert.equal(gone.status, 200, JSON.stringify(gone.data).slice(0, 120));
  const back = await Lead.findById(lead._id);
  assert.equal(back.payments.length, 0);
  assert.equal(back.paidCourse, 0, 'and the money leaves the reports with it');
});

test('a payment recorded by hand for a workshop is money, but not a course sale', async () => {
  const lead = await Lead.create({ name: 'workshop only', channel: 'website', phone: '9000000052', phoneKey: '9000000052', owner: people.riya._id, stage: 'l2' });
  const r = await call('riya', 'POST', `/leads/${lead._id}/payment`, { amount: 99, program: 'workshop', method: 'cash' });
  assert.equal(r.status, 200);
  const after = await Lead.findById(lead._id);
  assert.equal(after.paidTotal, 99);
  assert.equal(after.paidCourse, 0, 'a workshop is not a course sale');
  assert.equal(after.stage, 'l2', 'so the lead does not jump to Won');
});

test('a saved filter with a rolling window still means the same thing a month later', async () => {
  const day = (n) => new Date(Date.now() - n * 86400_000);
  for (const n of [1, 3, 10, 40]) await Lead.create({ name: `roll ${n}`, channel: 'website', tags: ['roll-test'], createdAt: day(n) });

  // What the "Last 7 days" button and the typed filter both save.
  const saved = { tag: 'roll-test', from: '-6d', to: 'today' };
  const r = await call('admin', 'POST', '/views', { name: 'Last week, rolling', filters: saved });
  assert.equal(r.status, 201, JSON.stringify(r.data).slice(0, 150));
  assert.equal(r.data.view.filters.from, '-6d', 'the offset is stored, not the date it means today');

  const names = async (q) => (await call('admin', 'GET', `/leads?${new URLSearchParams(q)}&limit=50`)).data.leads.map((l) => l.name).sort().join();
  assert.equal(await names(saved), 'roll 1,roll 3', 'it counts back from today');

  // The same filter written out as fixed dates is the thing that goes stale.
  const fixedFrom = istDay(new Date(Date.now() - 6 * 86400_000));
  assert.equal(await names({ tag: 'roll-test', from: fixedFrom, to: istDay() }), 'roll 1,roll 3', 'both agree today');

  // Reopened a month on, the rolling one has moved with the calendar and the fixed one has not.
  const monthOn = { tag: 'roll-test', from: fixedFrom, to: istDay(new Date(Date.now() + 30 * 86400_000)) };
  assert.equal(await names(monthOn), 'roll 1,roll 3', 'the fixed one is still stuck on that old week');
  assert.equal(await names({ ...saved, to: 'today' }), 'roll 1,roll 3');

  // And a day written as an offset resolves the same as the date it stands for.
  assert.equal(await names({ tag: 'roll-test', from: '-40d', to: 'today' }), 'roll 1,roll 10,roll 3,roll 40');
  assert.equal(await names({ tag: 'roll-test', from: 'today', to: 'today' }), '', 'nothing came in today');
});

test('only our own free files are taken from the public form', () => {
  const of = (pdf, source = 'curriculum-download') => fileOf({ source, extra: { pdf } });
  assert.equal(of('/pdfs/My File (1).pdf'), 'https://menler.in/pdfs/My%20File%20(1).pdf');
  assert.ok(of('https://cdn.sanity.io/files/a/production/b.pdf?dl=b.pdf'));
  assert.equal(fileOf({ source: 'PDF page', page: '/free/claude-video-skills' }), 'https://menler.in/free/claude-video-skills');
  for (const bad of ['https://evil.com/a.pdf', 'https://menler.in.evil.com/pdfs/a.pdf', '//evil.com/a.pdf', '/pdfs/../admin', '/admin', 'javascript:alert(1)', { a: 1 }, '']) assert.equal(of(bad), '', JSON.stringify(bad));
  assert.equal(of('/pdfs/paid.pdf', 'enrol-library'), '');
});

test('what the website emailed for an order is on the lead, once', async () => {
  const at = new Date(Date.now() - 3600_000);
  const row = { order_id: 'sent-1', program: 'build-x', amount: 99, status: 'PAID', customer_name: 'Sent', customer_phone: '9811122233', customer_email: 'sent@x.com', createdAt: at, updatedAt: at, paid_at: at, extra: { resources_sent_at: at, resources_count: 9 } };
  await mongoose.connection.db.collection('orders').insertOne(row);
  await Config.updateOne({ _id: 'sync' }, { $unset: { 'value.sentRead': 1 } });
  await syncOnce();
  await mongoose.connection.db.collection('orders').updateOne({ order_id: 'sent-1' }, { $set: { updatedAt: new Date() } });
  await syncOnce();
  const lead = await Lead.findOne({ 'payments.orderId': 'sent-1' });
  assert.deepEqual(lead.payments[0].sent.map((s) => s.what), ['Playbooks (9 files)']);
  assert.equal(await Activity.countDocuments({ lead: lead._id, type: 'auto' }), 1);
});
