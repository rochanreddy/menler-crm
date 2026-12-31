import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { OUTCOMES, ago, api, at, daysSince, fillTemplate, fmtDate, fmtTime, fmtWhen, fromInput, istDay, leadChanged, nice, outcomeLabel, rupees, suggestAfterCall, telLink, toInput, waNumber } from './lib.js';
import { Avatar, Btn, Confirm, Drop, Field, Heat, Icon, IconBtn, Loading, Modal, Problem, StagePill, useApp, useSave } from './ui.jsx';

const stageKind = (settings, key) => settings.stages.find((s) => s.key === key)?.kind || 'open';

/* ── Choosing the next follow-up ────────────────────────────────────────── */

function WhenPicker({ value, onChange, allowNone }) {
  const quick = [
    ['In 2 hours', () => new Date(Date.now() + 2 * 3600_000)], ['Today 6 pm', () => at(0, 18)], ['Tomorrow 11 am', () => at(1, 11)],
    ['In 3 days', () => at(3, 11)], ['Next week', () => at(7, 11)],
  ].filter(([, f]) => f() > new Date());
  const same = (a, b) => a && b && Math.abs(new Date(a) - new Date(b)) < 60_000;
  return (
    <div className="when">
      <div className="chips">
        {quick.map(([label, f]) => <button type="button" key={label} className={`chip${same(value, f()) ? ' on' : ''}`} onClick={() => onChange(f().toISOString())}>{label}</button>)}
        {allowNone && <button type="button" className={`chip${!value ? ' on' : ''}`} onClick={() => onChange('')}>No follow-up</button>}
      </div>
      <input type="datetime-local" aria-label="Follow-up date and time" value={value ? toInput(value) : ''} onChange={(e) => onChange(fromInput(e.target.value))} />
    </div>
  );
}

/** The extra question some stages ask: why it was lost, or what it sold for. */
function StageExtra({ stage, lead, extra, setExtra }) {
  const { settings } = useApp();
  const kind = stageKind(settings, stage);
  if (stage === lead.stage) return null;
  if (kind === 'lost') {
    return (
      <Field label="Why was it lost?">
        <select value={extra.lostReason || ''} onChange={(e) => setExtra({ ...extra, lostReason: e.target.value })}>
          <option value="">Choose a reason</option>
          {settings.lostReasons.map((r) => <option key={r}>{r}</option>)}
        </select>
      </Field>
    );
  }
  if (kind === 'won') {
    return (
      <Field label="Amount agreed (₹)" hint={lead.paidCourse > 0 ? `${rupees(lead.paidCourse)} already received` : 'The full price agreed, even if it is paid in parts'}>
        <input type="number" min="1" inputMode="numeric" value={extra.dealValue ?? (lead.paidCourse || '')} onChange={(e) => setExtra({ ...extra, dealValue: e.target.value })} />
      </Field>
    );
  }
  return null;
}

export function StageDialog({ lead, stage, onClose, onDone }) {
  const { settings } = useApp();
  const [extra, setExtra] = useState({});
  const [busy, save] = useSave();
  const label = settings.stages.find((s) => s.key === stage)?.label;
  return (
    <Modal title={`Move ${lead.name || 'this lead'} to ${label}`} size="small" onClose={onClose} footer={(
      <><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={async () => {
        const r = await save(() => api.post(`/leads/${lead._id}/stage`, { stage, ...extra, dealValue: extra.dealValue ?? lead.paidCourse }), `Moved to ${label}`);
        if (r) { leadChanged(); onDone(r); }
      }}>Move</Btn></>
    )}>
      <StageExtra stage={stage} lead={lead} extra={extra} setExtra={setExtra} />
    </Modal>
  );
}

/** Moves straight away, or asks first when the stage needs a reason or an amount. */
export const needsDialog = (settings, stage) => ['won', 'lost'].includes(stageKind(settings, stage));

/* ── Logging a call ─────────────────────────────────────────────────────── */

