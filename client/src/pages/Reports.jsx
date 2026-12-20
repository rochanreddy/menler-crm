import { useState } from 'react';
import { addDays, dayStart, fmtDate, fmtShort, istDay, nice, num, outcomeLabel, pct, query, rupees, shortRupees, waitText } from '../lib.js';
import { Choose, Empty, Loading, Problem, useApp, useLoad } from '../ui.jsx';
import { Bars, Columns } from '../charts.jsx';

const RANGES = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['month', 'This month'], ['last', 'Last month'], ['custom', 'Choose dates']];
function rangeOf(key) {
  const to = istDay();
  if (key === 'month') return { from: `${to.slice(0, 7)}-01`, to };
  if (key === 'last') { const end = addDays(`${to.slice(0, 7)}-01`, -1); return { from: `${end.slice(0, 7)}-01`, to: end }; }
  return { from: addDays(to, 1 - Number(key)), to };
}

const Tile = ({ label, value, note, tone }) => <div className="tile"><span>{label}</span><strong>{value}</strong>{note && <small className={tone}>{note}</small>}</div>;

function SourceTable({ data }) {
  const [tab, setTab] = useState('campaigns');
  const rows = data[tab];
  return (
    <section className="card">
      <div className="section-head"><h2>Where leads come from</h2><div className="seg">{[['campaigns', 'Campaign'], ['sources', 'Form'], ['utmSources', 'UTM source']].map(([k, l]) => <button type="button" key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div></div>
      <p className="muted">People who came in during these dates, and what has become of them so far.{tab === 'campaigns' && ' Someone who joined two campaigns is counted in both.'}</p>
      {rows.length ? (
        <div className="table-wrap flat"><table>
          <thead><tr><th>Name</th><th className="r">Leads</th><th className="r">Contacted</th><th className="r">Interested</th><th className="r">Won</th><th className="r">Won rate</th><th className="r">Course fees</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.name}><td>{r.name === 'none' ? <span className="muted">None</span> : tab === 'utmSources' ? r.name : nice(r.name)}</td><td className="r">{num(r.leads)}</td><td className="r">{pct(r.contacted, r.leads)}</td><td className="r">{num(r.interested)}</td><td className="r">{num(r.won)}</td><td className="r">{r.leads ? `${((r.won / r.leads) * 100).toFixed(1)}%` : '–'}</td><td className="r">{r.revenue ? rupees(r.revenue) : '–'}</td></tr>)}</tbody>
        </table></div>
      ) : <Empty title="No leads came in during these dates" />}
    </section>
  );
}

function TeamTable({ team, days }) {
  return (
    <section className="card">
      <h2>Sales team</h2>
      <div className="table-wrap flat"><table>
        <thead><tr><th>Person</th><th className="r">New leads</th><th className="r">Calls</th><th className="r">Calls a day</th><th className="r">Connected</th><th className="r">Messages</th><th className="r" title="Middle value: half were faster, half slower">First contact</th><th className="r">Not contacted</th><th className="r">Overdue</th><th className="r">Won</th><th className="r">Course fees</th><th className="r">Month target</th></tr></thead>
        <tbody>{team.map((t) => (
          <tr key={t.id}><td>{t.name}{!t.active && <small> (left)</small>}</td><td className="r">{num(t.newLeads)}</td><td className="r">{num(t.calls)}</td><td className="r">{(t.calls / days).toFixed(1)}</td><td className="r">{pct(t.connected, t.calls)}</td><td className="r">{num(t.messages)}</td><td className="r">{waitText(t.responseMinutes)}</td>
            <td className={`r${t.untouched ? ' late' : ''}`}>{num(t.untouched)}</td><td className={`r${t.overdue ? ' late' : ''}`}>{num(t.overdue)}</td><td className="r">{num(t.won)}</td><td className="r">{rupees(t.revenue)}</td><td className="r">{t.target?.revenue ? shortRupees(t.target.revenue) : '–'}</td></tr>
        ))}</tbody>
      </table></div>
      <p className="muted">“Not contacted” and “Overdue” are right now. Everything else is for the dates chosen.</p>
    </section>
  );
}

