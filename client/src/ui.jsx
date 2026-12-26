import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './lib.js';

/* ── Shared state: who is signed in, settings, people ───────────────────── */

export const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

/** Loads something and reloads it on demand, keeping the old answer on screen meanwhile. */
export function useLoad(path, { on = [], every = 0 } = {}) {
  const [state, set] = useState({ data: null, error: '', loading: true });
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const run = ++latest.current;
    set((s) => ({ ...s, loading: true }));
    try {
      const data = await api.get(path);
      if (run === latest.current) set({ data, error: '', loading: false });
    } catch (e) {
      if (run === latest.current) set((s) => ({ ...s, error: e.message, loading: false }));
    }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  const events = on.join();
  useEffect(() => {
    const names = events ? events.split(',') : [];
    names.forEach((n) => window.addEventListener(n, load));
    const timer = every ? setInterval(() => { if (!document.hidden) load(); }, every) : null;
    return () => { names.forEach((n) => window.removeEventListener(n, load)); clearInterval(timer); };
  }, [events, every, load]);
  return { ...state, reload: load };
}

/** Runs a save, showing the button as busy and any problem as a message. */
export function useSave() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const save = async (work, done) => {
    setBusy(true);
    try {
      const out = await work();
      if (done) toast(done);
      return out ?? true;
    } catch (e) {
      toast(e.message, 'bad');
      return null;
    } finally { setBusy(false); }
  };
  return [busy, save];
}

/* ── Icons ──────────────────────────────────────────────────────────────── */

const PATHS = {
  today: 'M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  leads: 'M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.500V20M10 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM20 20v-1.500a3.500 3.500 0 0 0-2.600-3.400M15 4.700a3.500 3.500 0 0 1 0 6.700',
  calendar: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM4 10h16M8 3v4M16 3v4',
  reports: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  team: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4',
  bell: 'M6 10a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6ZM10 20a2 2 0 0 0 4 0',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6 6 18',
  down: 'M6 9l6 6 6-6',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  phone: 'M21 16.500v2.700a1.800 1.800 0 0 1-2 1.800A17.800 17.800 0 0 1 3 5a1.800 1.800 0 0 1 1.800-2h2.700a1.800 1.800 0 0 1 1.800 1.500l.6 2.500a1.800 1.800 0 0 1-.5 1.800L8.200 10a14.400 14.400 0 0 0 5.800 5.800l1.200-1.200a1.800 1.800 0 0 1 1.800-.5l2.500.6a1.800 1.800 0 0 1 1.500 1.800Z',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  note: 'M5 4h14v11l-5 5H5zM14 20v-5h5M8.500 9h7M8.500 13h3',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2',
  flag: 'M5 21V4M5 4h12l-2 4 2 4H5',
  rupee: 'M7 4h10M7 8.500h10M7 4h3a4.500 4.500 0 0 1 0 9H7l7 7',
  alert: 'M12 4 2.500 20h19L12 4ZM12 10v4M12 17v.1',
  filter: 'M4 5h16l-6 8v6l-4-2v-4L4 5Z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  star: 'M12 3.500l2.600 5.400 5.900.8-4.300 4.100 1 5.900L12 16.900l-5.200 2.800 1-5.900L3.500 9.700l5.900-.8L12 3.500Z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16v4Z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  user: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v1.500M12 19.500V21M3 12h1.500M19.500 12H21M5.600 5.600l1 1M17.400 17.400l1 1M5.600 18.400l1-1M17.400 6.600l1-1',
  moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500Z',
  out: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  refresh: 'M20 11a8 8 0 0 0-14.500-3.500L4 9M4 4v5h5M4 13a8 8 0 0 0 14.500 3.500L20 15M20 20v-5h-5',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700L12 17',
  up: 'M6 15l6-6 6 6',
  minus: 'M5 12h14',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  video: 'M4 6h11v12H4zM15 10.500l5-3v9l-5-3',
  split: 'M12 3v6M12 9 6 15v6M12 9l6 6v6',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6l1-7Z',
  chat: 'M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-5 4v-4H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM8 9.500h8M8 12.500h5',
  send: 'M20 4 3.500 10.500l6.500 3L20 4ZM20 4l-6.500 16.500-3.500-7',
};
export function Icon({ name, size = 18 }) {
  if (name === 'whatsapp') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2a10 10 0 0 0-8.600 15L2 22l5.100-1.300A10 10 0 1 0 12 2Zm0 18.200a8.200 8.200 0 0 1-4.200-1.200l-.3-.2-3 .8.800-2.900-.2-.3A8.200 8.200 0 1 1 12 20.200Zm4.500-6.100c-.2-.1-1.500-.7-1.700-.8-.2-.1-.4-.1-.6.1-.2.3-.6.8-.8 1-.1.2-.3.2-.5.1a6.700 6.700 0 0 1-3.400-2.900c-.3-.4.300-.4.700-1.300.1-.2 0-.3 0-.5l-.8-1.800c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.7.300-.2.3-.9.9-.9 2.100 0 1.300.9 2.500 1 2.600.2.200 1.800 2.700 4.300 3.800 1.600.7 2.200.7 3 .6.500-.1 1.500-.6 1.700-1.200.2-.6.2-1.100.1-1.200 0-.2-.2-.2-.3-.3Z" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 2.600 : 1.700} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/* ── Building blocks ────────────────────────────────────────────────────── */

export const Btn = ({ icon, kind = '', busy, children, className = '', ...p }) => (
  <button type="button" className={`btn ${kind} ${className}`} {...p} disabled={busy || p.disabled}>
    {icon && <Icon name={icon} size={16} />}{children && <span>{children}</span>}
  </button>
);
export const IconBtn = ({ icon, label, size = 18, className = '', children, ...p }) => (
  <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...p}><Icon name={icon} size={size} />{children}</button>
);

