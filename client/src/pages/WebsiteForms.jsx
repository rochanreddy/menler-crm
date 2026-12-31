import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ago, api, nice, num } from '../lib.js';
import { Status } from './JourneyBuilder.jsx';
import { Btn, Empty, Loading, Problem, useLoad, useSave } from '../ui.jsx';

const isLive = (j) => j.status === 'active' && j.live;
const answered = (f) => f.site || f.journeys.some(isLive);

/** What each form and download button on the website sends, so none is left without an answer unnoticed. */
export default function WebsiteForms() {
  const nav = useNavigate();
  const { data, error, reload } = useLoad('/journeys/forms');
  const [only, setOnly] = useState(false);
  const [q, setQ] = useState('');
  const [busy, save] = useSave();
  const make = async (f) => { const r = await save(() => api.post('/journeys', f.ready ? { starter: f.ready } : { form: f.label })); if (r) nav(`/automations/journey/${r.journey._id}`); };
  const all = data?.forms || [];
  const rows = all.filter((f) => (!only || !answered(f)) && f.label.toLowerCase().includes(q.trim().toLowerCase()));
  const open = (id) => nav(`/automations/journey/${id}`);
  return (
    <>
      <p className="muted">Every form and download button people used on the website in the last 90 days, and what answers it. Paid playbooks are emailed by the website itself. You can see that on the lead, under Payments.</p>
      {error && <Problem text={error} retry={reload} />}
      <div className="jl-bar">
        <div className="seg"><button type="button" aria-pressed={!only} onClick={() => setOnly(false)}>All {all.length}</button><button type="button" aria-pressed={only} onClick={() => setOnly(true)}>Nothing sent {all.filter((f) => !answered(f)).length}</button></div>
        <input className="filter-search" placeholder="Find a form" aria-label="Find a form" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!data ? !error && <Loading rows={5} /> : !rows.length ? <section className="card"><Empty title={all.length ? 'No forms match' : 'No forms used yet'} /></section> : (
        <div className="table-wrap"><table className="wf">
          <thead><tr><th>Form or button</th><th className="r">Used</th><th>Last</th><th>What answers it</th></tr></thead>
          <tbody>{rows.map((f) => (
            <tr key={f.label}>
              <td><strong>{f.label}</strong><small>{f.campaign ? nice(f.campaign) : f.page.replace(/^https?:\/\/[^/]+/, '').split('?')[0]}</small></td>
              <td className="r">{num(f.n)}</td><td>{ago(f.last)}</td>
              <td>{f.site && <small>The website emails “We’ve received your application”</small>}{f.journeys.length ? f.journeys.map((j) => <div key={j._id} className="wf-j"><button type="button" className="name" onClick={() => open(j._id)}>{j.name}</button><Status j={j} /></div>)
                : !f.site && <Btn icon="plus" busy={busy} onClick={() => make(f)}>{f.ready ? 'Add the ready-made email' : 'Write an email'}</Btn>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {data?.idle.length > 0 && !only && !q && (
        <section className="card"><h2>Journeys waiting for a form nobody used</h2>
          <p className="muted">Nobody sent these forms in the last 90 days. Check that the name is still the one on the website.</p>
          <ul className="plain">{data.idle.map((j) => <li key={j._id}><span><button type="button" className="name" onClick={() => open(j._id)}>{j.name}</button><small>Waits for “{j.label}”</small></span><Status j={j} /></li>)}</ul>
        </section>
      )}
    </>
  );
}
