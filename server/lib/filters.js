import mongoose from 'mongoose';
import { DAY, dayEnd, dayStart, escapeRe, isDay, isId, list, phoneKey, str, todayEnd, todayStart } from './util.js';
import { stagesOfKind } from './settings.js';

const DATE_FIELDS = ['createdAt', 'lastRegisteredAt', 'assignedAt', 'lastContactedAt', 'stageChangedAt', 'wonAt', 'nextFollowUpAt'];
export const HOT = 60;
export const WARM = 30;

/** Turns the filter bar into a Mongo query. The list, board, export and bulk actions all use this one. */
export function leadFilter(q = {}, settings) {
  const and = [];
  const inList = (field, key = field) => { const v = list(q[key]); if (v.length) and.push({ [field]: { $in: v } }); };
  for (const f of ['stage', 'source', 'utm_source', 'channel', 'program', 'lostReason']) inList(f);
  inList('campaigns', 'campaign');
  inList('tags', 'tag');

  const owners = list(q.owner);
  if (owners.length) and.push({ owner: { $in: owners.map((o) => (isId(o) ? new mongoose.Types.ObjectId(o) : null)) } });

  const field = DATE_FIELDS.includes(q.dateField) ? q.dateField : 'createdAt';
  const range = {};
  if (isDay(q.from)) range.$gte = dayStart(q.from);
  if (isDay(q.to)) range.$lt = dayEnd(q.to);
  if (Object.keys(range).length) and.push({ [field]: range });

  const open = stagesOfKind(settings, 'open');
  if (q.followup === 'overdue') and.push({ nextFollowUpAt: { $ne: null, $lt: new Date() } });
  if (q.followup === 'today') and.push({ nextFollowUpAt: { $gte: todayStart(), $lt: todayEnd() } });
  if (q.followup === 'upcoming') and.push({ nextFollowUpAt: { $gte: todayEnd() } });
  if (q.followup === 'none') and.push({ nextFollowUpAt: null, stage: { $in: open } });

  if (q.heat === 'hot') and.push({ score: { $gte: HOT } });
  if (q.heat === 'warm') and.push({ score: { $gte: WARM, $lt: HOT } });
  if (q.heat === 'cold') and.push({ score: { $lt: WARM } });

  if (q.paid === 'course') and.push({ paidCourse: { $gt: 0 } });
  if (q.paid === 'any') and.push({ paidTotal: { $gt: 0 } });
  if (q.paid === 'none') and.push({ paidTotal: { $lte: 0 } });
  if (q.paid === 'failed') and.push({ paymentFailedAt: { $ne: null } });

  if (q.contact === 'untouched') and.push({ firstContactedAt: null, stage: { $in: open } });
  if (q.contact === 'touched') and.push({ firstContactedAt: { $ne: null } });
  if (q.stuck === '1') {
    const stages = settings.stages.filter((s) => s.kind === 'open' && s.stale > 0);
    and.push({ $or: stages.map((s) => ({ stage: s.key, stageChangedAt: { $lt: new Date(Date.now() - s.stale * DAY) } })) });
  }

  const text = str(q.q, 100);
  if (text) {
    const or = [{ name: { $regex: escapeRe(text), $options: 'i' } }];
    const digits = text.replace(/\D/g, '');
    if (digits.length >= 4 && !/[a-z]/i.test(text)) or.push({ phoneKey: { $regex: escapeRe(phoneKey(text) || digits) } });
    if (/[a-z@]/i.test(text)) or.push({ emailKey: { $regex: escapeRe(text.toLowerCase()) } });
    and.push({ $or: or });
  }
  return and.length ? { $and: and } : {};
}