export function Field({ label, hint, children, wide }) {
  return <label className={`field${wide ? ' wide' : ''}`}><span className="field-label">{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

const HUES = ['#534ab7', '#0f766e', '#b45309', '#be185d', '#1d4ed8', '#7c3aed', '#15803d', '#9f1239'];
export function Avatar({ name, size = 32 }) {
  const n = String(name || '?').trim();
  const letters = (n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('') || '?').toUpperCase();
  const hue = HUES[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
  return <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38, background: hue }} aria-hidden="true">{letters}</span>;
}

export function StagePill({ stage }) {
  const { settings } = useApp();
  const s = settings.stages.find((x) => x.key === stage) || { label: stage, color: '#78716c' };
  return <span className="stage-pill" style={{ '--c': s.color }}><i />{s.label}</span>;
}
export function Heat({ score }) {
  const level = score >= 60 ? 'hot' : score >= 30 ? 'warm' : 'cold';
  return <span className={`heat ${level}`} title={`Score ${score} out of 100`}>{level === 'hot' ? 'Hot' : level === 'warm' ? 'Warm' : 'Cold'} {score}</span>;
}

export const Empty = ({ title, children, action }) => <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}{action}</div>;
export const Problem = ({ text, retry }) => <div className="problem" role="alert"><Icon name="alert" /><span>{text}</span>{retry && <Btn onClick={retry}>Try again</Btn>}</div>;
export const Loading = ({ rows = 5 }) => <div className="loading" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;

/**
 * One grey block standing in for something still loading. Give it the size of
 * the thing it replaces: a skeleton is only worth having if the screen does
 * not jump when the real content lands on top of it.
 */
export const Sk = ({ w = '100%', h = 12, r = 6, className = '' }) => (
  <span className={`sk ${className}`} style={{ width: typeof w === 'number' ? `${w}px` : w, height: h, borderRadius: r }} />
);
/**
 * Wraps a screen's worth of skeleton, and tells a screen reader to wait.
 * Held back for a third of a second by CSS: when the answer comes quickly the
 * screen simply appears, rather than flashing a placeholder on the way past.
 */
export const Skeleton = ({ label = 'Loading', children }) => (
  <div className="skeleton" role="status" aria-busy="true" aria-label={label}>{children}</div>
);

/** The moment before the app itself is ready. Also held back, and quiet. */
export const Starting = ({ inside }) => (
  <div className={`starting${inside ? ' inside' : ''}`} role="status" aria-label="Loading">
    {inside ? <i /> : <Wordmark size={26} note="CRM" />}
  </div>
);