export default function Reports() {
  const { me, users } = useApp();
  const [range, setRange] = useState('30');
  const [dates, setDates] = useState(rangeOf('30'));
  const [owner, setOwner] = useState('');
  const { data, error, loading, reload } = useLoad(dates.from && dates.to ? `/reports?${query({ ...dates, owner })}` : null);
  const choose = (k) => { setRange(k || '30'); if (k !== 'custom') setDates(rangeOf(k || '30')); };
  const t = data?.totals;
  const days = data ? Math.max(1, Math.round((dayStart(data.to) - dayStart(data.from)) / 86400_000) + 1) : 1;
  const series = (key) => data.series.map((s) => ({ name: fmtShort(dayStart(s.day)), full: data.step > 1 ? `Week from ${fmtDate(dayStart(s.day))}` : fmtDate(dayStart(s.day)), value: s[key] }));
  const diff = t && t.leadsBefore ? Math.round(((t.leads - t.leadsBefore) / t.leadsBefore) * 100) : null;
  const hours = data ? Array.from({ length: 14 }, (_, i) => i + 8).map((h) => { const r = data.hours.find((x) => x.hour === h); const name = `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`; return { name, full: `${name}: ${r ? pct(r.connected, r.calls) : '0%'} connected`, value: r?.calls || 0, second: r?.connected || 0 }; }) : [];
  return (
    <>
      <div className="page-head">
        <h1>Reports</h1>
        <Choose label="Dates" single value={range} onChange={choose} options={RANGES.map(([value, label]) => ({ value, label }))} />
        {range === 'custom' && <div className="row"><input type="date" aria-label="From" value={dates.from} max={dates.to} onChange={(e) => setDates({ ...dates, from: e.target.value })} /><span>to</span><input type="date" aria-label="To" value={dates.to} min={dates.from} max={istDay()} onChange={(e) => setDates({ ...dates, to: e.target.value })} /></div>}
        {me.role !== 'sales' && <Choose label="Whole team" single value={owner} onChange={setOwner} options={users.filter((u) => me.role === 'admin' || u.inTeam).map((u) => ({ value: u.id, label: u.name }))} />}
      </div>
      {error && <Problem text={error} retry={reload} />}
      {!data ? !error && <Loading rows={8} /> : (
        <div className={`stack${loading ? ' busy' : ''}`}>
          <div className="tiles">
            <Tile label="New leads" value={num(t.leads)} note={diff === null ? '' : `${diff >= 0 ? '+' : ''}${diff}% on the dates before`} tone={diff < 0 ? 'late' : 'ok'} />
            <Tile label="Contacted" value={pct(t.contacted, t.leads)} note={`${num(t.contacted)} of ${num(t.leads)}`} />
            <Tile label="Time to first contact" value={waitText(t.responseMinutes)} note="half are faster than this" />
            <Tile label="Calls" value={num(t.calls)} note={`${pct(t.connected, t.calls)} connected`} />
            <Tile label="Sales won" value={num(t.won)} note={`${num(t.cohortWon)} from these new leads`} />
            <Tile label="Course fees received" value={shortRupees(t.revenue)} note="after refunds" />
          </div>

          <div className="grid2">
            <section className="card"><h2>New leads</h2><Columns label="New leads" rows={series('leads')} /></section>
            <section className="card"><h2>Course fees received</h2><Columns label="Received" rows={series('revenue')} format={shortRupees} /></section>
          </div>

          <div className="grid2">
            <section className="card">
              <h2>How far new leads get</h2>
              <p className="muted">Each bar counts everyone who reached that step, even if they were lost later.</p>
              <Bars extra rows={data.funnel.map((f) => ({ name: f.label, value: f.n, note: t.leads ? `${((f.n / t.leads) * 100).toFixed(f.n && f.n / t.leads < 0.1 ? 1 : 0)}%` : '' }))} />
            </section>
            <section className="card">
              <h2>Why leads are lost</h2>
              {data.lost.length ? <Bars rows={data.lost.map((l) => ({ name: l.name, value: l.n }))} /> : <Empty title="No leads were closed in these dates" />}
            </section>
          </div>

          <TeamTable team={data.team} days={days} />
          <SourceTable data={data} />

          <div className="grid2">
            <section className="card">
              <h2>Best time to call</h2>
              {t.calls ? <Columns label="All calls" second="Connected" rows={hours} /> : <Empty title="No calls were logged in these dates" />}
            </section>
            <section className="card">
              <h2>How calls went</h2>
              {t.calls ? <Bars extra rows={Object.entries(data.outcomes).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ name: outcomeLabel(k), value: n, note: pct(n, t.calls) }))} /> : <Empty title="No calls were logged in these dates" />}
              <h2 className="gap">Courses sold</h2>
              {data.courses.length ? <Bars extra format={rupees} rows={data.courses.map((c) => ({ name: c.name, value: c.revenue, note: `${c.sales} payment${c.sales === 1 ? '' : 's'}` }))} /> : <p className="muted">No course fees were received in these dates.</p>}
            </section>
          </div>
        </div>
      )}
    </>
  );
}
