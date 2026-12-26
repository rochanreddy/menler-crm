import { useState } from 'react';
import { addDays, fmtDate, fmtShort, istDay, num, pct } from '../lib.js';
import { Empty, Loading, Problem, useLoad } from '../ui.jsx';
import { Bars, Columns } from '../charts.jsx';

const Tile = ({ label, value, note, tone }) => <div className="tile"><span>{label}</span><strong>{value}</strong>{note && <small className={tone}>{note}</small>}</div>;

export default function MessageResults() {
  const [days, setDays] = useState(30);
  const [channel, setChannel] = useState('whatsapp');
  const { data, error, reload } = useLoad(`/messages/results?days=${days}`);
  const n = (...s) => (data?.status || []).filter((x) => x.channel === channel && (!s.length || s.includes(x.status))).reduce((a, x) => a + x.n, 0);
  const wa = channel === 'whatsapp';
  const total = n();
  const today = istDay();
  const by = new Map((data?.daily || []).filter((d) => d.channel === channel).map((d) => [d.day, d]));
  const daily = Array.from({ length: days }, (_, i) => { const day = addDays(today, i - days + 1); const d = by.get(day); const at = `${day}T12:00:00+05:30`; return { name: fmtShort(at), full: `${fmtDate(at)}${d?.failed ? `, ${num(d.failed)} failed` : ''}`, value: d?.n || 0, failed: d?.failed || 0 }; });
  const reasons = (data?.reasons || []).filter((r) => r.channel === channel);
  return (
    <>
      <div className="jl-bar">
        <div className="seg">{[['whatsapp', 'WhatsApp'], ['email', 'Email']].map(([k, l]) => <button type="button" key={k} aria-pressed={channel === k} onClick={() => setChannel(k)}>{l}</button>)}</div>
        <div className="seg">{[7, 30, 90].map((d) => <button type="button" key={d} aria-pressed={days === d} onClick={() => setDays(d)}>Last {d} days</button>)}</div>
      </div>
      {error && <Problem text={error} retry={reload} />}
      {!data ? !error && <Loading rows={5} /> : (
        <>
          <div className="tiles">
            <Tile label="Sent" value={num(total)} />
            {wa && <Tile label="Arrived" value={num(n('delivered', 'read'))} note={`${pct(n('delivered', 'read'), total)} of what was sent`} />}
            {wa && <Tile label="Read" value={num(n('read'))} note={`${pct(n('read'), total)} of what was sent`} />}
            <Tile label="Failed" value={num(n('failed'))} note={total ? `${pct(n('failed'), total)} of what was sent` : ''} tone={n('failed') / total > 0.2 ? 'late' : ''} />
            {wa && <Tile label="People who wrote back" value={num(data.replies.people)} note={`${num(data.replies.n)} messages`} />}
          </div>
          <section className="card">
            <h2>Sent each day</h2>
            {total ? <><Columns rows={daily} label="Sent" /><details className="fold"><summary>As a table</summary><div className="table-wrap flat"><table><thead><tr><th>Day</th><th className="r">Sent</th><th className="r">Failed</th></tr></thead><tbody>{daily.filter((d) => d.value).reverse().map((d) => <tr key={d.name}><td>{d.name}</td><td className="r">{num(d.value)}</td><td className="r">{num(d.failed)}</td></tr>)}</tbody></table></div></details></> : <Empty title="Nothing was sent in these days" />}
          </section>
          {reasons.length > 0 && <section className="card"><h2>Why messages failed</h2><Bars rows={reasons.map((r) => ({ name: r.error || 'No reason given', value: r.n }))} /></section>}
          {data.from.length > 0 && (
            <section className="card">
              <h2>By journey and campaign</h2>
              <p className="muted">WhatsApp and email together. Email does not tell us who read it.</p>
              <div className="table-wrap flat"><table>
                <thead><tr><th>Name</th><th>Kind</th><th className="r">Sent</th><th className="r">Read</th><th className="r">Failed</th><th className="r">Replies</th></tr></thead>
                <tbody>{data.from.map((f) => <tr key={`${f.kind}${f._id}`}><td>{f.name}</td><td>{f.kind === 'journey' ? 'Journey' : 'Campaign'}</td><td className="r">{num(f.out)}</td><td className="r">{num(f.read)}</td><td className="r">{num(f.failed)}</td><td className="r">{num(f.back)}</td></tr>)}</tbody>
              </table></div>
            </section>
          )}
        </>
      )}
    </>
  );
}
