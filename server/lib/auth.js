import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from './models.js';
import { fail } from './util.js';

export function secret() {
  const s = process.env.JWT_SECRET;
  if (s && s.length >= 24) return s;
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set to at least 24 characters.');
  return 'dev-only-menler-crm-secret-not-for-production';
}

export const hashPassword = (p) => bcrypt.hash(p, 10);
export const checkPassword = (p, h) => bcrypt.compare(p, h);
export const signToken = (u) => jwt.sign({ sub: String(u._id), v: u.tokenVersion, app: 'crm' }, secret(), { expiresIn: '12h' });

// No look-alike characters: these get read out over the phone.
export function tempPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const pick = (set, n) => Array.from({ length: n }, () => set[crypto.randomInt(set.length)]).join('');
  return pick(abc, 8) + pick('23456789', 4);
}

export function passwordProblem(p) {
  if (typeof p !== 'string' || p.length < 8) return 'Use at least 8 characters.';
  if (p.length > 72) return 'Use at most 72 characters.';
  if (!/[a-z]/i.test(p) || !/\d/.test(p)) return 'Use both letters and numbers.';
  return '';
}

/** Loads the signed-in person fresh each time, so a block or role change is immediate. */
export async function requireUser(req, _res, next) {
  let claims = null;
  try { claims = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), secret()); } catch { /* refused below */ }
  const user = claims?.app === 'crm' ? await User.findById(claims.sub) : null;
  if (!user || !user.active || user.tokenVersion !== claims.v) throw fail(401, 'Please sign in again.');
  if (user.mustChangePassword && !req.baseUrl.endsWith('/auth')) throw fail(403, 'Set your own password first.');
  req.user = user;
  next();
}

export const requireRole = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw fail(403, 'You do not have access to this.');
  next();
};

/** The people whose work this person may see. null = everyone. */
export async function teamIds(user) {
  if (user.role === 'admin') return null;
  if (user.role === 'sales') return [user._id];
  const team = await User.find({ manager: user._id }).select('_id').lean();
  return [user._id, ...team.map((u) => u._id)];
}

/**
 * The limit placed on EVERY lead query. Sales: their own. Managers: their
 * team's, plus the unassigned ones they can hand out. Admins: all.
 */
export async function leadScope(user) {
  const ids = await teamIds(user);
  if (!ids) return { deletedAt: null };
  return { deletedAt: null, owner: { $in: user.role === 'manager' ? [...ids, null] : ids } };
}
