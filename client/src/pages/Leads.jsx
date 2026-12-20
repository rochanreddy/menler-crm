import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ago, api, daysSince, fmtDate, fmtShort, fmtWhen, istDay, leadChanged, nice, num, query, rupees, telLink } from '../lib.js';
import { Avatar, Btn, Choose, Confirm, Drop, Empty, Field, Heat, Icon, IconBtn, Loading, Modal, Problem, StagePill, useApp, useLoad, useSave } from '../ui.jsx';
import { StageDialog, needsDialog } from '../LeadPanel.jsx';

const FILTERS = ['q', 'stage', 'source', 'utm_source', 'campaign', 'owner', 'tag', 'program', 'dateField', 'from', 'to', 'followup', 'heat', 'paid', 'contact', 'stuck', 'lostReason', 'channel'];
const opt = (pairs) => pairs.map(([value, label]) => ({ value, label }));
const DATE_FIELDS = opt([['createdAt', 'Came in'], ['lastRegisteredAt', 'Last signed up'], ['assignedAt', 'Assigned'], ['lastContactedAt', 'Last contacted'], ['stageChangedAt', 'Stage changed'], ['wonAt', 'Won'], ['nextFollowUpAt', 'Follow-up due']]);

function useFilters() {
  const [params, setParams] = useSearchParams();
  const filters = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) || '']));
  const set = (patch) => setParams((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k);
    if (!('page' in patch)) n.delete('page');
    return n;
  }, { replace: true });
  return { params, filters, set, active: FILTERS.filter((k) => k !== 'dateField' && filters[k]).length };
}

/* ── Filter bar ─────────────────────────────────────────────────────────── */

