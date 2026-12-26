// Runs against a throwaway database on this computer:  npm test
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { createApp } from '../app.js';
import { Activity, Automation, Config, Lead, Notification, Run, Task, User } from '../lib/models.js';
import { hashPassword } from '../lib/auth.js';
import { runAutomations, workTime } from '../lib/automations.js';
import { assignLeads } from '../lib/leads.js';

const DB = `menler_crm_test_auto_${process.pid}`;
const H = 3600_000;
let server; let base; let n = 0;
const tokens = {}; const people = {};

async function call(who, method, path, body) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[who]}` }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
const lead = (over = {}) => { n += 1; return Lead.create({ name: `Lead ${n}`, phone: `98000${10000 + n}`, phoneKey: `98000${10000 + n}`, channel: 'website', stageChangedAt: new Date(), ...over }); };
const mine = (over = {}) => lead({ owner: people.riya._id, assignedAt: new Date(), ...over });
const rule = (over) => Automation.create({ name: 'R', on: true, startedAt: new Date(Date.now() - H), ...over });
const tellOwner = { action: 'notify', to: 'owner', text: 'look' };
const bells = (who) => Notification.countDocuments({ user: people[who]._id, kind: 'automation' });

before(async () => {
  await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const passwordHash = await hashPassword('password1');
  const add = async (key, role, manager = null) => { people[key] = await User.create({ name: key, email: `${key}@x.in`, role, manager, passwordHash, mustChangePassword: false }); };
  await add('admin', 'admin'); await add('boss', 'manager'); await add('riya', 'sales', people.boss._id); await add('sam', 'sales');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const k of Object.keys(people)) tokens[k] = (await call(k, 'POST', '/auth/login', { email: `${k}@x.in`, password: 'password1' })).data.token;
});
beforeEach(() => Promise.all([Activity, Automation, Lead, Notification, Run, Task].map((m) => m.deleteMany())));
after(async () => {
  if (DB.startsWith('menler_crm_test_')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
});

test('follow-ups land in working hours', () => {
  assert.equal(workTime(new Date('2026-12-26T02:00:00+05:30')).toISOString(), new Date('2026-12-26T10:00:00+05:30').toISOString());
  assert.equal(workTime(new Date('2026-12-26T21:00:00+05:30')).toISOString(), new Date('2026-12-27T10:00:00+05:30').toISOString());
  assert.equal(workTime(new Date('2026-12-26T15:20:00+05:30')).toISOString(), new Date('2026-12-26T15:20:00+05:30').toISOString());
});

test('a new lead gets one follow-up, however often the timer runs', async () => {
  await rule({ trigger: { type: 'assigned' }, steps: [{ wait: 0, action: 'followup', kind: 'call', due: 0, note: 'Call now' }] });
  const l = await mine();
  await mine({ owner: null, assignedAt: null });
  for (let i = 0; i < 3; i++) await runAutomations(Date.now() + 1000);
  await Promise.all([runAutomations(Date.now() + 2000), runAutomations(Date.now() + 2000)]);
  const tasks = await Task.find();
  assert.equal(tasks.length, 1);
  assert.equal(String(tasks[0].owner), String(people.riya._id));
  assert.equal((await Lead.findById(l._id)).nextFollowUpAt.getTime(), tasks[0].dueAt.getTime());
});

test('people who were already here, imports and switched-off automations are left alone', async () => {
  const steps = [{ wait: 0, ...tellOwner }];
  const r = await rule({ trigger: { type: 'assigned' }, steps });
  await rule({ name: 'Off', on: false, trigger: { type: 'assigned' }, steps: [{ wait: 0, ...tellOwner, text: 'off' }] });
  await mine({ createdAt: new Date(Date.now() - 48 * H) });
  await mine({ channel: 'import' });
  assert.equal(await runAutomations(Date.now() + 1000), 0);
  // Allowed for old leads, but still only for what happened after it was switched on.
  await Automation.updateOne({ _id: r._id }, { includeOld: true });
  await mine({ createdAt: new Date(Date.now() - 48 * H), assignedAt: new Date(Date.now() - 2 * H) });
  assert.equal(await runAutomations(Date.now() + 1000), 2);
});

test('not contacted: the salesperson is told, then the admin', async () => {
  await rule({ trigger: { type: 'assigned' }, steps: [{ wait: 1440, ...tellOwner }, { wait: 1440, action: 'notify', to: 'admins', text: 'late' }] });
  await mine();
  const called = await mine();
  await runAutomations(Date.now() + 23 * H);
  assert.equal(await bells('riya'), 0);
  await runAutomations(Date.now() + 24.1 * H);
  assert.equal(await bells('riya'), 2);
  await call('riya', 'POST', `/leads/${called._id}/call`, { outcome: 'connected' });
  await runAutomations(Date.now() + 47 * H);
  assert.equal(await bells('admin'), 0);
  await runAutomations(Date.now() + 48.3 * H);
  assert.equal(await bells('admin'), 1);
  const stopped = await Run.findOne({ lead: called._id });
  assert.equal(stopped.status, 'stopped');
  assert.match(stopped.results.at(-1).text, /contacted/);
});

test('moving the lead to someone else starts the wait again for them', async () => {
  await rule({ trigger: { type: 'assigned' }, steps: [{ wait: 1440, ...tellOwner }, { wait: 60, action: 'notify', to: 'admins', text: 'late' }] });
  const l = await mine();
  await runAutomations(Date.now() + 24.1 * H);
  await assignLeads([l], people.sam, people.admin);
  await Lead.updateOne({ _id: l._id }, { assignedAt: new Date(Date.now() + 24.2 * H) });
  await runAutomations(Date.now() + 26 * H);
  assert.equal(await bells('admin'), 0);
  await runAutomations(Date.now() + 48.5 * H);
  assert.equal(await bells('sam'), 1);
});

test('an unfinished course payment is chased once a day, a workshop is not, and paying ends it', async () => {
  const at = new Date();
  const pay = (over) => ({ orderId: `o${Math.random()}`, program: 'generalist', course: 'generalist', status: 'FAILED', amount: 45000, at, ...over });
  await rule({ trigger: { type: 'payment_unfinished' }, steps: [{ wait: 30, action: 'followup', kind: 'call', due: 0, note: 'Pay' }] });
  const five = await mine({ payments: [1, 2, 3, 4, 5].map(() => pay()) });
  await mine({ payments: [pay({ program: 'camp-a', course: '' })] });
  await mine({ payments: [pay(), pay({ status: 'PAID' })], paidCourse: 45000, stage: 'won' });
  await runAutomations(Date.now() + 31 * 60_000);
  await runAutomations(Date.now() + 40 * 60_000);
  const tasks = await Task.find();
  assert.deepEqual(tasks.map((t) => String(t.lead)), [String(five._id)]);
});

test('paying stops the steps still to come', async () => {
  await rule({ trigger: { type: 'new_lead' }, steps: [{ wait: 0, ...tellOwner }, { wait: 60, ...tellOwner }] });
  const l = await mine();
  await runAutomations(Date.now() + 1000);
  await Lead.updateOne({ _id: l._id }, { paidCourse: 1000 });
  await runAutomations(Date.now() + 2 * H);
  assert.equal(await bells('riya'), 1);
  assert.match((await Run.findOne()).results.at(-1).text, /paid/);
});

test('a planned follow-up is kept, and is not called quiet', async () => {
  const day = 24 * H;
  await rule({ trigger: { type: 'quiet' }, steps: [{ wait: 7 * 1440, ...tellOwner }] });
  await rule({ trigger: { type: 'new_lead' }, steps: [{ wait: 0, action: 'followup', kind: 'call', due: 3 * 1440, note: 'Auto' }] });
  await mine();
  const planned = await mine();
  await call('riya', 'POST', `/leads/${planned._id}/followup`, { dueAt: new Date(Date.now() + 2 * day), note: 'Mine' });
  await runAutomations(Date.now() + 1000);
  const tasks = await Task.find({ lead: planned._id, doneAt: null });
  assert.deepEqual(tasks.map((t) => t.note), ['Mine']);
  await Automation.updateMany({ 'trigger.type': 'new_lead' }, { on: false });
  await runAutomations(Date.now() + 7.5 * day);
  assert.equal(await bells('riya'), 0); // both have something planned
  await runAutomations(Date.now() + 9.5 * day);
  assert.equal(await bells('riya'), 1);
});

test('two automations cannot chase a lead round in circles', async () => {
  await rule({ trigger: { type: 'stage', stage: 'l1' }, steps: [{ wait: 0, action: 'stage', stage: 'l2' }] });
  await rule({ trigger: { type: 'stage', stage: 'l2' }, steps: [{ wait: 0, action: 'stage', stage: 'l1' }] });
  await mine({ stage: 'l1' });
  for (let i = 0; i < 12; i++) await runAutomations(Date.now() + 1000);
  assert.ok(await Run.countDocuments() <= 6);
});

test('reassigning, tagging, and one step after our own change', async () => {
  await rule({ trigger: { type: 'assigned' }, steps: [{ wait: 0, action: 'assign', user: '' }, { wait: 5, action: 'tag', tag: 'moved' }] });
  const l = await mine();
  await runAutomations(Date.now() + 1000);
  assert.equal(String((await Lead.findById(l._id)).owner), String(people.sam._id));
  const tagged = await rule({ trigger: { type: 'new_lead' }, steps: [{ wait: 0, action: 'stage', stage: 'l1' }, { wait: 5, action: 'tag', tag: 'x' }] });
  await runAutomations(Date.now() + 1000);
  await runAutomations(Date.now() + 10 * 60_000);
  assert.ok((await Lead.findById(l._id)).tags.includes('x'));
  assert.equal((await Run.findOne({ automation: tagged._id })).status, 'done');
});

test('many leads at once are one bell', async () => {
  await rule({ trigger: { type: 'assigned' }, steps: [{ wait: 0, ...tellOwner }] });
  for (let i = 0; i < 20; i++) await mine();
  await runAutomations(Date.now() + 1000);
  assert.equal(await bells('riya'), 1);
  assert.match((await Notification.findOne({ kind: 'automation' })).text, /^20 leads/);
});

test('old news is not acted on after an outage, and one broken automation does not stop the rest', async () => {
  await Automation.collection.insertOne({ name: 'Broken', on: true, startedAt: new Date(0), trigger: { type: 'new_lead' }, only: {}, steps: [null], createdAt: new Date() });
  await rule({ startedAt: new Date(0), trigger: { type: 'assigned' }, steps: [{ wait: 0, ...tellOwner }] });
  await mine({ assignedAt: new Date(Date.now() - 72 * H) });
  await mine();
  await runAutomations(Date.now() + 1000);
  assert.equal(await bells('riya'), 1);
  assert.match((await Config.findById('automations')).value.lastError, /Broken/);
});

test('the page: only admins, ready-made ones start off, and bad input is refused', async () => {
  for (const who of ['riya', 'boss']) assert.equal((await call(who, 'GET', '/automations')).status, 403);
  await call('admin', 'GET', '/automations');
  const { data } = await call('admin', 'GET', '/automations');
  assert.equal(data.automations.length, 4);
  assert.ok(data.automations.every((a) => !a.on));
  const id = data.automations[0]._id;
  await mine();
  await call('admin', 'POST', `/automations/${id}/on`, { on: true });
  assert.equal(await runAutomations(Date.now() + 1000), 0); // that lead came before the switch
  await mine();
  assert.equal(await runAutomations(Date.now() + 1000), 1);
  const good = { name: 'Mine', trigger: { type: 'new_lead' }, steps: [{ wait: 5, action: 'tag', tag: 'New' }] };
  for (const bad of [{ name: '' }, { trigger: { type: 'constructor' } }, { trigger: { type: 'stage', stage: 'nope' } }, { steps: [] }, { steps: [{ action: 'stage', stage: 'won' }] }, { steps: [{ action: 'assign', user: 'x' }] }, { steps: [{ action: 'toString' }] }]) {
    assert.equal((await call('admin', 'POST', '/automations', { ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  const made = (await call('admin', 'POST', '/automations', { ...good, on: true })).data.automation;
  assert.equal(made.on, false);
  assert.equal(made.steps[0].tag, 'new');
  const runs = (await call('admin', 'GET', '/automations/runs')).data.runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].automation, 'Call every new lead');
  await call('admin', 'DELETE', `/automations/${id}`);
  assert.equal((await call('admin', 'GET', '/automations')).data.automations.length, 4); // 3 left + the new one
});
