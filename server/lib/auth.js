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
 * The limit placed on EVERY lead query. Managers: their team's, plus the
 * unassigned ones they can hand out. Admins: all. Sales: as the workspace is
 * set — their own (the default), their team's, or every lead.
 */
export async function leadScope(user, settings = null) {
  if (user.role === 'sales' && settings?.leadVisibility === 'all') return { deletedAt: null };
  if (user.role === 'sales' && settings?.leadVisibility === 'team') {
    const mates = user.manager
      ? await User.find({ $or: [{ manager: user.manager }, { _id: user.manager }] }).select('_id').lean()
      : [];
    return { deletedAt: null, owner: { $in: [user._id, ...mates.map((u) => u._id)] } };
  }
  const ids = await teamIds(user);
  if (!ids) return { deletedAt: null };
  return { deletedAt: null, owner: { $in: user.role === 'manager' ? [...ids, null] : ids } };
}

/* ── Field masking ──────────────────────────────────────────────────────── */

const RANK = { sales: 0, manager: 1, admin: 2 };

const maskPhone = (p) => {
  const s = String(p || '');
  const digits = s.replace(/\D/g, '');
  return digits.length < 6 ? s : `${s.slice(0, s.length - digits.length + 4)}•••••${s.slice(-2)}`;
};

const maskEmail = (e) => {
  const s = String(e || '');
  const at = s.indexOf('@');
  return at < 1 ? s : `${s.slice(0, Math.min(2, at))}•••${s.slice(at)}`;
};

/**
 * Whether this person sees full phone and email on leads that are not theirs.
 * Whoever the lead is assigned to always sees it in full: they have to call
 * them. The setting decides for everybody else.
 */
export function canSeeContact(user, settings) {
  const need = RANK[settings?.contactMasking] ?? -1;
  return RANK[user.role] >= need;
}

/** Hides phone and email on leads this person does not own. Lean objects only. */
export function maskContact(rows, user, settings) {
  if (canSeeContact(user, settings)) return rows;
  const one = (l) => (l && String(l.owner || '') !== String(user._id)
    ? { ...l, phone: maskPhone(l.phone), email: maskEmail(l.email), contactHidden: true }
    : l);
  return Array.isArray(rows) ? rows.map(one) : one(rows);
}
