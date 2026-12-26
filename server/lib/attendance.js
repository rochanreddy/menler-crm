import { Journey, Lead } from './models.js';
import { connected, zoomAttendance } from './channels.js';

const HOUR = 3600_000;
const READY = 3 * HOUR; // after it starts: Zoom's list is complete a little after the meeting ends

/** Writes on each lead that they came. Safe to run again: the same webinar counts once. */
export async function markAttended(key, title, at, minutes) {
  let matched = 0;
  const emails = [...minutes.keys()];
  for (let i = 0; i < emails.length; i += 500) {
    const part = emails.slice(i, i + 500);
    const rows = await Lead.find({ emailKey: { $in: part }, deletedAt: null }).select('emailKey').lean();
    if (!rows.length) continue;
    matched += rows.length;
    await Lead.bulkWrite(rows.map((l) => ({ updateOne: {
      filter: { _id: l._id, 'attended.key': { $ne: key } },
      update: { $push: { attended: { key, title, at, minutes: Math.round(minutes.get(l.emailKey)) } }, $inc: { attendedCount: 1, __v: 1 } },
    } })));
  }
  return matched;
}

/** Asks Zoom who came, once the event is over. True when there is something new. `force`: the admin pressed the button. */
export async function readAttendance(j, key, now = Date.now(), force = false) {
  const g = j.published || j;
  const start = new Date(g.event?.startsAt || 0).getTime();
  if (!key || !start || !connected().zoom) return false;
  if (!force) {
    if (j.attendance?.event === key || now < start + READY || now > start + 72 * HOUR) return false;
    if (new Date(j.attendance?.tryAt || 0).getTime() > now) return false;
  }
  const { meetingId, kind } = g.nodes.find((n) => n.type === 'zoom' && n.data.meetingId).data;
  try {
    const { minutes, people } = await zoomAttendance({ meetingId, kind });
    const matched = await markAttended(key, g.event.title || j.name, new Date(start), minutes);
    await Journey.updateOne({ _id: j._id }, { $set: { attendance: { event: key, at: new Date(), people, matched } } }, { timestamps: false });
    return true;
  } catch (err) {
    await Journey.updateOne({ _id: j._id }, { $set: { attendance: { error: err.message, tryAt: new Date(now + HOUR / 2) } } }, { timestamps: false });
    if (force) throw err;
    return true;
  }
}