function CallSheet({ lead, onClose, onDone, hasNext }) {
  const { settings } = useApp();
  const [outcome, setOutcome] = useState('');
  const [stage, setStage] = useState(lead.stage);
  const [dueAt, setDueAt] = useState('');
  const [note, setNote] = useState('');
  const [next, setNext] = useState('');
  const [minutes, setMinutes] = useState('');
  const [extra, setExtra] = useState({});
  const [busy, save] = useSave();
  const choose = (key) => {
    setOutcome(key);
    const s = suggestAfterCall(key, lead, settings);
    setStage(s.stage);
    setDueAt(s.dueAt ? s.dueAt.toISOString() : '');
  };
  const open = stageKind(settings, stage) === 'open';
  const submit = async (goNext) => {
    const r = await save(() => api.post(`/leads/${lead._id}/call`, {
      outcome, note, minutes, stage, ...extra, dealValue: extra.dealValue ?? lead.paidCourse, followUp: open && dueAt ? { dueAt, note: next, kind: 'call' } : null,
    }), 'Call saved');
    if (r) { leadChanged(); onDone(r, goNext); }
  };
  return (
    <Modal title={`Call with ${lead.name || lead.phone}`} onClose={onClose} footer={(
      <>
        <Btn onClick={onClose}>Cancel</Btn>
        {hasNext && <Btn disabled={!outcome} busy={busy} onClick={() => submit(true)}>Save and open next</Btn>}
        <Btn kind="primary" disabled={!outcome} busy={busy} onClick={() => submit(false)}>Save call</Btn>
      </>
    )}>
      <p className="step-label">How did it go?</p>
      <div className="outcomes">
        {OUTCOMES.map((o) => <button type="button" key={o.key} className={`outcome ${o.tone}`} aria-pressed={outcome === o.key} onClick={() => choose(o.key)}>{o.label}</button>)}
      </div>
      {outcome && (
        <div className="stack">
          <Field label="What was said"><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the next call should know" /></Field>
          <div className="two">
            <Field label="Stage after this call">
              <select value={stage} onChange={(e) => setStage(e.target.value)}>{settings.stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
            </Field>
            {outcome === 'connected' && <Field label="Minutes (optional)"><input type="number" min="0" max="600" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>}
          </div>
          <StageExtra stage={stage} lead={lead} extra={extra} setExtra={setExtra} />
          {open && (
            <>
              <div className="field"><span className="field-label">Next follow-up</span><WhenPicker value={dueAt} onChange={setDueAt} allowNone /></div>
              {dueAt && <Field label="What for? (optional)"><input value={next} onChange={(e) => setNext(e.target.value)} placeholder="Send the fee plan" /></Field>}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ── WhatsApp and email ─────────────────────────────────────────────────── */

function MessageSheet({ lead, via, onClose, onDone }) {
  const { settings, me } = useApp();
  const [text, setText] = useState(() => (settings.templates[0] ? fillTemplate(settings.templates[0].body, lead, me, settings) : ''));
  const [subject, setSubject] = useState('From menler');
  const [busy, save] = useSave();
  const send = async () => {
    const url = via === 'whatsapp' ? `https://wa.me/${waNumber(lead.phone)}?text=${encodeURIComponent(text)}` : `mailto:${encodeURIComponent(lead.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    // Opened before anything is awaited, or the browser blocks it as a pop-up.
    if (via === 'whatsapp') window.open(url, '_blank', 'noopener'); else window.location.href = url;
    const r = await save(() => api.post(`/leads/${lead._id}/message`, { via, text }));
    if (r) { leadChanged(); onDone(r); }
  };
  return (
    <Modal title={via === 'whatsapp' ? `WhatsApp ${lead.name || lead.phone}` : `Email ${lead.name || lead.email}`} onClose={onClose} footer={(
      <><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon={via === 'whatsapp' ? 'whatsapp' : 'mail'} busy={busy} disabled={!text.trim()} onClick={send}>{via === 'whatsapp' ? 'Open WhatsApp' : 'Open email'}</Btn></>
    )}>
      <div className="stack">
        {!lead.optIn && <p className="warn"><Icon name="alert" size={16} />This person asked not to be messaged.</p>}
        <div className="chips">{settings.templates.map((t) => <button type="button" key={t.name} className="chip" onClick={() => setText(fillTemplate(t.body, lead, me, settings))}>{t.name}</button>)}</div>
        {via === 'email' && <Field label="Subject"><input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>}
        <Field label="Message" hint="You press send yourself in the next window. It is noted on the lead here."><textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

/* ── Editing details ────────────────────────────────────────────────────── */

function EditSheet({ lead, onClose, onDone }) {
  const { settings } = useApp();
  const hidden = !!lead.contactHidden;
  const [v, set] = useState({ name: lead.name, phone: lead.phone, email: lead.email, city: lead.city, background: lead.background, college: lead.college, program: lead.program, optIn: lead.optIn, consentNote: '', custom: { ...(lead.custom || {}) } });
  const own = settings.fields || [];
  const mine = (f) => ({ value: v.custom[f.key] ?? '', onChange: (e) => set({ ...v, custom: { ...v.custom, [f.key]: e.target.value } }) });
  const [busy, save] = useSave();
  const f = (k) => ({ value: v[k] || '', onChange: (e) => set({ ...v, [k]: e.target.value }) });
  // What the screen shows is hidden, so those two are left out of the save entirely.
  const submit = async () => {
    const { phone, email, ...rest } = v;
    const r = await save(() => api.patch(`/leads/${lead._id}`, hidden ? rest : v), 'Details saved');
    if (r) { leadChanged(); onDone(r); }
  };
  return (
    <Modal title="Edit details" onClose={onClose} footer={(
      <><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={submit}>Save details</Btn></>
    )}>
      <div className="form-grid">
        <Field label="Name"><input {...f('name')} /></Field>
        <Field label="Course of interest"><select {...f('program')}><option value="">Not known yet</option>{settings.courses.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
        <Field label="Phone" hint={hidden ? 'Hidden on leads that are not yours' : ''}><input type="tel" disabled={hidden} {...f('phone')} /></Field>
        <Field label="Email" hint={hidden ? 'Hidden on leads that are not yours' : ''}><input type="email" disabled={hidden} {...f('email')} /></Field>
        <Field label="City"><input {...f('city')} /></Field>
        <Field label="Background"><input {...f('background')} /></Field>
        <Field label="College" wide><input {...f('college')} /></Field>
        {own.map((f) => <Field key={f.key} label={f.label}>{f.type === 'choice' ? <select {...mine(f)}><option value="">Not known yet</option>{[...new Set([...f.options, v.custom[f.key]])].filter(Boolean).map((o) => <option key={o}>{o}</option>)}</select> : <input type={f.type} maxLength={500} {...mine(f)} />}</Field>)}
        <label className="check wide"><input type="checkbox" checked={v.optIn} onChange={(e) => set({ ...v, optIn: e.target.checked })} />Happy to receive messages</label>
        {!v.optIn && lead.optIn && <Field label="Why, in a few words" wide hint="Kept with the lead, so whoever picks it up later knows."><input {...f('consentNote')} placeholder="Said on the call they do not want messages" /></Field>}
      </div>
    </Modal>
  );
}

/* ── Money taken outside the website checkout ───────────────────────────── */

const METHODS = [['upi', 'UPI'], ['link', 'Payment link'], ['card', 'Card'], ['bank', 'Bank transfer'], ['cash', 'Cash'], ['other', 'Other']];

function PaymentSheet({ lead, onClose, onDone }) {
  const { settings } = useApp();
  const [v, set] = useState({ amount: '', program: lead.program || '', method: 'upi', reference: '', at: istDay(), dealPrice: '', note: '' });
  const [busy, save] = useSave();
  const f = (k) => ({ value: v[k], onChange: (e) => set({ ...v, [k]: e.target.value }) });
  const course = settings.courses.find((c) => c.key === v.program);
  const amount = Math.round(Number(v.amount)) || 0;
  const part = Number(v.dealPrice) > amount;
  const go = async () => {
    const r = await save(() => api.post(`/leads/${lead._id}/payment`, { ...v, at: `${v.at}T12:00:00` }), 'Payment recorded');
    if (r) { leadChanged(); onDone(r); }
  };
  return (
    <Modal title="Record a payment" onClose={onClose} footer={(
      <><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon="rupee" busy={busy} disabled={amount <= 0 || !v.program} onClick={go}>Record {amount > 0 ? rupees(amount) : 'payment'}</Btn></>
    )}>
      <div className="stack">
        <p className="muted">For money taken outside the website checkout — a payment link you sent, UPI, a bank transfer. Payments made on menler.in arrive here by themselves, so do not add those again.</p>
        <div className="form-grid">
          <Field label="How much was received"><input type="number" min="1" inputMode="numeric" placeholder="14999" {...f('amount')} /></Field>
          <Field label="When"><input type="date" max={istDay()} {...f('at')} /></Field>
          <Field label="What for" wide>
            <select {...f('program')}>
              <option value="">Choose</option>
              {settings.courses.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              <option value="workshop">Workshop or playbook</option>
            </select>
          </Field>
          <Field label="How they paid"><select {...f('method')}>{METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Reference" hint="UTR or transaction id, if you have one"><input placeholder="e.g. 443712289011" {...f('reference')} /></Field>
          <Field label="Full price agreed" wide hint="Only if they are paying in parts. Leave empty if this is the whole amount."><input type="number" min="0" inputMode="numeric" {...f('dealPrice')} /></Field>
          <Field label="Note" wide><input placeholder="Anything worth remembering about this payment" {...f('note')} /></Field>
        </div>
        {course && <p className="good-note"><Icon name="star" size={16} />This will move the lead to Won and count as {/^[AEIOU]/i.test(course.label) ? 'an' : 'a'} {course.label} sale.</p>}
        {part && <p className="muted"><Icon name="rupee" size={16} />{rupees(Number(v.dealPrice) - amount)} will show as still to come.</p>}
      </div>
    </Modal>
  );
}

function MergeSheet({ lead, onClose, onDone }) {
  const [rows, setRows] = useState(null);
  const [find, setFind] = useState('');
  const [busy, save] = useSave();
  useEffect(() => {
    const t = setTimeout(() => {
      api.get(find.trim() ? `/leads?limit=10&q=${encodeURIComponent(find.trim())}` : `/leads/${lead._id}/duplicates`)
        .then((r) => setRows(r.leads.filter((l) => l._id !== lead._id))).catch(() => setRows([]));
    }, 250);
    return () => clearTimeout(t);
  }, [find, lead._id]);
  return (
    <Modal title="Join with another record" onClose={onClose}>
      <div className="stack">
        <p className="muted">Use this when the same person is here twice. Their history is brought into this lead and the other record is removed. This cannot be undone.</p>
        <input placeholder="Find by name, phone or email" value={find} onChange={(e) => setFind(e.target.value)} />
        {rows?.map((r) => (
          <div key={r._id} className="row-card">
            <Avatar name={r.name} /><div className="grow"><strong>{r.name}</strong><small>{[r.phone, r.email].filter(Boolean).join(' · ')}</small></div><StagePill stage={r.stage} />
            <Btn busy={busy} onClick={async () => { const d = await save(() => api.post(`/leads/${lead._id}/merge`, { other: r._id }), 'Records joined'); if (d) { leadChanged(); onDone(d); } }}>Join</Btn>
          </div>
        ))}
        {rows?.length === 0 && <p className="muted">{find ? 'Nobody matches that.' : 'No likely matches. Search to find the other record.'}</p>}
      </div>
    </Modal>
  );
}

/* ── History ────────────────────────────────────────────────────────────── */

const ICONS = { call: 'phone', note: 'note', message: 'whatsapp', stage: 'flag', assign: 'user', registration: 'star', payment: 'rupee', followup: 'clock', edit: 'edit', created: 'plus', merge: 'link', auto: 'bolt', reply: 'whatsapp' };
const GROUPS = { all: null, talk: ['call', 'note', 'message', 'reply'], website: ['registration', 'payment'] };

function Timeline({ activities }) {
  const { nameOf } = useApp();
  const [show, setShow] = useState('all');
  const rows = activities.filter((a) => !GROUPS[show] || GROUPS[show].includes(a.type));
  const title = (a) => {
    if (a.type === 'call') return `Call: ${outcomeLabel(a.data?.outcome)}${a.data?.minutes ? `, ${a.data.minutes} min` : ''}`;
    if (a.type === 'reply') return 'They wrote on WhatsApp';
    if (a.type === 'message' && a.data?.sent) return 'WhatsApp sent';
    if (a.type === 'message') return { whatsapp: 'WhatsApp opened', email: 'Email opened', sms: 'SMS' }[a.data?.via] || 'Message';
    if (a.type === 'note') return 'Note';
    if (a.type === 'edit') return 'Details changed';
    if (a.type === 'registration') return `Signed up: ${a.text}`;
    if (a.type === 'followup' && a.data?.dueAt) return `${a.text.split(':')[0]} for ${fmtWhen(a.data.dueAt)}`;
    return a.text;
  };
  const body = (a) => {
    if (['call', 'message', 'reply', 'note', 'edit'].includes(a.type)) return a.text;
    if (a.type === 'followup' && a.text.includes(': ')) return a.text.slice(a.text.indexOf(': ') + 2);
    return '';
  };
  let last = '';
  return (
    <section>
      <div className="section-head">
        <h3>History</h3>
        <div className="seg">{[['all', 'All'], ['talk', 'Calls and notes'], ['website', 'Website']].map(([k, l]) => <button type="button" key={k} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div>
      </div>
      <ol className="timeline">
        {rows.map((a) => {
          const day = istDay(a.at);
          const head = day !== last; last = day;
          return (
            <li key={a._id}>
              {head && <p className="tl-day">{fmtDate(a.at)}</p>}
              <span className={`tl-icon ${a.type}`}><Icon name={a.type === 'message' && a.data?.via === 'email' ? 'mail' : ICONS[a.type] || 'note'} size={15} /></span>
              <div><strong>{title(a)}</strong>{body(a) && <p>{body(a)}</p>}<small>{fmtTime(a.at)}{a.user ? ` · ${nameOf(a.user)}` : ''}</small></div>
            </li>
          );
        })}
      </ol>
      {!rows.length && <p className="muted">Nothing here yet.</p>}
    </section>
  );
}

/* ── The lead ───────────────────────────────────────────────────────────── */

const ANSWER_NAMES = { timeline: 'Wants to start', funding: 'How they will pay', outcome: 'Hoping for', score: 'Aptitude score', set: 'Aptitude test', other_phone: 'Another number', graduation_year: 'Graduation year', message: 'Their message' };

export default function LeadPanel({ id, queue, onClose, onOpen }) {
  const app = useApp();
  const nav = useNavigate();
  const { settings, me, users, nameOf } = app;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState('');
  const [note, setNote] = useState('');
  const [tag, setTag] = useState('');
  const [busy, save] = useSave();
  const panel = useRef(null);
  const canAssign = me.role !== 'sales';

  const load = () => { setError(''); api.get(`/leads/${id}`).then(setData).catch((e) => setError(e.message)); };
  useEffect(() => { setData(null); setSheet(''); setNote(''); setTag(''); load(); panel.current?.focus(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape' && !document.querySelector('.modal, .drop-panel')) onClose(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  const place = queue.indexOf(id);
  const next = place >= 0 ? queue[place + 1] : undefined;
  const prev = place > 0 ? queue[place - 1] : undefined;
  const change = async (work, done) => { const r = await save(work, done); if (r) { setData(r); leadChanged(); } return r; };
  const done = (r) => { setData(r); setSheet(''); };

  const lead = data?.lead;
  const answers = useMemo(() => {
    const out = {};
    for (const r of [...(lead?.registrations || [])].reverse()) for (const [k, v] of Object.entries(r.answers || {})) if (!(k in out) && v && ANSWER_NAMES[k]) out[k] = v;
    return Object.entries(out);
  }, [lead]);

  if (!lead) {
    return (
      <div className="panel-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <aside className="panel" ref={panel} tabIndex={-1}><div className="panel-top"><span className="grow" /><IconBtn icon="x" label="Close" onClick={onClose} /></div><div className="panel-scroll">{error ? <Problem text={error} retry={load} /> : <Loading rows={8} />}</div></aside>
      </div>
    );
  }
  const stage = settings.stages.find((s) => s.key === lead.stage);
  const open = !stage || stage.kind === 'open';
  const inStage = daysSince(lead.stageChangedAt);
  const deal = [...lead.payments].reverse().find((p) => p.course && p.status === 'PAID' && p.dealPrice > p.amount - p.refunded);
  const move = (key) => { if (key === lead.stage) return; if (needsDialog(settings, key)) setSheet(`stage:${key}`); else change(() => api.post(`/leads/${id}/stage`, { stage: key }), 'Stage changed'); };
  const task = data.tasks[0];

  return (
    <div className="panel-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="panel" aria-label={`Lead: ${lead.name}`} ref={panel} tabIndex={-1}>
        <div className="panel-top">
          {queue.length > 1 && place >= 0 && (
            <div className="queue"><IconBtn icon="left" label="Previous lead" disabled={!prev} onClick={() => onOpen(prev)} /><span>{place + 1} of {queue.length}</span><IconBtn icon="right" label="Next lead" disabled={!next} onClick={() => onOpen(next)} /></div>
          )}
          <span className="grow" />
          <IconBtn icon="edit" label="Edit details" onClick={() => setSheet('edit')} />
          <Drop className="icon-btn" title="More" align="right" label={<Icon name="more" />}>
            {(close) => (
              <div className="drop-list">
                <button type="button" className="drop-item" onClick={() => { close(); setSheet('payment'); }}><Icon name="rupee" size={16} /><span className="grow">Record a payment</span></button>
                {canAssign && <button type="button" className="drop-item" onClick={() => { close(); setSheet('merge'); }}><Icon name="link" size={16} /><span className="grow">Join with another record</span></button>}
                {me.role === 'admin' && <button type="button" className="drop-item bad" onClick={() => { close(); setSheet('delete'); }}><Icon name="trash" size={16} /><span className="grow">Delete lead</span></button>}
              </div>
            )}
          </Drop>
          <IconBtn icon="x" label="Close" onClick={onClose} />
        </div>

        <div className="panel-scroll">
          <div className="lead-head">
            <Avatar name={lead.name} size={52} />
            <div className="grow">
              <h2>{lead.name || 'No name'}</h2>
              <p>{[lead.city, lead.background, settings.courses.find((c) => c.key === lead.program)?.label].filter(Boolean).join(' · ') || 'Nothing more known yet'}</p>
            </div>
            <Heat score={lead.score} />
          </div>

          <div className="lead-actions">
            {lead.contactHidden ? <Btn icon="phone" disabled>Call</Btn>
              : <a className={`btn primary${lead.phone ? '' : ' off'}`} href={telLink(lead.phone)} onClick={() => setSheet('call')}><Icon name="phone" size={16} /><span>Call</span></a>}
            <Btn icon="whatsapp" disabled={lead.contactHidden || !waNumber(lead.phone)} onClick={() => setSheet('whatsapp')}>WhatsApp</Btn>
            <Btn icon="mail" disabled={lead.contactHidden || !lead.email} onClick={() => setSheet('email')}>Email</Btn>
            <Btn icon="check" onClick={() => setSheet('call')}>Log a call</Btn>
          </div>

          {lead.waInAt && <button type="button" className={`next-step chat-link${lead.waUnread ? ' new' : ''}`} onClick={() => nav(`/messages/chat/${id}`)}><Icon name="chat" /><span className="grow"><strong>{lead.waUnread ? `${lead.waUnread} new on WhatsApp` : 'WhatsApp chat'}</strong><small>{lead.waText || 'File'} · {ago(lead.waAt)}</small></span><Icon name="right" size={16} /></button>}
          {lead.contactHidden && <p className="muted"><Icon name="alert" size={16} />The phone and email are hidden because this lead is not assigned to you.</p>}
          {!lead.optIn && <p className="warn"><Icon name="alert" size={16} />Asked not to be messaged{lead.consentNote ? `: ${lead.consentNote}` : ''}{lead.consentAt ? ` · recorded ${ago(lead.consentAt)}` : ''}{lead.consentSource ? ` from ${lead.consentSource === 'website' ? 'the website' : lead.consentSource}` : ''}.</p>}
          {lead.paymentFailedAt && !lead.wonAt && <p className="warn"><Icon name="rupee" size={16} />A payment was started but not finished, {ago(lead.paymentFailedAt)}.</p>}
          {lead.lastContactedAt && lead.lastRegisteredAt > lead.lastContactedAt && <p className="good-note"><Icon name="star" size={16} />Signed up again {ago(lead.lastRegisteredAt)}, after the last contact.</p>}

          <section className="lead-state">
            <Field label="Stage">
              <select value={lead.stage} disabled={busy} style={{ '--c': stage?.color }} className="stage-select" onChange={(e) => move(e.target.value)}>
                {settings.stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
              <small className={open && stage?.stale && inStage > stage.stale ? 'late' : ''}>{inStage < 1 ? 'Since today' : `${inStage} day${inStage === 1 ? '' : 's'} here`}{lead.lostReason ? ` · ${lead.lostReason}` : ''}</small>
            </Field>
            <Field label="Owner">
              {canAssign ? (
                <select value={lead.owner || ''} disabled={busy} onChange={(e) => change(() => api.post(`/leads/${id}/assign`, { owner: e.target.value }), 'Owner changed')}>
                  <option value="">Not assigned</option>
                  {lead.owner && !users.some((u) => u.id === lead.owner && u.active) && <option value={lead.owner}>{nameOf(lead.owner)}</option>}
                  {app.assignable.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              ) : <output>{nameOf(lead.owner) || 'Not assigned'}</output>}
              {lead.assignedAt && <small>Since {fmtDate(lead.assignedAt)}</small>}
            </Field>
          </section>

          {open && (
            <section className={`next-step${task && new Date(task.dueAt) < new Date() ? ' late' : ''}`}>
              <Icon name="clock" />
              <div className="grow"><strong>{task ? fmtWhen(task.dueAt) : 'No follow-up set'}</strong><small>{task ? task.note || `Next ${task.kind}` : 'Set one so this lead is not forgotten.'}</small></div>
              {task && <Btn onClick={() => change(async () => { await api.patch(`/tasks/${task._id}`, { done: true }); return api.get(`/leads/${id}`); }, 'Follow-up done')} busy={busy}>Done</Btn>}
              <Btn onClick={() => setSheet('followup')}>{task ? 'Change' : 'Set follow-up'}</Btn>
            </section>
          )}

          <section>
            <dl className="facts">
              <dt>Phone</dt><dd>{lead.phone || '–'}</dd>
              <dt>Email</dt><dd>{lead.email || '–'}</dd>
              {lead.college && <><dt>College</dt><dd>{lead.college}</dd></>}
              <dt>Came from</dt><dd>{[nice(lead.source), lead.utm_source && `via ${lead.utm_source}`].filter(Boolean).join(', ') || '–'}</dd>
              <dt>First seen</dt><dd>{fmtWhen(lead.createdAt)}</dd>
              <dt>Last contact</dt><dd>{lead.lastContactedAt ? `${fmtWhen(lead.lastContactedAt)}, ${lead.callCount} call${lead.callCount === 1 ? '' : 's'} so far` : 'Never'}</dd>
              {answers.map(([k, v]) => <div key={k} className="pair"><dt>{ANSWER_NAMES[k]}</dt><dd>{v}</dd></div>)}
              {(settings.fields || []).filter((f) => String(lead.custom?.[f.key] ?? '').trim()).map((f) => <div key={f.key} className="pair"><dt>{f.label}</dt><dd>{lead.custom[f.key]}</dd></div>)}
              {lead.attendedCount > 0 && <><dt>Webinars attended</dt><dd title={(lead.attended || []).map((a) => a.title).filter(Boolean).join(', ')}>{lead.attendedCount}{lead.attended?.length ? `, last ${fmtDate(lead.attended.at(-1).at)}` : ''}</dd></>}
              {lead.reportUrl?.startsWith('https://') && <><dt>Aptitude report</dt><dd><a href={lead.reportUrl} target="_blank" rel="noopener noreferrer">Open report</a></dd></>}
            </dl>
            <div className="tags">
              {lead.tags.map((t) => <span key={t} className="tag">{t}<button type="button" aria-label={`Remove ${t}`} onClick={() => change(() => api.patch(`/leads/${id}`, { tags: lead.tags.filter((x) => x !== t) }))}><Icon name="x" size={12} /></button></span>)}
              <form onSubmit={(e) => { e.preventDefault(); if (tag.trim()) change(() => api.patch(`/leads/${id}`, { tags: [...lead.tags, tag] })).then((r) => r && setTag('')); }}>
                <input list="tag-list" placeholder="Add a tag" aria-label="Add a tag" value={tag} onChange={(e) => setTag(e.target.value)} />
                <datalist id="tag-list">{settings.tags.filter((t) => !lead.tags.includes(t)).map((t) => <option key={t} value={t} />)}</datalist>
              </form>
            </div>
          </section>

          {lead.scoreParts.length > 0 && (
            <details className="fold"><summary>Why the score is {lead.score}</summary><ul className="plain">{lead.scoreParts.map((p) => <li key={p.why}><span>{p.why}</span><b>+{p.points}</b></li>)}</ul></details>
          )}
          {lead.payments.length > 0 && (
            <section>
              <div className="section-head"><h3>Payments</h3><strong>{rupees(lead.paidTotal)} received</strong></div>
              {deal && <p className="warn"><Icon name="rupee" size={16} />{rupees(deal.dealPrice - (deal.amount - deal.refunded))} still to come out of {rupees(deal.dealPrice)}.</p>}
              <ul className="plain">{lead.payments.map((p) => (
                <li key={p.orderId}>
                  <span>{settings.courses.find((c) => c.key === p.course)?.label || nice(p.program)}
                    <small>{[fmtDate(p.at), p.manual && `by hand · ${METHODS.find(([k]) => k === p.method)?.[1] || p.method}`, p.reference].filter(Boolean).join(' · ')}</small>
                    {p.sent?.map((s) => <small key={`${s.what}${s.at}`}>Emailed {fmtDate(s.at)}: {s.what}</small>)}
                  </span>
                  {p.manual && me.role === 'admin' && <IconBtn icon="trash" size={15} label="Remove this payment" onClick={() => setSheet(`unpay:${p.orderId}`)} />}
                  <b className={p.status === 'PAID' ? 'ok' : 'late'}>{rupees(p.amount)}<small>{p.status === 'PAID' ? (p.refunded ? `${rupees(p.refunded)} refunded` : 'Paid') : p.status === 'FAILED' ? 'Failed' : 'Not finished'}</small></b>
                </li>
              ))}</ul>
            </section>
          )}
          {lead.registrations.length > 0 && (
            <details className="fold"><summary>{lead.registrations.length} sign-up{lead.registrations.length === 1 ? '' : 's'} on the website</summary>
              <ul className="plain">{[...lead.registrations].reverse().map((r) => <li key={r.ref}><span>{r.label || nice(r.campaign || r.source)}<small>{[fmtDate(r.at), r.utm_source, r.checkout && 'checkout finished', r.file && 'got the PDF'].filter(Boolean).join(' · ')}</small></span></li>)}</ul>
            </details>
          )}

          {data.visits && (
            <details className="fold"><summary>{data.visits.views} page{data.visits.views === 1 ? '' : 's'} opened on the website</summary>
              <p className="muted">First came on {fmtWhen(data.visits.first.at)} to {data.visits.first.page}{data.visits.first.utm_source || data.visits.first.ad ? `, from ${data.visits.first.utm_source || `${data.visits.first.ad} ads`}` : ''}.</p>
              <ul className="plain">{data.visits.pages.map((p) => <li key={`${p.at}${p.path}`}><span>{p.title || p.path}<small>{p.path} · {fmtWhen(p.at)}</small></span>{p.read && <b>Read</b>}</li>)}</ul>
            </details>
          )}

          <form className="note-box" onSubmit={(e) => { e.preventDefault(); if (note.trim()) change(() => api.post(`/leads/${id}/note`, { text: note }), 'Note added').then((r) => r && setNote('')); }}>
            <textarea rows={2} placeholder="Write a note" aria-label="Write a note" value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="submit" className="btn" disabled={busy || !note.trim()}>Add note</button>
          </form>
          <Timeline activities={data.activities} />
        </div>
      </aside>

      {sheet === 'call' && <CallSheet lead={lead} hasNext={!!next} onClose={() => setSheet('')} onDone={(r, goNext) => { done(r); if (goNext && next) onOpen(next); }} />}
      {(sheet === 'whatsapp' || sheet === 'email') && <MessageSheet lead={lead} via={sheet} onClose={() => setSheet('')} onDone={done} />}
      {sheet === 'edit' && <EditSheet lead={lead} onClose={() => setSheet('')} onDone={done} />}
      {sheet === 'merge' && <MergeSheet lead={lead} onClose={() => setSheet('')} onDone={done} />}
      {sheet === 'payment' && <PaymentSheet lead={lead} onClose={() => setSheet('')} onDone={done} />}
      {sheet === 'followup' && <FollowUpSheet lead={lead} task={task} onClose={() => setSheet('')} onDone={done} />}
      {sheet.startsWith('stage:') && <StageDialog lead={lead} stage={sheet.slice(6)} onClose={() => setSheet('')} onDone={done} />}
      {sheet === 'delete' && (
        <Confirm title={`Delete ${lead.name || 'this lead'}?`} yes="Delete lead" danger busy={busy} onClose={() => setSheet('')} onYes={async () => {
          if (await save(() => api.post('/leads/bulk', { ids: [id], action: 'delete' }), 'Lead deleted')) { leadChanged(); onClose(); }
        }}><p>It disappears from every list and report. An admin can bring it back from Settings.</p></Confirm>
      )}
      {sheet.startsWith('unpay:') && (
        <Confirm title="Remove this payment?" yes="Remove payment" danger busy={busy} onClose={() => setSheet('')} onYes={async () => {
          const r = await save(() => api.del(`/leads/${id}/payment/${sheet.slice(6)}`), 'Payment removed');
          if (r) { leadChanged(); done(r); }
        }}><p>Use this only if it was recorded by mistake. The money comes back out of the reports, and the removal is kept in the lead’s history.</p></Confirm>
      )}
    </div>
  );
}

function FollowUpSheet({ lead, task, onClose, onDone }) {
  const [dueAt, setDueAt] = useState(task?.dueAt || at(1, 11).toISOString());
  const [note, setNote] = useState(task?.note || '');
  const [kind, setKind] = useState(task?.kind || 'call');
  const [busy, save] = useSave();
  return (
    <Modal title="Next follow-up" size="small" onClose={onClose} footer={(
      <><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!dueAt} onClick={async () => { const r = await save(() => api.post(`/leads/${lead._id}/followup`, { dueAt, note, kind }), 'Follow-up set'); if (r) { leadChanged(); onDone(r); } }}>Save follow-up</Btn></>
    )}>
      <div className="stack">
        <WhenPicker value={dueAt} onChange={setDueAt} />
        <Field label="How"><select value={kind} onChange={(e) => setKind(e.target.value)}>{[['call', 'Call'], ['whatsapp', 'WhatsApp'], ['meeting', 'Meeting'], ['email', 'Email'], ['other', 'Other']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="What for? (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Confirm the joining date" /></Field>
      </div>
    </Modal>
  );
}
