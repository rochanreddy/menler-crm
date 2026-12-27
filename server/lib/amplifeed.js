import { Journey, Template, View } from './models.js';
import { getSettings, saveSettings } from './settings.js';
import { saveWhatsApp } from './templates.js';
import { str } from './util.js';

/**
 * Moves what was set up in Amplifeed over to here, from files saved out of it.
 * Nothing that is already here is changed, so it can be run twice, and every
 * journey arrives as a draft. Each returns { added, kept, notes }.
 */

/* ── Emails ─────────────────────────────────────────────────────────────── */

// The same files, on our own website. What is not there yet keeps its old address and is reported.
const ON_SITE = ['Menler_Claude_Code_Playbook', 'Menler_Claude_Chat_Playbook', 'Menler_Claude_Cowork_Playbook', 'Menler_Claude_Design_Playbook', 'Menler_Claude_Microsoft_Playbook', 'Menler_100_Prompts_Playbook', 'Menler_AI_Stack_Map', 'Menler_Connector_Projects', 'Menler_AI_Glossary_AtoZ'];
const WORDS = { webinar_title: 'event_name', webinar_date: 'event_date', webinar_time: 'event_clock', webinar_day: 'event_day', cta_join_url: 'zoom_link', mx_report_url: 'report_link', unsubscribe_url: 'unsubscribe', full_name: 'name' };
const THEIRS = /https?:\/\/[\w.-]+\.(?:r2\.dev|amplifeed\.tech)\/[^\s"'<>)]*/g;

export const ourWords = (text) => String(text || '')
  .replace(/<%\s*unsubscribe\s*%>/gi, '{unsubscribe}')
  // Our date already begins with the weekday.
  .replace(/\{\{\s*webinar_day\s*\}\},?\s*\{\{\s*webinar_date\s*\}\}/g, '{event_date}')
  .replace(/\{\{\s*webinar_date\s*\}\},?\s*\{\{\s*webinar_day\s*\}\}/g, '{event_date}')
  .replace(/\{\{\s*banner_image_url\s*\}\}/g, 'https://menler.in/email-banner.jpg')
  .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => `{${WORDS[k.toLowerCase()] || k}}`)
  .replace(THEIRS, (u) => { const file = /\/([^/]+)\.pdf$/i.exec(u)?.[1]; return ON_SITE.includes(file) ? `https://menler.in/pdfs/${file}.pdf` : u; });

export async function bringEmails(rows) {
  let added = 0; let kept = 0;
  const notes = [];
  for (const t of rows.slice(0, 200)) {
    const name = str(t?.name, 160);
    const html = ourWords(t?.html || t?.html_body).slice(0, 400_000);
    if (!name) continue;
    if (!html.trim()) { notes.push(`“${name}” is empty, so it was left out.`); continue; }
    if (/<script\b/i.test(html)) { notes.push(`“${name}” has a script in it, so it was left out.`); continue; }
    const r = await Template.updateOne({ channel: 'email', name, lang: '' }, { $setOnInsert: { subject: ourWords(str(t.subject, 200)), html, folder: str(t.folder_label, 60), source: 'amplifeed', oldId: str(t.id, 60) } }, { upsert: true });
    if (r.upsertedCount) added += 1; else kept += 1;
    const left = [...new Set((html.match(THEIRS) || []).map((u) => decodeURIComponent(u.split('/').pop())))];
    if (left.length) notes.push(`“${name}” still uses ${left.length === 1 ? 'a file' : `${left.length} files`} kept at Amplifeed: ${left.slice(0, 3).join(', ')}.`);
  }
  return { added, kept, notes };
}

export async function bringWhatsApp(rows) {
  const before = await Template.countDocuments({ channel: 'whatsapp' });
  const known = new Set((await Template.find({ channel: 'whatsapp' }).select('name lang').lean()).map((t) => `${t.name}|${t.lang}`));
  const fresh = rows.slice(0, 1000).filter((t) => t?.name && !known.has(`${t.name}|${t.language}`));
  await saveWhatsApp(fresh, 'amplifeed');
  const added = (await Template.countDocuments({ channel: 'whatsapp' })) - before;
  return { added, kept: rows.length - fresh.length, notes: added ? ['These templates belong to the WhatsApp account they were approved on. They send from here only once that account is connected.'] : [] };
}

