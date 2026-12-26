import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ago, api, at, fmtWhen, fromInput, nice, num, rupees, toInput } from '../lib.js';
import { Btn, Choose, Confirm, Empty, Field, Icon, IconBtn, Loading, Modal, Problem, useApp, useLoad, useSave } from '../ui.jsx';
import { EmailFields, WhatsAppFields, useBlanks } from '../MessageFields.jsx';
import MoreFilter, { countMore, sayMore } from '../MoreFilter.jsx';

const STATE = { draft: 'Draft', scheduled: 'Waiting to go', sending: 'Sending', paused: 'Paused', done: 'Finished', stopped: 'Stopped' };
const TONE = { sending: 'active', done: 'active', scheduled: 'test', paused: 'paused' };
const Status = ({ c }) => <span className={`jb-status ${TONE[c.status] || ''}`}>{STATE[c.status]}</span>;
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

/* ── Who it goes to ─────────────────────────────────────────────────────── */

const NAMES = { q: 'Search', stage: 'Stage', source: 'Source', utm_source: 'UTM source', utm_campaign: 'Ad or message name', campaign: 'Campaign', owner: 'Owner', tag: 'Tag', program: 'Course', from: 'From', to: 'To', followup: 'Follow-up', heat: 'Hot or cold', paid: 'Payments', contact: 'Contacted', stuck: 'Stuck', lostReason: 'Lost because', channel: 'Came through', origin: 'Where from', work: 'Profession', dateField: 'Dates are for', city: 'City', college: 'College', start: 'Wants to start', funding: 'How they will pay', signups: 'Signed up', calls: 'Calls made', test: 'Aptitude test', reach: 'Reach them by', more: 'Conditions' };

function Who({ filters, onChange }) {
  const { settings, nameOf } = useApp();
  const { data: views } = useLoad('/views');
  const { data: facets } = useLoad('/leads/facets');
  const [more, setMore] = useState(false);
  const say = (k, v) => {
    if (k === 'more') return sayMore(v, settings);
    if (k === 'dateField') return DATES[v] || v;
    return v.split(',').map((x) => (k === 'stage' ? settings.stages.find((s) => s.key === x)?.label : k === 'program' ? settings.courses.find((c) => c.key === x)?.label : k === 'owner' ? (x === 'none' ? 'Not assigned' : nameOf(x)) : ['from', 'to', 'tag', 'q', 'utm_source'].includes(k) ? x : nice(x)) || x).join(', ');
  };
  const set = (patch) => onChange(Object.fromEntries(Object.entries({ ...filters, ...patch }).filter(([, v]) => v)));
  const facet = (k) => (facets?.[k] || []).filter((x) => !x.value.includes(',')).map((x) => ({ value: x.value, label: k === 'tag' ? x.value : nice(x.value), n: x.n }));
  const DATES = { createdAt: 'came in', lastRegisteredAt: 'last signed up', assignedAt: 'assigned', lastContactedAt: 'last contacted', stageChangedAt: 'stage changed', wonAt: 'won', nextFollowUpAt: 'follow-up due' };
  const quick = ['stage', 'campaign', 'program', 'city', 'tag'];
  const rest = Object.entries(filters).filter(([k, v]) => v && !quick.includes(k) && k !== 'more');
  return (
    <div className="stack">
      {views?.views.length > 0 && <Field label="Start from a saved filter"><select value="" onChange={(e) => { const v = views.views.find((x) => x._id === e.target.value); if (v) onChange({ ...v.filters }); }}><option value="">Choose one</option>{views.views.map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}</select></Field>}
      <div className="chips">
        <Choose label="Stage" options={settings.stages.map((s) => ({ value: s.key, label: s.label, color: s.color }))} value={filters.stage || ''} onChange={(stage) => set({ stage })} />
        <Choose label="Campaign" options={facet('campaign')} value={filters.campaign || ''} onChange={(campaign) => set({ campaign })} />
        <Choose label="Course" options={settings.courses.map((c) => ({ value: c.key, label: c.label }))} value={filters.program || ''} onChange={(program) => set({ program })} />
        <Choose label="City" options={facet('city')} value={filters.city || ''} onChange={(city) => set({ city })} />
        <Choose label="Tag" options={facet('tag')} value={filters.tag || ''} onChange={(tag) => set({ tag })} />
        <button type="button" className={`chip${filters.more ? ' on' : ''}`} onClick={() => setMore(true)}>{filters.more ? `Conditions: ${countMore(filters.more)}` : 'Add conditions'}</button>
        {rest.map(([k, v]) => <span key={k} className="chip on" title={say(k, v)}><span className="chip-text">{NAMES[k] || nice(k)}: {say(k, v)}</span><button type="button" className="chip-x" aria-label={`Remove ${NAMES[k] || k}`} onClick={() => set({ [k]: '' })}><Icon name="x" size={12} /></button></span>)}
      </div>
      {filters.more && <p className="muted jb-note">{sayMore(filters.more, settings)}</p>}
      {!Object.values(filters).some(Boolean) && <p className="warn"><Icon name="alert" size={16} /><span>No filter is set, so this would go to everyone in the CRM.</span></p>}
      {more && <MoreFilter value={filters.more || ''} onChange={(v) => set({ more: v })} onClose={() => setMore(false)} />}
    </div>
  );
}

