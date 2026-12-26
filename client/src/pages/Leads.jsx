import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { addDays, ago, api, dayLabel, dayValue, daysSince, fmtDate, fmtShort, fmtWhen, istDay, leadChanged, nice, num, query, relative, rupees, telLink } from '../lib.js';
import { Avatar, Btn, Choose, Confirm, Drop, Empty, Field, Heat, Icon, IconBtn, Modal, Problem, Sk, Skeleton, StagePill, useApp, useLoad, useSave } from '../ui.jsx';
import { readFilter } from '../filterText.js';
import { StageDialog, needsDialog } from '../LeadPanel.jsx';
import MoreFilter, { countMore, sayMore } from '../MoreFilter.jsx';

const FILTERS = ['q', 'stage', 'source', 'utm_source', 'campaign', 'owner', 'tag', 'program', 'dateField', 'from', 'to', 'followup', 'heat', 'paid', 'contact', 'stuck', 'lostReason', 'channel', 'origin', 'work', 'city', 'college', 'start', 'funding', 'signups', 'calls', 'test', 'reach', 'utm_campaign', 'more'];
const MORE = ['more', 'source', 'signups', 'utm_source', 'utm_campaign', 'tag', 'paid', 'lostReason', 'followup', 'stuck', 'college', 'funding', 'calls', 'test', 'reach'];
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

/* ── Where they came from ───────────────────────────────────────────────── */

const ORIGINS = [['', 'All leads'], ['website', 'menler.in'], ['meta', 'Meta ads'], ['google', 'Google ads'], ['other', 'Other sources']];
const ORIGIN_HELP = {
  website: 'Signed up on menler.in without clicking an ad: direct visits, WhatsApp, colleges and shared links.',
  meta: 'Came from a paid Facebook or Instagram ad.',
  google: 'Came from a paid Google or YouTube ad.',
  other: 'Other ads, imported files, other tools and leads added by hand.',
};

function OriginSwitch({ filters, set }) {
  const { data } = useLoad(`/leads/origins?${query({ ...filters, origin: '' })}`, { on: ['lead-changed'] });
  return (
    <div className="origin">
      <div className="seg" role="group" aria-label="Where leads came from">
        {ORIGINS.map(([k, label]) => <button key={k} type="button" aria-pressed={filters.origin === k} title={ORIGIN_HELP[k]} onClick={() => set({ origin: k })}>{label}{data && <span>{num(data.origins[k])}</span>}</button>)}
      </div>
      {ORIGIN_HELP[filters.origin] && <small className="muted">{ORIGIN_HELP[filters.origin]}</small>}
    </div>
  );
}

/* ── Filter bar ─────────────────────────────────────────────────────────── */

const EXAMPLES = ['students from Hyderabad last 7 days not assigned', 'working professionals who want to start immediately', 'Meta ads in Bangalore, not contacted', 'signed up more than once, took the aptitude test', 'portfolio campaign from 1 July to 31 July', 'hot and warm, payment not finished'];

/** Type a filter in plain words and press Enter. It replaces the filters that are set. */
function WriteFilter({ ctx, filters, set }) {
  const [text, setText] = useState('');
  const [read, setRead] = useState(null);
  const now = JSON.stringify(Object.fromEntries(FILTERS.map((k) => [k, filters[k]])));
  const run = (t) => {
    const r = readFilter(t, ctx);
    const next = Object.fromEntries(FILTERS.map((k) => [k, r.filters[k] || '']));
    // "Not" cannot be done, and leaving it out would show exactly the wrong people.
    const apply = t.trim() && !r.negative && r.understood.length > 0;
    if (apply || !t.trim()) set(next);
    setRead(t.trim() ? { ...r, applied: apply ? JSON.stringify(next) : now, apply } : null);
  };
  const r = read && read.applied === now ? read : null; // gone once a filter is changed another way
  return (
    <>
      <form className="write" role="search" onSubmit={(e) => { e.preventDefault(); run(text); }}>
        <input type="text" enterKeyHint="go" aria-label="Write a filter in your own words" placeholder="Write a filter: students from Hyderabad last 7 days" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn" disabled={!ctx.ready}>{ctx.ready ? 'Apply' : 'Loading…'}</button>
        <Drop className="chip" align="right" label="Examples" title="Examples of filters you can write">
          {(close) => <div className="drop-list">{EXAMPLES.map((x) => <button key={x} type="button" className="drop-item" onClick={() => { setText(x); run(x); close(); }}><span className="grow">{x}</span></button>)}<p className="muted pad">Use any profession, city, college, campaign, course, stage, date, owner or source.</p></div>}
        </Drop>
      </form>
      {r && (
        <p className="read" role="status">
          {r.negative ? <span className="late">Leaving people out with “not” or “except” does not work here, so nothing was changed. Write who you do want to see.</span> : (
            <>
              {r.apply && <span>Showing: <b>{r.understood.join(' · ')}</b></span>}
              {r.unknown.length > 0 && <span className="late">{r.apply ? 'Left out, not understood' : 'Not understood'}: “{r.unknown.join(' ')}”.</span>}
              {r.unknown.length > 0 && !filters.q && <button type="button" className="link" onClick={() => { set({ q: r.unknown.join(' ') }); }}>Look for a person called “{r.unknown.join(' ')}”</button>}
            </>
          )}
        </p>
      )}
    </>
  );
}

