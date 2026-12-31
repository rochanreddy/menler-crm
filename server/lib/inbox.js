import { Lead, Message, User, notify } from './models.js';
import { metaLead } from './channels.js';
import { findDuplicate, log, setConsent } from './leads.js';
import { addRegistration, announce, intake } from './intake.js';
import { answered, hurry } from './journeys.js';
import { markMessage } from './messages.js';
import { emailKey, phoneKey, str, toDate } from './util.js';

const STOP = /^\s*(stop|unsubscribe|opt[\s-]?out|stop (messages|promotions|messaging)|band karo)\s*[.!]*\s*$/i;
const START = /^\s*(start|unstop|subscribe)\s*[.!]*\s*$/i;

/** What somebody sent, as words, with the file if there is one. null = nothing worth keeping (a reaction). */
export function readMessage(m) {
  const file = m[m.type];
  if (m.type === 'text') return { body: m.text?.body };
  if (m.type === 'button') return { body: m.button?.text, tapped: true };
  if (m.type === 'interactive') return { body: m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || 'Answered a form', tapped: true };
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(m.type)) return { body: file?.caption || '', media: { id: str(file?.id, 100), type: m.type, name: str(file?.filename, 200) } };
  if (m.type === 'location') return { body: `Location: https://maps.google.com/?q=${Number(m.location?.latitude)},${Number(m.location?.longitude)}` };
  if (m.type === 'contacts') return { body: `Contact: ${(m.contacts || []).map((c) => [c.name?.formatted_name, c.phones?.[0]?.phone].filter(Boolean).join(' ')).join(', ')}` };
  if (m.type === 'reaction' || m.type === 'system') return null;
  return { body: 'Sent something WhatsApp cannot show here' };
}
const FILE = { image: 'Photo', video: 'Video', audio: 'Voice message', document: 'File', sticker: 'Sticker' };

/** Changes whether we may message someone, whatever else is being saved on them. */
async function consent(leadId, yes, note) {
  for (let tries = 0; ; tries++) {
    const lead = await Lead.findById(leadId);
    lead.optIn = !yes; // so the reason is always written down, even over an older "no"
    setConsent(lead, yes, { source: yes ? 'inbound' : 'unsubscribed', note });
    try { await lead.save(); await log(lead, null, 'edit', yes ? 'Asked to be messaged again, on WhatsApp' : 'Asked not to be messaged, on WhatsApp'); return; } catch (err) { if (err.name !== 'VersionError' || tries >= 4) throw err; }
  }
}

async function takeMessage(m, name) {
  const read = readMessage(m);
  if (!read || !phoneKey(m.from) || await Message.exists({ waId: m.id })) return;
  let lead = await findDuplicate({ phone: m.from });
  if (!lead) {
    const [r] = await intake([{ name: str(name, 120), phone: `+${m.from}`, source: 'Direct WhatsApp', at: new Date() }], (batch, x) => {
      const got = batch.take(x, { channel: 'inbound', createdAt: x.at });
      if (got.isNew) batch.note(got.lead, 'created', 'Wrote to us on WhatsApp', x.at);
      return got;
    });
    lead = r.lead;
    if (r.isNew) await announce({ newLeads: [lead], returning: [], payments: [] });
  }
  const at = toDate(Number(m.timestamp) * 1000) || new Date();
  // What they are answering: the message they replied to, else the last one we sent in the past three days.
  const about = (m.context?.id && await Message.findOne({ waId: m.context.id }).select('from').lean())
    || await Message.findOne({ lead: lead._id, dir: 'out', channel: 'whatsapp', at: { $gte: new Date(at - 3 * 86400_000) } }).sort({ at: -1 }).select('from').lean();
  const body = str(read.body, 5000);
  try {
    await Message.create({ lead: lead._id, dir: 'in', body, media: read.media, waId: m.id, status: 'received', from: about?.from?.kind === 'person' ? null : about?.from || null, at });
  } catch (err) { if (err.code === 11000) return; throw err; }
  const words = body || FILE[read.media?.type] || '';
  const was = await Lead.findOneAndUpdate({ _id: lead._id }, { $set: { waAt: at, waInAt: at, waText: words.slice(0, 160) }, $inc: { waUnread: 1 } }).lean();
  await log(lead, null, 'reply', words.slice(0, 2000), { via: 'whatsapp' }, at);

  if (STOP.test(body)) await consent(lead._id, false, 'Wrote “stop” on WhatsApp');
  else if (START.test(body)) await consent(lead._id, true, 'Wrote “start” on WhatsApp');
  if (await answered(lead._id, words)) hurry();
  if (!was.waUnread) {
    const text = `${was.name || was.phone} wrote on WhatsApp: ${words.slice(0, 80)}`;
    const to = was.owner ? [was.owner] : (await User.find({ role: 'admin', active: true }).select('_id').lean()).map((u) => u._id);
    await Promise.all(to.map((id) => notify(id, 'message', text, lead._id)));
  }
}

