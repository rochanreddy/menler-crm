import crypto from 'node:crypto';
import { Config, Journey, JourneyRun, JourneyStep, Lead, Template, User } from './models.js';
import { ACTIONS, TRIGGERS, notices } from './automations.js';
import { secret } from './auth.js';
import { connected, problem, sendEmail, sendWhatsApp, waNumber, zoomRegister } from './channels.js';
import { readAttendance } from './attendance.js';
import { chatOpen, sendTo } from './messages.js';
import { log } from './leads.js';
import { getSettings, stageOf } from './settings.js';
import { DAY, emailKey, escapeRe } from './util.js';

const MIN = 60_000;
const LEASE = 5 * MIN;
const GRACE = 2 * DAY; // a sign-up read later than this is not welcomed as if it were new
const ms = (d) => (d ? new Date(d).getTime() : 0);

/* ── The boxes ──────────────────────────────────────────────────────────── */

export const STARTS = ['signup', 'download', 'paid', 'new_lead', 'payment_unfinished', 'stage'];
export const PORTS = {
  trigger: ['next'], zoom: ['ok', 'fail'], whatsapp: ['ok', 'fail'], email: ['ok', 'fail'], if: ['yes', 'no'],
  followup: ['next'], notify: ['next'], alert: ['next'], stage: ['next'], assign: ['next'], tag: ['next'], untag: ['next'], field: ['next'],
};
/** A wait for a moment has a second way out, for people who arrive after it has gone. */
export function portsOf(node) {
  if (node.type === 'wait') return node.data.mode === 'for' ? ['next'] : ['next', 'late'];
  // One way out for each answer, one for anything else they write, one for no answer.
  if (node.type === 'reply') return [...(node.data.choices || []).map((_, i) => `c${i}`), 'typed', 'none'];
  return PORTS[node.type] || [];
}
export const TYPES = [...Object.keys(PORTS), 'wait', 'reply'];
export const CONDITIONS = ['paid_course', 'contacted', 'has_owner', 'has_whatsapp', 'has_email', 'attended', 'stage', 'program', 'tag', 'campaign', 'custom'];

/** One webinar, so that coming to last month's is not coming to this one. */
export const eventKey = (g) => { const z = g.nodes.find((n) => n.type === 'zoom' && n.data.meetingId); return z && g.event?.startsAt ? `${z.data.meetingId}:${new Date(g.event.startsAt).toISOString().slice(0, 10)}` : ''; };
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export function check(node, lead, g) {
  const { field, value } = node.data;
  if (field === 'has_owner') return !!lead.owner;
  if (field === 'attended') return (lead.attended || []).some((a) => a.key === eventKey(g));
  if (field === 'custom') return value ? same(lead.custom?.[node.data.key], value) : !!String(lead.custom?.[node.data.key] ?? '').trim();
  if (field === 'paid_course') return lead.paidCourse > 0;
  if (field === 'contacted') return !!lead.firstContactedAt;
  if (field === 'has_whatsapp') return !!waNumber(lead.phone);
  if (field === 'has_email') return !!emailKey(lead.email);
  if (field === 'stage') return lead.stage === value;
  if (field === 'program') return lead.program === value;
  if (field === 'tag') return (lead.tags || []).includes(value);
  return (lead.campaigns || []).includes(value);
}

/** When a wait ends. */
export function waitUntil(node, arrived, event) {
  const { mode, minutes = 0, at } = node.data;
  if (mode === 'before') return ms(event?.startsAt) - minutes * MIN;
  if (mode === 'after') return ms(event?.startsAt) + minutes * MIN;
  if (mode === 'at') return ms(at);
  return ms(arrived) + minutes * MIN;
}
/** The moment had already gone when they got here, or the server was asleep through it. */
function tooLate(node, arrived, now, event) {
  if (node.data.mode === 'for') return false;
  const due = waitUntil(node, arrived, event);
  return ms(arrived) > due + 10 * MIN || now > due + 6 * 60 * MIN || (node.data.mode === 'before' && now >= ms(event?.startsAt));
}

/* ── Words ──────────────────────────────────────────────────────────────── */

export const BLANKS = ['first_name', 'name', 'phone', 'email', 'event_name', 'event_date', 'event_time', 'event_clock', 'event_day', 'zoom_link', 'campaign', 'form', 'course', 'city', 'report_link', 'resource', 'resource_link', 'answer', 'unsubscribe'];
export const OWNER_BLANKS = ['owner_name', 'lead_link'];
const TIMES = ['event_date', 'event_time', 'event_clock', 'event_day'];
const NEEDED = ['zoom_link', 'event_name', ...TIMES, 'report_link', 'resource', 'resource_link']; // nothing sensible to say without them
const BLANK = /\{\{(\d+)\}\}|\{(\w+)\}/g; // {{1}} as Meta writes them, {first_name} as we do
export const blanksIn = (text) => [...String(text || '').matchAll(BLANK)].map((m) => m[1] || m[2]);

