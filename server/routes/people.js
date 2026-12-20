import { Router } from 'express';
import { Lead, ROLES, Task, User, audit } from '../lib/models.js';
import { checkPassword, hashPassword, passwordProblem, requireRole, requireUser, signToken, teamIds, tempPassword } from '../lib/auth.js';
import { assignLeads } from '../lib/leads.js';
import { emailKey, fail, isId, str } from '../lib/util.js';

export const publicUser = (u) => ({
  id: String(u._id), name: u.name, email: u.email, phone: u.phone, role: u.role,
  manager: u.manager ? String(u.manager) : null, active: u.active, available: u.available,
  mustChangePassword: u.mustChangePassword, lastLoginAt: u.lastLoginAt,
});

/* ── Signing in ─────────────────────────────────────────────────────────── */

// Five wrong passwords for one account from one place, then a 15-minute wait.
const attempts = new Map();
const WINDOW = 15 * 60_000;
function attemptsFor(key) {
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < Date.now()) attempts.delete(k);
  const a = attempts.get(key);
  return a && a.until > Date.now() ? a : { n: 0, until: Date.now() + WINDOW };
}
// Compared against when the email is unknown, so both answers take as long.
const decoy = hashPassword('no-such-account-1');

export const auth = Router();

auth.post('/login', async (req, res) => {
  const email = emailKey(req.body?.email);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const key = `${req.ip}|${email}`;
  const a = attemptsFor(key);
  if (a.n >= 5) throw fail(429, 'Too many tries. Wait 15 minutes, or ask your admin to reset your password.');
  const user = email ? await User.findOne({ email }) : null;
  const ok = await checkPassword(password, user?.passwordHash || await decoy);
  if (!user || !ok) {
    attempts.set(key, { ...a, n: a.n + 1 });
    throw fail(401, 'That email and password do not match.');
  }
  if (!user.active) throw fail(403, 'This account is switched off. Ask your admin.');
  attempts.delete(key);
  user.lastLoginAt = new Date();
  await user.save();
  res.json({ token: signToken(user), user: publicUser(user) });
});

auth.get('/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

auth.post('/password', requireUser, async (req, res) => {
  const { current, next } = req.body || {};
  if (!(await checkPassword(String(current || ''), req.user.passwordHash))) throw fail(400, 'Your current password is not right.');
  const problem = passwordProblem(next);
  if (problem) throw fail(400, problem);
  if (current === next) throw fail(400, 'Choose a password different from the current one.');
  req.user.passwordHash = await hashPassword(next);
  req.user.mustChangePassword = false;
  req.user.tokenVersion += 1; // signs out every other device
  await req.user.save();
  res.json({ token: signToken(req.user), user: publicUser(req.user) });
});

/* ── Team ───────────────────────────────────────────────────────────────── */

export const users = Router();
users.use(requireUser);

// Names only for sales (to show who did what); the full record for those who manage people.
users.get('/', async (req, res) => {
  const all = await User.find().sort({ active: -1, name: 1 }).lean();
  const ids = await teamIds(req.user);
  const mine = new Set((ids || []).map(String));
  res.json({
    users: all.map((u) => {
      const inTeam = !ids || mine.has(String(u._id));
      if (req.user.role === 'sales' || !inTeam) return { id: String(u._id), name: u.name, role: u.role, active: u.active };
      return { ...publicUser(u), inTeam };
    }),
  });
});

// "I am available" is each person's own switch.
users.patch('/me', async (req, res) => {
  const b = req.body || {};
  if (typeof b.available === 'boolean') req.user.available = b.available;
  if (b.phone !== undefined) req.user.phone = str(b.phone, 30);
  await req.user.save();
  res.json({ user: publicUser(req.user) });
});

users.use(requireRole('admin'));

async function cleanManager(value, role, selfId) {
  if (role !== 'sales' || !value) return null;
  if (!isId(value) || String(value) === String(selfId || '')) throw fail(400, 'Choose a valid manager.');
  if (!(await User.exists({ _id: value, role: { $in: ['manager', 'admin'] } }))) throw fail(400, 'That person is not a manager.');
  return value;
}

users.post('/', async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80);
  const email = emailKey(b.email);
  const role = ROLES.includes(b.role) ? b.role : 'sales';
  if (!name || !email) throw fail(400, 'A name and a valid email are needed.');
  if (await User.exists({ email })) throw fail(409, 'Someone already has that email.');
  const password = tempPassword();
  const user = await User.create({
    name, email, phone: str(b.phone, 30), role, manager: await cleanManager(b.manager, role), passwordHash: await hashPassword(password),
  });
  await audit(req.user, 'Added a person', `${name} (${role})`);
  res.status(201).json({ user: publicUser(user), password });
});