/* ── Fields and saved filters ───────────────────────────────────────────── */

// Kept as our own fields. The rest of theirs are ids, or things a lead here already has.
const FIELDS = {
  year_of_graduation: 'Year of graduation', what_is_your_primary_background_domain: 'Background domain', mx_Coding_Comfort: 'Coding comfort', mx_Old_Program: 'Old program',
  mx_How_Soon_Can_You_Join: 'How soon can you join', mx_Cluster: 'Cluster', mx_AI_Aptitude_Score: 'AI aptitude score', mx_Lead_Quality: 'Lead quality', outreach_goal: 'Goal', outreach_call_slot: 'Call slot', old_source: 'Old source',
};
const STAGE = { new: 'created', contacted: 'contacted', l0_dnr_1: 'dnr1', l0_dnr_2: 'dnr2', l0_dnr_3: 'dnr3' };
const OPS = { contains: 'contains', not_contains: 'not_contains', is: 'is', eq: 'is', is_not: 'is_not', is_empty: 'empty', is_not_empty: 'not_empty', gte: 'gte', lte: 'lte' };

export async function bringSetup(setup, user, cleanFields) {
  const notes = [];
  const settings = await getSettings();
  const theirs = Array.isArray(setup.fields) ? setup.fields : [];
  const have = new Set((settings.fields || []).map((f) => f.label.toLowerCase()));
  const fresh = theirs.filter((f) => FIELDS[f.field_key] && !have.has(FIELDS[f.field_key].toLowerCase())).map((f) => {
    const options = (Array.isArray(f.options) ? f.options : []).map((o) => str(o, 100)).filter((o) => o && !o.includes('{{'));
    return { label: FIELDS[f.field_key], type: f.field_type === 'number' ? 'number' : options.length ? 'choice' : 'text', options };
  });
  let now = settings;
  if (fresh.length) now = await saveSettings({ fields: cleanFields([...(settings.fields || []), ...fresh], settings) });
  const tags = [...new Set([...now.tags, ...(Array.isArray(setup.tags) ? setup.tags : []).map((t) => str(t?.name || t, 40).toLowerCase()).filter(Boolean)])].slice(0, 60);
  if (tags.length > now.tags.length) await saveSettings({ tags });

  const keyOf = (label) => now.fields.find((f) => f.label === label)?.key;
  const byId = new Map(theirs.map((f) => [f.id, f.field_key]));
  const ours = (field) => {
    if (field === 'webinar_attended_count') return 'attended';
    const key = field.startsWith('custom:') ? byId.get(field.slice(7)) : field;
    const plain = { mx_Workshop: 'campaign', mx_Profile: 'background', mx_City: 'city', mx_College: 'college', mx_utm_medium: 'utm_medium', city: 'city', utm_source: 'utm_source', utm_medium: 'utm_medium', source: 'source' }[key];
    return plain || (FIELDS[key] && keyOf(FIELDS[key])) || '';
  };
  let added = fresh.length; let kept = 0;
  const names = new Set((await View.find({ shared: true }).select('name').lean()).map((v) => v.name));
  for (const v of (Array.isArray(setup.views) ? setup.views : []).slice(0, 200)) {
    const name = str(v?.name, 60);
    if (!name) continue;
    if (names.has(name)) { kept += 1; continue; }
    const c = v.config || {};
    const lost = [];
    const filters = {};
    const groups = (c.advancedFilter?.groups || []).map((g) => [g.logic === 'OR' ? 'or' : 'and', (g.conditions || []).map((x) => {
      const field = ours(String(x.field || ''));
      const op = OPS[x.operator];
      if (field === 'attended' && op === 'gte' && !Number(x.value)) return null; // "0 or more" is everybody
      if (!field || !op) { lost.push(`a condition on “${byId.get(String(x.field).slice(7)) || x.field}”`); return null; }
      return [field, op, str(x.value, 200)];
    }).filter(Boolean)]).filter(([, rows]) => rows.length);
    if (groups.length > 1 && c.advancedFilter?.logic === 'OR') { notes.push(`The filter “${name}” joins its groups with “or”, which has to be made again by hand.`); continue; }
    if (groups.length) filters.more = JSON.stringify(groups);
    const sources = (c.sourceFilters || []).map((s) => str(s, 200)).filter((s) => s && !s.includes(','));
    if (sources.length) filters.source = sources.join(',');
    const stages = (c.stageFilters || []).map((s) => STAGE[s] || (now.stages.some((x) => x.key === s) ? s : '')).filter(Boolean);
    if (stages.length) filters.stage = stages.join(',');
    if ((c.stageFilters || []).length !== stages.length) lost.push('a stage');
    if (c.tagFilters?.length) filters.tag = c.tagFilters.map((t) => str(t, 40).toLowerCase()).join(',');
    if (c.search) filters.q = str(c.search, 100);
    const d = c.dateFilter || {};
    if (d.preset === 'custom') { filters.from = str(d.from, 10); filters.to = str(d.to, 10); } else if (d.preset && d.preset !== 'all_time') lost.push('its dates');
    if (c.ownerFilter && c.ownerFilter !== 'all') lost.push('whose leads they are');
    const clean = Object.fromEntries(Object.entries(filters).filter(([, x]) => x));
    // Without what was lost, a filter with nothing left would quietly mean "everybody".
    if (!Object.keys(clean).length) { notes.push(`The filter “${name}” could not be brought over.`); continue; }
    if (JSON.stringify(clean).length > 2000) { notes.push(`The filter “${name}” is too long to bring over.`); continue; }
    await View.create({ name, filters: clean, owner: user._id, shared: true });
    names.add(name);
    added += 1;
    if (lost.length) notes.push(`The filter “${name}” came without ${[...new Set(lost)].join(' and ')}. Check it.`);
  }
  return { added, kept, notes };
}

