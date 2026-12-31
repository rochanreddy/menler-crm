import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ago, api, fmtWhen, fromInput, nice, num, toInput } from '../lib.js';
import { ActionFields, Wait, freshStep, span } from './SalesAutomations.jsx';
import { Btn, Confirm, Empty, Field, Icon, IconBtn, Loading, Modal, Problem, useApp, useLoad, useSave } from '../ui.jsx';
import { EmailFields, WhatsAppFields, Words, useBlanks } from '../MessageFields.jsx';

/* ── The kinds of step ──────────────────────────────────────────────────── */

const W = 224;
const H = 92;
export const KINDS = {
  trigger: { label: 'Trigger', icon: 'bolt', tone: '#c2570c' },
  zoom: { label: 'Zoom', icon: 'video', tone: '#2563eb', about: 'Register them and get their own link', fresh: { meetingId: '', kind: 'meeting' } },
  whatsapp: { label: 'WhatsApp', icon: 'whatsapp', tone: '#15803d', about: 'Send a template, or answer in the chat', fresh: { template: '', lang: 'en', text: '', values: {} } },
  email: { label: 'Email', icon: 'mail', tone: '#534ab7', about: 'Send an email', fresh: { subject: '', text: '', button: '', url: '' } },
  wait: { label: 'Wait', icon: 'clock', tone: '#8c4a00', about: 'For a time, or until before the event', fresh: { mode: 'for', minutes: 1440, at: '' } },
  if: { label: 'Yes or no', icon: 'split', tone: '#0f766e', about: 'Go one way or the other', fresh: { field: 'contacted', value: '' } },
  reply: { label: 'Wait for a reply', icon: 'chat', tone: '#15803d', about: 'Go a different way for each answer', fresh: { minutes: 1440, choices: [] } },
  followup: { label: 'Follow-up', icon: 'calendar', tone: '#be185d', about: 'Set one for the salesperson' },
  notify: { label: 'CRM alert', icon: 'bell', tone: '#be185d', about: 'Tell your team inside the CRM' },
  alert: { label: 'Message your team', icon: 'send', tone: '#be185d', about: 'Tell the salesperson by email or WhatsApp', fresh: { to: 'owner', via: 'email', subject: '{name} needs a call', text: 'Hi {owner_name},\n\n{name} is waiting to hear from you.\n\nPhone: {phone}' } },
  stage: { label: 'Change stage', icon: 'flag', tone: '#be185d', about: 'Move the lead' },
  assign: { label: 'Reassign', icon: 'user', tone: '#be185d', about: 'Give the lead to someone else' },
  tag: { label: 'Add a tag', icon: 'star', tone: '#be185d', about: 'Mark the lead' },
  untag: { label: 'Remove a tag', icon: 'x', tone: '#be185d', about: 'Take a mark off the lead', fresh: { tag: '' } },
  field: { label: 'Fill in a field', icon: 'edit', tone: '#be185d', about: 'Write one of your own fields', fresh: { key: '', value: '' } },
};
const GROUPS = [['Messages', ['whatsapp', 'email', 'zoom']], ['Rules', ['wait', 'reply', 'if']], ['Your team', ['followup', 'notify', 'alert', 'assign']], ['The lead', ['stage', 'tag', 'untag', 'field']]];
export const STARTS = [
  ['signup', 'Someone registers', 'Any form or campaign page on menler.in. People who came before count too, if they register again.'],
  ['download', 'Someone takes a free PDF', 'Any playbook, curriculum, brochure, event file or PDF page on menler.in, including ones added later. Each PDF is sent to a person once. A form with its own journey is left to that one.'],
  ['paid', 'Someone pays', 'Use this for paid workshops, so the link goes only to people who have paid.'],
  ['new_lead', 'A new lead comes in', 'Somebody the CRM has not seen before.'],
  ['payment_unfinished', 'A payment is started but not finished', 'Noticed about 20 minutes after they leave the checkout.'],
  ['stage', 'A lead moves to a stage', ''],
];
const CHECKS = [['contacted', 'Has our team contacted them?'], ['paid_course', 'Have they paid for a course?'], ['attended', 'Did they come to the event?'], ['has_owner', 'Do they have a salesperson?'], ['has_whatsapp', 'Do they have a phone number?'], ['has_email', 'Do they have an email address?'], ['stage', 'Are they in this stage?'], ['program', 'Are they interested in this course?'], ['tag', 'Do they have this tag?'], ['campaign', 'Did they register for this campaign?'], ['custom', 'Is one of your own fields filled in?']];

const portsOf = (n) => (n.type === 'trigger' ? [['next', '']] : n.type === 'wait' ? (n.data.mode === 'for' ? [['next', '']] : [['next', 'In time'], ['late', 'Too late']])
  : n.type === 'reply' ? [...(n.data.choices || []).map((c, i) => [`c${i}`, c || `Answer ${i + 1}`]), ['typed', n.data.choices?.length ? 'Other words' : 'They write'], ['none', 'No answer']]
  : n.type === 'if' ? [['yes', 'Yes'], ['no', 'No']] : ['zoom', 'whatsapp', 'email'].includes(n.type) ? [['ok', n.type === 'zoom' ? 'Done' : 'Sent'], ['fail', 'Failed']] : [['next', '']]);
const portTone = { ok: 'good', yes: 'good', fail: 'bad', no: 'bad', late: 'bad', none: 'bad' };
/** A box with many ways out is wider, and grows from its middle so the lines into it stay straight. */
const wide = (n) => Math.max(W, (portsOf(n).length + 1) * 92 * (portsOf(n).length > 2));
const newId = () => `n${Math.random().toString(36).slice(2, 10)}`;

export function startText(t, settings) {
  if (!t) return '';
  if (t.type === 'signup') return t.label ? `Sends the form “${t.label}”` : t.campaign ? `Registers for ${nice(t.campaign)}` : 'Registers for anything';
  if (t.type === 'paid') return `Pays ${t.amount ? `₹${num(t.amount)}` : ''}${t.program ? ` for ${nice(t.program)}` : t.amount ? '' : 'for anything'}`.replace('  ', ' ');
  if (t.type === 'stage') return `Moves to ${settings.stages.find((s) => s.key === t.stage)?.label || '…'}`;
  return STARTS.find(([k]) => k === t.type)?.[1] || 'Choose what starts it';
}
function summary(n, settings, nameOf, emails) {
  const d = n.data;
  if (n.type === 'trigger') return startText(d, settings);
  if (n.type === 'zoom') return d.meetingId ? `Registers them in ${d.kind} ${d.meetingId}` : 'Uses the event’s Zoom link';
  const own = (key) => settings.fields?.find((f) => f.key === key)?.label;
  if (n.type === 'whatsapp') return d.text || (d.mode === 'chat' ? 'Write the message' : 'Choose a template');
  if (n.type === 'email') return d.subject || (d.templateId ? emails?.find((t) => t._id === d.templateId)?.name || 'An email from the library' : 'Write the email');
  if (n.type === 'reply') return d.minutes ? `Up to ${span(d.minutes)}` : 'Say how long to wait';
  if (n.type === 'alert') return d.subject && d.via === 'email' ? d.subject : `Tell ${{ owner: 'the salesperson', manager: 'their manager', admins: 'the admins' }[d.to]} on ${d.via === 'email' ? 'email' : 'WhatsApp'}`;
  if (n.type === 'untag') return d.tag || 'Type a tag';
  if (n.type === 'field') return own(d.key) ? `${own(d.key)}: ${d.value || 'empty it'}` : 'Choose a field';
  if (n.type === 'if' && d.field === 'custom') return own(d.key) ? `Is ${own(d.key)} ${d.value ? `“${d.value}”` : 'filled in'}?` : 'Choose a field';
  if (n.type === 'wait') return { for: span(d.minutes), before: d.minutes ? `Until ${span(d.minutes)} before the event` : 'Until the event starts', after: `Until ${span(d.minutes)} after the event starts`, at: d.at ? `Until ${fmtWhen(d.at)}` : 'Choose a date' }[d.mode];
  if (n.type === 'if') return CHECKS.find(([k]) => k === d.field)?.[1] || 'Choose what to check';
  if (n.type === 'followup') return d.note || 'Set a follow-up';
  if (n.type === 'notify') return `Tell ${{ owner: 'the salesperson', manager: 'their manager', admins: 'the admins' }[d.to] || '…'}`;
  if (n.type === 'stage') return settings.stages.find((s) => s.key === d.stage)?.label || 'Choose a stage';
  if (n.type === 'assign') return d.user ? nameOf(d.user) : 'The next salesperson';
  return d.tag || 'Type a tag';
}