const lastAdmin = async (user) => user.role === 'admin' && user.active
  && !(await User.exists({ _id: { $ne: user._id }, role: 'admin', active: true }));

users.patch('/:id', async (req, res) => {
  const user = isId(req.params.id) && await User.findById(req.params.id);
  if (!user) throw fail(404, 'Person not found.');
  const b = req.body || {};
  const losesAdmin = (b.role && b.role !== 'admin') || b.active === false;
  if (losesAdmin && await lastAdmin(user)) throw fail(400, 'This is the only admin. Make someone else an admin first.');

  // Leads held by someone leaving must go somewhere, or nobody will call them.
  let moved = 0;
  if (b.active === false && user.active) {
    let to = null;
    if (b.moveLeadsTo) {
      to = isId(b.moveLeadsTo) && await User.findOne({ _id: b.moveLeadsTo, active: true });
      if (!to || String(to._id) === String(user._id)) throw fail(400, 'Choose an active person to take the leads.');
    }
    const open = await Lead.find({ owner: user._id, deletedAt: null, wonAt: null, closedAt: null });
    moved = await assignLeads(open, to, req.user);
    user.active = false;
    user.tokenVersion += 1;
  }
  if (b.active === true) user.active = true;
  if (b.name !== undefined) { if (!str(b.name, 80)) throw fail(400, 'A name is needed.'); user.name = str(b.name, 80); }
  if (b.phone !== undefined) user.phone = str(b.phone, 30);
  if (b.email !== undefined) {
    const email = emailKey(b.email);
    if (!email) throw fail(400, 'That email is not valid.');
    if (await User.exists({ email, _id: { $ne: user._id } })) throw fail(409, 'Someone already has that email.');
    user.email = email;
  }
  if (ROLES.includes(b.role)) user.role = b.role;
  if (typeof b.available === 'boolean') user.available = b.available;
  if (b.manager !== undefined || b.role) user.manager = await cleanManager(b.manager !== undefined ? b.manager : user.manager, user.role, user._id);
  if (user.role === 'sales') await User.updateMany({ manager: user._id }, { $set: { manager: null } });
  await user.save();
  await audit(req.user, 'Changed a person', `${user.name}${b.active === false ? `: switched off, ${moved} leads moved` : ''}`);
  res.json({ user: publicUser(user), moved });
});

users.post('/:id/reset-password', async (req, res) => {
  const user = isId(req.params.id) && await User.findById(req.params.id);
  if (!user) throw fail(404, 'Person not found.');
  if (String(user._id) === String(req.user._id)) throw fail(400, 'Change your own password from your profile.');
  const password = tempPassword();
  user.passwordHash = await hashPassword(password);
  user.mustChangePassword = true;
  user.tokenVersion += 1;
  await user.save();
  await audit(req.user, 'Reset a password', user.name);
  res.json({ password });
});

// How much is on each person's plate, for the Team page and the assign menu.
users.get('/load', async (_req, res) => {
  const [leads, overdue] = await Promise.all([
    Lead.aggregate([
      { $match: { deletedAt: null, wonAt: null, closedAt: null, owner: { $ne: null } } },
      { $group: { _id: '$owner', open: { $sum: 1 }, untouched: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$firstContactedAt', null] }, null] }, 1, 0] } } } },
    ]),
    Task.aggregate([{ $match: { doneAt: null, dueAt: { $lt: new Date() } } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
  ]);
  const late = new Map(overdue.map((o) => [String(o._id), o.n]));
  res.json({ load: Object.fromEntries(leads.map((l) => [String(l._id), { open: l.open, untouched: l.untouched, overdue: late.get(String(l._id)) || 0 }])) });
});