/* ── Journeys ───────────────────────────────────────────────────────────── */

const box = (id, type, x, y, data) => ({ id, type, x, y, data });
const join = (from, port, ...to) => to.map((t) => ({ from, port, to: t }));

// The website renamed these after the journeys were made, so in Amplifeed they wait for a form that no longer exists.
const RENAMED = { 'Brochure: Engineering': 'Brochure: AI FDE' };

/** One of theirs with a single email: "when this form is sent, send this email". */
async function oneEmail(j) {
  const config = (type) => (j.nodes || []).find((n) => n.data?.nodeType === type)?.data?.config;
  const when = config('condition')?.conditions?.[0] || config('trigger')?.filter;
  const mail = config('sendEmail');
  const t = mail && await Template.findOne({ channel: 'email', oldId: str(mail.template_id, 60) }).lean();
  if (!t) return { why: 'its email is not in the library here. Bring in the emails first' };
  let trigger;
  if (when?.field === 'cta_label' && when.value) trigger = { type: 'signup', campaign: '', label: RENAMED[str(when.value, 160)] || str(when.value, 160), labelHas: when.operator === 'contains' };
  else if (when?.field === 'amount' && Number(when.value) > 0) trigger = { type: 'paid', program: '', amount: Number(when.value) };
  else return { why: 'what starts it is not something we have' };
  // Words typed into the email there. Those that come from the lead are filled in by our own names.
  const values = Object.fromEntries(Object.entries(mail.variable_mappings || {}).filter(([, m]) => m?.source === 'static' && m.value).map(([k, m]) => [k, str(m.value, 1000)]));
  if (trigger.type === 'paid') values.event_name = '{campaign}';
  const data = { templateId: String(t._id), subject: '', values };
  return { graph: { options: {}, event: {}, nodes: [box('t', 'trigger', 260, 0, trigger), box('e1', 'email', 260, 180, data)], edges: join('t', 'next', 'e1') } };
}

