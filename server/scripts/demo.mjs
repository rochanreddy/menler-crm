// Fills a LOCAL database with invented people so the CRM can be tried out.
//   node scripts/demo.mjs
// It wipes that database first, so it refuses anything that is not on this
// computer or whose name does not say "demo".
import mongoose from 'mongoose';
import { Activity, Lead, Target, Task, User, View } from '../lib/models.js';
import { hashPassword } from '../lib/auth.js';
import { applyStage, refreshFollowUp, scoreOf } from '../lib/leads.js';
import { getSettings } from '../lib/settings.js';
import { syncOnce } from '../lib/sync.js';
import { DAY, dayStart, istDay } from '../lib/util.js';

const uri = process.env.DEMO_URI || 'mongodb://127.0.0.1:27017/menler_crm_demo';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/\w*demo\w*$/.test(uri)) {
  console.error('This wipes the database, so it only runs on a local one with "demo" in its name.');
  process.exit(1);
}
await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const now = Date.now();

const first = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Isha', 'Vivek', 'Ananya', 'Sahil', 'Nisha', 'Karthik', 'Pallavi', 'Imran', 'Farah', 'Joel', 'Tara', 'Nikhil', 'Lakshmi', 'Dev', 'Ritika', 'Harsh', 'Sneha', 'Arjun', 'Zoya'];
const last = ['Demo', 'Sample', 'Test', 'Example'];
const campaigns = [['build-your-portfolio-with-claude', 'Build Your Portfolio with Claude'], ['build-ai-automation-with-claude', 'Build AI Automation With Claude'], ['ai-forward-deployed-engineering', 'AI Forward Deployed Engineering'], ['crack-your-next-high-paying-job-with-ai', 'Crack your next High Paying Job with AI']];
const websites = [];
const orders = [];
for (let i = 0; i < 260; i++) {
  const name = `${pick(first)} ${pick(last)}`;
  const phone = `90000${String(10000 + i)}`;
  const email = `${name.split(' ')[0].toLowerCase()}${i}@example.com`;
  const at = new Date(now - rnd() ** 1.5 * 75 * DAY);
  const times = rnd() > 0.75 ? 2 : 1;
  for (let t = 0; t < times; t++) {
    const when = new Date(Math.min(now - 3600_000, at.getTime() + t * 6 * DAY));
    const kind = rnd();
    const [slug, title] = pick(campaigns);
    const base = { _id: new mongoose.Types.ObjectId(), name, phone, email, createdAt: when, updatedAt: when, verified: rnd() > 0.2, utm_source: pick(['facebook', 'facebook', 'WA_DB', 'Community', 'Campus', 'ig', '']), communication_optin: true };
    if (kind < 0.65) Object.assign(base, { source: 'campaign-workshop', cta_label: `Checkout: ${title}`, checkout_completed: rnd() > 0.3, extra: { campaign: slug, workshop: title, city: pick(['Hyderabad', 'Bengaluru', 'Delhi', 'Pune', 'Chennai']), otp_token: 'must-never-be-copied' } });
    else if (kind < 0.82) Object.assign(base, { source: 'aptitude-report', cta_label: 'Aptitude report', report_url: 'https://menler.in/aptitude', extra: { score: String(Math.ceil(rnd() * 10)), set: 'student' } });
    else Object.assign(base, { source: 'generalist-lead', program: pick(['Claude AI Generalist', 'Claude AI Engineering', 'kickstarter']), cta_label: 'Apply Now', background: pick(['Student', 'Working professional', 'Career switcher']), extra: { timeline: pick(['Right away', 'In a month']), funding: pick(['Self', 'Family', 'EMI']) } });
    websites.push(base);
    if (base.source === 'campaign-workshop' && rnd() > 0.7) orders.push({ order_id: `DEMO_${i}_${t}`, program: slug, amount: 99, status: 'PAID', leadId: base._id, customer_name: name, customer_email: email, customer_phone: phone, paid_at: when, createdAt: when, updatedAt: when, extra: {} });
    if (base.source === 'generalist-lead' && rnd() > 0.5) {
      const paid = rnd() > 0.4;
      const amount = paid ? pick([20000, 25000, 45000]) : 45000;
      const paidAt = new Date(Math.min(now, when.getTime() + 3 * DAY));
      orders.push({ order_id: `DEMO_C_${i}_${t}`, program: pick(['generalist', 'kickstarter', 'generalist-6w']), amount, status: paid ? 'PAID' : 'FAILED', leadId: base._id, customer_name: name, customer_email: email, customer_phone: phone, paid_at: paid ? paidAt : null, createdAt: paidAt, updatedAt: paidAt, extra: paid && amount < 45000 ? { sold_price: 45000 } : {} });
    }
  }
}
await mongoose.connection.collection('leads').insertMany(websites);
await mongoose.connection.collection('orders').insertMany(orders);

