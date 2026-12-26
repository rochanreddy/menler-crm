import { useRef, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { ago, api, fmtWhen, leadChanged, nice, num, parseCsv } from '../lib.js';
import { Btn, Confirm, Drop, Empty, Field, Icon, IconBtn, Loading, Problem, useApp, useLoad, useSave } from '../ui.jsx';

/** Edits a copy of some settings, and offers Save only once something differs. */
function useDraft(...keys) {
  const { settings, setSettings } = useApp();
  const from = Object.fromEntries(keys.map((k) => [k, settings[k]]));
  const [draft, setDraft] = useState(null);
  const [busy, save] = useSave();
  const value = draft || from;
  const submit = async () => { const r = await save(() => api.put('/settings', value), 'Settings saved'); if (r) { setSettings(r.settings); setDraft(null); } };
  const bar = draft && <div className="save-bar"><span>Changes not saved yet</span><Btn onClick={() => setDraft(null)}>Discard</Btn><Btn kind="primary" busy={busy} onClick={submit}>Save changes</Btn></div>;
  return [value, (patch) => setDraft({ ...value, ...patch }), bar];
}
const swap = (list, i, j) => { const l = [...list]; [l[i], l[j]] = [l[j], l[i]]; return l; };
const put = (list, i, patch) => list.map((x, n) => (n === i ? { ...x, ...patch } : x));

/* ── Pipeline ───────────────────────────────────────────────────────────── */

const FIXED = ['created', 'won', 'closed', 'invalid'];
function Pipeline() {
  const [v, set, bar] = useDraft('stages', 'lostReasons', 'tags', 'autoWin', 'courses');
  return (
    <>
      <section className="card">
        <h2>Stages</h2>
        <p className="muted">“Stuck after” marks a lead as late when it sits in a stage longer than that. “In funnel” stages show in the report of how far leads get.</p>
        <ul className="stage-edit">
          {v.stages.map((s, i) => (
            <li key={s.key || `new${i}`}>
              <input type="color" aria-label={`Colour of ${s.label}`} value={s.color} onChange={(e) => set({ stages: put(v.stages, i, { color: e.target.value }) })} />
              <input aria-label="Stage name" value={s.label} onChange={(e) => set({ stages: put(v.stages, i, { label: e.target.value }) })} />
              {s.kind === 'open' ? <label className="mini">Stuck after<input type="number" min="0" max="365" value={s.stale} onChange={(e) => set({ stages: put(v.stages, i, { stale: e.target.value }) })} />days</label> : <span className="mini muted">{{ won: 'Counts as won', lost: 'Counts as lost', invalid: 'Not a real lead' }[s.kind]}</span>}
              {s.kind === 'open' && s.key !== 'created' ? <label className="mini"><input type="checkbox" checked={s.funnel} onChange={(e) => set({ stages: put(v.stages, i, { funnel: e.target.checked }) })} />In funnel</label> : <span />}
              <span className="row"><IconBtn icon="up" size={15} label="Move up" disabled={i < 2} onClick={() => set({ stages: swap(v.stages, i, i - 1) })} /><IconBtn icon="down" size={15} label="Move down" disabled={i === 0 || i === v.stages.length - 1} onClick={() => set({ stages: swap(v.stages, i, i + 1) })} /><IconBtn icon="trash" size={15} label={FIXED.includes(s.key) ? 'The CRM needs this stage' : 'Remove stage'} disabled={FIXED.includes(s.key)} onClick={() => set({ stages: v.stages.filter((_, n) => n !== i) })} /></span>
            </li>
          ))}
        </ul>
        <Btn icon="plus" onClick={() => { const at = v.stages.findIndex((s) => s.kind === 'won'); set({ stages: [...v.stages.slice(0, at), { key: '', label: 'New stage', color: '#6d5ae6', kind: 'open', funnel: true, stale: 5 }, ...v.stages.slice(at)] }); }}>Add stage</Btn>
      </section>
      <section className="card stack">
        <h2>Choices</h2>
        <Field label="Reasons for losing a lead" hint="One on each line"><textarea rows={6} value={v.lostReasons.join('\n')} onChange={(e) => set({ lostReasons: e.target.value.split('\n') })} /></Field>
        <Field label="Suggested tags" hint="One on each line. People can still type their own."><textarea rows={4} value={v.tags.join('\n')} onChange={(e) => set({ tags: e.target.value.split('\n') })} /></Field>
      </section>
      <section className="card stack">
        <h2>Course payments</h2>
        <label className="check"><input type="checkbox" checked={v.autoWin} onChange={(e) => set({ autoWin: e.target.checked })} />Move a lead to Won by itself when a course payment comes in</label>
        <p className="muted">Workshops and playbooks never count as a sale. These website payments do:</p>
        <ul className="plain">{v.courses.map((c) => <li key={c.key}><span>{c.label}</span><small>{c.match.join(', ')}</small></li>)}</ul>
      </section>
      {bar}
    </>
  );
}

/* ── Own fields ─────────────────────────────────────────────────────────── */

const TYPES = [['text', 'Words'], ['number', 'Number'], ['date', 'Date'], ['choice', 'One of a list']];
function Fields() {
  const [v, set, bar] = useDraft('fields');
  const list = v.fields || [];
  const { settings } = useApp();
  const gone = (settings.fields || []).filter((f) => !list.some((x) => x.key === f.key));
  return (
    <>
      <section className="card stack">
        <h2>Own fields</h2>
        <p className="muted">Anything you want to keep on a lead that the CRM does not already have. They show on each lead, in the filters, in the export, and can be used in messages.</p>
        {!list.length && <p className="muted">None yet.</p>}
        {list.map((f, i) => (
          <div className="field-edit" key={f.key || `new${i}`}>
            <Field label="Name"><input maxLength={60} value={f.label} onChange={(e) => set({ fields: put(list, i, { label: e.target.value }) })} /></Field>
            <Field label="Kind"><select value={f.type} onChange={(e) => set({ fields: put(list, i, { type: e.target.value }) })}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <span className="row nowrap"><IconBtn icon="up" size={15} label="Move up" disabled={!i} onClick={() => set({ fields: swap(list, i, i - 1) })} /><IconBtn icon="down" size={15} label="Move down" disabled={i === list.length - 1} onClick={() => set({ fields: swap(list, i, i + 1) })} /><IconBtn icon="trash" size={15} label="Remove field" onClick={() => set({ fields: list.filter((_, n) => n !== i) })} /></span>
            {f.type === 'choice' && <Field label="Choices" hint="One on each line"><textarea rows={3} value={(f.options || []).join('\n')} onChange={(e) => set({ fields: put(list, i, { options: e.target.value.split('\n') }) })} /></Field>}
          </div>
        ))}
        <div><Btn icon="plus" onClick={() => set({ fields: [...list, { key: '', label: '', type: 'text', options: [] }] })}>Add a field</Btn></div>
        {gone.length > 0 && <p className="warn"><Icon name="alert" size={16} /><span>Removing {gone.map((f) => f.label).join(', ')} hides what is written in it on every lead, and any message or filter that uses it stops working.</span></p>}
      </section>
      {bar}
    </>
  );
}

/* ── Sharing out new leads ──────────────────────────────────────────────── */

const RULE_FIELDS = [['campaign', 'Campaign'], ['source', 'Form'], ['utm_source', 'UTM source'], ['program', 'Course']];
function Sharing() {
  const { users, settings } = useApp();
  const [v, set, bar] = useDraft('assignment');
  const { data: facets } = useLoad('/leads/facets');
  const a = v.assignment;
  const change = (patch) => set({ assignment: { ...a, ...patch } });
  const people = users.filter((u) => u.active);
  const options = (f) => (f === 'program' ? settings.courses.map((c) => c.key) : (facets?.[f] || []).map((x) => x.value));
  const inRound = people.filter((u) => u.role === 'sales' && u.available).map((u) => u.name);
  return (
    <>
      <section className="card stack">
        <h2>Who gets new leads</h2>
        <div className="choice-cards">
          {[['manual', 'An admin assigns them', 'New leads wait under “Not assigned”. Admins get a notification.'], ['auto', 'Share them out in turn', 'Each new lead goes straight to the next salesperson, so it can be called within minutes.']].map(([k, t, d]) => (
            <label key={k} className={a.mode === k ? 'on' : ''}><input type="radio" name="mode" checked={a.mode === k} onChange={() => change({ mode: k })} /><span><strong>{t}</strong><small>{d}</small></span></label>
          ))}
        </div>
        {a.mode === 'auto' && <p className="muted">{inRound.length ? `Taking turns: ${inRound.join(', ')}.` : 'Nobody in sales is taking new leads, so they will wait unassigned.'}</p>}
      </section>
      {a.mode === 'auto' && (
        <section className="card stack">
          <h2>Special rules</h2>
          <p className="muted">Send some leads to particular people. The first rule that fits is used; everyone else is shared out in turn.</p>
          {a.rules.map((r, i) => (
            <div className="rule" key={i}>
              <select aria-label="Match on" value={r.field} onChange={(e) => change({ rules: put(a.rules, i, { field: e.target.value, value: '' }) })}>{RULE_FIELDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <span>is</span>
              <select aria-label="Value" value={r.value} onChange={(e) => change({ rules: put(a.rules, i, { value: e.target.value }) })}><option value="">Choose</option>{[...new Set([r.value, ...options(r.field)])].filter(Boolean).map((x) => <option key={x} value={x}>{r.field === 'utm_source' ? x : nice(x)}</option>)}</select>
              <span>goes to</span>
              <Drop className="chip" title="People" label={<>{r.users.length ? r.users.map((id) => users.find((u) => u.id === id)?.name).filter(Boolean).join(', ') : 'Choose people'}<Icon name="down" size={14} /></>}>
                <div className="pick-list pad">{people.map((u) => <label key={u.id} className="check"><input type="checkbox" checked={r.users.includes(u.id)} onChange={(e) => change({ rules: put(a.rules, i, { users: e.target.checked ? [...r.users, u.id] : r.users.filter((x) => x !== u.id) }) })} />{u.name}</label>)}</div>
              </Drop>
              <IconBtn icon="trash" size={15} label="Remove rule" onClick={() => change({ rules: a.rules.filter((_, n) => n !== i) })} />
            </div>
          ))}
          <div><Btn icon="plus" onClick={() => change({ rules: [...a.rules, { field: 'campaign', value: '', users: [] }] })}>Add rule</Btn></div>
        </section>
      )}
      {bar}
    </>
  );
}

/* ── Who sees what ──────────────────────────────────────────────────────── */

const VISIBILITY = [
  ['assigned', 'Only the leads assigned to them', 'The safest choice, and the one to keep unless you have a reason to open it up.'],
  ['team', 'Everything their team is working on', 'They see their manager’s whole team. Useful when people cover for each other.'],
  ['all', 'Every lead in the CRM', 'Anyone in sales can open any lead, including ones nobody has been given yet.'],
];
const MASKING = [
  ['everyone', 'Everybody sees them', 'Phone numbers and emails are shown in full to the whole team.'],
  ['manager', 'Managers and admins', 'A salesperson sees the full number only on their own leads. Others are shown as 9000•••••21.'],
  ['admin', 'Admins only', 'Hidden from managers as well, except on leads assigned to them.'],
];
function Access() {
  const [v, set, bar] = useDraft('leadVisibility', 'contactMasking');
  const cards = (name, value, options, onPick) => (
    <div className="choice-cards">
      {options.map(([k, t, d]) => (
        <label key={k} className={value === k ? 'on' : ''}><input type="radio" name={name} checked={value === k} onChange={() => onPick(k)} /><span><strong>{t}</strong><small>{d}</small></span></label>
      ))}
    </div>
  );
  return (
    <>
      <section className="card stack">
        <h2>What a salesperson can open</h2>
        <p className="muted">Managers always see their own team’s leads and the ones nobody has yet. Admins always see everything.</p>
        {cards('visibility', v.leadVisibility, VISIBILITY, (k) => set({ leadVisibility: k }))}
      </section>
      <section className="card stack">
        <h2>Who can see phone numbers and emails</h2>
        <p className="muted">Whoever a lead is assigned to always sees it in full — they have to call them. This is about everybody else’s leads, and it applies to the lists, the lead itself and the export alike.</p>
        {cards('masking', v.contactMasking, MASKING, (k) => set({ contactMasking: k }))}
        {v.leadVisibility !== 'assigned' && v.contactMasking === 'everyone'
          && <p className="warn"><Icon name="alert" size={16} />Every salesperson can now see and copy the whole contact list. Hiding details on other people’s leads keeps that in check.</p>}
      </section>
      {bar}
    </>
  );
}

function Messages() {
  const [v, set, bar] = useDraft('templates');
  return (
    <>
      <section className="card stack">
        <h2>Ready-made replies</h2>
        <p className="muted">Used for WhatsApp and email. These are filled in by themselves: {'{first_name} {my_name} {interest} {course} {city}'}</p>
        {v.templates.map((t, i) => (
          <div className="template" key={i}>
            <div className="row"><input aria-label="Message name" value={t.name} onChange={(e) => set({ templates: put(v.templates, i, { name: e.target.value }) })} /><IconBtn icon="trash" size={16} label="Remove message" onClick={() => set({ templates: v.templates.filter((_, n) => n !== i) })} /></div>
            <textarea rows={3} aria-label={`Text of ${t.name}`} value={t.body} onChange={(e) => set({ templates: put(v.templates, i, { body: e.target.value }) })} />
          </div>
        ))}
        <div><Btn icon="plus" onClick={() => set({ templates: [...v.templates, { name: 'New message', body: 'Hi {first_name}, ' }] })}>Add message</Btn></div>
      </section>
      {bar}
    </>
  );
}

/* ── Where leads come from ──────────────────────────────────────────────── */

function Sources() {
  const { settings, setSettings, toast } = useApp();
  const { data, error, reload } = useLoad('/system/sync', { every: 15_000 });
  const [busy, save] = useSave();
  const [ask, setAsk] = useState(false);
  const url = settings.inboundKey ? `${window.location.origin}/api/inbound/${settings.inboundKey}` : '';
  const setKey = async (on) => { const r = await save(() => api.put('/settings', { newInboundKey: on }), on ? 'New address made' : 'Address switched off'); if (r) { setSettings(r.settings); setAsk(false); } };
  return (
    <>
      <section className="card stack">
        <h2>menler.in</h2>
        {error && <Problem text={error} retry={reload} />}
        {data && (!data.on ? <p className="warn">Reading from the website is switched off on this server.</p> : (
          <>
            <p>{data.lastError ? <span className="late">The last check failed: {data.lastError}</span> : data.lastRunAt ? `Working. Last checked ${ago(data.lastRunAt)}.` : 'Reading the website for the first time.'}</p>
            <p className="muted">Sign-ups and payments are picked up every 30 seconds. The same phone or email always stays one lead.</p>
            <div><Btn icon="refresh" busy={busy} onClick={async () => { const r = await save(() => api.post('/system/sync')); if (r) { toast(r.result ? `${num(r.result.leads)} sign-ups and ${num(r.result.payments)} payments read` : 'Already checking'); reload(); leadChanged(); } }}>Check now</Btn></div>
          </>
        ))}
      </section>
      <section className="card stack">
        <h2>Other tools</h2>
        <p className="muted">Meta lead forms, Zapier and others can post leads to a private address. Send name, phone, email, campaign and source.</p>
        {url ? <><pre className="secret">{url}</pre><div className="row"><Btn onClick={() => navigator.clipboard.writeText(url).then(() => toast('Copied'))}>Copy address</Btn><Btn onClick={() => setAsk(true)}>Replace address</Btn></div></> : <div><Btn busy={busy} onClick={() => setKey(true)}>Make an address</Btn></div>}
      </section>
      {ask && <Confirm title="Replace this address?" yes="Replace address" danger busy={busy} onClose={() => setAsk(false)} onYes={() => setKey(true)}><p>The old one stops working straight away. Any tool using it must be given the new one.</p></Confirm>}
    </>
  );
}

/* ── Bringing in a file ─────────────────────────────────────────────────── */

const COLUMNS = [
  ['name', 'Name', /^(full ?)?name$|^contact name/], ['phone', 'Phone', /phone|mobile|whatsapp/], ['email', 'Email', /e-?mail/], ['stage', 'Stage', /stage|status/],
  ['owner', 'Owner', /owner|assigned|agent|counsell?or/], ['createdAt', 'Came in on', /creat|added|^date/], ['changedAt', 'Last changed on', /updat|last (activity|contact)|modified/],
  ['source', 'Source', /^(lead )?source$/], ['utm_source', 'UTM source', /utm.?source/], ['campaign', 'Campaign', /campaign|workshop/], ['tags', 'Tags', /tag/], ['program', 'Course', /program|course/],
  ['city', 'City', /city|location/], ['background', 'Background', /background|profession/], ['college', 'College', /college|university/], ['lostReason', 'Lost reason', /lost|reason/], ['note', 'Note', /note|remark|comment|description/],
  ['optIn', 'Agreed to messages', /opt.?in|consent|subscribed/], ['attended', 'Webinars attended', /attended/],
];
const CHUNK = 500;

/* Files saved out of Amplifeed. Which is which is read from what is inside, not from the file's name. */
const PARTS = [['emails', 'Email designs'], ['whatsapp', 'WhatsApp templates'], ['setup', 'Fields, tags and saved filters'], ['journeys', 'Journeys']];
function readPart(json) {
  const rows = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : null;
  if (!rows) return json && (Array.isArray(json.views) || Array.isArray(json.fields)) ? ['setup', json] : [];
  const has = (k) => rows.some((r) => r && k in r);
  if (has('nodes')) return ['journeys', rows.map(({ id, name, status, nodes }) => ({ id, name, status, nodes: (nodes || []).map((n) => { const { body: _b, html: _h, ...config } = n.data?.config || {}; return { data: { nodeType: n.data?.nodeType, config } }; }) }))];
  if (has('components') || has('meta_template_id')) return ['whatsapp', rows.map(({ name, language, category, status, components, body }) => ({ name, language, category, status, components, body }))];
  if (has('html') || has('html_body')) return ['emails', rows.map(({ id, name, subject, html, html_body: old, folder_label: folder }) => ({ id, name, subject, html: html || old, folder_label: folder }))];
  return [];
}
function Amplifeed() {
  const { refresh } = useApp();
  const input = useRef(null);
  const [parts, setParts] = useState({});
  const [out, setOut] = useState(null);
  const [now, setNow] = useState('');
  const [error, setError] = useState('');
  const read = async (files) => {
    setError(''); setOut(null);
    const got = {}; const bad = [];
    for (const f of files) {
      let kind; let rows;
      try { [kind, rows] = readPart(JSON.parse(await f.text())); } catch { /* not JSON */ }
      if (kind) got[kind] = rows; else bad.push(f.name);
    }
    setParts((p) => ({ ...p, ...got }));
    if (bad.length) setError(`Not a file from Amplifeed that we know: ${bad.join(', ')}`);
  };
  const go = async () => {
    setError('');
    const done = [];
    try {
      for (const [k, label] of PARTS.filter(([x]) => parts[x])) {
        setNow(label);
        const total = { label, added: 0, kept: 0, notes: [] };
        const rows = parts[k];
        const each = k === 'emails' ? 10 : k === 'setup' ? 1 : rows.length; // a few emails at a time: they are large
        for (let i = 0; i < (k === 'setup' ? 1 : rows.length); i += each) {
          const r = await api.post('/system/amplifeed', { [k]: k === 'setup' ? rows : rows.slice(i, i + each) });
          total.added += r.added; total.kept += r.kept; total.notes.push(...r.notes);
        }
        done.push(total); setOut([...done]);
      }
      setParts({}); refresh();
    } catch (e) { setError(`${e.message} What came in before this is kept, and running it again is safe.`); }
    setNow('');
  };
  const any = Object.keys(parts).length > 0;
  return (
    <section className="card stack">
      <h2>Bring in the Amplifeed setup</h2>
      <p className="muted">Email designs, WhatsApp templates, fields, saved filters and journeys, from the files saved out of Amplifeed. Nothing already here is changed, and every journey arrives as a draft.</p>
      {error && <Problem text={error} />}
      <div className="row"><input ref={input} type="file" accept=".json" multiple hidden onChange={(e) => { read([...e.target.files]); e.target.value = ''; }} /><Btn icon="upload" disabled={!!now} onClick={() => input.current.click()}>Choose the files</Btn>{any && <Btn kind="primary" busy={!!now} onClick={go}>{now ? `Bringing in: ${now}` : 'Bring them in'}</Btn>}</div>
      {any && <ul className="plain">{PARTS.filter(([k]) => parts[k]).map(([k, l]) => <li key={k}><span>{l}</span><b>{k === 'setup' ? `${num(parts[k].views?.length)} filters` : num(parts[k].length)}</b></li>)}</ul>}
      {out && <div className="stack">{out.map((r) => <div key={r.label} className="check-result"><p><strong>{r.label}</strong>: {num(r.added)} added{r.kept ? `, ${num(r.kept)} already here` : ''}.</p>{r.notes.length > 0 && <details><summary>{num(r.notes.length)} to look at</summary><ul className="notes">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></details>}</div>)}</div>}
    </section>
  );
}

const Import = () => <><Contacts /><Amplifeed /></>;
function Contacts() {
  const { refresh, settings } = useApp();
  const columns = [...COLUMNS, ...(settings.fields || []).map((f) => [`custom_${f.key}`, f.label, null])];
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [map, setMap] = useState({});
  const [overwrite, setOverwrite] = useState(true);
  const [check, setCheck] = useState(null);
  const [done, setDone] = useState(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');

  const read = async (f) => {
    if (!f) return;
    setError(''); setCheck(null); setDone(null);
    if (!/\.(csv|txt)$/i.test(f.name)) { setError('Choose a CSV file. In Excel or Google Sheets, use “Download” or “Save as” and pick CSV.'); return; }
    const rows = parseCsv(await f.text());
    if (rows.length < 2) { setError('That file has no rows under its headings.'); return; }
    const [head, ...body] = rows;
    const used = new Set();
    const guess = {};
    // Our own fields are looked for first, by their exact name, so a general word does not take their column.
    const plain = (x) => x.trim().toLowerCase().replace(/^mx[_ ]/, '').replace(/[^a-z0-9]+/g, ' ').trim();
    for (const [k, label, re] of [...columns].sort((a, b) => !!a[2] - !!b[2])) {
      const i = head.findIndex((h, n) => !used.has(n) && (re ? re.test(h.trim().toLowerCase()) : [plain(label), plain(k.slice(7))].includes(plain(h))));
      if (i >= 0) { guess[k] = String(i); used.add(i); }
    }
    setFile({ name: f.name, head, body }); setMap(guess);
  };
  const send = async (dryRun) => {
    const total = { added: 0, updated: 0, skipped: 0, unknown: { stages: {}, owners: {} } };
    const rows = file.body.map((r) => Object.fromEntries(Object.entries(map).filter(([, i]) => i !== '').map(([k, i]) => [k, r[i] || ''])));
    setError(''); setProgress(0.01);
    try {
      for (let i = 0; i < rows.length; i += CHUNK) {
        const r = await api.post('/system/import', { rows: rows.slice(i, i + CHUNK), overwrite, dryRun });
        for (const k of ['added', 'updated', 'skipped']) total[k] += r[k];
        for (const bag of ['stages', 'owners']) for (const [n, c] of Object.entries(r.unknown[bag])) total.unknown[bag][n] = (total.unknown[bag][n] || 0) + c;
        setProgress(Math.min(1, (i + CHUNK) / rows.length));
      }
      if (dryRun) setCheck(total); else { setDone(total); setFile(null); leadChanged(); refresh(); }
    } catch (e) { setError(`${e.message}${dryRun ? '' : ' Some rows may already be in. Running the same file again is safe: nobody is added twice.'}`); }
    setProgress(0);
  };
  const remap = (k, v) => { setMap({ ...map, [k]: v }); setCheck(null); };
  const list = (bag) => Object.entries(bag).map(([n, c]) => `${n} (${c})`).join(', ');
  const ready = map.phone || map.email;
  return (
    <section className="card stack">
      <h2>Bring leads in from a file</h2>
      <p className="muted">To move from Amplifeed: export your contacts there as CSV, then choose the file here. People already in the CRM are matched by phone or email, so nobody is doubled. Add your sales team under Team first, with the same names, so each lead keeps its owner.</p>
      {done && <p className="good-note"><Icon name="check" size={16} />Done. {num(done.added)} people added and {num(done.updated)} updated.{done.skipped ? ` ${num(done.skipped)} rows had no phone or email and were left out.` : ''}</p>}
      {error && <Problem text={error} />}
      <div className="row"><input ref={input} type="file" accept=".csv,.txt" hidden onChange={(e) => { read(e.target.files[0]); e.target.value = ''; }} /><Btn icon="upload" kind={file ? '' : 'primary'} onClick={() => input.current.click()}>{file ? 'Choose another file' : 'Choose a CSV file'}</Btn>{file && <span>{file.name}, {num(file.body.length)} rows</span>}</div>
      {file && (
        <>
          <h3>Which column is which?</h3>
          <div className="form-grid">{columns.map(([k, label]) => (
            <Field key={k} label={label} hint={map[k] ? `For example: ${file.body.find((r) => r[map[k]])?.[map[k]]?.slice(0, 40) || 'empty'}` : ''}><select value={map[k] || ''} onChange={(e) => remap(k, e.target.value)}><option value="">Not in this file</option>{file.head.map((h, i) => <option key={i} value={String(i)}>{h || `Column ${i + 1}`}</option>)}</select></Field>
          ))}</div>
          <label className="check"><input type="checkbox" checked={overwrite} onChange={(e) => { setOverwrite(e.target.checked); setCheck(null); }} />For people already here, use the stage and owner from this file</label>
          {check && (
            <div className="check-result">
              <p><strong>{num(check.added)}</strong> new people, <strong>{num(check.updated)}</strong> already here, <strong>{num(check.skipped)}</strong> rows left out (no phone or email).</p>
              {Object.keys(check.unknown.owners).length > 0 && <p className="warn">No account with these names, so their leads keep the owner they have now or stay unassigned: {list(check.unknown.owners)}</p>}
              {Object.keys(check.unknown.stages).length > 0 && <p className="warn">No stage with these names, so the stage is not changed: {list(check.unknown.stages)}</p>}
            </div>
          )}
          {progress > 0 && <span className="bar-track"><i style={{ width: `${progress * 100}%` }} /></span>}
          <div className="row"><Btn kind={check ? '' : 'primary'} disabled={!ready || progress > 0} onClick={() => send(true)}>Check the file</Btn>{check && <Btn kind="primary" disabled={progress > 0} onClick={() => send(false)}>Bring in {num(check.added + check.updated)} people</Btn>}{!ready && <span className="late">Choose the phone or email column.</span>}</div>
        </>
      )}
    </section>
  );
}

function Records() {
  const audit = useLoad('/system/audit');
  const bin = useLoad('/leads/deleted');
  const [busy, save] = useSave();
  return (
    <>
      <section className="card">
        <h2>Deleted leads</h2>
        {!bin.data ? <Loading rows={2} /> : bin.data.leads.length ? <ul className="plain">{bin.data.leads.map((l) => <li key={l._id}><span>{l.name || l.phone}<small>{l.phone} · deleted {ago(l.deletedAt)}</small></span><Btn busy={busy} onClick={() => save(() => api.post(`/leads/${l._id}/restore`), 'Lead restored').then(() => { bin.reload(); leadChanged(); })}>Restore</Btn></li>)}</ul> : <p className="muted">Nothing has been deleted.</p>}
      </section>
      <section className="card">
        <h2>Admin history</h2>
        {!audit.data ? <Loading rows={4} /> : audit.data.rows.length ? <ul className="plain">{audit.data.rows.map((r) => <li key={r._id}><span>{r.action}{r.detail && `: ${r.detail}`}<small>{r.user?.name || 'System'} · {fmtWhen(r.at)}</small></span></li>)}</ul> : <Empty title="No changes yet" />}
      </section>
    </>
  );
}

const TABS = [['pipeline', 'Pipeline', Pipeline], ['fields', 'Own fields', Fields], ['sharing', 'Assigning leads', Sharing], ['access', 'Who sees what', Access], ['messages', 'Ready-made replies', Messages], ['sources', 'Lead sources', Sources], ['import', 'Import', Import], ['records', 'History', Records]];
export default function Settings() {
  const { tab = 'pipeline' } = useParams();
  const Page = (TABS.find(([k]) => k === tab) || TABS[0])[2];
  return (
    <>
      <div className="page-head"><h1>Settings</h1></div>
      <nav className="tabs" aria-label="Settings">{TABS.map(([k, l]) => <NavLink key={k} to={`/settings/${k}`} className={({ isActive }) => (isActive || (k === 'pipeline' && Page === Pipeline) ? 'active' : '')}>{l}</NavLink>)}</nav>
      <div className="stack narrow"><Page key={tab} /></div>
    </>
  );
}
