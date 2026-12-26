import { Config } from './models.js';

// kind: open = being worked, won, lost, invalid.
// funnel: a step of real progress (the "did not respond" stages are waiting
// rooms, so they are left out). stale: days here before a lead counts as stuck.
export const DEFAULTS = {
  stages: [
    { key: 'created', label: 'Created', color: '#3b82f6', kind: 'open', funnel: true, stale: 2 },
    { key: 'contacted', label: 'Contacted', color: '#0e9aa7', kind: 'open', funnel: true, stale: 5 },
    { key: 'dnr1', label: 'L0 - DNR 1', color: '#8b5cf6', kind: 'open', funnel: false, stale: 3 },
    { key: 'dnr2', label: 'L0 - DNR 2', color: '#ea7317', kind: 'open', funnel: false, stale: 4 },
    { key: 'dnr3', label: 'L0 - DNR 3', color: '#b45309', kind: 'open', funnel: false, stale: 7 },
    { key: 'l1', label: 'Level 1 (Connected)', color: '#2563eb', kind: 'open', funnel: true, stale: 5 },
    { key: 'l2', label: 'Level 2 (Pitched)', color: '#6d5ae6', kind: 'open', funnel: true, stale: 5 },
    { key: 'l3', label: 'Level 3 (Interested)', color: '#a21caf', kind: 'open', funnel: true, stale: 5 },
    { key: 'l4', label: 'Level 4 (LTB)', color: '#be185d', kind: 'open', funnel: true, stale: 3 },
    { key: 'won', label: 'Level 5 (Won)', color: '#15803d', kind: 'won', funnel: true, stale: 0 },
    { key: 'closed', label: 'Closed', color: '#78716c', kind: 'lost', funnel: false, stale: 0 },
    { key: 'invalid', label: 'Invalid', color: '#991b1b', kind: 'invalid', funnel: false, stale: 0 },
  ],
  lostReasons: ['Price too high', 'Not interested', 'Joined somewhere else', 'No time now', 'Wants a job guarantee', 'Not eligible', 'Stopped responding', 'Other'],
  tags: ['hot', 'call-back', 'wants-emi', 'student', 'working-professional', 'mentor'],
  // Which website orders count as a course sale. Everything else (₹99
  // workshops, playbooks) shows on the lead but is not a "Won".
  courses: [
    { key: 'kickstarter', label: 'AI Kickstarter', match: ['kickstarter'] },
    { key: 'generalist', label: 'Claude AI Generalist', match: ['generalist'] },
    { key: 'engineering', label: 'AI Engineering Fellowship', match: ['engineering'] },
  ],
  templates: [
    { name: 'First message', body: 'Hi {first_name}, this is {my_name} from menler. You had shown interest in {interest}. Do you have a few minutes to talk about it? Happy to answer any questions.' },
    { name: 'Missed call', body: 'Hi {first_name}, this is {my_name} from menler. I tried calling you about {interest}. What is a good time to talk today or tomorrow?' },
    { name: 'After the call', body: 'Hi {first_name}, thank you for your time today. Here are the details of our courses: https://menler.in/courses. I am here if you have any questions.' },
    { name: 'Payment not completed', body: 'Hi {first_name}, this is {my_name} from menler. It looks like your payment did not go through. Can I help you complete it?' },
  ],
  // manual: the admin assigns. auto: new leads are shared out in turn.
  // rules: [{ field: source|campaign|utm_source|program, value, users: [id] }]
  assignment: { mode: 'manual', rules: [] },
  fields: [], // the admin's own fields on a lead: [{ key, label, type: text | number | date | choice, options }]
  autoWin: true, // a course payment moves the lead to Won by itself
  inboundKey: '', // secret in the address other tools post leads to
  // What a salesperson's list holds: assigned = their own, team = their
  // manager's whole team, all = every lead. Managers and admins are unaffected.
  leadVisibility: 'assigned',
  // The lowest role that sees full phone and email on leads it does not own.
  // everyone = nobody is hidden. The lead's own owner always sees them.
  contactMasking: 'everyone',
};

let cache = null;
let cachedAt = 0;

export async function getSettings() {
  if (cache && Date.now() - cachedAt < 15_000) return cache;
  const doc = await Config.findById('settings').lean();
  cache = { ...DEFAULTS, ...(doc?.value || {}) };
  cachedAt = Date.now();
  return cache;
}

export async function saveSettings(patch) {
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`value.${k}`, v]));
  if (Object.keys(set).length) await Config.updateOne({ _id: 'settings' }, { $set: set }, { upsert: true });
  cache = null;
  return getSettings();
}
export const dropSettingsCache = () => { cache = null; };

export const stageOf = (settings, key) => settings.stages.find((s) => s.key === key);
export const stagesOfKind = (settings, ...kinds) => settings.stages.filter((s) => kinds.includes(s.kind)).map((s) => s.key);

/**
 * Which course a website order is for, or ''. Matches the programme's own name
 * ("generalist", "generalist-6w"), never a campaign that merely contains the
 * word ("ai-forward-deployed-engineering" is a ₹99 workshop).
 */
export function courseOf(settings, program) {
  const p = String(program || '').trim().toLowerCase();
  if (!p) return '';
  return settings.courses.find((c) => (c.match || []).some((m) => p === m || p.startsWith(`${m}-`)))?.key || '';
}