function Count({ n, channel, error }) {
  if (error) return <Problem text={error} />;
  if (!n) return <Loading rows={3} />;
  const out = [[n.optedOut, 'asked not to be messaged'], [n.noContact, channel === 'email' ? 'have no email address' : 'have no phone number'], [n.paid, 'already paid for a course'], [n.recent, 'got a campaign recently']].filter(([x]) => x > 0);
  return (
    <div className="cp-count">
      <strong>{num(n.send)}</strong><span>{n.send === 1 ? 'person gets' : 'people get'} it</span>
      <ul>{out.length > 0 && <li>{num(n.total)} match the filters</li>}{out.map(([x, l]) => <li key={l}>{num(x)} left out: {l}</li>)}</ul>
      {channel === 'whatsapp' && n.send > 0 && <p>About {rupees(n.cost)} in Meta’s charges, with GST</p>}
    </div>
  );
}

/* ── Sending ────────────────────────────────────────────────────────────── */

function Go({ c, n, onClose, onDone, onRecount }) {
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState(() => at(1, 11).toISOString());
  const [busy, save] = useSave();
  const hour = new Date(Date.now() + 5.5 * 3600_000).getUTCHours();
  const night = !later && (hour < 8 || hour >= 21);
  const go = async () => {
    const r = await save(async () => { try { return await api.post(`/campaigns/${c._id}/start`, { expect: n.send, sendAt: later ? when : undefined }); } catch (e) { if (e.status === 409) onRecount(e.data.counts); throw e; } }, later ? 'It will go at that time' : 'It starts within a few seconds');
    if (r) onDone(r.campaign);
  };
  return (
    <Modal title={`Send “${c.name}”`} size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={go}>{later ? 'Set it to go' : `Send to ${num(n.send)} ${n.send === 1 ? 'person' : 'people'}`}</Btn></>}>
      <div className="stack">
        <Count n={n} channel={c.channel} />
        <div className="seg wide-seg"><button type="button" aria-pressed={!later} onClick={() => setLater(false)}>Now</button><button type="button" aria-pressed={later} onClick={() => setLater(true)}>Later</button></div>
        {later && <Field label="Date and time" hint="India time, between 8 am and 9 pm"><input type="datetime-local" value={toInput(when)} onChange={(e) => e.target.value && setWhen(fromInput(e.target.value))} /></Field>}
        {night && <p className="warn"><Icon name="alert" size={16} /><span>Nothing goes out between 9 pm and 8 am, so it will start in the morning.</span></p>}
        <p className="muted">Messages that have gone cannot be taken back. You can pause it at any time.</p>
      </div>
    </Modal>
  );
}