/** The webinar journey: the same seven moments as theirs, all worked out from one event date. */
async function webinar() {
  const w = new Map((await Template.find({ channel: 'whatsapp', status: 'APPROVED' }).lean()).map((t) => [t.name, t]));
  const e = new Map((await Template.find({ channel: 'email' }).select('name').lean()).map((t) => [t.name, t]));
  const need = ['menler_webinar_confirmationv4_utility', 'menler_reminder_1day_v3', 'menler_reminder_1hr_utility', 'menler_reminder_30min_utility', 'menler_reminder_3min_utility', 'menler_session_started_utility'];
  if (need.some((n) => !w.has(n))) return null;
  const wa = (id, name, x, y, values) => { const t = w.get(name); return box(id, 'whatsapp', x, y, { template: name, lang: t.lang, text: t.body, category: t.category, values, ...(t.header === 'IMAGE' ? { needsHeader: true, headerType: 'image', header: 'https://menler.in/email-banner.jpg' } : {}) }); };
  const mail = (id, name, x, y) => (e.has(name) ? [box(id, 'email', x, y, { templateId: String(e.get(name)._id), subject: '', values: {} })] : []);
  const all = { 1: '{first_name}', 2: '{event_name}', 3: '{event_date}', 4: '{event_clock}', 5: '{zoom_link}' };
  const soon = { 1: '{first_name}', 2: '{event_name}', 3: '{event_clock}', 4: '{zoom_link}' };
  const nodes = [
    box('t', 'trigger', 900, 0, { type: 'signup', campaign: '' }), box('z', 'zoom', 900, 150, { meetingId: '', kind: 'meeting' }),
    wa('w1', need[0], 0, 340, all), ...mail('e1', 'Webinar Confirmation Message', 260, 340),
    box('d1', 'wait', 560, 340, { mode: 'before', minutes: 1440 }), wa('w2', need[1], 520, 510, all), ...mail('e2', 'Webinar Reminder - 1 Day_V2', 780, 510),
    box('d2', 'wait', 900, 340, { mode: 'before', minutes: 60 }), wa('w3', need[2], 1040, 510, soon),
    box('d3', 'wait', 1240, 340, { mode: 'before', minutes: 30 }), wa('w4', need[3], 1300, 510, soon),
    box('d4', 'wait', 1580, 340, { mode: 'after', minutes: 0 }), wa('w5', need[4], 1560, 510, soon), ...mail('e5', 'Webinar - We\'re Live Now', 1820, 510),
    box('d5', 'wait', 1920, 340, { mode: 'after', minutes: 30 }), wa('w6', need[5], 2080, 510, soon),
  ];
  const has = (id) => nodes.some((n) => n.id === id);
  const edges = [...join('t', 'next', 'z'), ...join('z', 'ok', 'w1', 'e1', 'd1', 'd2', 'd3', 'd4', 'd5'), ...join('d1', 'next', 'w2', 'e2'), ...join('d2', 'next', 'w3'), ...join('d3', 'next', 'w4'), ...join('d4', 'next', 'w5', 'e5'), ...join('d5', 'next', 'w6')].filter((x) => has(x.to));
  return { nodes, edges, event: { title: '', startsAt: '', link: '' }, options: {} };
}

