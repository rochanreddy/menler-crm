import { Router } from 'express';
import mongoose from 'mongoose';
import { Activity, Lead, Target, Task, User } from '../lib/models.js';
import { leadScope, requireUser, teamIds } from '../lib/auth.js';
import { getSettings, stagesOfKind } from '../lib/settings.js';
import { DAY, addDays, dayEnd, dayStart, fail, isDay, isId, istDay } from '../lib/util.js';

export const reports = Router();
reports.use(requireUser);

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const id = (v) => new mongoose.Types.ObjectId(String(v));

/**
 * Everything on the Reports page, for one date range.
 *
 * Two kinds of number, never mixed: the funnel, sources and campaigns follow the
 * people who CAME IN during the range, wherever they are now; calls, wins and
 * money are what HAPPENED during it. Money is what was received for courses, net
 * of refunds, credited to whoever had the lead when it was paid.
 */
reports.get('/', async (req, res) => {
  const to = isDay(req.query.to) ? req.query.to : istDay();
  const from = isDay(req.query.from) ? req.query.from : addDays(to, -29);
  if (from > to) throw fail(400, 'The start date is after the end date.');
  const start = dayStart(from);
  const end = dayEnd(to);
  const days = Math.round((end - start) / DAY);
  if (days > 800) throw fail(400, 'Choose a range of two years or less.');

  const settings = await getSettings();
  const open = stagesOfKind(settings, 'open');
  const ids = await teamIds(req.user);
  let people = ids; // null = everyone
  if (isId(req.query.owner)) {
    if (ids && !ids.some((i) => String(i) === String(req.query.owner))) throw fail(403, 'That person is not in your team.');
    people = [id(req.query.owner)];
  }
  const owned = isId(req.query.owner) ? { deletedAt: null, owner: people[0] } : await leadScope(req.user);
  const by = (field) => (people ? { [field]: { $in: people } } : {});
  const within = { $gte: start, $lt: end };

  const [cohort, before, pays, acts, hours, wins, openNow, untouched, overdue, done, users, targets, lost] = await Promise.all([
    Lead.find({ ...owned, createdAt: within })
      .select('createdAt source utm_source campaigns owner stage stagesReached firstContactedAt assignedAt wonAt paidCourse program').lean(),
    Lead.countDocuments({ ...owned, createdAt: { $gte: new Date(start - (end - start)), $lt: start } }),
    Lead.aggregate([
      { $match: { deletedAt: null, 'payments.at': within } }, { $unwind: '$payments' },
      { $match: { 'payments.status': 'PAID', 'payments.course': { $nin: ['', null] }, 'payments.at': within, ...by('payments.owner') } },
      { $project: { at: '$payments.at', course: '$payments.course', owner: '$payments.owner', net: { $subtract: ['$payments.amount', '$payments.refunded'] } } },
    ]),
    Activity.aggregate([
      { $match: { at: within, type: { $in: ['call', 'message', 'note'] }, user: people ? { $in: people } : { $ne: null } } },
      { $group: { _id: { user: '$user', type: '$type', outcome: '$data.outcome' }, n: { $sum: 1 }, minutes: { $sum: { $ifNull: ['$data.minutes', 0] } } } },
    ]),
    Activity.aggregate([
      { $match: { at: within, type: 'call', ...by('user') } },
      { $group: { _id: { $hour: { date: '$at', timezone: '+05:30' } }, calls: { $sum: 1 }, connected: { $sum: { $cond: [{ $eq: ['$data.outcome', 'connected'] }, 1, 0] } } } },
      { $sort: { _id: 1 } },
    ]),
    Lead.find({ deletedAt: null, wonAt: within, ...by('wonBy') }).select('wonBy dealValue').lean(),
    Lead.aggregate([{ $match: { ...owned, stage: { $in: open } } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
    Lead.aggregate([{ $match: { ...owned, stage: { $in: open }, firstContactedAt: null } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
    Task.aggregate([{ $match: { doneAt: null, dueAt: { $lt: new Date() }, ...by('owner') } }, { $group: { _id: '$owner', n: { $sum: 1 } } }]),
    Task.aggregate([{ $match: { doneAt: within, doneBy: people ? { $in: people } : { $ne: null } } }, { $group: { _id: '$doneBy', n: { $sum: 1 } } }]),
    User.find(people ? { _id: { $in: people } } : {}).select('name role active').lean(),
    Target.find({ month: to.slice(0, 7), ...by('user') }).lean(),
    Lead.aggregate([{ $match: { ...owned, closedAt: within, lostReason: { $nin: ['', null] } } }, { $group: { _id: '$lostReason', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
  ]);

  /* Funnel: how far each person got, whether or not they are still there. */
  const steps = settings.stages.filter((s) => s.funnel && s.kind !== 'won');
  const wonStage = settings.stages.find((s) => s.kind === 'won');
  const depth = (l) => {
    if (l.wonAt) return steps.length;
    let d = 0;
    steps.forEach((s, i) => { if (l.stagesReached?.includes(s.key)) d = Math.max(d, i); });
    return l.firstContactedAt ? Math.max(d, 1) : d;
  };
  const reached = new Array(steps.length + 1).fill(0);
  const deepest = new Map();
  for (const l of cohort) { const d = depth(l); deepest.set(l, d); for (let i = 0; i <= d; i++) reached[i] += 1; }
  const funnel = [...steps, wonStage].map((s, i) => ({ key: s.key, label: s.label, n: reached[i] }));
  const interestedAt = steps.findIndex((s) => s.key === 'l3');

  /* Where people came from, and what became of them. */
  const group = (keys) => {
    const m = new Map();
    for (const l of cohort) {
      for (const k of keys(l)) {
        const r = m.get(k) || { name: k, leads: 0, contacted: 0, interested: 0, won: 0, revenue: 0 };
        r.leads += 1;
        if (l.firstContactedAt) r.contacted += 1;
        if (interestedAt > 0 && deepest.get(l) >= interestedAt) r.interested += 1;
        if (l.wonAt) r.won += 1;
        r.revenue += l.paidCourse || 0;
        m.set(k, r);
      }
    }
    return [...m.values()].sort((a, b) => b.leads - a.leads).slice(0, 60);
  };

  /* Day by day, or week by week once days would be too thin to read. */
  const step = days > 92 ? 7 : 1;
  const series = [];
  for (let d = from; d <= to; d = addDays(d, step)) series.push({ day: d, leads: 0, won: 0, revenue: 0 });
  const slot = (at) => series[Math.floor((dayStart(istDay(at)) - start) / DAY / step)];
  for (const l of cohort) slot(l.createdAt).leads += 1;
  for (const p of pays) slot(p.at).revenue += p.net;

  const waits = (rows) => median(rows
    .map((l) => (l.firstContactedAt ? (l.firstContactedAt - (l.assignedAt || l.createdAt)) / 60_000 : -1)).filter((m) => m >= 0));
  const sum = (rows, f, v = (r) => r.n) => rows.filter(f).reduce((n, r) => n + v(r), 0);
  const of = (rows, u) => rows.find((r) => String(r._id) === String(u))?.n || 0;

  const team = users.map((u) => {
    const mine = (a) => String(a._id.user) === String(u._id);
    const calls = sum(acts, (a) => mine(a) && a._id.type === 'call');
    const t = targets.find((x) => String(x.user) === String(u._id));
    return {
      id: String(u._id), name: u.name, role: u.role, active: u.active,
      newLeads: cohort.filter((l) => String(l.owner) === String(u._id)).length,
      open: of(openNow, u._id), untouched: of(untouched, u._id), overdue: of(overdue, u._id), followUpsDone: of(done, u._id),
      calls,
      connected: sum(acts, (a) => mine(a) && a._id.outcome === 'connected'),
      minutes: sum(acts, mine, (a) => a.minutes),
      messages: sum(acts, (a) => mine(a) && a._id.type === 'message'),
      won: wins.filter((w) => String(w.wonBy) === String(u._id)).length,
      revenue: pays.filter((p) => String(p.owner) === String(u._id)).reduce((n, p) => n + p.net, 0),
      responseMinutes: waits(cohort.filter((l) => String(l.owner) === String(u._id))),
      target: t ? { revenue: t.revenue, wins: t.wins, callsPerDay: t.callsPerDay } : null,
    };
  }).filter((u) => u.active || u.calls || u.won || u.revenue || u.open);

  const courseName = (k) => settings.courses.find((c) => c.key === k)?.label || k;
  const courses = new Map();
  for (const p of pays) {
    const c = courses.get(p.course) || { name: courseName(p.course), sales: 0, revenue: 0 };
    c.sales += 1; c.revenue += p.net;
    courses.set(p.course, c);
  }
  const outcomes = new Map();
  for (const a of acts) if (a._id.type === 'call') outcomes.set(a._id.outcome, (outcomes.get(a._id.outcome) || 0) + a.n);

  res.json({
    from, to, step,
    totals: {
      leads: cohort.length, leadsBefore: before,
      contacted: cohort.filter((l) => l.firstContactedAt).length,
      cohortWon: cohort.filter((l) => l.wonAt).length,
      won: wins.length,
      revenue: pays.reduce((n, p) => n + p.net, 0),
      calls: sum(acts, (a) => a._id.type === 'call'),
      connected: sum(acts, (a) => a._id.outcome === 'connected'),
      messages: sum(acts, (a) => a._id.type === 'message'),
      responseMinutes: waits(cohort),
      overdue: overdue.reduce((n, r) => n + r.n, 0),
      untouched: untouched.reduce((n, r) => n + r.n, 0),
      unassigned: of(openNow, null),
    },
    funnel, series, hours: hours.map((h) => ({ hour: h._id, calls: h.calls, connected: h.connected })),
    sources: group((l) => [l.source || 'unknown']),
    utmSources: group((l) => [l.utm_source || 'none']),
    campaigns: group((l) => (l.campaigns?.length ? l.campaigns : ['none'])),
    courses: [...courses.values()].sort((a, b) => b.revenue - a.revenue),
    outcomes: Object.fromEntries(outcomes),
    lost: lost.map((l) => ({ name: l._id, n: l.n })),
    team: team.sort((a, b) => b.revenue - a.revenue || b.won - a.won || b.calls - a.calls),
  });
});