function Sent({ data, reload, copy }) {
  const c = data.campaign;
  const [stop, setStop] = useState(false);
  const [busy, save] = useSave();
  const p = c.people || {}; const m = c.messages || {};
  const total = c.total || sum(p);
  const left = (p.queued || 0) + (p.sending || 0);
  const done = Math.max(0, total - left);
  const move = (what, words) => save(() => api.post(`/campaigns/${c._id}/${what}`), words).then((r) => { if (r) { setStop(false); reload(); } });
  const failed = m.failed || 0;
  const tiles = [['Sent', sum(m)], ...(c.channel === 'whatsapp' ? [['Arrived', (m.delivered || 0) + (m.read || 0)], ['Read', m.read || 0], ['Wrote back', c.replies]] : []), ['Failed', failed], ['Left out', p.skipped || 0]];
  const list = (title, rows) => rows.length > 0 && <section className="card"><h2>{title}</h2><ul className="plain">{rows.map((r) => <li key={r.text}><span>{r.text}</span><b>{num(r.n)}</b></li>)}</ul></section>;
  return (
    <>
      {c.why && <p className="warn"><Icon name="alert" size={16} /><span>It paused by itself: {c.why}. Put that right before you carry on.</span></p>}
      <section className="card stack">
        {c.status === 'scheduled' ? <p>{new Date(c.sendAt) > new Date() ? <>Goes out <b>{fmtWhen(c.sendAt)}</b>.</> : 'Starting. Nothing goes out between 9 pm and 8 am.'}</p> : (
          <div className="progress"><div><span>{STATE[c.status]}{c.finishedAt ? ` ${ago(c.finishedAt)}` : c.startedAt ? `, started ${ago(c.startedAt)}` : ''}</span><strong>{num(done)}<small> of {num(total)}</small></strong></div><span className="bar-track"><i style={{ width: `${total ? (100 * done) / total : 0}%` }} /></span></div>
        )}
        <div className="row">
          {c.status === 'sending' && <Btn busy={busy} onClick={() => move('pause', 'Paused')}>Pause</Btn>}
          {c.status === 'paused' && <Btn kind="primary" busy={busy} onClick={() => move('resume', 'Carrying on')}>Carry on</Btn>}
          {c.status === 'scheduled' && <Btn busy={busy} onClick={() => move('cancel', 'Back to a draft')}>Take it back</Btn>}
          {['sending', 'paused'].includes(c.status) && <Btn busy={busy} onClick={() => setStop(true)}>Stop for good</Btn>}
          <Btn busy={busy} onClick={copy}>Make a copy</Btn>
        </div>
      </section>
      {c.status !== 'scheduled' && <div className="tiles">{tiles.map(([l, v]) => <div className="tile" key={l}><span>{l}</span><strong>{num(v)}</strong></div>)}</div>}
      {list('Why some failed', data.failed)}
      {list('Who was left out while sending', data.skipped)}
      {stop && <Confirm title="Stop this campaign?" yes="Stop it" danger busy={busy} onClose={() => setStop(false)} onYes={() => move('stop', 'Stopped')}><p>{num(left)} people have not been sent it yet, and will not be. It cannot be started again.</p></Confirm>}
    </>
  );
}

/* ── Writing one ────────────────────────────────────────────────────────── */