/** The blanks a message really needs. One given its own words in `values` counts as what those words need. */
export function blanksOf(d) {
  const own = d.values || {};
  const all = blanksIn([d.text, d.subject, d.url, d.html, d.header, d.buttonValue].join(' '));
  return new Set([...all.filter((b) => !(b in own)), ...Object.values(own).flatMap(blanksIn)]);
}
const india = (opts) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...opts });
const fmtDay = india({ weekday: 'long', day: 'numeric', month: 'long' });
const fmtTime = india({ hour: 'numeric', minute: '2-digit' });
const nice = (s) => String(s || '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\b(ai|rag|llm)\b/gi, (w) => w.toUpperCase());

export function valuesFor(lead, event, run, settings) {
  const at = event?.startsAt && new Date(event.startsAt);
  const campaign = nice(run.campaign || lead.campaigns?.at(-1));
  return {
    ...Object.fromEntries((settings.fields || []).map((f) => [f.key, String(lead.custom?.[f.key] ?? '')])),
    phone: lead.phone || '', email: lead.email || '', form: run.form || '', answer: run.answer || '', report_link: lead.reportUrl || '', resource: run.resource || '', resource_link: run.file || '',
    first_name: String(lead.name || '').trim().split(/\s+/)[0] || 'there', name: lead.name || 'there', city: lead.city || '',
    event_name: event?.title || campaign, event_date: at ? fmtDay.format(at) : '', event_time: at ? `${fmtTime.format(at)} IST` : '',
    event_clock: at ? fmtTime.format(at) : '', event_day: at ? india({ weekday: 'long' }).format(at) : '',
    zoom_link: run.link || event?.link || '', campaign, course: settings.courses.find((c) => c.key === lead.program)?.label || 'our AI courses',
  };
}
export const fill = (text, values, safe = (v) => v) => String(text || '').replace(BLANK, (m, n, k) => (values[n || k] === undefined ? m : safe(String(values[n || k]))));
/** The usual blanks, plus this message's own ones. */
const withOwn = (d, values) => ({ ...values, ...Object.fromEntries(Object.entries(d.values || {}).map(([k, v]) => [k, fill(v, values)])) });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isLink = (u) => /^https?:\/\/[^\s"'<>]+$/i.test(String(u || ''));

/** Menler's email look around whatever was typed. Everything typed or filled in is escaped. */
export function emailHtml({ body, button, url, unsubscribe }) {
  const font = "font-family:'DM Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  const line = (t) => esc(t).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#534AB7;">${u}</a>`).replace(/\n/g, '<br />');
  const paras = String(body).split(/\n{2,}/).filter((p) => p.trim()).map((p) => `<p style="margin:0 0 18px; font-size:16px; line-height:1.7; color:#1F2430;">${line(p.trim())}</p>`).join('');
  const cta = button && isLink(url) ? `<p style="margin:26px 0;"><a href="${esc(url)}" style="display:inline-block; padding:14px 26px; background:#534AB7; color:#FFFFFF; font-size:16px; font-weight:700; text-decoration:none; border-radius:8px;">${esc(button)}</a></p>` : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="color-scheme" content="light" /></head>
<body style="margin:0; padding:0; background:#FFFFFF; ${font}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">
<table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:620px;">
<tr><td style="font-size:0; line-height:0;"><img src="https://menler.in/email-banner.jpg" width="620" alt="Menler" style="width:100%; max-width:620px; height:auto; display:block; border:0;" /></td></tr>
<tr><td style="padding:36px 28px 10px; ${font}">${paras}${cta}</td></tr>
<tr><td style="padding:20px 28px 36px; border-top:1px solid #E7E5F2; font-size:13px; line-height:1.6; color:#6B6890; ${font}">Menler &middot; <a href="https://menler.in" style="color:#6B6890;">menler.in</a>${unsubscribe ? `<br />You get this because you signed up with us. <a href="${esc(unsubscribe)}" style="color:#6B6890;">Stop these emails</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
}

const signature = (id) => crypto.createHmac('sha256', secret()).update(`unsubscribe:${id}`).digest('base64url').slice(0, 24);
export function unsubscribeLink(id) {
  const base = String(process.env.CRM_APP_URL || '').split(',')[0].trim().replace(/\/+$/, '');
  return base ? `${base}/api/unsubscribe/${id}/${signature(id)}` : '';
}
export const validSignature = (id, sig) => {
  const a = Buffer.from(signature(id));
  const b = Buffer.from(String(sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const plainText = (html) => String(html).replace(/<(style|title|head)[\s\S]*?<\/\1>/gi, '').replace(/<(br|\/p|\/tr|\/h\d|\/div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;|&zwnj;|&#8203;|&#847;/g, ' ').replace(/&middot;/g, '·').replace(/&#39;|&rsquo;/g, '’').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim();

const isOver = (event, now) => ms(event?.startsAt) > 0 && now > ms(event.startsAt) + 3 * 60 * MIN;

/** What a message box would send to this person, or why it cannot. Used for sending, for test mode and for trying it out. */
export function compose(node, lead, values, options = {}, over = false) {
  const d = node.data;
  if (lead.optIn === false && (!options.evenIfOptedOut || lead.consentSource === 'unsubscribed')) return { error: 'They asked not to be messaged' };
  const used = blanksOf(d);
  const missing = [...used].find((b) => NEEDED.includes(b) && !values[b]);
  // Someone signing up on an old page must not be invited to something that has finished.
  if (over && (used.has('zoom_link') || used.has('event_time') || used.has('event_clock'))) return { error: 'The event is over' };
  if (missing) return { error: `Nothing to put in {${missing}}` };
  const all = withOwn(d, values);
  if (node.type === 'whatsapp') {
    const to = waNumber(lead.phone);
    if (!to) return { error: 'No WhatsApp number' };
    const body = fill(d.text, all);
    if (d.mode === 'chat') return { to, chat: true, body, buttons: (d.buttons || []).filter(Boolean) };
    const own = [...String(d.text).matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    const params = own.length ? Array.from({ length: Math.max(...own) }, (_, i) => all[i + 1] ?? '') : blanksIn(d.text).map((b) => all[b] ?? '');
    return { to, body, template: d.template, lang: d.lang || 'en', params, buttons: d.buttons || [], header: fill(d.header, all), headerType: d.headerType || 'image', buttonValue: fill(d.buttonValue, all), buttonIndex: d.buttonIndex || 0 };
  }
  const to = emailKey(lead.email);
  if (!to) return { error: 'No email address' };
  const subject = fill(d.subject, all).replace(/\s+/g, ' ');
  if (d.html) {
    // A design from the library. Whatever goes into a blank is made safe first.
    const html = fill(d.html, { ...all, unsubscribe: undefined }, esc);
    return { to, subject, html, body: plainText(html).slice(0, 4000), button: '', url: '' };
  }
  const url = fill(d.url, all);
  return { to, subject, body: fill(d.text, all), button: d.button && isLink(url) ? d.button : '', url };
}
/** `about`: { from, user, bulk }, kept with the message. */
export async function deliver(node, m, leadId, about = {}) {
  if (node.type === 'whatsapp') return sendTo(leadId, 'whatsapp', m, about);
  const unsubscribe = leadId ? unsubscribeLink(leadId) : '';
  let html = m.html || emailHtml({ ...m, unsubscribe });
  if (m.html) {
    const has = html.includes('{unsubscribe}');
    html = html.replaceAll('{unsubscribe}', esc(unsubscribe || 'https://menler.in'));
    if (!has && unsubscribe) {
      const stop = `<p style="margin:0; padding:16px; text-align:center; font:13px/1.6 Arial,sans-serif; color:#6B6890;"><a href="${esc(unsubscribe)}" style="color:#6B6890;">Stop these emails</a></p>`;
      html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => `${stop}</body>`) : html + stop;
    }
  }
  const text = `${m.body}${m.button ? `\n\n${m.button}: ${m.url}` : ''}${unsubscribe ? `\n\nStop these emails: ${unsubscribe}` : ''}`;
  return sendTo(leadId, 'email', { ...m, html, text }, { ...about, unsubscribe });
}

/** Puts the chosen library emails into their boxes. A published journey keeps its own copy, so later edits wait for the next publish. */
export async function hydrate(g) {
  const ids = [...new Set(g.nodes.filter((n) => n.type === 'email' && n.data.templateId).map((n) => n.data.templateId))];
  const found = new Map((ids.length ? await Template.find({ _id: { $in: ids }, channel: 'email' }).lean() : []).map((t) => [String(t._id), t]));
  return { ...g, nodes: g.nodes.map((n) => {
    if (n.type !== 'email' || !n.data.templateId) return n;
    const t = found.get(n.data.templateId);
    return { ...n, data: { ...n.data, html: t?.html || '', subject: n.data.subject || t?.subject || '', gone: !t } };
  }) };
}

/* ── Is it ready? ───────────────────────────────────────────────────────── */

const outOf = (g, id, port) => g.edges.filter((e) => e.from === id && e.port === port).map((e) => g.nodes.find((n) => n.id === e.to)).filter(Boolean);
export const triggerOf = (g) => g.nodes.find((n) => n.type === 'trigger');

export function reachable(g) {
  const seen = new Set();
  const walk = (id) => { if (seen.has(id)) return; seen.add(id); g.edges.filter((e) => e.from === id).forEach((e) => walk(e.to)); };
  if (triggerOf(g)) walk(triggerOf(g).id);
  return seen;
}
export function hasCircle(edges) {
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    if (edges.filter((e) => e.from === id).some((e) => visit(e.to))) return true;
    state.set(id, 2);
    return false;
  };
  return [...new Set(edges.map((e) => e.from))].some(visit);
}

/** What is missing from one message. Shared by journeys and campaigns. */
export function messageProblems(type, d, settings, { live = false, start = 0, link = false, extra = [] } = {}) {
  const out = [];
  const up = connected();
  if (type === 'email' && d.templateId) {
    if (d.gone) out.push('That email is no longer in the library. Choose another.');
    if (d.html === '') out.push('That email design is empty.');
  } else if (!String(d.text || '').trim()) out.push('Write the message.');
  if (type === 'email' && !String(d.subject || '').trim()) out.push('Write a subject.');
  if (type === 'email' && d.button && !String(d.url || '').trim()) out.push('The button needs a link.');
  const known = new Set([...BLANKS, ...extra, ...(settings.fields || []).map((f) => f.key)]);
  const used = blanksOf(d);
  for (const b of used) if (!known.has(b)) out.push(/^\d+$/.test(b) ? `Say what goes in {{${b}}}.` : `{${b}} is not something we can fill in.`);
  for (const [k, v] of Object.entries(d.values || {})) if (!String(v).trim() && blanksIn([d.text, d.html, d.subject].join(' ')).includes(k)) out.push(/^\d+$/.test(k) ? `Say what goes in {{${k}}}.` : `Say what goes in {${k}}.`);
  if (TIMES.some((b) => used.has(b)) && !start) out.push('It mentions the event date. Set it under Event.');
  if (used.has('zoom_link') && !link) out.push('It mentions the Zoom link. Add the link under Event, or add a Zoom step.');
  if (type === 'whatsapp' && d.mode !== 'chat' && d.needsHeader && !d.header) out.push(`This template has ${{ image: 'a picture', video: 'a video', document: 'a file' }[d.headerType] || 'a picture'} on top. Paste its link.`);
  if (type === 'whatsapp' && d.mode !== 'chat' && d.needsButton && !d.buttonValue) out.push('Say where the button leads.');
  if (live && !up[type]) out.push(`${type === 'email' ? 'Email' : 'WhatsApp'} is not connected yet.`);
  if (live && type === 'whatsapp' && d.mode !== 'chat' && !d.template) out.push('Type the name of the template Meta approved.');
  return [...new Set(out)];
}

/** Everything standing in the way of publishing: [{ node, text }]. `live` adds what really sending needs. */
export function problems(j, settings, live = false) {
  const out = [];
  const add = (node, text) => out.push({ node, text });
  const trigger = triggerOf(j);
  if (!trigger) { add('', 'Add a trigger, so it knows when to start.'); return out; }
  const t = trigger.data;
  if (!STARTS.includes(t.type)) add(trigger.id, 'Choose what starts it.');
  if (t.type === 'stage' && !stageOf(settings, t.stage)) add(trigger.id, 'Choose which stage starts it.');
  const on = reachable(j);
  if (on.size < 2) add(trigger.id, 'Join at least one step to the trigger.');
  if (hasCircle(j.edges)) add('', 'Two steps lead back to each other. Remove one of the lines.');
  const up = connected();
  const start = ms(j.event?.startsAt);
  for (const n of j.nodes) {
    if (!on.has(n.id)) { if (n.type !== 'trigger') add(n.id, 'Not joined to anything, so it will never run.'); continue; }
    const d = n.data;
    if (n.type === 'whatsapp' || n.type === 'email') {
      const link = !!j.event?.link || j.nodes.some((z) => z.type === 'zoom' && on.has(z.id));
      messageProblems(n.type, d, settings, { live, start, link }).forEach((text) => add(n.id, text));
    }
    if (n.type === 'alert') {
      messageProblems(d.via, d.via === 'email' ? { ...d, button: '' } : d, settings, { live, start, link: true, extra: OWNER_BLANKS }).forEach((text) => add(n.id, text));
    }
    if (n.type === 'reply') {
      if ((d.choices || []).some((c) => !c)) add(n.id, 'One of the answers is empty.');
      if (!d.minutes) add(n.id, 'Say how long to wait for an answer.');
      if (live && !up.replies) add(n.id, 'WhatsApp replies are not connected yet.');
    }
    if (n.type === 'field' && !(settings.fields || []).some((f) => f.key === d.key)) add(n.id, 'Choose which field to fill in.');
    if (n.type === 'untag' && !d.tag) add(n.id, 'Type a tag.');
    if (n.type === 'zoom') {
      if (!d.meetingId && !j.event?.link) add(n.id, 'Paste the Zoom meeting ID, or a Zoom link under Event.');
      if (live && !up.zoom && !j.event?.link) add(n.id, 'Zoom is not connected yet. Add a Zoom link under Event to use for everybody.');
    }
    if (n.type === 'wait') {
      if (['before', 'after'].includes(d.mode) && !start) add(n.id, 'Set the event date under Event.');
      if (d.mode === 'at' && !ms(d.at)) add(n.id, 'Choose a date and time.');
    }
    if (n.type === 'if') {
      if (!CONDITIONS.includes(d.field)) add(n.id, 'Choose what to check.');
      else if (['stage', 'program', 'tag', 'campaign'].includes(d.field) && !d.value) add(n.id, 'Choose what to compare with.');
      else if (d.field === 'custom' && !(settings.fields || []).some((f) => f.key === d.key)) add(n.id, 'Choose which field to check.');
      else if (d.field === 'attended' && !eventKey(j)) add(n.id, 'To know who came, it needs a Zoom step with a meeting ID, and the event date.');
    }
    if (n.type === 'stage' && stageOf(settings, d.stage)?.kind !== 'open') add(n.id, 'Choose a stage.');
    if (n.type === 'tag' && !d.tag) add(n.id, 'Type a tag.');
  }
  return out;
}

/* ── Trying it out ──────────────────────────────────────────────────────── */

/** The last free PDF this person took, or a pretend one, for trying a message out. */
export const sampleFile = (lead) => {
  const r = [...(lead?.registrations || [])].reverse().find((x) => x.file);
  return { file: r?.file || 'https://menler.in/pdfs/Menler_AI_Kickstarter.pdf', resource: r?.resource || 'AI Kickstarter Curriculum' };
};

/** Walks one person through, on paper. Nothing is saved and nothing is sent. */
export function tryOut(j, lead, settings, now = Date.now()) {
  const out = [];
  const seen = new Set();
  const run = { link: '', campaign: triggerOf(j)?.data.campaign || '', ...(triggerOf(j)?.data.type === 'download' ? sampleFile(lead) : {}) };
  let queue = triggerOf(j) ? [{ node: triggerOf(j), at: now }] : [];
  while (queue.length && out.length < 200) {
    queue.sort((a, b) => a.at - b.at);
    const { node, at } = queue.shift();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    let port = portsOf(node)[0];
    let when = at;
    const row = { node: node.id, type: node.type, at: new Date(at), text: '' };
    if (node.type === 'wait') {
      if (tooLate(node, at, at, j.event)) { port = 'late'; row.text = 'That moment has already gone for them'; } else { when = Math.max(at, waitUntil(node, at, j.event)); row.until = new Date(when); }
    } else if (node.type === 'reply') row.text = node.data.choices?.length ? `If they answer “${node.data.choices[0]}”` : 'If they write back';
    else if (node.type === 'if') { port = check(node, lead, j) ? 'yes' : 'no'; row.text = port === 'yes' ? 'Yes' : 'No'; }
    else if (node.type === 'zoom') run.link = j.event?.link || 'https://zoom.us/w/their-own-link';
    else if (node.type === 'whatsapp' || node.type === 'email') {
      const m = compose(node, lead, valuesFor(lead, j.event, run, settings), j.options, isOver(j.event, at));
      if (m.error) { port = 'fail'; row.text = m.error; } else row.sent = { to: m.to, subject: m.subject, body: m.body, button: m.button, url: m.url };
    }
    row.port = port;
    out.push(row);
    queue = queue.concat(outOf(j, node.id, port).map((n) => ({ node: n, at: when })));
  }
  return out;
}

/* ── Running ────────────────────────────────────────────────────────────── */

async function arrive(j, run, nodes, now) {
  for (const n of nodes) {
    const due = n.type === 'reply' ? now + n.data.minutes * MIN : n.type === 'wait' && !tooLate(n, now, now, j.published.event) ? waitUntil(n, now, j.published.event) : now;
    await JourneyStep.create({ journey: j._id, run: run._id, lead: run.lead, node: n.id, type: n.type, test: run.test, arrivedAt: new Date(now), dueAt: new Date(Math.max(due, now)) })
      .catch((err) => { if (err.code !== 11000) throw err; }); // two lines into one box: it is done once
  }
}

/** The form or button in the trigger. Spaces are forgiven: the same title is typed in several ways. */
export function formMatch(t) {
  const re = escapeRe(String(t.label).trim()).replace(/\s+/g, '\\s+');
  return new RegExp(t.labelHas ? re : `^\\s*${re}\\s*$`, 'i');
}

/** People who have just done the thing that starts this journey. */
async function begin(j, now, all = []) {
  const g = j.published;
  const trigger = triggerOf(g);
  const t = trigger.data;
  const from = Math.max(ms(j.startedAt), now - GRACE);
  const range = { $gte: new Date(from), $lte: new Date(now) };
  const inTime = (d) => ms(d) >= from && ms(d) <= now;
  const form = t.label ? formMatch(t) : null;
  // A form with a journey of its own is answered by that one, so nobody gets two emails for one download.
  const own = t.type !== 'download' ? [] : all.filter((o) => String(o._id) !== String(j._id) && (o.live || !j.live)).map((o) => triggerOf(o.published)?.data).filter((d) => d?.type === 'signup' && d.label).map(formMatch);
  const find = {
    signup: () => ({ registrations: { $elemMatch: { at: range, ...(t.campaign ? { campaign: t.campaign } : {}), ...(form ? { label: form } : {}) } } }),
    download: () => ({ registrations: { $elemMatch: { at: range, file: { $gt: '' } } } }),
    paid: () => ({ payments: { $elemMatch: { at: range, status: 'PAID', ...(t.program ? { program: t.program } : {}), ...(t.amount ? { amount: t.amount } : {}) } } }),
    new_lead: () => ({ createdAt: range, channel: { $ne: 'import' } }),
  }[t.type] || (() => TRIGGERS[t.type].find(range, t));
  const leads = await Lead.find({ $and: [{ deletedAt: null }, find()] }).lean();
  if (!leads.length) return 0;
  const past = new Set((await JourneyRun.find({ journey: j._id, lead: { $in: leads.map((l) => l._id) } }).select('lead key').lean()).map((r) => `${r.lead}|${r.key}`));
  const start = async (lead, what, k) => {
    const key = `${j.live ? '' : 'test:'}${k}`;
    if (past.has(`${lead._id}|${key}`)) return 0;
    try {
      const run = await JourneyRun.create({ journey: j._id, lead: lead._id, key, test: !j.live, campaign: what.campaign || t.campaign || '', form: what.form || '', file: what.file || '', resource: what.resource || '', at: new Date(now) });
      await arrive(j, run, outOf(g, trigger.id, 'next'), now);
      return 1;
    } catch (err) { if (err.code !== 11000) throw err; return 0; }
  };
  let n = 0;
  for (const lead of leads) {
    let what;
    const signUp = (r) => ({ key: r.ref || ms(r.at), campaign: r.campaign, form: r.label, file: r.file, resource: r.resource || r.label });
    if (t.type === 'signup') what = lead.registrations.filter((r) => inTime(r.at) && (!t.campaign || r.campaign === t.campaign) && (!form || form.test(r.label || ''))).map(signUp).at(-1);
    else if (t.type === 'download') {
      // Several PDFs in one visit are several emails, but the same PDF is only ever sent once.
      const files = lead.registrations.filter((r) => r.file && inTime(r.at) && !own.some((re) => re.test(r.label || '')));
      for (const r of new Map(files.map((x) => [x.file, x])).values()) n += await start(lead, signUp(r), `file:${r.file}`);
      continue;
    } else if (t.type === 'paid') what = lead.payments.filter((p) => p.status === 'PAID' && inTime(p.at) && (!t.program || p.program === t.program) && (!t.amount || p.amount === t.amount)).map((p) => ({ key: p.orderId, campaign: p.program })).at(-1);
    else if (t.type === 'new_lead') what = { key: 'new' };
    else { const at = TRIGGERS[t.type].when(lead, t); if (inTime(at)) what = { key: at }; }
    if (!what) continue;
    n += await start(lead, what, g.options?.repeat ? what.key : 'once');
  }
  return n;
}

export async function stopRun(runId, text) {
  await JourneyRun.updateOne({ _id: runId }, { $set: { status: 'stopped' } });
  await JourneyStep.updateMany({ run: runId, status: 'waiting' }, { $set: { status: 'stopped', text, at: new Date() } });
}

/** Tells the lead's own salesperson (or manager, or the admins) by email or WhatsApp. */
async function alertTeam(node, lead, run, ctx, g) {
  const d = node.data;
  let ids = [];
  if (d.to === 'admins') ids = (await User.find({ role: 'admin', active: true }).select('_id').lean()).map((u) => u._id);
  else if (lead.owner) ids = d.to === 'manager' ? [(await User.findById(lead.owner).select('manager').lean())?.manager] : [lead.owner];
  const people = await User.find({ _id: { $in: ids.filter(Boolean) }, active: true }).lean();
  if (!people.length) return ['next', 'Nobody to tell: the lead is not assigned', 'skipped'];
  const base = String(process.env.CRM_APP_URL || '').split(',')[0].trim().replace(/\/+$/, '');
  const type = d.via === 'whatsapp' ? 'whatsapp' : 'email';
  const done = [];
  let trouble;
  for (const u of people) {
    const values = { ...valuesFor(lead, g.event, run, ctx.settings), owner_name: String(u.name).split(' ')[0], lead_link: `${base}/leads?lead=${lead._id}` };
    // The message goes to the salesperson, so it is their number and not the lead's consent that counts.
    const m = compose({ type, data: d }, { phone: u.phone, email: u.email, optIn: true }, values);
    if (m.error) { trouble = new Error(`${u.name}: ${m.error}`); continue; }
    // One person's problem does not stop the others hearing, or make those who heard hear twice.
    try { if (!run.test) { if (type === 'whatsapp') await sendWhatsApp(m); else await sendEmail({ to: m.to, subject: m.subject, html: emailHtml({ ...m, button: 'Open the lead', url: values.lead_link }), text: `${m.body}\n\n${values.lead_link}` }); } } catch (err) { trouble = err; continue; }
    done.push({ name: u.name, m });
  }
  if (!done.length) throw trouble;
  const { m } = done[0];
  return ['next', run.test ? 'Test: your team was not told' : `Told ${done.map((x) => x.name).join(', ')}`, 'done', { to: m.to, subject: m.subject || '', body: m.body }];
}

/** Does what one box says. Returns [way out, what happened, status, sent]. */
async function act(j, node, lead, run, ctx) {
  const g = j.published;
  const { test } = run;
  if (node.type === 'if' && node.data.field === 'attended' && j.attendance?.event !== eventKey(g)) {
    if (test) return ['no', 'Test: Zoom has not said who came', 'done'];
    // Not knowing is not the same as not coming, so it waits up to a day for the answer.
    if (ctx.now - ms(ctx.step.arrivedAt) < DAY) throw Object.assign(problem('Waiting for Zoom to say who came', true), { again: 30 });
    throw problem(j.attendance?.error ? `Zoom has not said who came: ${j.attendance.error}` : 'Zoom has not said who came');
  }
  if (node.type === 'alert') return alertTeam(node, lead, run, ctx, g);
  if (node.type === 'if') { const yes = check(node, lead, g); return [yes ? 'yes' : 'no', yes ? 'Yes' : 'No', 'done']; }
  if (node.type === 'zoom') {
    const general = g.event?.link || '';
    let link = general;
    let text = 'Used the event’s Zoom link';
    if (test) { link = general || 'https://zoom.us/w/test-link'; text = 'Would register them on Zoom'; } else if (node.data.meetingId && connected().zoom) {
      try {
        if (!emailKey(lead.email)) throw new Error('Zoom needs an email address');
        link = await zoomRegister({ meetingId: node.data.meetingId, kind: node.data.kind, name: lead.name, email: lead.email });
        text = 'Registered on Zoom';
      } catch (err) {
        // The link for everybody still gets them in, so a Zoom problem is not their problem.
        if (!general) throw err;
        text = `Used the event’s Zoom link (${err.message})`;
      }
    } else if (!general) throw new Error('No Zoom link to give them');
    await JourneyRun.updateOne({ _id: run._id }, { $set: { link } });
    return ['ok', text, 'done'];
  }
  if (node.type === 'whatsapp' || node.type === 'email') {
    const name = node.type === 'email' ? 'Email' : 'WhatsApp';
    const m = compose(node, lead, valuesFor(lead, g.event, run, ctx.settings), g.options, isOver(g.event, ctx.now));
    if (m.error) return ['fail', m.error, 'skipped'];
    if (m.chat && !test && !chatOpen(lead, ctx.now)) return ['fail', 'They have not written in the last 24 hours, so only an approved template can be sent', 'skipped'];
    const sent = { to: m.to, subject: m.subject || '', body: m.body, button: m.button || '', url: m.button ? m.url : '' };
    if (test) return ['ok', `Test: ${name} not sent`, 'done', sent];
    sent.id = await deliver(node, m, lead._id, { from: { kind: 'journey', id: String(j._id) } });
    await log(lead, null, 'auto', `${name} sent by “${j.name}”: ${(m.subject || m.body).slice(0, 160)}`).catch(() => {});
    return ['ok', `${name} sent`, 'done', sent];
  }
  if (test) return ['next', 'Test: nothing changed on the lead', 'done'];
  if (node.type === 'field') {
    const { label } = ctx.settings.fields.find((f) => f.key === node.data.key) || {};
    if (!label) return ['next', 'That field no longer exists', 'skipped'];
    const value = fill(node.data.value, valuesFor(lead, g.event, run, ctx.settings));
    await Lead.updateOne({ _id: lead._id }, { $set: { [`custom.${node.data.key}`]: value, updatedAt: new Date() }, $inc: { __v: 1 } });
    await log(lead, null, 'auto', `${label}: ${value || 'emptied'}`);
    return ['next', `Set ${label} to “${value}”`, 'done'];
  }
  if (node.type === 'untag') {
    const r = await Lead.updateOne({ _id: lead._id, tags: node.data.tag }, { $pull: { tags: node.data.tag }, $inc: { __v: 1 } });
    return ['next', r.modifiedCount ? `Removed the tag “${node.data.tag}”` : `Was not tagged “${node.data.tag}”`, r.modifiedCount ? 'done' : 'skipped'];
  }
  const [ok, text] = await ACTIONS[node.type](lead, node.data, { ...ctx, rule: { name: j.name } });
  return ['next', text, ok ? 'done' : 'skipped'];
}

async function work(step, j, ctx) {
  const { now } = ctx;
  const g = j.published;
  const [lead, run] = await Promise.all([Lead.findById(step.lead).lean(), JourneyRun.findById(step.run).lean()]);
  if (!run) { await JourneyStep.deleteOne({ _id: step._id }); return; }
  if (!lead || lead.deletedAt) { await stopRun(run._id, 'The lead was deleted'); return; }
  if (g.options?.stopWhenPaid && lead.paidCourse > 0) { await stopRun(run._id, 'They paid for a course'); return; }
  const node = g.nodes.find((n) => n.id === step.node);
  const finish = (status, text, sent = null) => JourneyStep.updateOne({ _id: step._id }, { $set: { status, text, sent, at: new Date(now) } });
  if (!node) { await finish('stopped', 'This step was removed'); return; }
  if (now - ms(step.dueAt) > DAY) { await finish('skipped', 'More than a day late, so it was left out'); return; }
  // Claimed first, then done. If the server dies in between it is never sent twice.
  const mine = await JourneyStep.updateOne({ _id: step._id, status: 'waiting' }, { $set: { status: 'working', at: new Date() } });
  if (!mine.modifiedCount) return;

  let port;
  if (node.type === 'wait') {
    const late = tooLate(node, step.arrivedAt, now, g.event);
    port = late ? 'late' : 'next';
    await finish(late ? 'skipped' : 'done', late ? 'That moment had already gone' : 'Waited');
  } else if (node.type === 'reply') {
    const said = step.answer;
    const i = said === null || said === undefined ? -1 : (node.data.choices || []).findIndex((c) => same(c, said));
    port = said === null || said === undefined ? 'none' : i >= 0 ? `c${i}` : 'typed';
    if (port !== 'none') await JourneyRun.updateOne({ _id: run._id }, { $set: { answer: said } });
    await finish('done', port === 'none' ? 'No answer in time' : `They answered “${said.slice(0, 200)}”`);
  } else {
    try {
      const [way, text, status, sent] = await act(j, node, lead, run, { ...ctx, step });
      port = way;
      await finish(status, text, sent);
    } catch (err) {
      if (err.again || (err.retry && step.tries < 3)) {
        await JourneyStep.updateOne({ _id: step._id }, { $set: { status: 'waiting', dueAt: new Date(now + (err.again || 2 ** step.tries * 2) * MIN), text: err.again ? err.message : `Trying again: ${err.message}` }, $inc: { tries: 1 } });
        return;
      }
      port = portsOf(node).includes('fail') ? 'fail' : 'next';
      await finish('failed', err.message);
    }
  }
  await arrive(j, run, outOf(g, node.id, port), now);
  if (!(await JourneyStep.exists({ run: run._id, status: { $in: ['waiting', 'working'] } }))) await JourneyRun.updateOne({ _id: run._id }, { $set: { status: 'done' } });
}

/** One pass over every active journey. One server at a time, like the automations. */
export async function runJourneys(now = Date.now()) {
  const id = 'journeys';
  await Config.updateOne({ _id: id }, { $setOnInsert: { value: {} } }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
  const started = Date.now();
  const mine = await Config.findOneAndUpdate({ _id: id, $or: [{ 'value.leaseUntil': { $exists: false } }, { 'value.leaseUntil': { $lt: new Date() } }] }, { $set: { 'value.leaseUntil': new Date(started + LEASE) } });
  if (!mine) return null;
  const bells = notices();
  const errors = [];
  let did = 0;
  try {
    // Cut off half way by a restart: it may have gone out, so it is not tried again.
    await JourneyStep.updateMany({ status: 'working', at: { $lt: new Date(started - 10 * MIN) } }, { $set: { status: 'failed', text: 'Interrupted, so it may or may not have gone out' } });
    const all = await Journey.find({ status: 'active', published: { $ne: null } }).lean();
    const by = new Map(all.map((j) => [String(j._id), j]));
    const ctx = { now, settings: await getSettings(), tell: bells.tell };
    // Who came is read first: a box that asks may be due in this same pass.
    for (const j of all) if (await readAttendance(j, eventKey(j.published), now).catch((err) => { errors.push(`${j.name}: ${err.message}`); return false; })) j.attendance = (await Journey.findById(j._id).select('attendance').lean())?.attendance;
    for (const j of all) await begin(j, now, all).then((n) => { did += n; }).catch((err) => { console.error(`[journeys] ${j.name}:`, err.stack); errors.push(`${j.name}: ${err.message}`); });
    while (Date.now() - started < 90_000) {
      const due = await JourneyStep.find({ journey: { $in: all.map((j) => j._id) }, status: 'waiting', dueAt: { $lte: new Date(now) } }).sort({ dueAt: 1 }).limit(100).lean();
      if (!due.length) break;
      for (let i = 0; i < due.length; i += 5) {
        await Promise.all(due.slice(i, i + 5).map((s) => work(s, by.get(String(s.journey)), ctx).catch(async (err) => {
          console.error('[journeys] step failed:', err.stack);
          errors.push(err.message);
          await JourneyStep.updateOne({ _id: s._id, status: { $in: ['waiting', 'working'] } }, { $set: { status: 'failed', text: 'Something went wrong here', at: new Date() } });
        })));
      }
      did += due.length;
      await Config.updateOne({ _id: id }, { $set: { 'value.leaseUntil': new Date(Date.now() + LEASE) } });
    }
  } finally {
    await bells.send().catch((err) => errors.push(err.message));
    await Config.updateOne({ _id: id }, { $set: { 'value.leaseUntil': new Date(0), 'value.lastRunAt': new Date(), 'value.lastError': [...new Set(errors)].join('; ').slice(0, 500) } });
  }
  return did;
}

/** After the event date or a wait is changed and published, people already waiting get the new time. */
export async function moveWaits(j) {
  for (const n of j.published.nodes.filter((x) => x.type === 'wait')) {
    const steps = await JourneyStep.find({ journey: j._id, node: n.id, status: 'waiting' }).select('arrivedAt').lean();
    if (!steps.length) continue;
    await JourneyStep.bulkWrite(steps.map((s) => ({ updateOne: { filter: { _id: s._id, status: 'waiting' }, update: { $set: { dueAt: new Date(waitUntil(n, s.arrivedAt, j.published.event)) } } } })));
  }
}

/** When two leads are joined, the one that stays takes the other's place in its journeys. */
export async function moveRuns(from, to) {
  for (const r of await JourneyRun.find({ lead: from }).select('_id').lean()) {
    try {
      await JourneyRun.updateOne({ _id: r._id }, { $set: { lead: to } });
      await JourneyStep.updateMany({ run: r._id }, { $set: { lead: to } });
    } catch (err) {
      if (err.code !== 11000) throw err;
      await stopRun(r._id, 'Joined with another record already in this journey');
    }
  }
}

/** They wrote back. Whatever was waiting to hear from them goes on now, not when its time is up. */
export async function answered(leadId, text) {
  const step = await JourneyStep.findOne({ lead: leadId, type: 'reply', status: 'waiting', test: false, answer: null }).sort({ arrivedAt: -1 });
  if (!step) return false;
  await JourneyStep.updateOne({ _id: step._id, status: 'waiting' }, { $set: { answer: String(text).slice(0, 1000), dueAt: new Date() } });
  return true;
}
/** Someone is holding their phone, so the next message should not wait for the timer. */
export function hurry(again = 2) {
  if (process.env.AUTOMATIONS === 'off') return;
  runJourneys().then((r) => { if (r === null && again) setTimeout(() => hurry(again - 1), 2000).unref(); }).catch((err) => console.error('[journeys] failed:', err.message));
}

export function startJourneys(everyMs = 20_000) {
  const tick = async () => {
    try { await runJourneys(); } catch (err) { console.error('[journeys] failed:', err.message); }
    setTimeout(tick, everyMs).unref();
  };
  setTimeout(tick, 12_000).unref();
}

/* ── Starting points ────────────────────────────────────────────────────── */

const box = (id, type, x, y, data) => ({ id, type, x, y, data });
const join = (from, port, ...to) => to.map((t) => ({ from, port, to: t }));
/** One trigger, one email. */
const simple = (name, trigger, email, options = {}) => ({ name, event: {}, options, nodes: [box('t', 'trigger', 260, 0, trigger), box('e1', 'email', 260, 180, email)], edges: join('t', 'next', 'e1') });
export const STARTERS = {
  webinar: () => ({
    name: 'Webinar registration', event: { title: '', startsAt: '', link: '' }, options: {},
    nodes: [
      box('t', 'trigger', 440, 0, { type: 'signup', campaign: '' }),
      box('z', 'zoom', 440, 150, { meetingId: '', kind: 'meeting' }),
      box('w1', 'whatsapp', 0, 320, { template: 'webinar_registered', lang: 'en', text: 'Hi {first_name}, you are registered for {event_name} on {event_date} at {event_time}. Your Zoom link: {zoom_link} See you there!' }),
      box('e1', 'email', 260, 320, { subject: 'You’re in: {event_name}', text: 'Hi {first_name},\n\nYour seat for {event_name} is confirmed.\n\nDate: {event_date}\nTime: {event_time}\n\nKeep this email. The button below is your link to join.', button: 'Join on Zoom', url: '{zoom_link}' }),
      box('d1', 'wait', 640, 320, { mode: 'before', minutes: 1440 }),
      box('w2', 'whatsapp', 520, 490, { template: 'webinar_tomorrow', lang: 'en', text: 'Hi {first_name}, a reminder that {event_name} is tomorrow, {event_date} at {event_time}. Join here: {zoom_link} See you there!' }),
      box('e2', 'email', 780, 490, { subject: 'Tomorrow: {event_name}', text: 'Hi {first_name},\n\n{event_name} is tomorrow, {event_date} at {event_time}.\n\nJoin from a laptop if you can, so you can follow along.', button: 'Join on Zoom', url: '{zoom_link}' }),
      box('d2', 'wait', 1160, 320, { mode: 'before', minutes: 60 }),
      box('w3', 'whatsapp', 1040, 490, { template: 'webinar_one_hour', lang: 'en', text: 'Hi {first_name}, {event_name} starts in one hour, at {event_time}. Join here: {zoom_link} See you soon!' }),
      box('e3', 'email', 1300, 490, { subject: 'Starting in 1 hour: {event_name}', text: 'Hi {first_name},\n\n{event_name} starts in one hour, at {event_time}.', button: 'Join on Zoom', url: '{zoom_link}' }),
    ],
    edges: [...join('t', 'next', 'z'), ...join('z', 'ok', 'w1', 'e1', 'd1', 'd2'), ...join('d1', 'next', 'w2', 'e2'), ...join('d2', 'next', 'w3', 'e3')],
  }),
  campaign: () => ({
    name: 'Campaign sign-up', event: {}, options: { stopWhenPaid: true },
    nodes: [
      box('t', 'trigger', 260, 0, { type: 'signup', campaign: '' }),
      box('w1', 'whatsapp', 0, 170, { template: 'campaign_welcome', lang: 'en', text: 'Hi {first_name}, thank you for registering for {campaign} with Menler. Our team will call you soon. Reply here if you have any questions.' }),
      box('e1', 'email', 260, 170, { subject: 'Thank you for registering with Menler', text: 'Hi {first_name},\n\nThank you for registering for {campaign}. Our admissions team will call you soon to answer your questions.\n\nUntil then, you can see all our courses here.', button: 'See our courses', url: 'https://menler.in/courses' }),
      box('d1', 'wait', 520, 170, { mode: 'for', minutes: 1440 }),
      box('c1', 'if', 520, 320, { field: 'contacted', value: '' }),
      box('n1', 'notify', 640, 490, { action: 'notify', to: 'owner', text: 'signed up yesterday and has not been contacted' }),
    ],
    edges: [...join('t', 'next', 'w1', 'e1', 'd1'), ...join('d1', 'next', 'c1'), ...join('c1', 'no', 'n1')],
  }),
  outreach: () => ({
    name: 'First message, then a call', event: {}, options: { stopWhenPaid: true },
    nodes: [
      box('t', 'trigger', 520, 0, { type: 'new_lead' }),
      box('w1', 'whatsapp', 520, 150, { template: '', lang: 'en', text: 'Hi {first_name}, thank you for your interest in Menler. What would you like to do with AI? Tap one below.' }),
      box('r1', 'reply', 520, 320, { minutes: 1440, choices: ['Grow in my job', 'Switch careers', 'Build a product'] }),
      box('g0', 'tag', 860, 490, { action: 'tag', tag: 'no-reply' }),
      box('w2', 'whatsapp', 340, 490, { mode: 'chat', text: 'Good choice. When should we call you?', buttons: ['Today, now', 'Today, later', 'Tomorrow'] }),
      box('r2', 'reply', 340, 660, { minutes: 30, choices: ['Today, now', 'Today, later', 'Tomorrow'] }),
      box('c0', 'followup', 0, 850, { action: 'followup', kind: 'call', due: 10, note: 'Asked on WhatsApp to be called now' }),
      box('c1', 'followup', 260, 850, { action: 'followup', kind: 'call', due: 180, note: 'Asked on WhatsApp to be called later today' }),
      box('c2', 'followup', 520, 850, { action: 'followup', kind: 'call', due: 1440, note: 'Asked on WhatsApp to be called tomorrow' }),
      box('n1', 'notify', 780, 850, { action: 'notify', to: 'owner', text: 'answered on WhatsApp and is waiting for a reply' }),
    ],
    edges: [...join('t', 'next', 'w1'), ...join('w1', 'ok', 'r1'), ...['c0', 'c1', 'c2'].flatMap((p) => join('r1', p, 'w2')), ...join('r1', 'typed', 'n1'), ...join('r1', 'none', 'g0'),
      ...join('w2', 'ok', 'r2'), ...join('r2', 'c0', 'c0'), ...join('r2', 'c1', 'c1'), ...join('r2', 'c2', 'c2'), ...join('r2', 'typed', 'n1'), ...join('r2', 'none', 'n1')],
  }),
  download: () => simple('Free PDF by email', { type: 'download' }, {
    subject: 'Your PDF: {resource}', button: 'Open the PDF', url: '{resource_link}',
    text: 'Hi {first_name},\n\nThank you for downloading {resource} from Menler. Here it is again, so you always have it in your inbox.\n\nIf you have a question about it, just reply to this email.\n\nTeam Menler',
  }),
  report: () => simple('Aptitude report', { type: 'signup', label: 'Aptitude report', labelHas: true }, {
    subject: 'Your AI aptitude report is ready', button: 'See my report', url: '{report_link}',
    text: 'Hi {first_name},\n\nThank you for taking the Menler AI aptitude test. Your report is ready. It shows where you are strong and what to learn next.\n\nWant help choosing where to start? Reply to this email and our team will guide you.\n\nTeam Menler',
  }, { repeat: true }),
  newsletter: () => simple('Newsletter welcome', { type: 'signup', label: 'newsletter', labelHas: true }, {
    subject: 'Welcome to the Menler newsletter', button: 'See free resources', url: 'https://menler.in/resources',
    text: 'Hi {first_name},\n\nYou are on the list. We will send you practical AI guides, new playbooks and news of our live sessions.\n\nUntil then, have a look at our free resources.\n\nTeam Menler',
  }),
  unpaid: () => simple('Payment not finished', { type: 'payment_unfinished' }, {
    subject: 'Your Menler payment did not go through', button: '', url: '',
    text: 'Hi {first_name},\n\nYou started a payment with us but it was not finished. If something went wrong, reply to this email and we will help you complete it.\n\nIf money left your account, tell us and we will check it straight away.\n\nTeam Menler',
  }, { stopWhenPaid: true }),
  blank: () => ({ name: 'New journey', event: {}, options: {}, nodes: [box('t', 'trigger', 260, 0, { type: 'signup', campaign: '' })], edges: [] }),
};
