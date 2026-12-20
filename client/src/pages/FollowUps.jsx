import { useState } from 'react';
import { addDays, dayStart, fmtMonth, fmtShort, fmtTime, fmtWeekday, istDay, query } from '../lib.js';
import { Btn, Choose, Empty, IconBtn, Loading, Problem, useApp, useLoad } from '../ui.jsx';
import { PersonRow } from './Today.jsx';

/** A month of follow-ups, with the chosen day written out underneath. */
export default function FollowUps() {
  const { me, users, nameOf } = useApp();
  const today = istDay();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [day, setDay] = useState(today);
  const [owner, setOwner] = useState('');
  const first = `${month}-01`;
  const start = addDays(first, -((new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7)); // weeks start on Monday
  const end = addDays(start, 41);
  const { data, error, reload } = useLoad(`/tasks?${query({ from: start, to: end, owner })}`, { on: ['lead-changed'] });
  const shift = (n) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
    setMonth(d); setDay(d === today.slice(0, 7) ? today : `${d}-01`);
  };
  const byDay = new Map();
  for (const t of data?.tasks || []) { const d = istDay(t.dueAt); byDay.set(d, [...(byDay.get(d) || []), t]); }
  const rows = byDay.get(day) || [];
  const now = Date.now();
  return (
    <>
      <div className="page-head">
        <h1>Follow-ups</h1>
        {me.role !== 'sales' && <Choose label="Everyone" single value={owner} onChange={setOwner} options={users.filter((u) => u.active && (me.role === 'admin' || u.inTeam)).map((u) => ({ value: u.id, label: u.name }))} />}
      </div>
      {error && <Problem text={error} retry={reload} />}
      <div className="follow">
        <section className="card">
          <div className="section-head"><h2>{fmtMonth(dayStart(first))}</h2><div className="row"><Btn onClick={() => { setMonth(today.slice(0, 7)); setDay(today); }}>Today</Btn><IconBtn icon="left" label="Previous month" onClick={() => shift(-1)} /><IconBtn icon="right" label="Next month" onClick={() => shift(1)} /></div></div>
          <div className="cal">
            {Array.from({ length: 7 }, (_, i) => <span key={i} className="cal-head">{fmtWeekday(dayStart(addDays(start, i)))}</span>)}
            {Array.from({ length: 42 }, (_, i) => {
              const d = addDays(start, i);
              const list = byDay.get(d) || [];
              const late = list.filter((t) => new Date(t.dueAt) < now).length;
              return (
                <button type="button" key={d} className={`cal-day${d.slice(0, 7) !== month ? ' other' : ''}${d === today ? ' today' : ''}`} aria-pressed={d === day} aria-label={`${fmtShort(dayStart(d))}, ${list.length} follow-ups`} onClick={() => setDay(d)}>
                  <span>{Number(d.slice(8))}</span>
                  {list.slice(0, 3).map((t) => <em key={t._id} className={new Date(t.dueAt) < now ? 'late' : ''}>{fmtTime(t.dueAt)} {t.lead.name}</em>)}
                  {list.length > 3 && <small>+{list.length - 3} more</small>}
                  {list.length > 0 && <b className={late ? 'late' : ''}>{list.length}</b>}
                </button>
              );
            })}
          </div>
        </section>
        <section className="card">
          <div className="section-head"><h2>{day === today ? 'Today' : fmtShort(dayStart(day))} <span className="badge">{rows.length}</span></h2></div>
          {!data ? <Loading rows={3} /> : rows.length ? (
            <ul className="people">{rows.map((t) => <PersonRow key={t._id} lead={t.lead} ids={rows.map((r) => r.lead._id)} late={new Date(t.dueAt) < now} line={[fmtTime(t.dueAt), t.note, me.role !== 'sales' && nameOf(t.owner)].filter(Boolean).join(' · ')} />)}</ul>
          ) : <Empty title="No follow-ups on this day" />}
        </section>
      </div>
    </>
  );
}