const FIELDS = ['name', 'channel', 'filters', 'data', 'options'];
function Draft({ first, connected, onStarted }) {
  const { toast } = useApp();
  const id = first._id;
  const [c, setC] = useState(() => Object.fromEntries(FIELDS.map((k) => [k, first[k]])));
  const [found, setFound] = useState({ problems: first.problems, liveProblems: first.liveProblems });
  const [state, setState] = useState('saved');
  const [n, setN] = useState(null);
  const [countError, setCountError] = useState('');
  const [go, setGo] = useState(false);
  const [to, setTo] = useState('');
  const [busy, save] = useSave();
  const { data: lib } = useLoad('/templates');
  const blanks = useBlanks();
  const now = useRef(c); const dirty = useRef(false); const timer = useRef(null); const sending = useRef(null);
  now.current = c;

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (sending.current) await sending.current.catch(() => {});
    if (!dirty.current) return;
    dirty.current = false; setState('saving');
    sending.current = api.put(`/campaigns/${id}`, { ...now.current, name: now.current.name.trim() || 'Untitled campaign' });
    try { const r = await sending.current; setFound({ problems: r.campaign.problems, liveProblems: r.campaign.liveProblems }); setState(dirty.current ? 'saving' : 'saved'); } catch (e) { dirty.current = true; setState('failed'); toast(e.message, 'bad'); throw e; } finally { sending.current = null; }
  }, [id, toast]);
  const set = (patch) => { const next = { ...now.current, ...patch }; now.current = next; setC(next); dirty.current = true; setState('saving'); clearTimeout(timer.current); timer.current = setTimeout(() => flush().catch(() => {}), 700); };
  useEffect(() => () => { flush().catch(() => {}); }, [flush]);
  useEffect(() => { const leave = (e) => { if (dirty.current) e.preventDefault(); }; window.addEventListener('beforeunload', leave); return () => window.removeEventListener('beforeunload', leave); }, []);

  const what = JSON.stringify([c.channel, c.filters, c.options, c.data.category]);
  useEffect(() => {
    let on = true; setCountError('');
    const t = setTimeout(() => api.post('/campaigns/count', { channel: c.channel, filters: c.filters, options: c.options, data: { category: c.data.category } }).then((r) => { if (on) setN(r); }).catch((e) => { if (on) setCountError(e.message); }), 350);
    return () => { on = false; clearTimeout(t); };
  }, [what]); // eslint-disable-line react-hooks/exhaustive-deps

  const wa = c.channel === 'whatsapp';
  const data = (patch) => set({ data: { ...now.current.data, ...patch } });
  const opt = (patch) => set({ options: { ...now.current.options, ...patch } });
  const ready = !found.liveProblems.length && n?.send > 0 && state === 'saved';
  const up = wa ? connected.whatsapp : connected.bulkEmail;
  return (
    <div className="cp">
      <div className="stack">
        <section className="card stack">
          <Field label="Name" hint={state === 'failed' ? 'Not saved' : state === 'saving' ? 'Saving…' : 'Saved. Only your team sees this'}><input maxLength={80} value={c.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <div className="seg wide-seg" role="group" aria-label="Sent by">{[['whatsapp', 'WhatsApp'], ['email', 'Email']].map(([k, l]) => <button type="button" key={k} aria-pressed={c.channel === k} onClick={() => k !== c.channel && set({ channel: k, data: k === 'email' ? { subject: '', text: '', button: '', url: '' } : { template: '', lang: 'en', text: '', values: {} } })}>{l}</button>)}</div>
        </section>
        <section className="card stack"><h2>Who gets it</h2><Who filters={c.filters} onChange={(filters) => set({ filters })} /></section>
        <section className="card stack"><h2>What they get</h2>{!lib ? <Loading rows={3} /> : wa ? <WhatsAppFields d={c.data} set={data} templates={lib.templates} blanks={blanks} /> : <EmailFields d={c.data} set={data} templates={lib.templates} blanks={blanks} />}</section>
        <section className="card stack">
          <h2>Limits</h2>
          <label className="check"><input type="checkbox" checked={c.options.skipPaid !== false} onChange={(e) => opt({ skipPaid: e.target.checked })} />Leave out people who have paid for a course</label>
          <div className="form-grid">
            <Field label="Leave out anyone who got a campaign in the last"><select value={c.options.gapDays || 0} onChange={(e) => opt({ gapDays: Number(e.target.value) })}>{[...new Set([0, 1, 3, 7, 14, 30, c.options.gapDays || 0])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d ? `${d} ${d === 1 ? 'day' : 'days'}` : 'No limit'}</option>)}</select></Field>
            <Field label="How fast" hint={n?.send ? `About ${Math.max(1, Math.ceil(n.send / (c.options.perMinute || 60)))} minutes` : ''}><select value={c.options.perMinute || 60} onChange={(e) => opt({ perMinute: Number(e.target.value) })}>{[60, 300, 600].map((x) => <option key={x} value={x}>{x} a minute</option>)}</select></Field>
          </div>
          <p className="muted jb-note">People who asked not to be messaged are always left out. Nothing goes out between 9 pm and 8 am. If 4 in 10 fail, it pauses by itself.</p>
        </section>
      </div>
      <aside className="card stack cp-side">
        <Count n={n} channel={c.channel} error={countError} />
        {found.liveProblems.length > 0 && <ul className="cp-todo">{found.liveProblems.map((p) => <li key={p}><Icon name="alert" size={15} /><span>{p}</span></li>)}</ul>}
        {up && <div className="jb-test"><Field label="Send yourself one first"><input type={wa ? 'tel' : 'email'} placeholder={wa ? 'Your WhatsApp number' : 'you@menler.in'} value={to} onChange={(e) => setTo(e.target.value)} /></Field><Btn busy={busy} disabled={!to.trim() || found.liveProblems.length > 0} onClick={() => save(async () => { await flush(); return api.post(`/campaigns/${id}/test`, { to }); }, 'Sent. Check your phone or inbox')}>Send</Btn></div>}
        <Btn kind="primary" disabled={!ready} onClick={() => setGo(true)}>Send or set a time</Btn>
      </aside>
      {go && <Go c={{ ...c, _id: id }} n={n} onClose={() => setGo(false)} onDone={onStarted} onRecount={setN} />}
    </div>
  );
}