/** A window over the page. Escape and the backdrop close it; focus goes in and comes back. */
export function Modal({ title, onClose, children, footer, size = '' }) {
  const box = useRef(null);
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    if (!box.current.contains(document.activeElement)) box.current.focus();
    const key = (e) => {
      const open = document.querySelectorAll('.modal');
      if (open[open.length - 1] !== box.current) return; // only the one on top
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); }
      if (e.key === 'Tab') {
        const can = [...box.current.querySelectorAll('button,a[href],input,select,textarea,[tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent);
        if (!can.length) return;
        const edge = e.shiftKey ? can[0] : can[can.length - 1];
        if (document.activeElement === edge || document.activeElement === box.current) { e.preventDefault(); (e.shiftKey ? can[can.length - 1] : can[0]).focus(); }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('keydown', key, true); before?.focus?.(); };
  }, []);
  // On the page itself, not where it was opened: a moved or scrolled parent would trap it.
  return createPortal((
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${size}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} ref={box}>
        <header><h2 id={id}>{title}</h2><IconBtn icon="x" label="Close" onClick={onClose} /></header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  ), document.body);
}

/** A button that opens a small panel beneath it. */
export function Drop({ label, className = 'chip', children, align = 'left', title }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const out = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); ref.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key, true); };
  }, [open]);
  return (
    <div className="drop" ref={ref}>
      <button type="button" className={className} aria-expanded={open} aria-label={title} title={title} onClick={() => setOpen(!open)}>{label}</button>
      {open && <div className={`drop-panel ${align}`}>{typeof children === 'function' ? children(() => setOpen(false)) : children}</div>}
    </div>
  );
}

/** A filter chip: choose one or several from a list, with a search box when it is long. */
export function Choose({ label, options, value, onChange, single }) {
  const [find, setFind] = useState('');
  const chosen = value ? String(value).split(',') : [];
  const names = chosen.map((v) => options.find((o) => o.value === v)?.label || v);
  const text = !chosen.length ? label : names.length === 1 ? names[0] : `${label}: ${names.length}`;
  const shown = options.filter((o) => o.label.toLowerCase().includes(find.toLowerCase()));
  return (
    <Drop className={`chip${chosen.length ? ' on' : ''}`} label={<><span className="chip-text">{text}</span><Icon name="down" size={14} /></>} title={chosen.length ? `${label}: ${names.join(', ')}` : label}>
      {(close) => (
        <>
          {options.length > 8 && <input className="drop-search" autoFocus placeholder={`Find in ${label.toLowerCase()}`} value={find} onChange={(e) => setFind(e.target.value)} />}
          <div className="drop-list">
            {shown.map((o) => {
              const on = chosen.includes(o.value);
              return (
                <button type="button" key={o.value} className="drop-item" aria-pressed={on} onClick={() => {
                  if (single) { onChange(on ? '' : o.value); close(); } else onChange((on ? chosen.filter((v) => v !== o.value) : [...chosen, o.value]).join(','));
                }}>
                  <span className="tick">{on && <Icon name="check" size={14} />}</span>
                  {o.color && <i className="dot" style={{ background: o.color }} />}
                  <span className="grow">{o.label}</span>{o.n !== undefined && <em>{o.n}</em>}
                </button>
              );
            })}
            {!shown.length && <p className="muted pad">Nothing here</p>}
          </div>
          {chosen.length > 0 && <button type="button" className="drop-clear" onClick={() => { onChange(''); close(); }}>Clear</button>}
        </>
      )}
    </Drop>
  );
}

/** Asks before something that cannot simply be undone. */
export function Confirm({ title, children, yes, danger, busy, onYes, onClose }) {
  return (
    <Modal title={title} size="small" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind={danger ? 'danger' : 'primary'} busy={busy} onClick={onYes}>{yes}</Btn></>}>{children}</Modal>
  );
}

export function Wordmark({ size = 22, note }) {
  return (
    <span className="wordmark" style={{ fontSize: size }}>
      <span className="wm"><span className="wm-rule">menle</span>r<i /></span>{note && <em>{note}</em>}
    </span>
  );
}
