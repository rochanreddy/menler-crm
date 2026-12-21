import { Link } from 'react-router-dom';
import { ago, fmtTime, fmtWhen, nice, num, outcomeLabel, telLink } from '../lib.js';
import { Avatar, Empty, Heat, Icon, Problem, Sk, Skeleton, StagePill, useApp, useLoad } from '../ui.jsx';
import { Progress } from '../charts.jsx';

export function PersonRow({ lead, ids, line, late, owner }) {
  const { openLead, nameOf } = useApp();
  return (
    <li className="person">
      <button type="button" onClick={() => openLead(lead._id, ids)}>
        <Avatar name={lead.name} size={36} />
        <span className="grow"><strong>{lead.name || lead.phone || lead.email}</strong><small className={late ? 'late' : ''}>{line}{owner && lead.owner ? ` · ${nameOf(lead.owner)}` : ''}</small></span>
        <span className="person-meta"><StagePill stage={lead.stage} /><Heat score={lead.score} /></span>
      </button>
      {lead.phone && !lead.contactHidden && <a className="icon-btn call" href={telLink(lead.phone)} aria-label={`Call ${lead.name}`} title="Call" onClick={() => openLead(lead._id, ids)}><Icon name="phone" size={17} /></a>}
    </li>
  );
}

function Group({ title, count, hint, rows, line, late, more, owner }) {
  if (!rows.length) return null;
  const ids = [...new Set(rows.map((r) => (r.lead || r)._id))];
  return (
    <section className="card">
      <div className="section-head"><h2>{title} <span className="badge">{count ?? rows.length}</span></h2>{more}</div>
      {hint && <p className="muted">{hint}</p>}
      <ul className="people">{rows.map((r) => <PersonRow key={r._id} lead={r.lead || r} ids={ids} line={line(r)} late={late} owner={owner} />)}</ul>
    </section>
  );
}

/* The greeting is already known, so only the lists below it are waited for. */
function TodaySkeleton({ name, hour }) {
  const group = (rows) => (
    <section className="card">
      <div className="section-head"><h2><Sk w={108} h={16} /></h2></div>
      <ul className="people">
        {Array.from({ length: rows }, (_, i) => (
          <li className="person" key={i}>
            <span className="person-skeleton">
              <Sk w={36} h={36} r="50%" />
              <span className="grow"><Sk w={`${52 + ((i * 19) % 28)}%`} h={14} /><Sk w={`${40 + ((i * 11) % 34)}%`} h={11} className="sk-gap" /></span>
              <span className="person-meta"><Sk w={96} h={22} r={99} /><Sk w={58} h={21} r={99} /></span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <div className="page-head"><h1>Good {hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, {name}</h1></div>
      <Skeleton label="Loading your day">
        <div className="today">
          <div className="stack">{group(3)}{group(2)}</div>
          <aside className="stack">
            <section className="card">
              <h2><Sk w={84} h={16} /></h2>
              <div className="stack"><Sk w="100%" h={10} r={99} /><Sk w="100%" h={10} r={99} /></div>
            </section>
          </aside>
        </div>
      </Skeleton>
    </>
  );
}

export default function Today() {
  const { me } = useApp();
  const { data, error, reload } = useLoad('/today', { on: ['lead-changed'], every: 60_000 });
  if (!data) {
    return error ? <Problem text={error} retry={reload} />
      : <TodaySkeleton name={me.name.split(' ')[0]} hour={new Date(Date.now() + 19800_000).getUTCHours()} />;
  }
  const { stats } = data;
  const team = me.role !== 'sales';
  const hour = new Date(Date.now() + 19800_000).getUTCHours();
  const nothing = !data.overdue.length && !data.due.length && !data.untouched.length && !data.returned.length && !data.failed.length;
  const came = (l) => `${nice(l.campaigns?.[l.campaigns.length - 1] || l.source)} · ${ago(l.createdAt)}`;
  const why = (t) => [t.note, t.lead.lastOutcome && `last call: ${outcomeLabel(t.lead.lastOutcome).toLowerCase()}`].filter(Boolean).join(' · ');
  return (
    <>
      <div className="page-head"><h1>Good {hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, {me.name.split(' ')[0]}</h1></div>
      {data.unassigned > 0 && (
        <Link className="callout" to="/leads?owner=none"><Icon name="team" /><span className="grow"><strong>{num(data.unassigned)} {data.unassigned === 1 ? 'lead has' : 'leads have'} no owner</strong><small>Nobody will call them until you assign them.</small></span><span className="btn primary">Assign now</span></Link>
      )}
      <div className="today">
        <div className="stack">
          {nothing && <section className="card"><Empty title="You are all caught up">{data.unassigned ? 'Nothing is due right now.' : 'Nothing is due and every lead has been contacted. New leads will show up here.'}</Empty></section>}
          <Group title="Overdue" late owner={team} rows={data.overdue} line={(t) => [fmtWhen(t.dueAt), why(t)].filter(Boolean).join(' · ')} />
          <Group title="Due today" owner={team} rows={data.due} line={(t) => [fmtTime(t.dueAt), why(t)].filter(Boolean).join(' · ')} />
          <Group title="Payment not finished" owner={team} hint="They tried to pay in the last 7 days and nobody has spoken to them since." rows={data.failed} line={(l) => `Tried ${ago(l.paymentFailedAt)}`} />
          <Group title="Came back" owner={team} hint="Signed up for something else after your last contact." rows={data.returned} line={(l) => `${nice(l.campaigns?.[l.campaigns.length - 1] || l.source)} · ${ago(l.lastRegisteredAt)}`} />
          <Group title="Not contacted yet" owner={team} rows={data.untouched} count={num(data.untouchedCount)} line={came}
            more={data.untouchedCount > data.untouched.length && <Link to={`/leads?contact=untouched&sort=score${team ? '' : `&owner=${me.id}`}`}>See all</Link>} />
        </div>
        <aside className="stack">
          <section className="card">
            <h2>{team ? 'Team today' : 'Your day'}</h2>
            <Progress label="Calls" value={stats.calls} target={stats.target?.callsPerDay} />
            <div className="pair-stats"><div><strong>{num(stats.connected)}</strong><span>connected</span></div><div><strong>{num(stats.messages)}</strong><span>messages</span></div></div>
          </section>
        </aside>
      </div>
    </>
  );
}