/* ── Arranging ──────────────────────────────────────────────────────────── */

/** A tidy tree: each step under the one it follows, children side by side. */
function tidy(nodes, edges) {
  const kids = (id) => edges.filter((e) => e.from === id).map((e) => e.to);
  const depth = new Map();
  const put = (id, d, path) => { if (path.includes(id) || (depth.get(id) ?? -1) >= d) return; depth.set(id, d); kids(id).forEach((k) => put(k, d + 1, [...path, id])); };
  const roots = nodes.filter((n) => n.type === 'trigger' || !edges.some((e) => e.to === n.id));
  roots.forEach((r) => put(r.id, 0, []));
  const x = new Map();
  let next = 0;
  const place = (id) => {
    if (x.has(id)) return x.get(id);
    const begin = next;
    const w = wide(nodes.find((n) => n.id === id));
    x.set(id, next);
    const mine = [...new Set(kids(id))].filter((k) => !x.has(k) && depth.get(k) === depth.get(id) + 1).map(place);
    if (mine.length) x.set(id, (mine[0] + mine.at(-1)) / 2); else { x.set(id, next + (w - W) / 2); next += w + 40; }
    next = Math.max(next, begin + w + 40);
    return x.get(id);
  };
  roots.forEach((r) => place(r.id));
  return nodes.map((n) => (x.has(n.id) ? { ...n, x: Math.round(x.get(n.id)), y: (depth.get(n.id) || 0) * 170 } : n));
}
/** The nearest empty place at or beside a point. */
function freeSpot(nodes, x, y) {
  const hit = (px) => nodes.some((n) => Math.abs(n.x - px) < (W + wide(n)) / 2 + 20 && Math.abs(n.y - y) < H + 30);
  for (let i = 0; i < 30; i++) for (const s of [1, -1]) { const px = x + s * i * (W + 36); if (!hit(px)) return { x: px, y }; }
  return { x, y };
}

/* ── The canvas ─────────────────────────────────────────────────────────── */

function StepMenu({ at, onPick, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const out = (e) => { if (!ref.current?.contains(e.target)) onClose(); };
    const key = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', out, true);
    document.addEventListener('keydown', key);
    ref.current?.querySelector('button')?.focus({ preventScroll: true });
    return () => { document.removeEventListener('pointerdown', out, true); document.removeEventListener('keydown', key); };
  }, [onClose]);
  return (
    <div className="jb-menu" ref={ref} style={at} role="menu" aria-label="Add a step">
      {GROUPS.map(([name, keys]) => (
        <div key={name}><p>{name}</p>{keys.map((k) => <button type="button" role="menuitem" key={k} onClick={() => onPick(k)}><i style={{ '--t': KINDS[k].tone }}><Icon name={KINDS[k].icon} size={15} /></i>{KINDS[k].label}</button>)}</div>
      ))}
    </div>
  );
}