function FilterBar({ filters, set, active, views, onSave, onDelete }) {
  const { settings, users, me } = useApp();
  const { data: facets, error: facetsError } = useLoad('/leads/facets', { on: ['lead-changed'] });
  const [q, setQ] = useState(filters.q);
  const [more, setMore] = useState(() => MORE.some((k) => filters[k]));
  const [finer, setFiner] = useState(false);
  const from = useRef(filters.q);
  useEffect(() => { if (filters.q !== from.current) { from.current = filters.q; setQ(filters.q); } }, [filters.q]);
  useEffect(() => {
    if (q === from.current) return undefined;
    const t = setTimeout(() => { from.current = q.trim(); set({ q: q.trim() }); }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const facet = (k) => (facets?.[k] || []).map((x) => ({ value: x.value, label: x.label || (['utm_source', 'utm_campaign', 'tag', 'start', 'funding'].includes(k) ? x.value : nice(x.value)), n: x.n })).filter((x) => !x.value.includes(','));
  const pick = (k, label, options, single) => <Choose key={k} label={label} options={options} single={single} value={filters[k]} onChange={(v) => set({ [k]: v })} />;
  const people = [{ value: 'none', label: 'Not assigned' }, ...users.filter((u) => me.role === 'admin' || u.inTeam).map((u) => ({ value: u.id, label: u.active ? u.name : `${u.name} (left)` }))];
  const apply = (v) => set(Object.fromEntries(FILTERS.map((k) => [k, v.filters?.[k] || ''])));
  const dates = filters.from || filters.to;
  const field = DATE_FIELDS.find((d) => d.value === (filters.dateField || 'createdAt')).label;

  const today = istDay();
  // Counted from today, not written out as a date: a saved filter has to still
  // mean "the last 7 days" when it is opened again next month.
  const since = (ago) => ({ from: ago, to: 'today', dateField: '' });
  const came = (ago) => filters.from === ago && filters.to === 'today' && (filters.dateField || 'createdAt') === 'createdAt';
  // One tap on, one tap off. They add up with each other and with every filter below.
  const quick = [
    ...(me.role === 'sales' ? [] : [['Not assigned', filters.owner === 'none', { owner: 'none' }, { owner: '' }]]),
    ['Today', came('today'), since('today'), { from: '', to: '' }],
    ['Last 7 days', came('-6d'), since('-6d'), { from: '', to: '' }],
    ['Last 30 days', came('-29d'), since('-29d'), { from: '', to: '' }],
    ['Not contacted', filters.contact === 'untouched', { contact: 'untouched' }, { contact: '' }],
    ['Hot and warm', filters.heat === 'hotwarm', { heat: 'hotwarm' }, { heat: '' }],
    ['Payment not finished', filters.paid === 'failed', { paid: 'failed' }, { paid: '' }],
  ];

  return (
    <div className="filters">
      <div className="filter-top">
        <input className="filter-search" type="search" placeholder="Filter by name, phone or email" aria-label="Filter by name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <WriteFilter ctx={{ settings, facets: facets || {}, users: users.filter((u) => me.role === 'admin' || u.inTeam), ready: !!facets || !!facetsError }} filters={filters} set={set} />
        <div className="chips quick" role="group" aria-label="Quick filters">{quick.map(([label, on, yes, no]) => <button key={label} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => set(on ? no : yes)}>{on && <Icon name="check" size={13} />}{label}</button>)}</div>
      </div>
      <div className="chips">
        {/* The way in on a narrow screen; the board beside the list replaces it on a wide one. */}
        <span className="saved-chip">
        <Drop className="chip" label={<><Icon name="star" size={14} />Saved<Icon name="down" size={14} /></>} title="Saved filters">
          {(close) => (
            <div className="drop-list">
              {views?.views.map((v) => (
                <div key={v._id} className="drop-row">
                  <button type="button" className="drop-item" onClick={() => { apply(v); close(); }}><span className="grow">{v.name}</span>{v.shared && <em>Shared</em>}</button>
                  {(v.owner === me.id || me.role === 'admin') && <IconBtn icon="x" size={14} label={`Delete ${v.name}`} onClick={() => { close(); onDelete(v); }} />}
                </div>
              ))}
              {views && !views.views.length && <p className="muted pad">Set some filters, then save them here.</p>}
              {active > 0 && <button type="button" className="drop-clear" onClick={() => { close(); onSave(); }}>Save these filters</button>}
            </div>
          )}
        </Drop>
        </span>
        {pick('stage', 'Stage', settings.stages.map((s) => ({ value: s.key, label: s.label, color: s.color })))}
        {me.role !== 'sales' && pick('owner', 'Owner', people)}
        {pick('campaign', 'Campaign', facet('campaign'))}
        {pick('program', 'Course', settings.courses.map((c) => ({ value: c.key, label: c.label })))}
        {pick('work', 'Profession', opt([['student', 'Student'], ['graduate', 'Graduate'], ['tech', 'Working, tech'], ['professional', 'Working, non-tech'], ['owner', 'Business owner or freelancer'], ['other', 'Other'], ['unknown', 'Not given']]))}
        {pick('city', 'City', facet('city'))}
        {pick('start', 'Wants to start', facet('start'))}
        <Drop className={`chip${dates ? ' on' : ''}`} label={<><span className="chip-text">{dates ? `${field}: ${[filters.from, filters.to].map(dayLabel).join(' to ')}` : 'Date'}</span><Icon name="down" size={14} /></>} title="Date">
          <div className="pad stack">
            <Field label="Which date"><select value={filters.dateField || 'createdAt'} onChange={(e) => set({ dateField: e.target.value })}>{DATE_FIELDS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</select></Field>
            <div className="two"><Field label="From"><input type="date" value={dayValue(filters.from)} max={dayValue(filters.to)} onChange={(e) => set({ from: e.target.value })} /></Field><Field label="To"><input type="date" value={dayValue(filters.to)} min={dayValue(filters.from)} onChange={(e) => set({ to: e.target.value })} /></Field></div>
            {relative(filters.from) || relative(filters.to) ? <p className="muted">Counted from today, so a saved filter keeps meaning the same thing later.</p> : null}
            {dates && <Btn onClick={() => set({ from: '', to: '', dateField: '' })}>Clear dates</Btn>}
          </div>
        </Drop>
        {more && (
          <>
            {pick('source', 'Source', facet('source'))}
            {pick('heat', 'Hot or cold', opt([['hotwarm', 'Hot and warm'], ['hot', 'Hot'], ['warm', 'Warm'], ['cold', 'Cold']]), true)}
            {pick('signups', 'Signed up', opt([['1', 'Once'], ['2', '2 or more times'], ['3', '3 or more times']]), true)}
            {pick('contact', 'Contacted', opt([['untouched', 'Not contacted yet'], ['touched', 'Contacted']]), true)}
            {pick('followup', 'Follow-up', opt([['overdue', 'Overdue'], ['today', 'Due today'], ['upcoming', 'Later'], ['none', 'None set']]), true)}
            {pick('paid', 'Payments', opt([['course', 'Paid for a course'], ['any', 'Paid anything'], ['failed', 'Payment not finished'], ['none', 'Paid nothing']]), true)}
            {pick('funding', 'How they will pay', facet('funding'))}
            {pick('college', 'College', facet('college'))}
            {pick('test', 'Aptitude test', opt([['yes', 'Took the test'], ['no', 'Did not take it']]), true)}
            {pick('calls', 'Calls made', opt([['0', 'None'], ['1', '1 or 2'], ['3', '3 or more']]), true)}
            {pick('reach', 'Reach them by', opt([['phone', 'Has a phone number'], ['email', 'Email only'], ['abroad', 'Number outside India']]), true)}
            {pick('utm_campaign', 'Ad or message name', facet('utm_campaign'))}
            {pick('utm_source', 'UTM source', facet('utm_source'))}
            {pick('tag', 'Tag', facet('tag'))}
            {pick('lostReason', 'Lost because', settings.lostReasons.map((r) => ({ value: r, label: r })))}
            <button type="button" className={`chip${filters.stuck ? ' on' : ''}`} aria-pressed={!!filters.stuck} onClick={() => set({ stuck: filters.stuck ? '' : '1' })}>Stuck</button>
            <button type="button" className={`chip${filters.more ? ' on' : ''}`} title={filters.more ? sayMore(filters.more, settings) : 'Contains, is not, is empty, at least'} onClick={() => setFiner(true)}>{filters.more ? `Conditions: ${countMore(filters.more)}` : 'Conditions'}</button>
          </>
        )}
        <button type="button" className="link" onClick={() => setMore(!more)}>{more ? 'Fewer filters' : 'More filters'}</button>
        {active > 0 && <button type="button" className="link" onClick={onSave}><Icon name="star" size={13} />Save this filter</button>}
        {active > 0 && <button type="button" className="link" onClick={() => { from.current = ''; setQ(''); set(Object.fromEntries(FILTERS.map((k) => [k, '']))); }}>Clear all</button>}
      </div>
      {finer && <MoreFilter value={filters.more} onChange={(more) => set({ more })} onClose={() => setFiner(false)} />}
    </div>
  );
}

/* ── The saved-filter board beside the list ─────────────────────────────── */

const SHUT = 'menler-crm-saved-shut';

/** True when the list is showing exactly what this saved filter asks for. */
const showing = (view, filters) => FILTERS.every((k) => (view.filters?.[k] || '') === (filters[k] || ''));

function SavedBoard({ filters, set, active, views, reload, onSave, onDelete }) {
  const { me } = useApp();
  const [shut, setShut] = useState(() => localStorage.getItem(SHUT) === '1');
  const shutter = (v) => { setShut(v); localStorage.setItem(SHUT, v ? '1' : '0'); };
  const clear = () => set(Object.fromEntries(FILTERS.map((k) => [k, ''])));
  const apply = (v) => set(Object.fromEntries(FILTERS.map((k) => [k, v.filters?.[k] || ''])));
  const rows = views?.views || [];
  const mine = rows.filter((v) => v.owner === me.id);
  const theirs = rows.filter((v) => v.owner !== me.id);

  if (shut) {
    return (
      <div className="saved-shut">
        <button type="button" className="icon-btn" title="Show saved filters" aria-label="Show saved filters" onClick={() => shutter(false)}><Icon name="star" size={17} /></button>
      </div>
    );
  }
  const group = (title, list) => list.length > 0 && (
    <>
      <p className="saved-group">{title}</p>
      {list.map((v) => (
        <div key={v._id} className={`saved-row${showing(v, filters) ? ' on' : ''}`}>
          <button type="button" className="saved-item" aria-pressed={showing(v, filters)} onClick={() => apply(v)}>
            <span className="grow">{v.name}</span>
            {v.shared && <em>Shared</em>}
          </button>
          {(v.owner === me.id || me.role === 'admin') && (
            <IconBtn icon="x" size={14} label={`Delete ${v.name}`} onClick={() => onDelete(v)} />
          )}
        </div>
      ))}
    </>
  );
  return (
    <aside className="saved-board" aria-label="Saved filters">
      <div className="saved-head">
        <h2>Saved filters<span>{rows.length}</span></h2>
        <IconBtn icon="left" size={16} label="Hide saved filters" onClick={() => shutter(true)} />
      </div>
      <Btn icon="star" kind={active > 0 ? 'primary' : undefined} disabled={!active} onClick={onSave}>{active > 0 ? 'Save this filter' : 'Set a filter to save'}</Btn>
      <div className="saved-list">
        <div className={`saved-row${active === 0 ? ' on' : ''}`}>
          <button type="button" className="saved-item" aria-pressed={active === 0} onClick={clear}><span className="grow">All leads</span></button>
        </div>
        {group('Mine', mine)}
        {group(me.role === 'sales' ? 'Shared with me' : 'Shared with the team', theirs)}
        {views && !rows.length && <p className="muted pad">Nothing saved yet. Set some filters on the right, then save them here to come back to in one click.</p>}
      </div>
    </aside>
  );
}

function SaveView({ filters, onClose, onDone }) {
  const { me } = useApp();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, save] = useSave();
  const fixed = (filters.from || filters.to) && !relative(filters.from) && !relative(filters.to);
  return (
    <Modal title="Save these filters" size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!name.trim()} onClick={async () => { if (await save(() => api.post('/views', { name, shared, filters }), 'Filters saved')) onDone(); }}>Save filters</Btn></>}>
      <div className="stack">
        <Field label="Name"><input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Hot leads from Facebook" /></Field>
        {me.role !== 'sales' && <label className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />Show to everyone</label>}
        <p className="muted">Opening it later runs the same filters again, so you get whoever fits them that day — not the people who fitted them today.</p>
        {fixed && <p className="warn"><Icon name="alert" size={16} />The dates are fixed, so this will always mean {dayLabel(filters.from)} to {dayLabel(filters.to)}. For a filter you come back to, the “Last 7 days” and “Last 30 days” buttons count from the day you open it.</p>}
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

/** Shares out whatever the filters show: how many, which first, and between whom. */
function AssignSheet({ filters, active, onClose }) {
  const { me, assignable, toast } = useApp();
  const held = filters.owner && filters.owner !== 'none'; // moving leads that belong to someone
  const [spare, setSpare] = useState(!held);
  const [people, setPeople] = useState([]);
  const [order, setOrder] = useState('newest');
  const [want, setWant] = useState('');
  const [busy, save] = useSave();
  const all = useLoad(`/leads?${query({ ...filters, limit: 1 })}`);
  const free = useLoad(held ? null : `/leads?${query({ ...filters, owner: 'none', limit: 1 })}`);
  const plate = useLoad(me.role === 'admin' ? '/users/load' : null);
  const found = spare ? free.data?.total : all.data?.total;
  const n = Math.min(want === '' ? found || 0 : Math.max(0, Math.floor(Number(want)) || 0), found || 0);
  const share = (id) => { const i = people.indexOf(id); return i < 0 ? 0 : Math.ceil((n - i) / people.length); };
  const flip = (id) => setPeople((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const sales = [...assignable].sort((a, b) => (b.role === 'sales') - (a.role === 'sales'));
  const go = async () => {
    const r = await save(() => api.post('/leads/bulk', { filters, action: 'share', value: people, limit: n, order, unassignedOnly: spare }));
    if (r) { toast(`${num(r.changed)} ${r.changed === 1 ? 'lead' : 'leads'} assigned`); leadChanged(); onClose(); }
  };
  return (
    <Modal title="Assign leads" size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!n || !people.length} onClick={go}>{n && people.length ? `Assign ${num(n)} ${n === 1 ? 'lead' : 'leads'}` : 'Assign'}</Btn></>}>
      <div className="stack">
        <p>{found === undefined ? 'Counting…' : (() => {
          const what = active ? `matching the ${active === 1 ? 'filter' : `${active} filters`} you have set` : 'on your list';
          return spare
            ? <><b>{num(found)}</b> of the {num(all.data?.total)} leads {what} {found === 1 ? 'is' : 'are'} not assigned to anyone yet.</>
            : <><b>{num(found)}</b> {found === 1 ? 'lead' : 'leads'} {what}.</>;
        })()}</p>
        {!active && <p className="muted">To hand out a smaller group, close this and narrow the list first with the filters behind it — Stage, Owner, Campaign and the rest.</p>}
        {!held && all.data && free.data && all.data.total > free.data.total && <label className="check"><input type="checkbox" checked={spare} onChange={(e) => setSpare(e.target.checked)} />Leave out the {num(all.data.total - free.data.total)} someone already has</label>}
        <div className="two">
          <Field label="How many"><input type="number" min="1" max={found || 1} inputMode="numeric" placeholder={found ? `All ${num(found)}` : ''} value={want} onChange={(e) => setWant(e.target.value)} /></Field>
          <Field label="Which first"><select value={order} onChange={(e) => setOrder(e.target.value)}><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="score">Highest score</option></select></Field>
        </div>
        <div>
          <p className="muted">Choose one person, or several to split them equally.</p>
          <div className="pick-list">{sales.map((u) => <label key={u.id} className="check"><input type="checkbox" checked={people.includes(u.id)} onChange={() => flip(u.id)} /><Avatar name={u.name} size={26} /><span>{u.name}{plate.data && <small className="muted"> {num(plate.data.load[u.id]?.open)} open now</small>}</span>{people.includes(u.id) && n > 0 && <em>+{num(share(u.id))}</em>}</label>)}</div>
          {!sales.some((u) => u.role === 'sales') && <p className="muted">No salespeople yet. Add them on the Team page first.</p>}
        </div>
      </div>
    </Modal>
  );
}

/* ── List ───────────────────────────────────────────────────────────────── */

const COLUMNS = [['name', 'Name'], [null, 'Phone'], ['stage', 'Stage'], ['owner', 'Owner'], ['score', 'Score'], ['nextFollowUpAt', 'Follow-up'], [null, 'Came from'], ['createdAt', 'Came in'], ['lastContactedAt', 'Last contact'], ['paidTotal', 'Paid']];

/* The same table, in grey, so the page does not jump when the leads arrive. */
function ListSkeleton({ many, rows = 10 }) {
  const cols = COLUMNS.filter(([, l]) => many || l !== 'Owner');
  return (
    <Skeleton label="Loading leads">
      <div className="table-wrap tall">
        <table className="leads">
          <thead>
            <tr>{many && <th className="tick-cell" />}{cols.map(([, l]) => <th key={l} className={l === 'Name' ? 'c-name' : undefined}>{l}</th>)}</tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => (
              <tr key={i}>
                {many && <td className="tick-cell"><Sk w={16} h={16} r={4} /></td>}
                <td className="c-name"><div className="who"><Sk w={34} h={34} r="50%" /><span className="grow"><Sk w={`${58 + ((i * 13) % 32)}%`} h={13} /><Sk w={`${44 + ((i * 7) % 30)}%`} h={11} className="sk-gap" /></span></div></td>
                <td className="c-phone"><Sk w={92} h={13} /></td>
                <td className="c-stage"><Sk w={104} h={22} r={99} /></td>
                {many && <td className="c-owner"><Sk w={66} h={13} /></td>}
                <td className="c-score"><Sk w={62} h={21} r={99} /></td>
                <td className="c-follow"><Sk w={78} h={13} /></td>
                <td><Sk w={86} h={13} /></td>
                <td className="c-date"><Sk w={72} h={13} /></td>
                <td className="c-date"><Sk w={60} h={13} /></td>
                <td><Sk w={48} h={13} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Skeleton>
  );
}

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
  if (!data) return error ? <Problem text={error} retry={reload} /> : <ListSkeleton many={me.role !== 'sales'} />;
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
                <td className="c-phone">{!l.phone ? '–' : l.contactHidden ? <span className="muted">{l.phone}</span> : <a href={telLink(l.phone)} onClick={() => openLead(l._id, ids)}>{l.phone}</a>}</td>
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

/* The real columns with their real names and colours, holding grey cards: the
   stages are already known, so only the leads in them have to be waited for. */
function BoardSkeleton({ stages }) {
  return (
    <Skeleton label="Loading the pipeline">
      <div className="board">
        {stages.map((s, i) => (
          <section key={s.key} className="column" style={{ '--c': s.color }}>
            <header><i /><h2>{s.label}</h2><Sk w={26} h={18} r={99} /></header>
            <div className="cards">
              {Array.from({ length: [3, 2, 2, 1, 1][i] ?? 1 }, (_, n) => (
                <span key={n} className="lead-card">
                  <span className="lc-top"><Sk w={`${54 + ((n * 17) % 26)}%`} h={14} /><Sk w={54} h={19} r={99} /></span>
                  <Sk w="62%" h={12} className="sk-gap" />
                  <Sk w="46%" h={12} className="sk-gap" />
                  <span className="lc-foot"><Sk w={48} h={11} /><Sk w={62} h={11} /></span>
                </span>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Skeleton>
  );
}

function Board({ filters }) {
  const { settings, openLead, nameOf, me, toast } = useApp();
  const [per, setPer] = useState(20);
  const { data, error, loading, reload } = useLoad(`/leads/board?${query({ ...filters, per })}`, { on: ['lead-changed'] });
  const [over, setOver] = useState('');
  const [ask, setAsk] = useState(null);
  const held = useRef(null);
  if (!data) return error ? <Problem text={error} retry={reload} /> : <BoardSkeleton stages={settings.stages} />;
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
              <header><i /><h2>{s.label}</h2><span>{num(c.count)}</span></header>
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
  const [assigning, setAssigning] = useState(false);
  const [naming, setNaming] = useState(false);
  const [killing, setKilling] = useState(null);
  const [busy, save] = useSave();
  const { data: views, reload } = useLoad('/views');
  const board = params.get('view') === 'board';
  const nav = useNavigate();
  const message = async () => {
    const r = await save(() => api.post('/campaigns', { name: `Message to leads, ${fmtShort(new Date())}`, channel: 'whatsapp', filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), data: {}, options: { skipPaid: true, gapDays: 3, perMinute: 60 } }));
    if (r) nav(`/messages/campaigns/${r.campaign._id}`);
  };
  return (
    <>
      <div className="page-head">
        <h1>Leads</h1>
        <div className="seg" role="group" aria-label="View"><button type="button" aria-pressed={!board} onClick={() => set({ view: '' })}>List</button><button type="button" aria-pressed={board} onClick={() => set({ view: 'board' })}>Pipeline</button></div>
        <span className="grow" />
        {me.role === 'admin' && <Btn icon="download" busy={busy} onClick={() => save(() => api.download(`/leads/export?${query(filters)}`, `menler-leads-${istDay()}.csv`), 'Download ready')}>Export</Btn>}
        {me.role === 'admin' && active > 0 && <Btn icon="send" busy={busy} title="Make a WhatsApp or email campaign for these leads. Nothing is sent yet" onClick={message}>Message these</Btn>}
        <Btn icon="plus" kind={me.role === 'sales' ? 'primary' : undefined} onClick={() => setAdding(true)}>Add lead</Btn>
        {me.role !== 'sales' && <Btn icon="user" kind="primary" onClick={() => setAssigning(true)}>Assign leads</Btn>}
      </div>
      <div className="with-saved">
        <SavedBoard filters={filters} set={set} active={active} views={views} onSave={() => setNaming(true)} onDelete={setKilling} />
        <div className="with-saved-main">
          <OriginSwitch filters={filters} set={set} />
          <FilterBar filters={filters} set={set} active={active} views={views} onSave={() => setNaming(true)} onDelete={setKilling} />
          {board ? <Board filters={filters} /> : <List filters={filters} params={params} set={set} active={active} />}
        </div>
      </div>
      {naming && <SaveView onClose={() => setNaming(false)} filters={filters} onDone={() => { setNaming(false); reload(); }} />}
      {killing && (
        <Confirm title={`Delete “${killing.name}”?`} yes="Delete filter" danger busy={busy} onClose={() => setKilling(null)} onYes={async () => {
          if (await save(() => api.del(`/views/${killing._id}`), 'Saved filter deleted')) { setKilling(null); reload(); }
        }}>
          <p>{killing.shared && killing.owner !== me.id
            ? 'This one is shared, so it goes for everybody who uses it, not only for you. It cannot be brought back.'
            : killing.shared
              ? 'Everybody can see this one, so it goes for the whole team. It cannot be brought back.'
              : 'It cannot be brought back, though you can set the same filters again and save them.'}
          </p>
          <p className="muted">No leads are deleted — a saved filter is only a way of finding them.</p>
        </Confirm>
      )}
      {assigning && <AssignSheet filters={filters} active={active} onClose={() => setAssigning(false)} />}
      {adding && <AddLead onClose={() => setAdding(false)} />}
    </>
  );
}
