import { useState } from 'react';
import { ago, api, fmtWhen, nice, num } from '../lib.js';
import { Btn, Confirm, Empty, Field, Icon, IconBtn, Loading, Modal, Problem, useApp, useLoad, useSave } from '../ui.jsx';

/* ── Words ──────────────────────────────────────────────────────────────── */

const TRIGGERS = [
  ['assigned', 'A lead is given to a salesperson', 'By hand or by automatic sharing'],
  ['new_lead', 'A new lead comes in', 'Even if nobody has it yet'],
  ['payment_unfinished', 'A payment is started but not finished', 'A failed or abandoned checkout on menler.in'],
  ['returned', 'Someone signs up again', 'They filled another form or joined another workshop'],
  ['quiet', 'A lead goes quiet', 'No call, message, sign-up or stage change, and no follow-up planned'],
  ['followup_missed', 'A follow-up is missed', 'Its time has passed and it is not marked done'],
  ['stage', 'A lead moves to a stage', ''],
];
const ACTIONS = [['followup', 'Create a follow-up'], ['notify', 'Send an alert in the CRM'], ['stage', 'Move to a stage'], ['assign', 'Give the lead to someone else'], ['tag', 'Add a tag']];
const KINDS = [['call', 'Call'], ['whatsapp', 'WhatsApp'], ['meeting', 'Meeting'], ['email', 'Email'], ['other', 'Other']];
const PEOPLE = { owner: 'the salesperson', manager: 'their manager', admins: 'the admins' };
const UNITS = [[1440, 'days'], [60, 'hours'], [1, 'minutes']];

const unitOf = (m) => (m ? UNITS.find(([u]) => m % u === 0)[0] : 60);
export function span(m) {
  const u = unitOf(m);
  const n = m / u;
  const word = UNITS.find(([x]) => x === u)[1];
  return `${n} ${n === 1 ? word.slice(0, -1) : word}`;
}

function describeStep(s, { settings, nameOf }) {
  const stage = settings.stages.find((x) => x.key === s.stage)?.label || 'a removed stage';
  if (s.action === 'followup') return `create a ${KINDS.find(([k]) => k === s.kind)?.[1].replace(/^[CME]/, (c) => c.toLowerCase()) || 'call'} follow-up${s.due ? `, due ${span(s.due)} later` : ''}`;
  if (s.action === 'notify') return `alert ${PEOPLE[s.to]}`;
  if (s.action === 'stage') return `move to ${stage}`;
  if (s.action === 'assign') return s.user ? `give the lead to ${nameOf(s.user) || 'a removed person'}` : 'give the lead to the next salesperson';
  return `add the tag “${s.tag}”`;
}
function describeTrigger(t, settings) {
  if (t.type === 'stage') return `A lead moves to ${settings.stages.find((s) => s.key === t.stage)?.label || 'a removed stage'}`;
  if (t.type === 'payment_unfinished') return t.small ? 'Any payment is started but not finished' : 'A course payment is started but not finished';
  return TRIGGERS.find(([k]) => k === t.type)?.[1] || '';
}

/* ── Making and changing one ────────────────────────────────────────────── */

export function Wait({ value, onChange, label }) {
  // The unit is kept apart from the number, so clearing the box does not switch days to hours.
  const [unit, setUnit] = useState(unitOf(value));
  const [n, setN] = useState(String(value / unitOf(value)));
  const put = (nextN, nextUnit) => { setN(nextN); setUnit(nextUnit); onChange(Math.max(0, Math.round(Number(nextN) || 0)) * nextUnit); };
  return (
    <span className="auto-wait">
      <input type="number" min="0" max="999" inputMode="numeric" aria-label={label} value={n} onChange={(e) => put(e.target.value, unit)} />
      <select aria-label={`${label}, unit`} value={unit} onChange={(e) => put(n, Number(e.target.value))}>{[...UNITS].reverse().map(([u, l]) => <option key={u} value={u}>{l}</option>)}</select>
    </span>
  );
}

export const freshStep = (action = 'notify', wait = 0) => ({
  id: Math.random(), wait, action, ...{ followup: { kind: 'call', due: 0, note: '' }, notify: { to: 'owner', text: '' }, stage: { stage: '' }, assign: { user: '' }, tag: { tag: '' } }[action],
});