function Canvas({ g, change, sel, setSel, bad, counts, emails, readOnly }) {
  const { settings, nameOf } = useApp();
  const box = useRef(null);
  const [view, setView] = useState({ x: 40, y: 30, k: 1 });
  const [drag, setDrag] = useState(null); // { kind: 'pan' | 'node' | 'line', ... }
  const [menu, setMenu] = useState(null);
  const pointers = useRef(new Map());
  const by = useMemo(() => new Map(g.nodes.map((n) => [n.id, n])), [g.nodes]);

  const fit = useCallback((all) => {
    const r = box.current.getBoundingClientRect();
    if (!g.nodes.length || !r.width) return;
    const x0 = Math.min(...g.nodes.map((n) => n.x)); const x1 = Math.max(...g.nodes.map((n) => n.x)) + W;
    const y0 = Math.min(...g.nodes.map((n) => n.y)); const y1 = Math.max(...g.nodes.map((n) => n.y)) + H + 20;
    // It opens large enough to read, from the start of the journey; the button shows all of it.
    const k = Math.min(1, Math.max(all ? 0.2 : 0.8, Math.min((r.width - 60) / (x1 - x0), (r.height - 60) / (y1 - y0))));
    const start = g.nodes.find((n) => n.type === 'trigger');
    const wide = (x1 - x0) * k > r.width;
    setView({ k, x: wide && start ? r.width / 2 - (start.x + W / 2) * k : (r.width - (x0 + x1) * k) / 2, y: 30 - y0 * k });
  }, [g.nodes]);
  useEffect(() => { fit(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const zoom = (f, cx, cy) => setView((v) => {
    const r = box.current.getBoundingClientRect();
    const px = cx ?? r.width / 2; const py = cy ?? r.height / 2;
    const k = Math.min(1.6, Math.max(0.25, v.k * f));
    return { k, x: px - (px - v.x) * (k / v.k), y: py - (py - v.y) * (k / v.k) };
  });
  // React's own wheel listener cannot stop the page from scrolling, so this one is added by hand.
  useEffect(() => {
    const el = box.current;
    const wheel = (e) => {
      if (e.target.closest('.jb-menu')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const world = (e) => { const r = box.current.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k }; };
  const portAt = (n, port) => { const ports = portsOf(n); const i = Math.max(0, ports.findIndex(([p]) => p === port)); return { x: n.x + W / 2 + wide(n) * ((i + 1) / (ports.length + 1) - 0.5), y: n.y + H }; };
  const add = (type, from, port, spot) => {
    const parent = by.get(from);
    const p = parent ? portAt(parent, port) : null;
    const here = spot || (p ? { x: Math.round(p.x - W / 2), y: parent.y + 170 } : (() => { const r = box.current.getBoundingClientRect(); return { x: (r.width / 2 - view.x) / view.k - W / 2, y: (r.height / 2 - view.y) / view.k - H / 2 }; })());
    const at = freeSpot(g.nodes, Math.round(here.x), Math.round(here.y));
    const { id: _id, wait: _w, ...action } = freshStep(type);
    const node = { id: newId(), type, ...at, data: { ...(KINDS[type].fresh || action) } };
    change({ nodes: [...g.nodes, node], edges: parent ? [...g.edges, { from, port, to: node.id }] : g.edges });
    setSel(node.id);
    setMenu(null);
  };

  const down = (e, what) => {
    if (e.button > 0) return;
    e.stopPropagation();
    pointers.current.set(e.pointerId, e);
    box.current.setPointerCapture(e.pointerId);
    setMenu(null);
    setDrag({ ...what, sx: e.clientX, sy: e.clientY, view, moved: false, at: world(e) });
  };
  const move = (e) => {
    if (!drag) return;
    const old = pointers.current.get(e.pointerId);
    if (old) pointers.current.set(e.pointerId, e);
    if (pointers.current.size === 2 && old) { // pinch
      const [a, b] = [...pointers.current.values()];
      const other = a.pointerId === e.pointerId ? b : a;
      const gap = (p) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY) || 1;
      const r = box.current.getBoundingClientRect();
      zoom(gap(e) / gap(old), (e.clientX + other.clientX) / 2 - r.left, (e.clientY + other.clientY) / 2 - r.top);
      if (!drag.moved) setDrag({ ...drag, moved: true });
      return;
    }
    const dx = e.clientX - drag.sx; const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (drag.kind === 'pan') setView({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy });
    setDrag({ ...drag, moved: true, dx: dx / view.k, dy: dy / view.k, at: world(e) });
  };
  const up = (e) => {
    pointers.current.delete(e.pointerId);
    if (!drag || pointers.current.size) return;
    const d = drag;
    setDrag(null);
    if (d.kind === 'pan' && !d.moved) setSel('');
    if (d.kind === 'node') {
      setSel(d.id);
      if (d.moved && !readOnly && d.dx !== undefined) change({ nodes: g.nodes.map((n) => (n.id === d.id ? { ...n, x: Math.round(n.x + d.dx), y: Math.round(n.y + d.dy) } : n)) });
    }
    if (d.kind === 'line') {
      if (!d.moved) { const n = by.get(d.id); const p = portAt(n, d.port); const r = box.current.getBoundingClientRect(); setMenu({ from: d.id, port: d.port, left: Math.max(8, Math.min(p.x * view.k + view.x - 105, r.width - 222)), top: Math.max(8, Math.min(p.y * view.k + view.y + 14, r.height - 330)) }); return; }
      const w = world(e);
      const target = g.nodes.find((n) => Math.abs(w.x - n.x - W / 2) < wide(n) / 2 + 10 && w.y > n.y - 20 && w.y < n.y + H + 10);
      if (target && target.id !== d.id && target.type !== 'trigger' && !g.edges.some((x) => x.from === d.id && x.port === d.port && x.to === target.id)) change({ edges: [...g.edges, { from: d.id, port: d.port, to: target.id }] });
    }
  };

  const placed = (n) => (drag?.kind === 'node' && drag.moved && drag.id === n.id && !readOnly ? { ...n, x: n.x + (drag.dx || 0), y: n.y + (drag.dy || 0) } : n);
  const line = (a, b) => { const m = Math.max(36, Math.abs(b.y - a.y) / 2); return `M${a.x},${a.y} C${a.x},${a.y + m} ${b.x},${b.y - m} ${b.x},${b.y}`; };
  return (
    <div className={`jb-canvas${drag?.kind === 'pan' && drag.moved ? ' panning' : ''}`} ref={box} style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${22 * view.k}px ${22 * view.k}px` }}
      onPointerDown={(e) => { if (!e.target.closest('.jb-menu, .jb-tools')) down(e, { kind: 'pan' }); }} onPointerMove={move} onPointerUp={up} onPointerCancel={(e) => { pointers.current.delete(e.pointerId); setDrag(null); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const type = e.dataTransfer.getData('text/step'); if (!KINDS[type] || readOnly) return; const w = world(e); add(type, null, null, { x: w.x - W / 2, y: w.y - H / 2 }); }}>
      <div className="jb-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="jb-lines" width="1" height="1" aria-hidden="true">
          {g.edges.map((e) => {
            const a = by.get(e.from); const b = by.get(e.to);
            if (!a || !b) return null;
            const from = portAt(placed(a), e.port); const to = { x: placed(b).x + W / 2, y: placed(b).y };
            const id = `${e.from}|${e.port}|${e.to}`;
            return <g key={id} className={sel === id ? 'on' : ''}><path d={line(from, to)} /><path className="grab" d={line(from, to)} onPointerDown={(x) => { x.stopPropagation(); setSel(id); }} /></g>;
          })}
          {drag?.kind === 'line' && drag.moved && <path className="new" d={line(portAt(by.get(drag.id), drag.port), drag.at)} />}
        </svg>
        {g.edges.map((e) => {
          const id = `${e.from}|${e.port}|${e.to}`;
          const a = by.get(e.from); const b = by.get(e.to);
          if (sel !== id || readOnly || !a || !b) return null;
          const p = portAt(a, e.port);
          return <button type="button" key={id} className="jb-cut" aria-label="Remove this line" title="Remove this line" style={{ left: (p.x + b.x + W / 2) / 2 - 13, top: (p.y + b.y) / 2 - 13 }} onPointerDown={(x) => x.stopPropagation()} onClick={() => { change({ edges: g.edges.filter((x) => x !== e) }); setSel(''); }}><Icon name="x" size={14} /></button>;
        })}
        {g.nodes.map((node) => {
          const n = placed(node);
          const k = KINDS[n.type];
          const c = counts?.[n.id];
          return (
            <div key={n.id} className={`jb-node${sel === n.id ? ' on' : ''}${bad.has(n.id) ? ' bad' : ''}`} style={{ left: n.x - (wide(n) - W) / 2, top: n.y, width: wide(n), height: H, '--t': k.tone }} onPointerDown={(e) => down(e, { kind: 'node', id: n.id })}>
              <button type="button" className="jb-face" aria-label={`${k.label}: ${summary(n, settings, nameOf, emails)}`} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(n.id); } }}>
                <i><Icon name={k.icon} size={17} /></i>
                <span><small>{k.label}</small><strong>{summary(n, settings, nameOf, emails)}</strong></span>
              </button>
              {bad.has(n.id) && <span className="jb-warn" title={bad.get(n.id)}>!</span>}
              {c && <span className="jb-count">{c.done > 0 && <b className="ok">{num(c.done)} done</b>}{c.waiting > 0 && <b>{num(c.waiting)} waiting</b>}{(c.failed || 0) + (c.skipped || 0) > 0 && <b className="late">{num((c.failed || 0) + (c.skipped || 0))} not done</b>}</span>}
              {portsOf(n).map(([port, label], i, all) => (
                <span key={port} className={`jb-port ${portTone[port] || ''}`} style={{ left: `${(100 * (i + 1)) / (all.length + 1)}%` }}>
                  {label && <em title={label}>{label}</em>}
                  {!readOnly && <button type="button" aria-label={`Add a step after ${k.label}${label ? `, ${label}` : ''}`} title="Click to add a step, or drag to join one" onPointerDown={(e) => down(e, { kind: 'line', id: n.id, port })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setMenu({ from: n.id, port, left: 20, top: 20 }); } }}><Icon name="plus" size={13} /></button>}
                </span>
              ))}
            </div>
          );
        })}
      </div>
      {menu && <StepMenu at={{ left: menu.left, top: menu.top }} onPick={(t) => add(t, menu.from, menu.port)} onClose={() => setMenu(null)} />}
      <div className="jb-tools">
        <IconBtn icon="plus" size={16} label="Zoom in" onClick={() => zoom(1.2)} /><IconBtn icon="minus" size={16} label="Zoom out" onClick={() => zoom(1 / 1.2)} /><IconBtn icon="fit" size={16} label="Show all of it" onClick={() => fit(true)} />
        {!readOnly && <Btn onClick={() => change({ nodes: tidy(g.nodes, g.edges) })}>Tidy up</Btn>}
      </div>
    </div>
  );
}

/* ── The settings of one step ───────────────────────────────────────────── */

function SendTest({ id, node, ready, flush }) {
  const [to, setTo] = useState('');
  const [busy, save] = useSave();
  const mail = node.type === 'email';
  if (!ready) return <p className="muted jb-note">{mail ? 'Email' : 'WhatsApp'} is not connected yet, so a real test cannot be sent. “Try it” shows what it will say.</p>;
  return (
    <div className="jb-test"><Field label="Send yourself a real one"><input type={mail ? 'email' : 'tel'} placeholder={mail ? 'you@menler.in' : 'Your WhatsApp number'} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      <Btn busy={busy} disabled={!to.trim()} onClick={() => save(async () => { await flush(); return api.post(`/journeys/${id}/send-test`, { node: node.id, to }); }, 'Sent. Check your phone or inbox')}>Send</Btn></div>
  );
}

function Panel({ id, g, node, change, options, templates, problems, onRemove, flush }) {
  const { settings } = useApp();
  const d = node.data;
  const blanks = useBlanks({ journey: true, owner: node.type === 'alert' });
  const own = settings.fields || [];
  const answers = (choices, edges = g.edges) => change({ nodes: g.nodes.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, choices } } : n)), edges }, `${node.id}:choices${choices.length}`);
  /** The answers after it move up one, and their lines move with them. */
  const dropAnswer = (i) => answers(d.choices.filter((_, n) => n !== i), g.edges.filter((e) => e.from !== node.id || e.port !== `c${i}`).map((e) => { const n = e.from === node.id && /^c\d+$/.test(e.port) ? Number(e.port.slice(1)) : -1; return n > i ? { ...e, port: `c${n - 1}` } : e; }));
  // The buttons of the message just before it are nearly always the answers wanted.
  const before = node.type === 'reply' && g.edges.filter((e) => e.to === node.id).map((e) => g.nodes.find((n) => n.id === e.from)).find((n) => n?.type === 'whatsapp' && n.data.buttons?.some(Boolean));
  const set = (patch) => change({ nodes: g.nodes.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, ...patch } } : n)) }, `${node.id}:${Object.keys(patch).join()}`);
  const campaigns = options?.campaigns || [];
  const pick = (list, value, words) => [value && !list.some((c) => c.value === value) ? { value } : null, ...list].filter(Boolean).map((c) => <option key={c.value} value={c.value}>{nice(c.value)}{c.n ? ` (${num(c.n)}${words})` : ''}</option>);
  return (
    <>
      <div className="jb-panel-head"><i style={{ '--t': KINDS[node.type].tone }}><Icon name={KINDS[node.type].icon} size={17} /></i><h2>{KINDS[node.type].label}</h2>{node.type !== 'trigger' && <IconBtn icon="trash" size={16} label="Remove this step" onClick={onRemove} />}</div>
      {problems.map((p) => <p className="warn" key={p.text}><Icon name="alert" size={16} /><span>{p.text}</span></p>)}

      {node.type === 'trigger' && (
        <>
          <Field label="What starts it" hint={STARTS.find(([x]) => x === d.type)?.[2]}><select value={d.type} onChange={(e) => set({ type: e.target.value, campaign: '', program: '', stage: '', label: '', labelHas: false, amount: 0 })}>{STARTS.map(([x, l]) => <option key={x} value={x}>{l}</option>)}</select></Field>
          {d.type === 'signup' && <Field label="Which campaign" hint="Newest first, with how many have registered"><select value={d.campaign} onChange={(e) => set({ campaign: e.target.value })}><option value="">Any form or campaign</option>{pick(campaigns, d.campaign, '')}</select></Field>}
          {d.type === 'signup' && <Field label="Not in the list yet?" hint="The last part of the page address: menler.in/campaign/this-part"><input placeholder="build-your-first-rag-application" value={d.campaign} onChange={(e) => set({ campaign: e.target.value.trim().replace(/^.*\/campaign\//, '').replace(/[/?#].*$/, '') })} /></Field>}
          {d.type === 'signup' && <Field label="Only from this form or button" hint="The name the website sends with it. Leave empty for any"><input list="jb-forms" maxLength={160} value={d.label || ''} onChange={(e) => set({ label: e.target.value })} /></Field>}
          {d.type === 'signup' && <datalist id="jb-forms">{(options?.forms || []).map((f) => <option key={f.value} value={f.value}>{num(f.n)} times</option>)}</datalist>}
          {d.type === 'signup' && d.label && <label className="check"><input type="checkbox" checked={!!d.labelHas} onChange={(e) => set({ labelHas: e.target.checked })} />Any form with these words in its name</label>}
          {d.type === 'paid' && <Field label="Only this amount (₹)" hint="Leave empty for any amount"><input type="number" min="1" inputMode="numeric" value={d.amount || ''} onChange={(e) => set({ amount: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /></Field>}
          {d.type === 'paid' && <Field label="For what"><select value={d.program} onChange={(e) => set({ program: e.target.value })}><option value="">Anything</option>{pick(options?.programs || [], d.program, ' paid')}</select></Field>}
          {d.type === 'stage' && <Field label="Which stage"><select value={d.stage} onChange={(e) => set({ stage: e.target.value })}><option value="">Choose a stage</option>{settings.stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>}
        </>
      )}

      {node.type === 'zoom' && (
        <>
          <Field label="Zoom meeting ID" hint="Registration has to be switched on for it in Zoom"><input inputMode="numeric" placeholder="858 1234 5678" value={d.meetingId} onChange={(e) => set({ meetingId: e.target.value })} /></Field>
          <Field label="It is a"><select value={d.kind} onChange={(e) => set({ kind: e.target.value })}><option value="meeting">Zoom meeting</option><option value="webinar">Zoom webinar</option></select></Field>
          <p className="muted jb-note">Each person gets a link that is only theirs. If Zoom cannot do it, they get the event’s Zoom link instead, so nobody is left without one.{options && !options.connected.zoom && ' Zoom is not connected yet, so for now everyone gets the event’s link.'}</p>
        </>
      )}

      {node.type === 'whatsapp' && (
        <>
          <WhatsAppFields d={d} set={set} templates={templates} blanks={blanks} chat own />
          {d.mode !== 'chat' && <SendTest key={node.id} id={id} node={node} ready={options?.connected.whatsapp} flush={flush} />}
        </>
      )}

      {node.type === 'email' && (
        <>
          <EmailFields d={d} set={set} templates={templates} blanks={blanks} />
          <SendTest key={node.id} id={id} node={node} ready={options?.connected.email} flush={flush} />
        </>
      )}

      {node.type === 'reply' && (
        <>
          <Field label="Wait up to"><Wait key={node.id} label="Wait up to" value={d.minutes} onChange={(minutes) => set({ minutes })} /></Field>
          <div className="stack jb-words"><span className="field-label">Answers with their own way out</span>
            {d.choices.map((c, i) => <div className="row nowrap" key={i}><input aria-label={`Answer ${i + 1}`} maxLength={60} value={c} onChange={(e) => answers(d.choices.map((x, n) => (n === i ? e.target.value : x)))} /><IconBtn icon="x" size={15} label="Remove this answer" onClick={() => dropAnswer(i)} /></div>)}
            <div className="row">{d.choices.length < 10 && <Btn icon="plus" onClick={() => answers([...d.choices, ''])}>Add an answer</Btn>}{before && !d.choices.length && <Btn onClick={() => answers(before.data.buttons.filter(Boolean).slice(0, 10))}>Use the buttons above</Btn>}</div>
          </div>
          <p className="muted jb-note">These have to match the buttons in the message before it. Anything else they write goes out of “{d.choices.length ? 'Other words' : 'They write'}”, and their words can be used later as {'{answer}'}.</p>
        </>
      )}

      {node.type === 'alert' && (
        <>
          <div className="two"><Field label="Who"><select value={d.to} onChange={(e) => set({ to: e.target.value })}><option value="owner">The salesperson</option><option value="manager">Their manager</option><option value="admins">All admins</option></select></Field>
            <Field label="How"><select value={d.via} onChange={(e) => set({ via: e.target.value, text: '', template: '', values: {}, buttons: [], needsHeader: false, header: '', needsButton: false, buttonValue: '' })}><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select></Field></div>
          {d.via === 'whatsapp' ? <WhatsAppFields d={d} set={set} templates={templates} blanks={blanks} own /> : <><Field label="Subject"><input maxLength={200} value={d.subject || ''} onChange={(e) => set({ subject: e.target.value })} /></Field><Words label="Email" rows={7} max={1024} value={d.text} onChange={(text) => set({ text })} blanks={blanks} hint="A button that opens the lead is added at the end." /></>}
          <p className="muted jb-note">{d.via === 'whatsapp' ? 'It goes to the phone number saved for them under Team.' : 'It goes to the email they sign in with.'} If the lead has no salesperson, nobody is told.</p>
        </>
      )}

      {node.type === 'field' && (own.length ? (
        <>
          <Field label="Field"><select value={d.key} onChange={(e) => set({ key: e.target.value })}><option value="">Choose a field</option>{own.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field>
          <Words label="Write this in it" rows={2} max={300} value={d.value} onChange={(value) => set({ value })} blanks={blanks} hint="Leave it empty to clear the field" />
        </>
      ) : <p className="muted jb-note">You have no fields of your own yet. Add them under Settings, Own fields.</p>)}
      {node.type === 'untag' && <Field label="Tag"><input maxLength={40} value={d.tag} onChange={(e) => set({ tag: e.target.value.toLowerCase() })} /></Field>}

      {node.type === 'wait' && (
        <>
          <Field label="Wait"><select value={d.mode} onChange={(e) => set({ mode: e.target.value, minutes: d.minutes || 60 })}><option value="for">For a length of time</option><option value="before">Until before the event starts</option><option value="after">Until after the event starts</option><option value="at">Until a date and time</option></select></Field>
          {d.mode === 'at' ? <Field label="Date and time" hint="India time"><input type="datetime-local" value={d.at ? toInput(d.at) : ''} onChange={(e) => set({ at: fromInput(e.target.value) })} /></Field>
            : <Field label={{ for: 'How long', before: 'How long before', after: 'How long after' }[d.mode]}><Wait key={node.id + d.mode} label="Wait" value={d.minutes} onChange={(minutes) => set({ minutes })} /></Field>}
          {d.mode !== 'for' && <p className="muted jb-note">Anyone who gets here after that moment goes out of “Too late”. Join nothing to it and they simply skip this reminder.</p>}
        </>
      )}

      {node.type === 'if' && (
        <>
          <Field label="Check"><select value={d.field} onChange={(e) => set({ field: e.target.value, value: '' })}>{CHECKS.map(([x, l]) => <option key={x} value={x}>{l}</option>)}</select></Field>
          {d.field === 'stage' && <Field label="Stage"><select value={d.value} onChange={(e) => set({ value: e.target.value })}><option value="">Choose</option>{settings.stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>}
          {d.field === 'program' && <Field label="Course"><select value={d.value} onChange={(e) => set({ value: e.target.value })}><option value="">Choose</option>{settings.courses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>}
          {d.field === 'campaign' && <Field label="Campaign"><select value={d.value} onChange={(e) => set({ value: e.target.value })}><option value="">Choose</option>{pick(campaigns, d.value, '')}</select></Field>}
          {d.field === 'tag' && <Field label="Tag"><input value={d.value} onChange={(e) => set({ value: e.target.value.toLowerCase() })} /></Field>}
          {d.field === 'custom' && <><Field label="Field"><select value={d.key || ''} onChange={(e) => set({ key: e.target.value, value: '' })}><option value="">Choose a field</option>{own.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field><Field label="Is it exactly this" hint="Leave empty to only ask whether anything is written in it"><input maxLength={160} list="jb-choices" value={d.value} onChange={(e) => set({ value: e.target.value })} /></Field><datalist id="jb-choices">{(own.find((f) => f.key === d.key)?.options || []).map((o) => <option key={o} value={o} />)}</datalist></>}
          <p className="muted jb-note">{d.field === 'attended' ? 'Zoom gives the list about 3 hours after the start, so put a wait of a few hours after the event before this. It waits up to a day for the list.' : 'Checked at the moment the lead gets here.'}</p>
        </>
      )}
      {['followup', 'notify', 'stage', 'assign', 'tag'].includes(node.type) && <ActionFields key={node.id} s={{ ...d, action: node.type }} set={set} name="this step" />}
    </>
  );
}

function EventPanel({ g, j, change, flush, onJourney }) {
  const [busy, save] = useSave();
  const came = j.attendance;
  const e = g.event || {}; const o = g.options || {};
  const set = (patch) => change({ event: { ...e, ...patch } }, `event:${Object.keys(patch)}`);
  const opt = (patch) => change({ options: { ...o, ...patch } });
  return (
    <>
      <h2>Event</h2>
      <p className="muted jb-note">For a webinar or class. The reminders are counted from this time, and it fills the event blanks in your messages.</p>
      <Field label="Event name"><input maxLength={160} placeholder="Build your first RAG application" value={e.title || ''} onChange={(x) => set({ title: x.target.value })} /></Field>
      <Field label="Starts" hint="India time"><input type="datetime-local" value={e.startsAt ? toInput(e.startsAt) : ''} onChange={(x) => set({ startsAt: fromInput(x.target.value) })} /></Field>
      <Field label="Zoom link" hint="Used when somebody has no link of their own"><input type="url" placeholder="https://zoom.us/j/…" value={e.link || ''} onChange={(x) => set({ link: x.target.value.trim() })} /></Field>
      {j.eventKey && (
        <>
          <h2 className="gap">Who came</h2>
          <p className="muted jb-note">{came?.event === j.eventKey ? `Zoom counted ${num(came.people)} people. ${num(came.matched)} of them are leads here. Read ${ago(came.at)}.` : came?.error ? `Zoom has not given the list: ${came.error}` : 'Read from Zoom about 3 hours after the event starts, and written on each lead.'}</p>
          <div><Btn icon="refresh" busy={busy} disabled={j.status === 'draft' || new Date(e.startsAt) > new Date()} onClick={() => save(async () => { await flush(); return api.post(`/journeys/${j._id}/attendance`); }, 'List read from Zoom').then((r) => r && onJourney(r.journey))}>Ask Zoom now</Btn></div>
        </>
      )}
      <h2 className="gap">Limits</h2>
      <label className="check"><input type="checkbox" checked={!!o.repeat} onChange={(x) => opt({ repeat: x.target.checked })} />Let the same person go through it again if they register again</label>
      <label className="check"><input type="checkbox" checked={!!o.stopWhenPaid} onChange={(x) => opt({ stopWhenPaid: x.target.checked })} />Stop when they pay for a course</label>
      <label className="check"><input type="checkbox" checked={!!o.evenIfOptedOut} onChange={(x) => opt({ evenIfOptedOut: x.target.checked })} />Also message people who unticked “send me updates”</label>
      {o.evenIfOptedOut && <p className="warn"><Icon name="alert" size={16} /><span>Only for something they asked for themselves, like the link to a webinar. People who used “Stop these emails” are still left out.</span></p>}
    </>
  );
}

/* ── Trying it, and what has happened ───────────────────────────────────── */

const Message = ({ sent }) => <div className="jb-msg"><small>To {sent.to}</small>{sent.subject && <strong>{sent.subject}</strong>}<p>{sent.body}</p>{sent.button && <span className="btn off">{sent.button}</span>}</div>;

function TryIt({ id, onClose }) {
  const [who, setWho] = useState(null);
  const [q, setQ] = useState('');
  const { data: found } = useLoad(q.trim().length > 1 ? `/leads?limit=5&q=${encodeURIComponent(q.trim())}` : null);
  const [out, setOut] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { let on = true; setError(''); api.post(`/journeys/${id}/try`, { lead: who?._id }).then((r) => { if (on) setOut(r); }).catch((e) => { if (on) setError(e.message); }); return () => { on = false; }; }, [id, who]);
  return (
    <Modal title="Try it" size="wide-modal" onClose={onClose}>
      <div className="stack">
        <p className="muted">What would happen if this person did the trigger right now. Nothing is sent or saved.</p>
        <Field label="Person"><input placeholder="Made-up person. Type a name to use a real lead" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
        {q.trim().length > 1 && found && <div className="chips">{found.leads.map((l) => <button type="button" className="chip" key={l._id} onClick={() => { setWho(l); setQ(''); }}>{l.name || l.phone}</button>)}{!found.leads.length && <span className="muted">Nobody matches.</span>}</div>}
        {error ? <Problem text={error} /> : !out ? <Loading rows={4} /> : (
          <>
            <h3>{out.who}{who && <button type="button" className="link" onClick={() => setWho(null)}>Use the made-up person</button>}</h3>
            <ol className="timeline">
              {out.steps.map((s) => (
                <li key={s.node}><span className="tl-icon" style={{ color: KINDS[s.type].tone }}><Icon name={KINDS[s.type].icon} size={15} /></span>
                  <div><strong>{KINDS[s.type].label}{s.until && ` until ${fmtWhen(s.until)}`}{s.text && `: ${s.text}`}</strong><small>{fmtWhen(s.at)}</small>{s.sent && <Message sent={s.sent} />}</div></li>
              ))}
            </ol>
          </>
        )}
      </div>
    </Modal>
  );
}

function Activity({ data, error, reload }) {
  const { openLead } = useApp();
  const [open, setOpen] = useState('');
  if (error) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading rows={5} />;
  if (!data.runs.length) return <section className="card"><Empty title="Nobody has gone through it yet">Once it is published, each person who does the trigger shows up here with every message they got.</Empty></section>;
  return (
    <section className="card">
      <ul className="jb-runs">
        {data.runs.map((r) => (
          <li key={r._id}>
            <div className="jb-run">
              <button type="button" className="icon-btn" aria-expanded={open === r._id} aria-label="Show the steps" onClick={() => setOpen(open === r._id ? '' : r._id)}><Icon name={open === r._id ? 'down' : 'right'} size={16} /></button>
              <div className="grow">{r.lead ? <button type="button" className="name" onClick={() => openLead(r.lead._id)}>{r.lead.name}</button> : <span className="muted">Deleted lead</span>}<small>Started {ago(r.at)}{r.test && ' · test'}</small></div>
              <span className="jb-marks">{r.steps.filter((s) => ['whatsapp', 'email', 'zoom'].includes(s.type)).map((s) => <i key={s.node} className={s.status} title={`${KINDS[s.type].label}: ${s.text || s.status}`}><Icon name={KINDS[s.type].icon} size={14} /></i>)}</span>
              <small className="jb-state">{{ running: 'In progress', done: 'Finished', stopped: 'Stopped' }[r.status]}</small>
            </div>
            {open === r._id && (
              <ol className="timeline">
                {r.steps.map((s) => <li key={s.node}><span className="tl-icon"><Icon name={KINDS[s.type]?.icon || 'note'} size={15} /></span><div><strong className={s.status === 'failed' ? 'late' : ''}>{KINDS[s.type]?.label}{s.status === 'waiting' ? `: waiting until ${fmtWhen(s.dueAt)}` : s.text && `: ${s.text}`}</strong>{s.at && <small>{fmtWhen(s.at)}</small>}{s.sent && <Message sent={s.sent} />}</div></li>)}
              </ol>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Publish({ j, connected, problems, onClose, onDone, onShow }) {
  const [live, setLive] = useState(j.live);
  const [busy, save] = useSave();
  const list = live ? j.liveProblems : j.problems;
  const todo = list.filter((p) => !p.text.endsWith('is not connected yet.')); // said once, above the list
  const missing = Object.entries({ whatsapp: 'WhatsApp', email: 'Email', zoom: 'Zoom' }).filter(([k]) => !connected[k] && j.nodes.some((n) => n.type === k)).map(([, l]) => l);
  return (
    <Modal title={j.status === 'active' ? 'Publish the changes' : 'Publish this journey'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={list.length > 0} onClick={async () => { const r = await save(() => api.post(`/journeys/${j._id}/publish`, { live }), live ? 'Published. Messages will really be sent' : 'Published in test mode'); if (r) onDone(r.journey); }}>{live ? 'Publish and send for real' : 'Publish in test mode'}</Btn></>}>
      <div className="stack">
        <div className="choice-cards">
          <label className={live ? '' : 'on'}><input type="radio" name="mode" checked={!live} onChange={() => setLive(false)} /><span><strong>Test mode</strong><small>Runs on real registrations and shows what each person would get. Sends nothing.</small></span></label>
          <label className={live ? 'on' : ''}><input type="radio" name="mode" checked={live} onChange={() => setLive(true)} /><span><strong>Send for real</strong><small>Messages go to people who do the trigger from now on.</small></span></label>
        </div>
        {live && missing.length > 0 && <p className="warn"><Icon name="alert" size={16} /><span>Not connected yet: {missing.join(', ')}. Use test mode until then.</span></p>}
        {live && !list.length && <p className="warn"><Icon name="alert" size={16} /><span>If the same journey is still on in Amplifeed, switch it off there first, or people will get everything twice.</span></p>}
        {todo.length > 0 && <div className="stack"><h3>Finish these first</h3><ul className="jb-todo">{todo.map((p, i) => <li key={i}><button type="button" onClick={() => onShow(p.node)}><Icon name="alert" size={15} /><span>{p.node && `${KINDS[problems.get(p.node)?.type]?.label || 'Step'}: `}{p.text}</span></button></li>)}</ul></div>}
      </div>
    </Modal>
  );
}

/* ── The page ───────────────────────────────────────────────────────────── */

export const Status = ({ j }) => <span className={`jb-status ${j.status}${j.status === 'active' && !j.live ? ' test' : ''}`}>{{ draft: 'Draft', paused: 'Inactive', active: j.live ? 'Active' : 'Test mode' }[j.status]}</span>;
const switched = (j, on) => (!on ? `“${j.name}” is inactive. Nothing goes out` : j.live ? `“${j.name}” is active. Messages will really be sent` : `“${j.name}” is active in test mode. Nothing is sent`);
/** Active or not. A journey that was never published has nothing to run yet, so it asks for that first. */
function OnOff({ j, busy, onFlip }) {
  const on = j.status === 'active';
  return <button type="button" role="switch" aria-checked={on} aria-label={`${j.name}: ${on ? 'active' : 'inactive'}`} title={on ? 'Make it inactive' : 'Make it active'} className="switch" disabled={busy} onClick={onFlip}><i /></button>;
}
const GRAPH = ['name', 'nodes', 'edges', 'event', 'options'];

function Builder({ first, connected }) {
  const nav = useNavigate();
  const { toast } = useApp();
  const id = first._id;
  const [j, setJ] = useState(first); // what the server last said
  const [g, setG] = useState(() => Object.fromEntries(GRAPH.map((k) => [k, first[k]])));
  const [sel, setSel] = useState('');
  const [tab, setTab] = useState('build');
  const [show, setShow] = useState(useLocation().state?.publish ? 'publish' : '');
  const [state, setState] = useState('saved'); // saved | saving | failed
  const [busy, save] = useSave();
  const { data: options } = useLoad('/journeys/options');
  const { data: lib } = useLoad('/templates');
  const activity = useLoad(`/journeys/${id}/activity`, { every: 20_000 });
  const past = useRef([]); const future = useRef([]); const lastKey = useRef({ key: '', at: 0 });
  const now = useRef(g); const dirty = useRef(false); const timer = useRef(null); const sending = useRef(null);
  now.current = g;

  /** Saves what is on the canvas, one save at a time, always ending with the newest. */
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (sending.current) await sending.current.catch(() => {});
    if (!dirty.current) return;
    dirty.current = false;
    setState('saving');
    const body = now.current;
    sending.current = api.put(`/journeys/${id}`, { ...body, name: body.name.trim() || 'Untitled journey' });
    try { const r = await sending.current; setJ(r.journey); setState(dirty.current ? 'saving' : 'saved'); } catch (e) { dirty.current = true; setState('failed'); toast(e.message, 'bad'); throw e; } finally { sending.current = null; }
  }, [id, toast]);
  const put = useCallback((next) => {
    now.current = next; setG(next); dirty.current = true; setState('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush().catch(() => {}), 700);
  }, [flush]);
  // Typing in one field is one undo, not one per letter.
  const change = (patch, key = '') => {
    const l = lastKey.current;
    if (!key || key !== l.key || Date.now() - l.at > 1500) past.current = [...past.current.slice(-60), now.current];
    lastKey.current = { key, at: Date.now() };
    future.current = [];
    put({ ...now.current, ...patch });
  };
  const step = (from, to) => { if (!from.current.length) return; to.current.push(now.current); lastKey.current = { key: '', at: 0 }; put(from.current.pop()); };
  const remove = (nodeId) => { change({ nodes: g.nodes.filter((n) => n.id !== nodeId), edges: g.edges.filter((e) => e.from !== nodeId && e.to !== nodeId) }); setSel(''); };

  useEffect(() => () => { flush().catch(() => {}); }, [flush]);
  useEffect(() => {
    const leave = (e) => { if (dirty.current) e.preventDefault(); };
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, []);
  useEffect(() => {
    const key = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('.modal') || tab !== 'build') return;
      const z = (e.ctrlKey || e.metaKey) && e.key.toLowerCase();
      if (z === 'z') { e.preventDefault(); if (e.shiftKey) step(future, past); else step(past, future); }
      if (z === 'y') { e.preventDefault(); step(future, past); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        if (sel.includes('|')) { change({ edges: now.current.edges.filter((x) => `${x.from}|${x.port}|${x.to}` !== sel) }); setSel(''); } else if (now.current.nodes.find((n) => n.id === sel)?.type !== 'trigger') remove(sel);
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });

  const node = g.nodes.find((n) => n.id === sel);
  const list = j.live ? j.liveProblems : j.problems;
  const bad = new Map(list.filter((p) => p.node).map((p) => [p.node, p.text]));
  const open = async (what) => { try { await flush(); setShow(what); } catch { /* said already */ } };
  const addFromList = (type) => {
    const from = node || g.nodes.find((n) => n.type === 'trigger');
    const port = portsOf(from)[0][0];
    const at = freeSpot(g.nodes, from.x, from.y + 170);
    const { id: _i, wait: _w, ...action } = freshStep(type);
    const n = { id: newId(), type, ...at, data: { ...(KINDS[type].fresh || action) } };
    change({ nodes: [...g.nodes, n], edges: [...g.edges, { from: from.id, port, to: n.id }] });
    setSel(n.id);
  };
  return (
    <div className="jb">
      <header className="jb-top">
        <IconBtn icon="left" label="All journeys" onClick={() => flush().then(() => nav('/automations'), () => {})} />
        <div className="jb-name"><input aria-label="Name of this journey" maxLength={80} value={g.name} onChange={(e) => change({ name: e.target.value }, 'name')} /><small aria-live="polite" className={state === 'failed' ? 'late' : ''}>{{ saved: j.changed ? 'Saved. Not published yet' : 'Saved', saving: 'Saving…', failed: 'Not saved' }[state]}</small></div>
        <span className="jb-on">{j.status !== 'draft' && <OnOff j={j} busy={busy} onFlip={() => { const on = j.status !== 'active'; save(() => api.post(`/journeys/${id}/on`, { on }), switched(j, on)).then((r) => r && setJ(r.journey)); }} />}<Status j={j} /></span>
        <div className="seg">{[['build', 'Builder'], ['activity', 'Activity']].map(([k, l]) => <button type="button" key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
        <span className="jb-acts">
          <IconBtn icon="undo" size={17} label="Undo" disabled={!past.current.length} onClick={() => step(past, future)} /><IconBtn icon="redo" size={17} label="Redo" disabled={!future.current.length} onClick={() => step(future, past)} />
          <Btn onClick={() => open('try')}>Try it</Btn>
          <Btn busy={busy} onClick={async () => { const r = await save(async () => { await flush(); return api.post('/journeys', { copy: id }); }, 'Copied. This is the copy, and it is not active'); if (r) nav(`/automations/journey/${r.journey._id}`); }}>Copy</Btn>
          <Btn kind="primary" onClick={() => open('publish')}>{j.status === 'active' ? 'Publish changes' : 'Publish'}</Btn>
        </span>
      </header>
      {tab === 'activity' ? <div className="jb-activity"><Activity {...activity} /></div> : (
        <div className="jb-body">
          <aside className="jb-palette" aria-label="Steps you can add">
            {GROUPS.map(([name, keys]) => <div key={name}><h3>{name}</h3>{keys.map((k) => <button type="button" key={k} draggable onDragStart={(e) => e.dataTransfer.setData('text/step', k)} onClick={() => addFromList(k)}><i style={{ '--t': KINDS[k].tone }}><Icon name={KINDS[k].icon} size={16} /></i><span><strong>{KINDS[k].label}</strong><small>{KINDS[k].about}</small></span></button>)}</div>)}
          </aside>
          <Canvas g={g} change={change} sel={sel} setSel={setSel} bad={bad} counts={j.status === 'draft' ? null : activity.data?.nodes} emails={lib?.templates} />
          <aside className={`jb-panel${node || sel === 'event' ? ' open' : ''}`} aria-label="Settings">
            <button type="button" className="jb-close link" onClick={() => setSel('')}>Close</button>
            {node ? <Panel key={node.id} id={id} g={g} node={node} change={change} options={options} templates={lib?.templates} problems={list.filter((p) => p.node === node.id)} onRemove={() => remove(node.id)} flush={flush} /> : <EventPanel g={g} j={j} change={change} flush={flush} onJourney={setJ} />}
          </aside>
          <Btn className="jb-event" icon="calendar" onClick={() => setSel('event')}>Event and limits</Btn>
        </div>
      )}
      {show === 'try' && <TryIt id={id} onClose={() => setShow('')} />}
      {show === 'publish' && <Publish j={j} connected={options?.connected || connected} problems={new Map(g.nodes.map((n) => [n.id, n]))} onClose={() => setShow('')} onDone={(x) => { setJ(x); setShow(''); activity.reload(); }} onShow={(n) => { setShow(''); setTab('build'); setSel(n || 'event'); }} />}
    </div>
  );
}

export default function JourneyBuilder() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(`/journeys/${id}`);
  if (error && !data) return <Problem text={error} retry={reload} />;
  if (!data) return <Loading rows={6} />;
  return <Builder key={data.journey._id} first={data.journey} connected={data.connected} />;
}

/* ── The list of journeys ───────────────────────────────────────────────── */

const READY = [['webinar', 'Webinar', 'video', 'Zoom link on WhatsApp and email when they register, then reminders 1 day and 1 hour before'], ['outreach', 'First message, then a call', 'chat', 'Asks a question with buttons on WhatsApp, then sets the call for the time they choose'], ['campaign', 'Campaign sign-up', 'star', 'A thank-you on WhatsApp and email, and an alert if nobody calls them within a day'], ['download', 'Free PDF by email', 'mail', 'Emails every playbook, curriculum or brochure somebody downloads'], ['report', 'Aptitude report', 'mail', 'Emails people the link to their report'], ['newsletter', 'Newsletter welcome', 'mail', 'A welcome when they join the newsletter'], ['unpaid', 'Payment not finished', 'mail', 'Offers help when a course payment is started but not finished'], ['blank', 'Start empty', 'plus', 'Only a trigger. Add your own steps']];
export function JourneyList() {
  const { settings } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useLoad('/journeys', { every: 60_000 });
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [make, setMake] = useState(false);
  const [gone, setGone] = useState(null);
  const [busy, save] = useSave();
  const flip = async (j) => {
    if (j.status === 'draft') { nav(`/automations/journey/${j._id}`, { state: { publish: true } }); return; }
    const on = j.status !== 'active';
    if (await save(() => api.post(`/journeys/${j._id}/on`, { on }), switched(j, on))) reload();
  };
  const create = async (body) => { const r = await save(() => api.post('/journeys', body)); if (r) nav(`/automations/journey/${r.journey._id}`); };
  const all = data?.journeys || [];
  const rows = all.filter((j) => (!filter || j.status === filter) && j.name.toLowerCase().includes(q.trim().toLowerCase()));
  const off = data ? Object.entries({ whatsapp: 'WhatsApp', email: 'Email', zoom: 'Zoom' }).filter(([k]) => !data.connected[k]).map(([, l]) => l) : [];
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      {data && !data.server.on && <p className="warn"><Icon name="alert" size={16} /><span>Automations are switched off on this server, so nothing here will run.</span></p>}
      {data?.server.lastError && <p className="warn"><Icon name="alert" size={16} /><span>The last check had a problem. {data.server.lastError}</span></p>}
      {off.length > 0 && <p className="warn"><Icon name="alert" size={16} /><span>Not connected yet: {off.join(', ')}. You can build journeys and run them in test mode. Nothing is sent to anybody until these are connected.</span></p>}
      <div className="jl-bar">
        <div className="seg">{[['', 'All'], ['active', 'Active'], ['paused', 'Inactive'], ['draft', 'Draft']].map(([k, l]) => <button type="button" key={l} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l} {all.filter((j) => !k || j.status === k).length}</button>)}</div>
        <input className="filter-search" placeholder="Find a journey" aria-label="Find a journey" value={q} onChange={(e) => setQ(e.target.value)} />
        <Btn icon="plus" kind="primary" onClick={() => setMake(true)}>New journey</Btn>
      </div>
      {!data ? !error && <Loading rows={4} /> : !rows.length ? <section className="card"><Empty title={all.length ? 'No journeys match' : 'No journeys yet'} action={!all.length && <Btn icon="plus" onClick={() => setMake(true)}>New journey</Btn>}>{!all.length && 'Send people their Zoom link, a welcome or a reminder by itself when they register.'}</Empty></section> : (
        <div className="table-wrap"><table className="jl">
          <thead><tr><th>Name</th><th>Status</th><th className="r">People</th><th className="r">Messages sent</th><th>Changed</th><th aria-label="Actions" /></tr></thead>
          <tbody>{rows.map((j) => (
            <tr key={j._id}>
              <td><button type="button" className="name" onClick={() => nav(`/automations/journey/${j._id}`)}>{j.name}</button><small>{startText(j.trigger, settings)}</small></td>
              <td><span className="jb-on"><OnOff j={j} busy={busy} onFlip={() => flip(j)} /><Status j={j} /></span></td><td className="r">{num(j.people)}{j.tested > 0 && <small>{num(j.tested)} in test</small>}</td><td className="r">{num(j.sent)}</td><td>{ago(j.updatedAt)}</td>
              <td className="jl-acts"><Btn busy={busy} onClick={() => create({ copy: j._id })}>Copy</Btn><IconBtn icon="trash" size={16} label={`Delete ${j.name}`} onClick={() => setGone(j)} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {make && <Modal title="New journey" onClose={() => setMake(false)}><div className="jl-start">{READY.map(([k, l, icon, about]) => <button type="button" key={k} disabled={busy} onClick={() => create({ starter: k })}><i><Icon name={icon} size={19} /></i><span><strong>{l}</strong><small>{about}</small></span></button>)}</div></Modal>}
      {gone && <Confirm title={`Delete “${gone.name}”?`} yes="Delete" danger busy={busy} onClose={() => setGone(null)} onYes={async () => { if (await save(() => api.del(`/journeys/${gone._id}`), 'Journey deleted')) { setGone(null); reload(); } }}><p>People part way through it get nothing more, and its record of who was sent what is removed.</p></Confirm>}
    </>
  );
}
