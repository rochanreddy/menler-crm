import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, fmtMonth, istDay, num } from '../lib.js';
import { Avatar, Btn, Field, Modal, Problem, useApp, useLoad, useSave } from '../ui.jsx';

const ROLES = { admin: 'Admin', manager: 'Manager', sales: 'Sales' };
const ROLE_HELP = {
  admin: 'Sees and changes everything: all leads, assigning, people, settings and downloads.',
  manager: 'Sees their own team and leads nobody has yet, assigns within the team and sets targets.',
  sales: 'Sees only the leads assigned to them.',
};

/** Shown once, straight after it is made. It cannot be looked up again. */
function NewPassword({ person, password, onClose }) {
  const { toast } = useApp();
  const text = `Menler CRM: ${window.location.origin}\nEmail: ${person.email}\nTemporary password: ${password}\nYou will be asked to set your own.`;
  return (
    <Modal title={`Sign-in details for ${person.name}`} size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Close</Btn><Btn kind="primary" onClick={() => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Could not copy. Select the text instead.', 'bad'))}>Copy</Btn></>}>
      <p className="muted">Send this to them now. The password is not shown again.</p>
      <pre className="secret">{text}</pre>
    </Modal>
  );
}

function PersonSheet({ person, onClose, onMade }) {
  const { users, refresh } = useApp();
  const [v, set] = useState(person ? { name: person.name, email: person.email, phone: person.phone, role: person.role, manager: person.manager || '' } : { role: 'sales', manager: '' });
  const [busy, save] = useSave();
  const f = (k) => ({ value: v[k] || '', onChange: (e) => set({ ...v, [k]: e.target.value }) });
  const submit = async (e) => {
    e.preventDefault();
    const r = await save(() => (person ? api.patch(`/users/${person.id}`, v) : api.post('/users', v)), person ? 'Saved' : '');
    if (r) { await refresh(); if (person) onClose(); else onMade(r); }
  };
  const managers = users.filter((u) => u.active && ['manager', 'admin'].includes(u.role) && u.id !== person?.id);
  return (
    <Modal title={person ? `Edit ${person.name}` : 'Add a person'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><button type="submit" form="person" className="btn primary" disabled={busy}>{person ? 'Save' : 'Add person'}</button></>}>
      <form id="person" className="form-grid" onSubmit={submit}>
        <Field label="Name"><input required autoFocus {...f('name')} /></Field>
        <Field label="Email"><input type="email" required {...f('email')} /></Field>
        <Field label="Phone (optional)"><input type="tel" {...f('phone')} /></Field>
        <Field label="Role"><select {...f('role')}>{Object.entries(ROLES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <p className="muted wide">{ROLE_HELP[v.role]}</p>
        {v.role === 'sales' && <Field label="Reports to" wide><select {...f('manager')}><option value="">Nobody</option>{managers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>}
      </form>
    </Modal>
  );
}

function SwitchOff({ person, open, onClose }) {
  const { users, refresh } = useApp();
  const [to, setTo] = useState('');
  const [busy, save] = useSave();
  return (
    <Modal title={`Switch off ${person.name}?`} size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="danger" busy={busy} onClick={async () => { if (await save(() => api.patch(`/users/${person.id}`, { active: false, moveLeadsTo: to || null }), `${person.name} can no longer sign in`)) { await refresh(); onClose(); } }}>Switch off</Btn></>}>
      <div className="stack">
        <p>They are signed out straight away. Their calls and sales stay in the reports.</p>
        <Field label={`Give their ${num(open)} open leads to`}><select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Nobody yet (unassigned)</option>{users.filter((u) => u.active && u.id !== person.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      </div>
    </Modal>
  );
}

function Targets({ people }) {
  const [month, setMonth] = useState(istDay().slice(0, 7));
  const { data, reload } = useLoad(`/targets?month=${month}`);
  const [edit, setEdit] = useState({});
  const [busy, save] = useSave();
  const value = (id, k) => edit[id]?.[k] ?? data?.targets.find((t) => t.user === id)?.[k] ?? '';
  const changed = Object.keys(edit);
  return (
    <section className="card">
      <div className="section-head"><h2>Targets for {fmtMonth(`${month}-15T00:00:00+05:30`)}</h2><input type="month" aria-label="Month" value={month} onChange={(e) => { if (e.target.value) { setMonth(e.target.value); setEdit({}); } }} /></div>
      <div className="table-wrap flat"><table>
        <thead><tr><th>Person</th><th>Course fees (₹)</th><th>Sales won</th><th>Calls a day</th></tr></thead>
        <tbody>{people.map((p) => (
          <tr key={p.id}><td>{p.name}</td>{['revenue', 'wins', 'callsPerDay'].map((k) => <td key={k}><input type="number" min="0" aria-label={`${p.name}: ${{ revenue: 'course fees', wins: 'sales won', callsPerDay: 'calls a day' }[k]}`} value={value(p.id, k)} onChange={(e) => setEdit({ ...edit, [p.id]: { ...edit[p.id], [k]: e.target.value } })} /></td>)}</tr>
        ))}</tbody>
      </table></div>
      {changed.length > 0 && <Btn kind="primary" busy={busy} onClick={async () => {
        const ok = await save(() => Promise.all(changed.map((id) => api.put('/targets', { user: id, month, revenue: value(id, 'revenue'), wins: value(id, 'wins'), callsPerDay: value(id, 'callsPerDay') }))), 'Targets saved');
        if (ok) { setEdit({}); reload(); }
      }}>Save targets</Btn>}
    </section>
  );
}

export default function Team() {
  const { me, users, refresh } = useApp();
  const admin = me.role === 'admin';
  const { data, error, reload } = useLoad(admin ? '/users/load' : null, { on: ['lead-changed'] });
  const [sheet, setSheet] = useState(null);
  const [, save] = useSave();
  const people = users.filter((u) => admin || u.inTeam);
  const load = (id) => data?.load[id] || { open: 0, untouched: 0, overdue: 0 };
  return (
    <>
      <div className="page-head"><h1>Team</h1><span className="grow" />{admin && <Btn icon="plus" kind="primary" onClick={() => setSheet({ type: 'edit' })}>Add person</Btn>}</div>
      {error && <Problem text={error} retry={reload} />}
      <section className="card">
        <ul className="team">
          {people.map((u) => {
            const l = load(u.id);
            return (
              <li key={u.id} className={u.active ? '' : 'off'}>
                <Avatar name={u.name} size={42} />
                <div className="grow"><strong>{u.name}</strong><small>{[ROLES[u.role], u.email, !u.active && 'Switched off', u.active && u.role === 'sales' && !u.available && 'Not taking new leads'].filter(Boolean).join(' · ')}</small><small>{u.mustChangePassword ? 'Has not signed in yet' : u.lastLoginAt ? `Last signed in ${ago(u.lastLoginAt)}` : ''}</small></div>
                {admin && u.active && <div className="load"><Link to={`/leads?owner=${u.id}`}><b>{num(l.open)}</b> open</Link><Link to={`/leads?owner=${u.id}&contact=untouched`} className={l.untouched ? 'late' : ''}><b>{num(l.untouched)}</b> not contacted</Link><span className={l.overdue ? 'late' : ''}><b>{num(l.overdue)}</b> overdue</span></div>}
                {admin && (
                  <div className="row">
                    <Btn onClick={() => setSheet({ type: 'edit', person: u })}>Edit</Btn>
                    {u.id !== me.id && u.active && <Btn onClick={async () => { const r = await save(() => api.post(`/users/${u.id}/reset-password`)); if (r) setSheet({ type: 'password', person: u, password: r.password }); }}>New password</Btn>}
                    {u.id !== me.id && (u.active ? <Btn onClick={() => setSheet({ type: 'off', person: u })}>Switch off</Btn> : <Btn onClick={() => save(() => api.patch(`/users/${u.id}`, { active: true }), `${u.name} can sign in again`).then(refresh)}>Switch on</Btn>)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {admin && <section className="card"><h2>What each role can do</h2><dl className="facts">{Object.entries(ROLES).map(([k, l]) => <div key={k} className="pair"><dt>{l}</dt><dd>{ROLE_HELP[k]}</dd></div>)}</dl></section>}
      <Targets people={people.filter((u) => u.active && u.role !== 'admin')} />
      {sheet?.type === 'edit' && <PersonSheet person={sheet.person} onClose={() => setSheet(null)} onMade={(r) => setSheet({ type: 'password', person: r.user, password: r.password })} />}
      {sheet?.type === 'password' && <NewPassword person={sheet.person} password={sheet.password} onClose={() => setSheet(null)} />}
      {sheet?.type === 'off' && <SwitchOff person={sheet.person} open={load(sheet.person.id).open} onClose={() => setSheet(null)} />}
    </>
  );
}