export function Campaign() {
  const { id } = useParams();
  const nav = useNavigate();
  const [busy, setBusy] = useState(true);
  const { data, error, reload } = useLoad(`/campaigns/${id}`, { every: busy ? 5_000 : 0 });
  const [, save] = useSave();
  const [started, setStarted] = useState(false);
  const status = data?.campaign._id === id ? data.campaign.status : '';
  // A draft on the screen is newer than the one on the server, so it is not read again while it is being written.
  useEffect(() => { setBusy(['scheduled', 'sending'].includes(status)); }, [status]);
  const copy = async () => { const r = await save(() => api.post('/campaigns', { copy: id }), 'Copy made'); if (r) nav(`/messages/campaigns/${r.campaign._id}`); };
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!status) return <Loading rows={6} />;
  return (
    <>
      <div className="row"><IconBtn icon="left" label="All campaigns" onClick={() => nav('/messages/campaigns')} /><h2 className="grow">{status === 'draft' ? 'New campaign' : data.campaign.name}</h2><Status c={data.campaign} /></div>
      {status === 'draft' && !started ? <Draft key={id} first={data.campaign} connected={data.connected} onStarted={() => { setStarted(true); reload().then(() => setStarted(false)); }} /> : <Sent data={data} reload={reload} copy={copy} />}
    </>
  );
}

export default function Campaigns() {
  const nav = useNavigate();
  const { data, error, reload } = useLoad('/campaigns', { every: 15_000 });
  const [gone, setGone] = useState(null);
  const [busy, save] = useSave();
  const make = async (body) => { const r = await save(() => api.post('/campaigns', body)); if (r) nav(`/messages/campaigns/${r.campaign._id}`); };
  const fresh = () => make({ name: 'New campaign', channel: 'whatsapp', filters: {}, data: {}, options: { skipPaid: true, gapDays: 3, perMinute: 60 } });
  const off = data ? [!data.connected.whatsapp && 'WhatsApp', !data.connected.bulkEmail && 'Email for campaigns'].filter(Boolean) : [];
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {data && !data.on && <p className="warn"><Icon name="alert" size={16} /><span>Sending is switched off on this server, so nothing here will go out.</span></p>}
      {off.length > 0 && <p className="warn"><Icon name="alert" size={16} /><span>Not connected yet: {off.join(', ')}. You can prepare a campaign and see how many it reaches, but not send it.</span></p>}
      <div className="jl-bar"><p className="muted grow">One message to many people at once. For messages that go by themselves, use Automations.</p><Btn icon="plus" kind="primary" busy={busy} onClick={fresh}>New campaign</Btn></div>
      {!data ? !error && <Loading rows={4} /> : !data.campaigns.length ? <section className="card"><Empty title="No campaigns yet" /></section> : (
        <div className="table-wrap"><table className="jl">
          <thead><tr><th>Name</th><th>Status</th><th className="r">Sent</th><th className="r">Read</th><th className="r">Replies</th><th>Changed</th><th aria-label="Actions" /></tr></thead>
          <tbody>{data.campaigns.map((c) => (
            <tr key={c._id}>
              <td><button type="button" className="name" onClick={() => nav(`/messages/campaigns/${c._id}`)}>{c.name}</button><small>{c.channel === 'email' ? 'Email' : 'WhatsApp'}{c.status === 'scheduled' ? `, goes ${fmtWhen(c.sendAt)}` : ''}</small></td>
              <td><Status c={c} /></td><td className="r">{num(sum(c.messages))}</td><td className="r">{c.channel === 'email' ? '–' : num(c.messages.read)}</td><td className="r">{num(c.replies)}</td><td>{ago(c.updatedAt)}</td>
              <td className="jl-acts"><Btn busy={busy} onClick={() => make({ copy: c._id })}>Copy</Btn><IconBtn icon="trash" size={16} label={`Delete ${c.name}`} disabled={['sending', 'scheduled'].includes(c.status)} onClick={() => setGone(c)} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {gone && <Confirm title={`Delete “${gone.name}”?`} yes="Delete" danger busy={busy} onClose={() => setGone(null)} onYes={async () => { if (await save(() => api.del(`/campaigns/${gone._id}`), 'Campaign deleted')) { setGone(null); reload(); } }}><p>The record of who it went to is removed. The messages stay on each lead.</p></Confirm>}
    </>
  );
}
