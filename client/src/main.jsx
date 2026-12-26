import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ago, api, getToken, setToken } from './lib.js';
import { Avatar, Ctx, Drop, Field, Icon, Modal, Problem, Starting, Wordmark, useApp, useLoad, useSave } from './ui.jsx';
import LeadPanel from './LeadPanel.jsx';
import Today from './pages/Today.jsx';
import Leads from './pages/Leads.jsx';
import FollowUps from './pages/FollowUps.jsx';
import './styles.css';

const Reports = lazy(() => import('./pages/Reports.jsx'));
const Team = lazy(() => import('./pages/Team.jsx'));
const Messages = lazy(() => import('./pages/Messages.jsx'));
const Automations = lazy(() => import('./pages/Automations.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));

/* ── Signing in ─────────────────────────────────────────────────────────── */

function Login({ onIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { const r = await api.post('/auth/login', { email, password }); setToken(r.token); onIn(r.user); } catch (x) { setError(x.message); setBusy(false); }
  };
  return (
    <main className="login">
      <form onSubmit={submit}>
        <Wordmark size={34} note="CRM" />
        <h1>Sign in</h1>
        <Field label="Email"><input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <p className="problem" role="alert">{error}</p>}
        <button type="submit" className="btn primary wide" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button>
        <p className="muted">Forgot your password? Ask your admin for a new one.</p>
      </form>
    </main>
  );
}

function PasswordForm({ first, onDone }) {
  const [v, set] = useState({ current: '', next: '', again: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const f = (k, auto) => ({ type: 'password', autoComplete: auto, required: true, value: v[k], onChange: (e) => set({ ...v, [k]: e.target.value }) });
  return (
    <form className="stack" onSubmit={async (e) => {
      e.preventDefault();
      if (v.next !== v.again) { setError('The two new passwords are not the same.'); return; }
      setBusy(true); setError('');
      try { const r = await api.post('/auth/password', { current: v.current, next: v.next }); setToken(r.token); onDone(r.user); } catch (x) { setError(x.message); setBusy(false); }
    }}>
      <Field label={first ? 'Password you were given' : 'Current password'}><input {...f('current', 'current-password')} /></Field>
      <Field label="New password" hint="At least 8 characters, with letters and numbers"><input {...f('next', 'new-password')} /></Field>
      <Field label="New password again"><input {...f('again', 'new-password')} /></Field>
      {error && <p className="problem" role="alert">{error}</p>}
      <button type="submit" className="btn primary" disabled={busy}>Save password</button>
    </form>
  );
}

/* ── Header parts ───────────────────────────────────────────────────────── */

function Search() {
  const { openLead } = useApp();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [pick, setPick] = useState(0);
  const input = useRef(null);
  useEffect(() => {
    const key = (e) => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); input.current.focus(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setRows(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.get(`/leads?limit=8&q=${encodeURIComponent(q.trim())}`).then((r) => { if (live) { setRows(r.leads); setPick(0); } }).catch(() => {}), 220);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const go = (l) => { openLead(l._id, rows.map((r) => r._id)); setQ(''); input.current.blur(); };
  return (
    <div className="search" role="search">
      <Icon name="search" size={16} />
      <input ref={input} placeholder="Find a lead by name, phone or email" aria-label="Find a lead" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => setTimeout(() => setRows(null), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { setQ(''); e.currentTarget.blur(); }
          if (!rows?.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => Math.min(rows.length - 1, p + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => Math.max(0, p - 1)); }
          if (e.key === 'Enter') go(rows[pick]);
        }} />
      {rows && (
        <div className="search-results">
          {rows.map((l, i) => <button type="button" key={l._id} className={i === pick ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); go(l); }}><Avatar name={l.name} size={28} /><span><strong>{l.name || 'No name'}</strong><small>{[l.phone, l.email].filter(Boolean).join(' · ')}</small></span></button>)}
          {!rows.length && <p className="muted pad">Nobody matches “{q}”.</p>}
        </div>
      )}
    </div>
  );
}

function Bell() {
  const { openLead } = useApp();
  const nav = useNavigate();
  const { data, reload } = useLoad('/bell', { every: 30_000 });
  const before = useRef(null);
  useEffect(() => {
    if (!data) return;
    document.title = `${data.unread ? `(${data.unread}) ` : ''}Menler CRM`;
    // Something new arrived, so the lists on screen are out of date.
    if (before.current !== null && data.items[0]?._id !== before.current) window.dispatchEvent(new Event('lead-changed'));
    before.current = data.items[0]?._id || '';
  }, [data]);
  return (
    <Drop className="icon-btn" align="right" title="Notifications" label={<><Icon name="bell" />{data?.unread > 0 && <b className="count">{data.unread > 99 ? '99+' : data.unread}</b>}</>}>
      {(close) => (
        <div className="bell">
          <div className="section-head"><h3>Notifications</h3>{data?.unread > 0 && <button type="button" className="link" onClick={() => api.post('/bell/read').then(reload)}>Mark all read</button>}</div>
          {data?.items.map((n) => (
            <button type="button" key={n._id} className={`note-row${n.readAt ? '' : ' new'}`} onClick={() => { close(); if (n.kind === 'message' && n.lead) nav(`/messages/chat/${n.lead}`); else if (n.kind === 'campaign') nav('/messages/campaigns'); else if (n.lead) openLead(n.lead); else nav(n.kind === 'unassigned' ? '/leads?owner=none' : '/leads'); }}>
              <Icon name={{ payment: 'rupee', won: 'star', returned: 'refresh', automation: 'bolt', message: 'chat', campaign: 'send' }[n.kind] || 'leads'} size={16} /><span>{n.text}<small>{ago(n.at)}</small></span>
            </button>
          ))}
          {data && !data.items.length && <p className="muted pad">Nothing yet. New leads and payments show up here.</p>}
        </div>
      )}
    </Drop>
  );
}

function Me({ onOut, setMe }) {
  const { me, theme, setTheme, toast } = useApp();
  const [pw, setPw] = useState(false);
  const [, save] = useSave();
  return (
    <>
      <Drop className="me" align="right" title="Your account" label={<><Avatar name={me.name} size={30} /><span><strong>{me.name}</strong><small>{{ admin: 'Admin', manager: 'Manager', sales: 'Sales' }[me.role]}</small></span><Icon name="down" size={14} /></>}>
        {(close) => (
          <div className="drop-list">
            {me.role === 'sales' && (
              <button type="button" className="drop-item" aria-pressed={me.available} onClick={async () => { const r = await save(() => api.patch('/users/me', { available: !me.available }), me.available ? 'You will not be given new leads automatically' : 'You are back in the round'); if (r) setMe(r.user); }}>
                <i className="dot" style={{ background: me.available ? '#1d9e75' : '#b45309' }} /><span className="grow">{me.available ? 'Taking new leads' : 'Not taking new leads'}</span><em>Change</em>
              </button>
            )}
            <button type="button" className="drop-item" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} /><span className="grow">{theme === 'dark' ? 'Light screen' : 'Dark screen'}</span></button>
            <button type="button" className="drop-item" onClick={() => { close(); setPw(true); }}><Icon name="settings" size={16} /><span className="grow">Change password</span></button>
            <button type="button" className="drop-item" onClick={onOut}><Icon name="out" size={16} /><span className="grow">Sign out</span></button>
          </div>
        )}
      </Drop>
      {pw && <Modal title="Change password" size="small" onClose={() => setPw(false)}><PasswordForm onDone={(u) => { setMe(u); setPw(false); toast('Password changed'); }} /></Modal>}
    </>
  );
}

/* ── The frame ──────────────────────────────────────────────────────────── */

const NAV = [
  ['/', 'today', 'Today'], ['/leads', 'leads', 'Leads'], ['/follow-ups', 'calendar', 'Follow-ups'], ['/messages', 'chat', 'Messages'], ['/reports', 'reports', 'Reports'],
  ['/team', 'team', 'Team', ['admin', 'manager']], ['/automations', 'bolt', 'Automations', ['admin']], ['/settings', 'settings', 'Settings', ['admin']],
];

/** A page that breaks must not take the menu down with it. Going to another page clears it. */
class Guard extends Component {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  componentDidUpdate(old) { if (this.state.broken && old.at !== this.props.at) this.setState({ broken: false }); }
  render() { return this.state.broken ? <Problem text="Something went wrong on this page." retry={() => window.location.reload()} /> : this.props.children; }
}

function Frame({ setMe, onOut }) {
  const { me, openLead } = useApp();
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const leadId = params.get('lead');
  const close = useCallback(() => setParams((p) => { const n = new URLSearchParams(p); n.delete('lead'); return n; }, { replace: true }), [setParams]);
  useEffect(() => { document.querySelector('.page')?.scrollTo?.(0, 0); }, [pathname]);
  const items = NAV.filter(([, , , roles]) => !roles || roles.includes(me.role));
  const { queue } = useApp();
  const { data: chats } = useLoad('/messages/unread', { every: 20_000, on: ['chats-changed'] });
  return (
    <div className="frame">
      <nav className="side" aria-label="Main">
        <div className="side-logo"><Wordmark size={22} note="CRM" /></div>
        {items.map(([to, icon, label]) => <NavLink key={to} to={to} end={to === '/'}><Icon name={icon} size={19} /><span>{label}</span>{to === '/messages' && chats?.unread > 0 && <b className="count" aria-label={`${chats.unread} not read`}>{chats.unread > 99 ? '99+' : chats.unread}</b>}</NavLink>)}
      </nav>
      <div className="main">
        <header className="top"><Search /><Bell /><Me setMe={setMe} onOut={onOut} /></header>
        <main className="page">
          <Guard at={pathname}><Suspense fallback={<Starting inside />}>
            <Routes>
              <Route path="/" element={<Today />} />
              <Route path="/leads" element={<Leads />} />
              <Route path="/follow-ups" element={<FollowUps />} />
              <Route path="/messages/*" element={<Messages />} />
              <Route path="/reports" element={<Reports />} />
              {me.role !== 'sales' && <Route path="/team" element={<Team />} />}
              {me.role === 'admin' && <Route path="/automations/*" element={<Automations />} />}
              {me.role === 'admin' && <Route path="/settings/:tab?" element={<Settings />} />}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense></Guard>
        </main>
      </div>
      {leadId && <LeadPanel id={leadId} queue={queue} onClose={close} onOpen={(id) => openLead(id, queue)} />}
    </div>
  );
}

function Signed({ me, setMe, onOut }) {
  const [, setParams] = useSearchParams();
  const [settings, setSettings] = useState(null);
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [toasts, setToasts] = useState([]);
  const [queue, setQueue] = useState([]);
  const [theme, setThemeState] = useState(document.documentElement.dataset.theme);

  const refresh = useCallback(async () => {
    setError('');
    try {
      const [s, u] = await Promise.all([api.get('/settings'), api.get('/users')]);
      setSettings(s.settings); setUsers(u.users);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const toast = useCallback((text, tone = '') => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 7000 : 3000);
  }, []);
  const setTheme = (t) => { document.documentElement.dataset.theme = t; localStorage.setItem('menler-crm-theme', t); setThemeState(t); };
  const openLead = useCallback((id, ids) => {
    setQueue(ids || [id]);
    setParams((p) => { const n = new URLSearchParams(p); n.set('lead', id); return n; }, { replace: new URLSearchParams(window.location.search).has('lead') });
  }, [setParams]);

  const value = useMemo(() => ({
    me, settings, users, refresh, setSettings, toast, theme, setTheme, openLead, queue,
    nameOf: (id) => users.find((u) => u.id === String(id || ''))?.name || '',
    assignable: users.filter((u) => u.active && (me.role === 'admin' || u.inTeam)),
  }), [me, settings, users, refresh, toast, theme, openLead, queue]);

  if (error && !settings) return <main className="login"><Problem text={error} retry={refresh} /></main>;
  if (!settings) return <main className="login"><Starting /></main>;
  return (
    <Ctx.Provider value={value}>
      <Frame setMe={setMe} onOut={onOut} />
      <div className="toasts" aria-live="polite">{toasts.map((t) => <p key={t.id} className={`toast ${t.tone}`}><Icon name={t.tone === 'bad' ? 'alert' : 'check'} size={16} />{t.text}</p>)}</div>
    </Ctx.Provider>
  );
}

function App() {
  const [me, setMe] = useState(undefined); // undefined: checking, null: signed out
  const [error, setError] = useState('');
  const check = useCallback(() => {
    setError('');
    if (!getToken()) { setMe(null); return; }
    api.get('/auth/me').then((r) => setMe(r.user)).catch((e) => { if (e.status === 401) setMe(null); else setError(e.message); });
  }, []);
  useEffect(() => {
    check();
    const out = () => setMe(null);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, [check]);
  if (error) return <main className="login"><Problem text={error} retry={check} /></main>;
  if (me === undefined) return null;
  if (!me) return <Login onIn={setMe} />;
  if (me.mustChangePassword) return <main className="login"><div className="login-box"><Wordmark size={34} note="CRM" /><h1>Set your own password</h1><PasswordForm first onDone={setMe} /></div></main>;
  return <Signed key={me.id} me={me} setMe={setMe} onOut={() => { setToken(null); setMe(null); }} />;
}

document.documentElement.dataset.theme = localStorage.getItem('menler-crm-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