/** First message, their goal, a time to call, then the salesperson is told. */
async function outreach(settings) {
  const t = await Template.findOne({ channel: 'whatsapp', name: 'menler_outreach_opener', status: 'APPROVED' }).lean();
  const goal = settings.fields.find((f) => f.label === 'Goal')?.key;
  const slot = settings.fields.find((f) => f.label === 'Call slot')?.key;
  if (!t || !goal || !slot) return null;
  const goals = t.buttons.map((b) => b.text);
  const slots = ['Today, now', 'Today, later', 'Tomorrow'];
  const nodes = [
    box('t', 'trigger', 520, 0, { type: 'new_lead' }),
    box('w1', 'whatsapp', 520, 150, { template: t.name, lang: t.lang, text: t.body, category: t.category, buttons: goals, values: {} }),
    box('r1', 'reply', 520, 330, { minutes: 1440, choices: goals }),
    box('x1', 'tag', 920, 500, { action: 'tag', tag: 'wave-no-response' }),
    box('f1', 'field', 420, 500, { key: goal, value: '{answer}' }),
    box('i1', 'if', 420, 650, { field: 'has_owner', value: '' }),
    box('a1', 'assign', 680, 780, { action: 'assign', user: '' }),
    box('w2', 'whatsapp', 420, 930, { mode: 'chat', text: 'Good to know. When should we call you?', buttons: slots }),
    box('r2', 'reply', 420, 1100, { minutes: 5, choices: slots }),
    box('f2', 'field', 240, 1280, { key: slot, value: '{answer}' }),
    box('f3', 'field', 560, 1280, { key: slot, value: 'No time picked' }),
    box('m1', 'alert', 420, 1440, { to: 'owner', via: 'email', subject: '{name} answered on WhatsApp', text: `Hi {owner_name},\n\n{name} has answered our first WhatsApp message.\n\nPhone: {phone}\nGoal: {${goal}}\nCall: {${slot}}` }),
    box('s1', 'stage', 420, 1590, { action: 'stage', stage: 'contacted' }),
    box('c1', 'followup', 420, 1740, { action: 'followup', kind: 'call', due: 10, note: 'Answered on WhatsApp. Their goal and call time are on the lead' }),
    box('n1', 'notify', 160, 650, { action: 'notify', to: 'owner', text: 'answered on WhatsApp in their own words' }),
  ];
  const edges = [
    ...join('t', 'next', 'w1'), ...join('w1', 'ok', 'r1'), ...goals.flatMap((_, i) => join('r1', `c${i}`, 'f1')), ...join('r1', 'typed', 'n1'), ...join('r1', 'none', 'x1'),
    ...join('f1', 'next', 'i1'), ...join('i1', 'yes', 'w2'), ...join('i1', 'no', 'a1'), ...join('a1', 'next', 'w2'), ...join('w2', 'ok', 'r2'), ...join('w2', 'fail', 'f3'),
    ...slots.flatMap((_, i) => join('r2', `c${i}`, 'f2')), ...join('r2', 'typed', 'f2'), ...join('r2', 'none', 'f3'), ...join('f2', 'next', 'm1'), ...join('f3', 'next', 'm1'), ...join('m1', 'next', 's1'), ...join('s1', 'next', 'c1'),
  ];
  return { nodes, edges, event: {}, options: { stopWhenPaid: true } };
}

export async function bringJourneys(rows, user) {
  let added = 0; let kept = 0;
  const notes = [];
  const names = new Set((await Journey.find().select('name').lean()).map((j) => j.name));
  const make = async (name, graph) => { if (names.has(name)) { kept += 1; return; } await Journey.create({ name, ...graph, createdBy: user._id }); names.add(name); added += 1; };
  let webinars = 0; let left = 0;
  for (const j of rows.slice(0, 200)) {
    const name = str(j?.name, 80);
    const types = (j?.nodes || []).map((n) => n.data?.nodeType);
    if (!name || j.status === 'archived' || /^test/i.test(name)) { left += 1; continue; }
    if (types.includes('registerInZoomMeeting')) { webinars += 1; continue; }
    if (types.includes('waitTap')) {
      const g = await outreach(await getSettings());
      if (g) { await make(name, g); notes.push(`“${name}” now tells the salesperson by email. Their WhatsApp alert has a button that only opens Amplifeed, so it needs a new template.`); } else notes.push(`“${name}” needs its template and fields first. Bring in the other files, then this one again.`);
      continue;
    }
    if (types.filter((t) => t === 'sendEmail').length === 1 && !types.includes('sendMessage')) {
      if (names.has(name)) { kept += 1; continue; }
      const { graph, why } = await oneEmail(j);
      if (graph) { await make(name, graph); if (j.status !== 'active') notes.push(`“${name}” was switched off in Amplifeed.`); } else notes.push(`“${name}” was not brought over: ${why}.`);
      continue;
    }
    left += 1;
  }
  if (webinars) {
    const g = await webinar();
    if (g) { await make('Webinar reminders', g); notes.push(`${webinars} webinar journeys were copies of one another, so they became one: “Webinar reminders”. Make a copy for each webinar and set its date.`); } else notes.push('The webinar journey needs its WhatsApp templates first.');
  }
  if (left) notes.push(`${left} test, empty or archived ones were left out.`);
  return { added, kept, notes };
}