function FilterBar({ filters, set, active }) {
  const { settings, users, me } = useApp();
  const { data: facets } = useLoad('/leads/facets', { on: ['lead-changed'] });
  const { data: views, reload } = useLoad('/views');
  const [naming, setNaming] = useState(false);
  const [q, setQ] = useState(filters.q);
  const [more, setMore] = useState(() => ['utm_source', 'tag', 'program', 'paid', 'lostReason', 'followup', 'stuck'].some((k) => filters[k]));
  const [, save] = useSave();
  const from = useRef(filters.q);
  useEffect(() => { if (filters.q !== from.current) { from.current = filters.q; setQ(filters.q); } }, [filters.q]);
  useEffect(() => {
    if (q === from.current) return undefined;
    const t = setTimeout(() => { from.current = q.trim(); set({ q: q.trim() }); }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const facet = (k) => (facets?.[k] || []).map((x) => ({ value: x.value, label: k === 'utm_source' || k === 'tag' ? x.value : nice(x.value), n: x.n })).filter((x) => !x.value.includes(','));
  const pick = (k, label, options, single) => <Choose key={k} label={label} options={options} single={single} value={filters[k]} onChange={(v) => set({ [k]: v })} />;
  const people = [{ value: 'none', label: 'Not assigned' }, ...users.filter((u) => me.role === 'admin' || u.inTeam).map((u) => ({ value: u.id, label: u.active ? u.name : `${u.name} (left)` }))];
  const apply = (v) => set(Object.fromEntries(FILTERS.map((k) => [k, v.filters?.[k] || ''])));
  const dates = filters.from || filters.to;
  const field = DATE_FIELDS.find((d) => d.value === (filters.dateField || 'createdAt')).label;

  return (
    <div className="filters">
      <input className="filter-search" type="search" placeholder="Filter by name, phone or email" aria-label="Filter by name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="chips">
        <Drop className="chip" label={<><Icon name="star" size={14} />Saved<Icon name="down" size={14} /></>} title="Saved filters">
          {(close) => (
            <div className="drop-list">
              {views?.views.map((v) => (
                <div key={v._id} className="drop-row">
                  <button type="button" className="drop-item" onClick={() => { apply(v); close(); }}><span className="grow">{v.name}</span>{v.shared && <em>Shared</em>}</button>
                  {(v.owner === me.id || me.role === 'admin') && <IconBtn icon="x" size={14} label={`Delete ${v.name}`} onClick={() => save(() => api.del(`/views/${v._id}`), 'Saved filter deleted').then(reload)} />}
                </div>
              ))}
              {views && !views.views.length && <p className="muted pad">Set some filters, then save them here.</p>}
              {active > 0 && <button type="button" className="drop-clear" onClick={() => { close(); setNaming(true); }}>Save these filters</button>}
            </div>
          )}
        </Drop>
        {pick('stage', 'Stage', settings.stages.map((s) => ({ value: s.key, label: s.label, color: s.color })))}
        {me.role !== 'sales' && pick('owner', 'Owner', people)}
        {pick('source', 'Source', facet('source'))}
        {pick('campaign', 'Campaign', facet('campaign'))}
        <Drop className={`chip${dates ? ' on' : ''}`} label={<><span className="chip-text">{dates ? `${field}: ${[filters.from, filters.to].map((d) => (d ? fmtShort(`${d}T12:00:00+05:30`) : '…')).join(' to ')}` : 'Date'}</span><Icon name="down" size={14} /></>} title="Date">
          <div className="pad stack">
            <Field label="Which date"><select value={filters.dateField || 'createdAt'} onChange={(e) => set({ dateField: e.target.value })}>{DATE_FIELDS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</select></Field>
            <div className="two"><Field label="From"><input type="date" value={filters.from} max={filters.to} onChange={(e) => set({ from: e.target.value })} /></Field><Field label="To"><input type="date" value={filters.to} min={filters.from} onChange={(e) => set({ to: e.target.value })} /></Field></div>
            {dates && <Btn onClick={() => set({ from: '', to: '', dateField: '' })}>Clear dates</Btn>}
          </div>
        </Drop>
        {pick('heat', 'Hot or cold', opt([['hot', 'Hot'], ['warm', 'Warm'], ['cold', 'Cold']]), true)}
        {pick('contact', 'Contacted', opt([['untouched', 'Not contacted yet'], ['touched', 'Contacted']]), true)}
        {more && (
          <>
            {pick('followup', 'Follow-up', opt([['overdue', 'Overdue'], ['today', 'Due today'], ['upcoming', 'Later'], ['none', 'None set']]), true)}
            {pick('paid', 'Payments', opt([['course', 'Paid for a course'], ['any', 'Paid anything'], ['failed', 'Payment not finished'], ['none', 'Paid nothing']]), true)}
            {pick('program', 'Course', settings.courses.map((c) => ({ value: c.key, label: c.label })))}
            {pick('utm_source', 'UTM source', facet('utm_source'))}
            {pick('tag', 'Tag', facet('tag'))}
            {pick('lostReason', 'Lost because', settings.lostReasons.map((r) => ({ value: r, label: r })))}
            <button type="button" className={`chip${filters.stuck ? ' on' : ''}`} aria-pressed={!!filters.stuck} onClick={() => set({ stuck: filters.stuck ? '' : '1' })}>Stuck</button>
          </>
        )}
        <button type="button" className="link" onClick={() => setMore(!more)}>{more ? 'Fewer filters' : 'More filters'}</button>
        {active > 0 && <button type="button" className="link" onClick={() => { from.current = ''; setQ(''); set(Object.fromEntries(FILTERS.map((k) => [k, '']))); }}>Clear all</button>}
      </div>
      {naming && <SaveView onClose={() => setNaming(false)} filters={filters} onDone={() => { setNaming(false); reload(); }} />}
    </div>
  );
}

function SaveView({ filters, onClose, onDone }) {
  const { me } = useApp();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, save] = useSave();
  return (
    <Modal title="Save these filters" size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!name.trim()} onClick={async () => { if (await save(() => api.post('/views', { name, shared, filters }), 'Filters saved')) onDone(); }}>Save filters</Btn></>}>
      <div className="stack">
        <Field label="Name"><input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Hot leads from Facebook" /></Field>
        {me.role !== 'sales' && <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />Show to everyone</label>}
      </div>
    </Modal>
  );
}

/* ── Adding one by hand ─────────────────────────────────────────────────── */

function AddLead({ onClose }) {
  const { settings, me, assignable, openLead } = useApp();
  const [v, set] = useState({ source: 'referral' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const f = (k) => ({ value: v[k] || '', onChange: (e) => set({ ...v, [k]: e.target.value }) });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { const r = await api.post('/leads', v); leadChanged(); onClose(); openLead(r.lead._id); } catch (x) { setError(x); setBusy(false); }
  };
  return (
    <Modal title="Add a lead" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><button type="submit" form="add-lead" className="btn primary" disabled={busy}>Add lead</button></>}>
      <form id="add-lead" className="form-grid" onSubmit={submit}>
        <Field label="Name"><input required autoFocus {...f('name')} /></Field>
        <Field label="Phone"><input type="tel" {...f('phone')} /></Field>
        <Field label="Email"><input type="email" {...f('email')} /></Field>
        <Field label="City"><input {...f('city')} /></Field>
        <Field label="Course of interest"><select {...f('program')}><option value="">Not known yet</option>{settings.courses.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
        <Field label="Where they came from"><select {...f('source')}>{[['referral', 'Referral'], ['walk-in', 'Walk-in'], ['incoming-call', 'Incoming call'], ['instagram-dm', 'Instagram message'], ['linkedin', 'LinkedIn'], ['event', 'Event'], ['added-by-hand', 'Other']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {me.role !== 'sales' && <Field label="Owner"><select {...f('owner')}><option value="">Not assigned</option>{assignable.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>}
        <Field label="Note" wide><textarea rows={2} {...f('note')} /></Field>
        {error && <p className="problem wide" role="alert"><span>{error.message}</span>{error.data?.leadId && <Btn onClick={() => { onClose(); openLead(error.data.leadId); }}>Open it</Btn>}</p>}
      </form>
    </Modal>
  );
}

/* ── Working on many at once ────────────────────────────────────────────── */

function BulkBar({ picked, all, total, filters, onAll, onClear }) {
  const { settings, me, assignable } = useApp();
  const [sheet, setSheet] = useState('');
  const [v, set] = useState({});
  const [busy, save] = useSave();
  const n = all ? total : picked.length;
  const run = async (action, value) => {
    const r = await save(() => api.post('/leads/bulk', { ...(all ? { filters } : { ids: picked }), action, value }));
    if (r) { setSheet(''); onClear(); leadChanged(); }
    return r;
  };
  const { toast } = useApp();
  const go = async (action, value, verb) => { const r = await run(action, value); if (r) toast(`${num(r.changed)} ${r.changed === 1 ? 'lead' : 'leads'} ${verb}`); };
  const open = (s) => { set({}); setSheet(s); };
  const kind = settings.stages.find((s) => s.key === v.stage)?.kind;
  const foot = (label, ok, fn) => <><Btn onClick={() => setSheet('')}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!ok} onClick={fn}>{label}</Btn></>;
  return (
    <div className="bulk" role="region" aria-label="Selected leads">
      <strong>{num(n)} selected</strong>
      {!all && picked.length < total && <button type="button" className="link" onClick={onAll}>Select all {num(total)}</button>}
      <span className="grow" />
      <Btn icon="user" onClick={() => open('assign')}>Assign</Btn>
      <Btn icon="flag" onClick={() => open('stage')}>Stage</Btn>
      <Btn icon="plus" onClick={() => open('tag')}>Tag</Btn>
      {me.role === 'admin' && <IconBtn icon="trash" label="Delete" onClick={() => open('delete')} />}
      <IconBtn icon="x" label="Clear selection" onClick={onClear} />

      {sheet === 'assign' && (
        <Modal title={`Assign ${num(n)} ${n === 1 ? 'lead' : 'leads'}`} size="small" onClose={() => setSheet('')} footer={foot('Assign', v.people?.length || v.none, () => (v.none ? go('assign', 'none', 'moved to unassigned') : v.people.length === 1 ? go('assign', v.people[0], 'assigned') : go('share', v.people, 'shared out')))}>
          <p className="muted">Choose one person, or several to split the leads equally between them.</p>
          <div className="pick-list">
            {assignable.map((u) => <label key={u.id} className="check"><input type="checkbox" checked={!!v.people?.includes(u.id)} onChange={(e) => set({ people: e.target.checked ? [...(v.people || []), u.id] : v.people.filter((x) => x !== u.id) })} /><Avatar name={u.name} size={26} />{u.name}{v.people?.includes(u.id) && <em>{num(Math.ceil((n - v.people.indexOf(u.id)) / v.people.length))}</em>}</label>)}
            <label className="check"><input type="checkbox" checked={!!v.none} onChange={(e) => set({ none: e.target.checked })} />Nobody (take them back)</label>
          </div>
        </Modal>
      )}
      {sheet === 'stage' && (
        <Modal title={`Move ${num(n)} ${n === 1 ? 'lead' : 'leads'}`} size="small" onClose={() => setSheet('')} footer={foot('Move', v.stage && (kind !== 'lost' || v.lostReason), () => go('stage', v, 'moved'))}>
          <div className="stack">
            <Field label="Stage"><select value={v.stage || ''} onChange={(e) => set({ stage: e.target.value })}><option value="">Choose a stage</option>{settings.stages.filter((s) => s.kind !== 'won').map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>
            {kind === 'lost' && <Field label="Why were they lost?"><select value={v.lostReason || ''} onChange={(e) => set({ ...v, lostReason: e.target.value })}><option value="">Choose a reason</option>{settings.lostReasons.map((r) => <option key={r}>{r}</option>)}</select></Field>}
          </div>
        </Modal>
      )}
      {sheet === 'tag' && (
        <Modal title={`Tag ${num(n)} ${n === 1 ? 'lead' : 'leads'}`} size="small" onClose={() => setSheet('')} footer={<><Btn onClick={() => go('untag', v.tag, 'untagged')} disabled={!v.tag?.trim()} busy={busy}>Remove tag</Btn><Btn kind="primary" busy={busy} disabled={!v.tag?.trim()} onClick={() => go('tag', v.tag, 'tagged')}>Add tag</Btn></>}>
          <Field label="Tag"><input autoFocus list="bulk-tags" value={v.tag || ''} onChange={(e) => set({ tag: e.target.value })} /></Field>
          <datalist id="bulk-tags">{settings.tags.map((t) => <option key={t} value={t} />)}</datalist>
        </Modal>
      )}
      {sheet === 'delete' && <Confirm title={`Delete ${num(n)} ${n === 1 ? 'lead' : 'leads'}?`} yes={`Delete ${num(n)} ${n === 1 ? 'lead' : 'leads'}`} danger busy={busy} onClose={() => setSheet('')} onYes={() => go('delete', null, 'deleted')}><p>They disappear from every list and report. An admin can bring them back from Settings.</p></Confirm>}
    </div>
  );
}

/* ── List ───────────────────────────────────────────────────────────────── */

const COLUMNS = [['name', 'Name'], [null, 'Phone'], ['stage', 'Stage'], ['owner', 'Owner'], ['score', 'Score'], ['nextFollowUpAt', 'Follow-up'], [null, 'Came from'], ['createdAt', 'Came in'], ['lastContactedAt', 'Last contact'], ['paidTotal', 'Paid']];

function List({ filters, params, set, active }) {
  const { me, openLead, nameOf } = useApp();
  const page = Number(params.get('page')) || 1;
  const sort = params.get('sort') || 'createdAt';
  const dir = params.get('dir') || (sort === 'name' || sort === 'nextFollowUpAt' ? 'asc' : 'desc');
  const { data, error, loading, reload } = useLoad(`/leads?${query({ ...filters, page, sort, dir, limit: 50 })}`, { on: ['lead-changed'] });
  const [picked, setPicked] = useState([]);
  const [all, setAll] = useState(false);
  const key = JSON.stringify(filters);
  useEffect(() => { setPicked([]); setAll(false); }, [key, page]);
  if (!data) return error ? <Problem text={error} retry={reload} /> : <Loading rows={10} />;
  const many = me.role !== 'sales';
  const ids = data.leads.map((l) => l._id);
  const toggle = (id) => { setAll(false); setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); };
  const on = (id) => all || picked.includes(id);
  const pages = Math.ceil(data.total / data.limit);
  if (!data.total) return <section className="card"><Empty title={active ? 'No leads match these filters' : 'No leads yet'}>{active ? 'Remove a filter to see more.' : me.role === 'sales' ? 'Leads show up here once your admin assigns them to you.' : 'New sign-ups on the website show up here by themselves.'}</Empty></section>;
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      <div className={`table-wrap tall${loading ? ' busy' : ''}`}>
        <table className="leads">
          <thead>
            <tr>
              {many && <th className="tick-cell"><input type="checkbox" aria-label="Select this page" checked={ids.every(on)} onChange={(e) => { setAll(false); setPicked(e.target.checked ? ids : []); }} /></th>}
              {COLUMNS.filter(([, l]) => many || l !== 'Owner').map(([k, label]) => (
                <th key={label} className={label === 'Name' ? 'c-name' : undefined} aria-sort={k === sort ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {k && k !== 'owner' ? <button type="button" onClick={() => set({ sort: k, dir: k === sort ? (dir === 'asc' ? 'desc' : 'asc') : '' })}>{label}{k === sort && <Icon name={dir === 'asc' ? 'up' : 'down'} size={13} />}</button> : label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.leads.map((l) => (
              <tr key={l._id} className={on(l._id) ? 'on' : ''} onClick={(e) => { if (!e.target.closest('a,button,input')) openLead(l._id, ids); }}>
                {many && <td className="tick-cell"><input type="checkbox" aria-label={`Select ${l.name}`} checked={on(l._id)} onChange={() => toggle(l._id)} /></td>}
                <td className="c-name"><div className="who"><Avatar name={l.name} size={34} /><span><button type="button" className="name" onClick={() => openLead(l._id, ids)}>{l.name || 'No name'}</button><small>{l.email}</small></span></div></td>
                <td className="c-phone">{l.phone ? <a href={telLink(l.phone)} onClick={() => openLead(l._id, ids)}>{l.phone}</a> : '–'}</td>
                <td className="c-stage"><StagePill stage={l.stage} /></td>
                {many && <td className="c-owner">{l.owner ? nameOf(l.owner) : <span className="late">Not assigned</span>}</td>}
                <td className="c-score"><Heat score={l.score} /></td>
                <td className={`c-follow${l.nextFollowUpAt && new Date(l.nextFollowUpAt) < new Date() ? ' late' : ''}`}>{l.nextFollowUpAt ? fmtWhen(l.nextFollowUpAt) : '–'}</td>
                <td className="c-from"><span>{nice(l.campaigns[l.campaigns.length - 1] || l.source)}</span><small>{l.utm_source}</small></td>
                <td className="c-date" title={fmtWhen(l.createdAt)}>{fmtDate(l.createdAt)}</td>
                <td className="c-date">{l.lastContactedAt ? ago(l.lastContactedAt) : <span className="muted">Never</span>}</td>
                <td className="c-paid">{l.paidTotal > 0 ? rupees(l.paidTotal) : l.paymentFailedAt ? <span className="late">Not finished</span> : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pager"><span>{num((page - 1) * data.limit + 1)} to {num(Math.min(page * data.limit, data.total))} of {num(data.total)}</span><IconBtn icon="left" label="Previous page" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })} /><IconBtn icon="right" label="Next page" disabled={page >= pages} onClick={() => set({ page: String(page + 1) })} /></div>
      {(picked.length > 0 || all) && <BulkBar picked={picked} all={all} total={data.total} filters={filters} onAll={() => setAll(true)} onClear={() => { setPicked([]); setAll(false); }} />}
    </>
  );
}

/* ── Board ──────────────────────────────────────────────────────────────── */

function Board({ filters }) {
  const { settings, openLead, nameOf, me, toast } = useApp();
  const [per, setPer] = useState(20);
  const { data, error, loading, reload } = useLoad(`/leads/board?${query({ ...filters, per })}`, { on: ['lead-changed'] });
  const [over, setOver] = useState('');
  const [ask, setAsk] = useState(null);
  const held = useRef(null);
  if (!data) return error ? <Problem text={error} retry={reload} /> : <Loading rows={8} />;
  const drop = async (stage) => {
    const lead = held.current;
    setOver(''); held.current = null;
    if (!lead || lead.stage === stage) return;
    if (needsDialog(settings, stage)) { setAsk({ lead, stage }); return; }
    try { await api.post(`/leads/${lead._id}/stage`, { stage }); toast('Stage changed'); } catch (e) { toast(e.message, 'bad'); }
    leadChanged();
  };
  return (
    <>
      <div className={`board${loading ? ' busy' : ''}`}>
        {data.columns.map((c) => {
          const s = settings.stages.find((x) => x.key === c.key);
          const ids = c.leads.map((l) => l._id);
          return (
            <section key={c.key} className={`column${over === c.key ? ' over' : ''}`} style={{ '--c': s.color }}
              onDragOver={(e) => { e.preventDefault(); if (over !== c.key) setOver(c.key); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(''); }} onDrop={(e) => { e.preventDefault(); drop(c.key); }}>
              <header><h2>{s.label}</h2><span>{num(c.count)}</span></header>
              <div className="cards">
                {c.leads.map((l) => {
                  const days = daysSince(l.stageChangedAt);
                  return (
                    <button type="button" key={l._id} className="lead-card" draggable onDragStart={(e) => { held.current = l; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', l.name); }} onClick={() => openLead(l._id, ids)}>
                      <span className="lc-top"><strong>{l.name || l.phone}</strong><Heat score={l.score} /></span>
                      <span>{l.phone || l.email}</span>
                      <span className="lc-from">{nice(l.campaigns[l.campaigns.length - 1] || l.source)}</span>
                      <span className="lc-foot"><span className={s.stale && days > s.stale ? 'late' : ''}>{days}d here</span>{l.nextFollowUpAt && <span className={new Date(l.nextFollowUpAt) < new Date() ? 'late' : ''}><Icon name="clock" size={12} />{fmtWhen(l.nextFollowUpAt)}</span>}{me.role !== 'sales' && <span className="lc-owner">{nameOf(l.owner) || 'Not assigned'}</span>}</span>
                    </button>
                  );
                })}
                {c.count > c.leads.length && <button type="button" className="link pad" onClick={() => setPer(Math.min(100, per + 20))} disabled={per >= 100}>{per >= 100 ? `${num(c.count - c.leads.length)} more in the list view` : 'Show more'}</button>}
                {!c.count && <p className="muted pad">No leads</p>}
              </div>
            </section>
          );
        })}
      </div>
      {ask && <StageDialog lead={ask.lead} stage={ask.stage} onClose={() => setAsk(null)} onDone={() => setAsk(null)} />}
    </>
  );
}

export default function Leads() {
  const { me } = useApp();
  const { params, filters, set, active } = useFilters();
  const [adding, setAdding] = useState(false);
  const [busy, save] = useSave();
  const board = params.get('view') === 'board';
  return (
    <>
      <div className="page-head">
        <h1>Leads</h1>
        <div className="seg" role="group" aria-label="View"><button type="button" aria-pressed={!board} onClick={() => set({ view: '' })}>List</button><button type="button" aria-pressed={board} onClick={() => set({ view: 'board' })}>Pipeline</button></div>
        <span className="grow" />
        {me.role === 'admin' && <Btn icon="download" busy={busy} onClick={() => save(() => api.download(`/leads/export?${query(filters)}`, `menler-leads-${istDay()}.csv`), 'Download ready')}>Export</Btn>}
        <Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>Add lead</Btn>
      </div>
      <FilterBar filters={filters} set={set} active={active} />
      {board ? <Board filters={filters} /> : <List filters={filters} params={params} set={set} active={active} />}
      {adding && <AddLead onClose={() => setAdding(false)} />}
    </>
  );
}