export function ActionFields({ s, set, name = '', label = 'Step' }) {
  const { settings, users } = useApp();
  const open = settings.stages.filter((x) => x.kind === 'open');
  return (
    <>
      {s.action === 'followup' && (
        <>
          <div className="form-grid">
            <Field label="How"><select value={s.kind} onChange={(e) => set({ kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Due after" hint="Always between 10 am and 7 pm"><Wait label={`${label} due after`} value={s.due} onChange={(due) => set({ due })} /></Field>
          </div>
          <Field label="Note for the salesperson"><input maxLength={300} placeholder={name || 'What to do'} value={s.note} onChange={(e) => set({ note: e.target.value })} /></Field>
        </>
      )}
      {s.action === 'notify' && (
        <div className="form-grid">
          <Field label="Who"><select value={s.to} onChange={(e) => set({ to: e.target.value })}><option value="owner">The salesperson</option><option value="manager">Their manager</option><option value="admins">All admins</option></select></Field>
          <Field label="What it says" hint="The lead's name is put in front"><input maxLength={200} placeholder={name || 'not contacted yet'} value={s.text} onChange={(e) => set({ text: e.target.value })} /></Field>
        </div>
      )}
      {s.action === 'stage' && <Field label="Stage"><select value={s.stage} onChange={(e) => set({ stage: e.target.value })}><option value="">Choose a stage</option>{open.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>}
      {s.action === 'assign' && <Field label="Who" hint="Open follow-ups move with the lead"><select value={s.user} onChange={(e) => set({ user: e.target.value })}><option value="">The next salesperson in turn</option>{users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>}
      {s.action === 'tag' && <Field label="Tag"><input maxLength={40} list="auto-tags" value={s.tag} onChange={(e) => set({ tag: e.target.value })} /></Field>}
      <datalist id="auto-tags">{settings.tags.map((x) => <option key={x} value={x} />)}</datalist>
    </>
  );
}

function Editor({ item, onClose, onDone }) {
  const { settings } = useApp();
  const { data: facets } = useLoad('/leads/facets');
  const [busy, save] = useSave();
  const [v, setV] = useState(() => (item ? { ...item, steps: item.steps.map((s) => ({ ...s, id: Math.random() })) } : {
    name: '', trigger: { type: 'assigned' }, only: {}, stopOnContact: true, includeOld: false, steps: [freshStep('followup')],
  }));
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const step = (i, patch) => set({ steps: v.steps.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
  const open = settings.stages.filter((s) => s.kind === 'open');
  const t = v.trigger;
  const campaigns = facets?.campaign || [];
  const submit = async () => {
    const body = { ...v, steps: v.steps.map(({ id, ...s }) => s) };
    const r = await save(() => (item ? api.put(`/automations/${item._id}`, body) : api.post('/automations', body)), item ? 'Automation saved' : 'Automation made. Switch it on when you are ready');
    if (r) onDone();
  };
  return (
    <Modal title={item ? 'Change automation' : 'New automation'} size="wide-modal" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!v.name.trim()} onClick={submit}>Save</Btn></>}>
      <div className="stack">
        <Field label="Name"><input autoFocus={!item} maxLength={80} placeholder="For example: Call every new lead" value={v.name} onChange={(e) => set({ name: e.target.value })} /></Field>

        <section className="auto-part">
          <h3>When this happens</h3>
          <Field label="What starts it" hint={TRIGGERS.find(([k]) => k === t.type)?.[2]}>
            <select value={t.type} onChange={(e) => set({ trigger: { type: e.target.value, ...(e.target.value === 'stage' ? { stage: open[0].key } : {}) } })}>{TRIGGERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </Field>
          {t.type === 'stage' && <Field label="Which stage"><select value={t.stage} onChange={(e) => set({ trigger: { ...t, stage: e.target.value } })}>{settings.stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>}
          {t.type === 'payment_unfinished' && <label className="check"><input type="checkbox" checked={!!t.small} onChange={(e) => set({ trigger: { ...t, small: e.target.checked } })} />Also count workshops and playbooks, not only courses</label>}
          <div className="form-grid">
            <Field label="Only for this course"><select value={v.only.program || ''} onChange={(e) => set({ only: { ...v.only, program: e.target.value } })}><option value="">Any course</option>{settings.courses.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            <Field label="Only for this campaign"><select value={v.only.campaign || ''} onChange={(e) => set({ only: { ...v.only, campaign: e.target.value } })}>
              <option value="">Any campaign</option>
              {v.only.campaign && !campaigns.some((c) => c.value === v.only.campaign) && <option value={v.only.campaign}>{nice(v.only.campaign)}</option>}
              {campaigns.map((c) => <option key={c.value} value={c.value}>{nice(c.value)}</option>)}
            </select></Field>
          </div>
        </section>

        <section className="auto-part">
          <h3>Do this</h3>
          <ol className="auto-steps">
            {v.steps.map((s, i) => (
              <li key={s.id}>
                <div className="auto-step-top">
                  <span>{i ? 'Then wait' : 'Wait'}</span><Wait label={`Step ${i + 1} wait`} value={s.wait} onChange={(wait) => step(i, { wait })} />
                  <IconBtn icon="trash" size={16} label={`Remove step ${i + 1}`} disabled={v.steps.length === 1} onClick={() => set({ steps: v.steps.filter((_, n) => n !== i) })} />
                </div>
                <select aria-label={`Step ${i + 1} action`} value={s.action} onChange={(e) => set({ steps: v.steps.map((x, n) => (n === i ? { ...freshStep(e.target.value, x.wait), id: x.id } : x)) })}>{ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <ActionFields s={s} set={(patch) => step(i, patch)} name={v.name} label={`Step ${i + 1}`} />
              </li>
            ))}
          </ol>
          {v.steps.length < 10 && <div><Btn icon="plus" onClick={() => set({ steps: [...v.steps, freshStep('notify', 1440)] })}>Add a step</Btn></div>}
        </section>

        <section className="auto-part">
          <h3>Limits</h3>
          <label className="check"><input type="checkbox" checked={v.stopOnContact} onChange={(e) => set({ stopOnContact: e.target.checked })} />Stop once someone calls or messages the lead</label>
          <label className="check"><input type="checkbox" checked={v.includeOld} onChange={(e) => set({ includeOld: e.target.checked })} />Also include leads who were here before it was switched on</label>
          {v.includeOld && <p className="warn"><Icon name="alert" size={16} /><span>It still only acts on what happens from now on. But if you assign many old leads together, each one of them will go through it.</span></p>}
        </section>
      </div>
    </Modal>
  );
}

/* ── What has run ───────────────────────────────────────────────────────── */

const STATUS = { waiting: 'Waiting', done: 'Finished', stopped: 'Stopped' };
function Runs({ rows }) {
  const { openLead } = useApp();
  const { data, error, reload } = useLoad('/automations/runs', { every: 60_000 });
  const [pick, setPick] = useState('');
  const one = useLoad(pick ? `/automations/runs?automation=${pick}` : null);
  const shown = pick ? one.data : data;
  return (
    <section className="card">
      <div className="section-head">
        <h2>What has run</h2>
        <select className="auto-pick" aria-label="Show one automation" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">All automations</option>{rows.map((a) => <option key={a._id} value={a._id}>{a.name}</option>)}</select>
      </div>
      {error && <Problem text={error} retry={reload} />}
      {!shown ? !error && <Loading rows={3} /> : !shown.runs.length ? <Empty title="Nothing has run yet">Switch an automation on and each lead it touches is listed here.</Empty> : (
        <ul className="auto-runs">
          {shown.runs.map((r) => (
            <li key={r._id}>
              <div>
                {r.lead ? <button type="button" className="name" onClick={() => openLead(r.lead._id, shown.runs.filter((x) => x.lead).map((x) => x.lead._id))}>{r.lead.name}</button> : <span className="muted">Deleted lead</span>}
                <small>{r.automation}</small>
              </div>
              <ul>{r.results.map((x, i) => <li key={i} className={x.ok ? 'ok' : ''}><Icon name={x.ok ? 'check' : 'x'} size={14} /><span>{x.text}</span></li>)}</ul>
              <small className="auto-when">{STATUS[r.status]}{r.status === 'waiting' && r.nextAt ? ` until ${fmtWhen(r.nextAt)}` : ` · ${ago(r.results.at(-1)?.at || r.at)}`}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ── The page ───────────────────────────────────────────────────────────── */

export default function SalesAutomations() {
  const app = useApp();
  const { data, error, reload } = useLoad('/automations', { every: 60_000 });
  const [edit, setEdit] = useState(null); // an automation, or 'new'
  const [gone, setGone] = useState(null);
  const [busy, save] = useSave();
  const flip = async (a) => { if (await save(() => api.post(`/automations/${a._id}/on`, { on: !a.on }), a.on ? `“${a.name}” is off` : `“${a.name}” is on, for new leads from now`)) reload(); };
  // The copy opens straight away, switched off, to be changed for its new purpose.
  const copy = async (a) => { const r = await save(() => api.post('/automations', { ...a, name: `${a.name.slice(0, 75)} copy` }), 'Copied. The copy is off until you switch it on'); if (r) { reload(); setEdit(r.automation); } };
  const rows = data?.automations || [];
  return (
    <>
      <div className="jl-bar"><p className="muted grow">Follow-ups and alerts for your team. Nothing here messages a lead.</p><Btn icon="plus" kind="primary" onClick={() => setEdit('new')}>New automation</Btn></div>
      {error && <Problem text={error} retry={reload} />}
      {data && !data.server.on && <p className="warn"><Icon name="alert" size={16} /><span>Automations are switched off on this server, so nothing here will run.</span></p>}
      {data?.server.lastError && <p className="warn"><Icon name="alert" size={16} /><span>The last check had a problem. {data.server.lastError}</span></p>}
      <p className="muted">Checked every minute. Every automation stops by itself when the lead pays for a course, or is marked won, closed or invalid.</p>
      {!data ? !error && <Loading rows={4} /> : !rows.length ? <section className="card"><Empty title="No automations yet" action={<Btn icon="plus" onClick={() => setEdit('new')}>New automation</Btn>}>Make one to have the CRM set follow-ups and send alerts for you.</Empty></section> : (
        <ul className="auto-list">
          {rows.map((a) => (
            <li key={a._id} className={`card${a.on ? ' on' : ''}`}>
              <div className="auto-head">
                <button type="button" role="switch" aria-checked={a.on} aria-label={`${a.name}: ${a.on ? 'on' : 'off'}`} className="switch" disabled={busy} onClick={() => flip(a)}><i /></button>
                <h2>{a.name}</h2>
                <Btn busy={busy} onClick={() => copy(a)}>Copy</Btn>
                <IconBtn icon="edit" size={16} label={`Change ${a.name}`} onClick={() => setEdit(a)} />
                <IconBtn icon="trash" size={16} label={`Delete ${a.name}`} onClick={() => setGone(a)} />
              </div>
              <ol className="auto-flow">
                <li><Icon name="bolt" size={15} /><span>{describeTrigger(a.trigger, app.settings)}{a.only?.program && `, for ${app.settings.courses.find((c) => c.key === a.only.program)?.label || a.only.program}`}{a.only?.campaign && `, from ${nice(a.only.campaign)}`}</span></li>
                {a.steps.map((s, i) => <li key={i}><Icon name={s.wait ? 'clock' : 'right'} size={15} /><span>{s.wait ? (i ? `${span(s.wait)} later, ` : `After ${span(s.wait)}, `) : i ? 'Then ' : 'Straight away, '}{describeStep(s, app)}</span></li>)}
              </ol>
              <p className="auto-foot">{a.on ? `On since ${fmtWhen(a.startedAt)}` : 'Off'}{a.last ? ` · ${num(a.week)} ${a.week === 1 ? 'lead' : 'leads'} this week` : a.on ? ' · nothing yet' : ''}{a.waiting > 0 && ` · ${num(a.waiting)} waiting for the next step`}</p>
            </li>
          ))}
        </ul>
      )}
      {data && <Runs rows={rows} />}
      {edit && <Editor item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
      {gone && <Confirm title={`Delete “${gone.name}”?`} yes="Delete" danger busy={busy} onClose={() => setGone(null)} onYes={async () => { if (await save(() => api.del(`/automations/${gone._id}`), 'Automation deleted')) { setGone(null); reload(); } }}><p>Leads waiting for its next step will not get it, and its list of what has run is removed. Follow-ups it already made stay.</p></Confirm>}
    </>
  );
}