/** A form filled in on Facebook or Instagram. Meta tells us its number; the answers are fetched. */
async function takeForm(id) {
  const f = await metaLead(id);
  const answers = Object.fromEntries((f.field_data || []).map((x) => [str(x.name, 80).toLowerCase(), str(Array.isArray(x.values) ? x.values.join(', ') : x.values, 300)]));
  const get = (...names) => { for (const n of names) if (answers[n]) { const v = answers[n]; delete answers[n]; return v; } return ''; };
  // A form's own questions come under their wording: "which_city_are_you_from?".
  const like = (re) => Object.entries(answers).find(([k]) => re.test(k))?.[1] || '';
  const about = [get('program', 'course'), f.campaign_name, f.ad_name].filter(Boolean).join(' ');
  const name = get('full_name', 'name') || [get('first_name'), get('last_name')].filter(Boolean).join(' ');
  const rec = {
    ref: `in:meta:${id}`, at: toDate(f.created_time) || new Date(), name, phone: get('phone_number', 'phone', 'whatsapp_number'), email: get('email', 'work_email'),
    city: get('city') || like(/city/), background: get('job_title', 'occupation', 'background', 'are_you_a') || like(/current.profile/),
    // Our ads say "FDE" and "AI Gen"; the courses are called Engineering and Generalist.
    program: about.replace(/(?<![a-z])FDE(?![a-z])/gi, 'engineering').replace(/(?<![a-z])AI[ _-]?Gen(?![a-z])/gi, 'generalist'),
    source: 'Instant Form - Facebook', campaign: str(f.campaign_name, 160), label: str(f.ad_name, 160) || 'Lead form',
    utm_source: { ig: 'instagram', fb: 'facebook' }[f.platform] || 'facebook', utm_medium: 'paid', utm_campaign: str(f.campaign_name, 160), utm_content: str(f.ad_name, 160),
    // The keys go into the database, so nothing in them may read as a path.
    answers: Object.fromEntries(Object.entries(answers).filter(([, v]) => v).map(([k, v]) => [k.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || 'answer', v])),
  };
  if (!phoneKey(rec.phone) && !emailKey(rec.email)) { console.error('[meta] a lead form came without a phone or email:', id); return; }
  const [r] = await intake([rec], (batch, x) => addRegistration(batch, x, { channel: 'inbound' }));
  if (r?.isNewRegistration) await announce({ newLeads: r.isNew ? [r.lead] : [], returning: r.isNew ? [] : [r.lead], payments: [] });
}

async function read(body) {
  const mine = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  for (const entry of body.entry || []) for (const change of entry.changes || []) {
    const v = change.value || {};
    if (change.field === 'leadgen' && v.leadgen_id) await takeForm(String(v.leadgen_id));
    if (change.field !== 'messages' || String(v.metadata?.phone_number_id || '') !== mine) continue;
    for (const m of v.messages || []) await takeMessage(m, v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name);
    for (const s of v.statuses || []) {
      const error = s.errors?.[0]?.error_data?.details || s.errors?.[0]?.title || '';
      // "Delivered" can beat our own note of having sent it.
      if (!(await markMessage(s.id, s.status, error))) setTimeout(() => markMessage(s.id, s.status, error).catch(() => {}), 3000).unref();
    }
  }
}

// One at a time: two messages in the same second from a new number must not become two leads.
let line = Promise.resolve();
export function fromMeta(body) {
  const mine = line.then(() => read(body));
  line = mine.catch(() => {});
  return mine;
}