const passwordHash = await hashPassword('menler123');
const make = (name, email, role, manager = null) => User.create({ name, email, role, manager, passwordHash, mustChangePassword: false });
const admin = await make('Demo Admin', 'admin@demo.menler', 'admin');
const manager = await make('Demo Manager', 'manager@demo.menler', 'manager');
const sales = [
  await make('Sales One', 'sales1@demo.menler', 'sales', manager._id),
  await make('Sales Two', 'sales2@demo.menler', 'sales', manager._id),
  await make('Sales Three', 'sales3@demo.menler', 'sales'),
];
await syncOnce();

/* Work done by the team over the past weeks. */
const settings = await getSettings();
const paths = [['dnr1'], ['dnr1', 'dnr2'], ['dnr1', 'dnr2', 'dnr3', 'closed'], ['l1'], ['l1', 'l2'], ['l1', 'l2', 'closed'], ['l1', 'l2', 'l3'], ['l1', 'l2', 'l3', 'l4'], ['l1', 'l2', 'l3', 'l4', 'won'], ['invalid'], ['contacted']];
const acts = [];
for (const [i, lead] of (await Lead.find().sort({ createdAt: 1 })).entries()) {
  if (i % 8 === 0) continue; // left unassigned
  const owner = sales[i % 3];
  lead.owner = owner._id;
  lead.assignedAt = new Date(Math.min(now, lead.createdAt.getTime() + 3600_000));
  lead.payments.forEach((p) => { p.owner = owner._id; });
  if (lead.wonAt) lead.wonBy = owner._id;
  let t = lead.assignedAt.getTime() + rnd() * DAY * 0.6;
  if (i % 9 !== 0 && t < now) {
    const path = lead.wonAt ? [] : pick(paths);
    for (const key of path.length ? path : ['l2']) {
      if (t > now) break;
      const at = new Date(dayStart(istDay(t)).getTime() + (10 + Math.floor(rnd() * 9)) * 3600_000);
      if (at > now) break;
      const outcome = key.startsWith('dnr') ? pick(['no_answer', 'no_answer', 'busy', 'switched_off']) : key === 'invalid' ? 'wrong_number' : 'connected';
      lead.callCount += 1;
      lead.lastOutcome = outcome;
      lead.firstContactedAt ??= at;
      lead.lastContactedAt = at;
      acts.push({ lead: lead._id, user: owner._id, type: 'call', at, text: outcome === 'connected' ? pick(['Wants details on WhatsApp', 'Asked about EMI', 'Will talk to family', '']) : '', data: { outcome, minutes: outcome === 'connected' ? Math.ceil(rnd() * 14) : 0 } });
      if (rnd() > 0.5) acts.push({ lead: lead._id, user: owner._id, type: 'message', at: new Date(at.getTime() + 60_000), text: 'Hi, sharing the course details.', data: { via: 'whatsapp' } });
      if (path.length) {
        applyStage(lead, key, settings, { user: owner, at, lostReason: pick(settings.lostReasons), dealValue: 45000 });
        acts.push({ lead: lead._id, user: owner._id, type: 'stage', at, text: `Moved to ${settings.stages.find((s) => s.key === key).label}`, data: { to: key } });
      }
      t += (1 + rnd() * 3) * DAY;
    }
  }
  lead.score = scoreOf(lead, settings);
  await lead.save();
  if (settings.stages.find((s) => s.key === lead.stage).kind === 'open' && lead.firstContactedAt && rnd() > 0.35) {
    const dueAt = new Date(dayStart(istDay(now + Math.floor(rnd() * 9 - 2) * DAY)).getTime() + (10 + Math.floor(rnd() * 9)) * 3600_000);
    await Task.create({ lead: lead._id, owner: owner._id, kind: pick(['call', 'call', 'whatsapp']), note: pick(['Call back about fees', 'Send syllabus', 'Confirm joining date', '']), dueAt, createdBy: owner._id });
    await refreshFollowUp(lead._id);
  }
}
await Activity.insertMany(acts);
const month = istDay().slice(0, 7);
for (const s of sales) await Target.create({ user: s._id, month, revenue: 150000, wins: 4, callsPerDay: 40 });
await View.create({ name: 'Hot, not called yet', filters: { heat: 'hot', contact: 'untouched' }, owner: admin._id, shared: true });
await View.create({ name: 'Payment failed', filters: { paid: 'failed' }, owner: admin._id, shared: true });

console.log(`Demo ready: ${await Lead.countDocuments()} people. Password for everyone: menler123
  admin@demo.menler, manager@demo.menler, sales1@demo.menler, sales2@demo.menler, sales3@demo.menler`);
await mongoose.disconnect();
