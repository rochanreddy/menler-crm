import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ago, api, fillTemplate, fmtDate, fmtTime, istDay, leadChanged, num } from '../lib.js';
import { Avatar, Btn, Drop, Empty, Icon, IconBtn, Loading, Modal, Problem, StagePill, useApp, useLoad, useSave } from '../ui.jsx';
import { WhatsAppFields, useBlanks } from '../MessageFields.jsx';

const changed = () => window.dispatchEvent(new Event('chats-changed'));
const FILE = { image: 'Photo', video: 'Video', audio: 'Voice message', document: 'File', sticker: 'Sticker' };

/** A file they sent. Fetched only when asked for: WhatsApp keeps it, not us. */
function Media({ m }) {
  const [src, setSrc] = useState('');
  const [busy, save] = useSave();
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  const { type, name } = m.media;
  if (src && ['image', 'sticker'].includes(type)) return <img src={src} alt={name || FILE[type]} />;
  if (src && type === 'video') return <video src={src} controls />;
  if (src && type === 'audio') return <audio src={src} controls />;
  const open = () => save(async () => { if (type === 'document') await api.download(`/messages/media/${m._id}`, name || 'file'); else setSrc(URL.createObjectURL(await api.blob(`/messages/media/${m._id}`))); });
  return <button type="button" className="chat-file" disabled={busy} onClick={open}><Icon name={type === 'video' ? 'video' : type === 'document' ? 'download' : 'note'} size={16} />{busy ? 'Opening…' : `${type === 'document' ? 'Save' : 'Open'} ${(name || FILE[type] || 'file').replace(/^[PVSF](?=[a-z])/, (c) => (name ? c : c.toLowerCase()))}`}</button>;
}

const STATE = { sending: 'Sending', sent: 'Sent', delivered: 'Delivered', read: 'Read' };
function Bubble({ m, name }) {
  const by = m.user?.name || { journey: 'A journey', campaign: 'A campaign' }[m.from?.kind];
  return (
    <li className={`chat-msg ${m.dir}${m.status === 'failed' ? ' failed' : ''}`}>
      <div>
        {m.channel === 'email' && <small className="chat-kind"><Icon name="mail" size={13} />Email: {m.subject}</small>}
        {m.media && <Media m={m} />}
        {m.body && <p>{m.channel === 'email' && m.body.length > 400 ? `${m.body.slice(0, 400)}…` : m.body}</p>}
        {m.dir === 'out' && m.buttons?.map((b, i) => <span key={i} className="mf-tap">{b}</span>)}
      </div>
      <small className={m.status === 'failed' ? 'late' : ''}>{[m.dir === 'in' ? name : by, fmtTime(m.at), m.dir === 'out' && (m.status === 'failed' ? `Not sent: ${m.error || 'no reason given'}` : STATE[m.status])].filter(Boolean).join(' · ')}</small>
    </li>
  );
}

function SendTemplate({ id, onClose, onSent }) {
  const { data, error } = useLoad('/templates');
  const blanks = useBlanks();
  const [d, setD] = useState({ template: '', lang: 'en', text: '', values: {} });
  const [busy, save] = useSave();
  const t = data?.templates.find((x) => x.channel === 'whatsapp' && x.name === d.template && x.lang === d.lang);
  return (
    <Modal title="Send a template" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!t} onClick={async () => { const r = await save(() => api.post(`/messages/chats/${id}/send`, { ...d, template: t._id }), 'Sent'); if (r) onSent(r); }}>Send</Btn></>}>
      <div className="stack">{error ? <Problem text={error} /> : !data ? <Loading rows={3} /> : <WhatsAppFields d={d} set={(p) => setD({ ...d, ...p })} templates={data.templates} blanks={blanks} />}</div>
    </Modal>
  );
}

function Chat({ id, connected }) {
  const nav = useNavigate();
  const { me, settings, openLead } = useApp();
  const { data, error, reload } = useLoad(`/messages/chats/${id}`, { every: 6_000 });
  const [mine, setMine] = useState(null); // the answer to our own send is newer than the last poll
  const [text, setText] = useState('');
  const [pick, setPick] = useState(false);
  const [busy, save] = useSave();
  const end = useRef(null);
  const unread = data?.lead.waUnread;
  useEffect(() => { setMine(null); }, [data]);
  useEffect(() => { if (unread) api.post(`/messages/chats/${id}/read`).then(changed).catch(() => {}); }, [id, unread]);
  const now = mine || data;
  const count = now?.messages.length;
  useEffect(() => { end.current?.scrollTo(0, end.current.scrollHeight); }, [count]);
  if (error && !data) return <div className="chat"><Problem text={error} retry={reload} /></div>;
  if (!now) return <div className="chat"><Loading rows={6} /></div>;
  const { lead, messages } = now;
  const sent = (r) => { setMine(r); setText(''); setPick(false); leadChanged(); changed(); };
  const send = async () => { const r = await save(() => api.post(`/messages/chats/${id}/send`, { text })); if (r) sent(r); };
  let last = '';
  return (
    <div className="chat">
      <header>
        <IconBtn icon="left" className="chat-back" label="All chats" onClick={() => nav('/messages')} />
        <Avatar name={lead.name} size={38} />
        <div className="grow"><button type="button" className="name" onClick={() => openLead(lead._id)}>{lead.name || lead.phone || 'No name'}</button><small>{lead.phone}</small></div>
        <StagePill stage={lead.stage} />
        <Btn onClick={() => openLead(lead._id)}>Open lead</Btn>
      </header>
      <ol className="chat-list" ref={end}>
        {!messages.length && <li className="chat-none"><Empty title="No messages yet" /></li>}
        {messages.map((m) => { const day = istDay(m.at); const head = day !== last; last = day; return [head && <li key={day} className="chat-day">{fmtDate(m.at)}</li>, <Bubble key={m._id} m={m} name={(lead.name || 'They').split(' ')[0]} />]; })}
      </ol>
      {!connected ? <p className="chat-foot muted">Loading…</p> : !connected.whatsapp ? <p className="chat-foot warn"><Icon name="alert" size={16} /><span>WhatsApp is not connected yet, so nothing can be sent from here.</span></p> : lead.contactHidden ? <p className="chat-foot muted">Only the person this lead is assigned to can write to them.</p> : lead.open ? (
        <form className="chat-foot" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send(); }}>
          <textarea rows={2} aria-label="Write a reply" placeholder="Write a reply" maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (text.trim() && !busy) send(); } }} />
          <div className="row">
            <Drop className="chip" label="Ready-made" title="Ready-made messages">{(close) => <div className="drop-list">{settings.templates.map((t) => <button type="button" className="drop-item" key={t.name} onClick={() => { setText(fillTemplate(t.body, lead, me, settings)); close(); }}><span className="grow">{t.name}</span></button>)}</div>}</Drop>
            <button type="button" className="chip" onClick={() => setPick(true)}>Template</button>
            <span className="grow" /><button type="submit" className="btn primary" disabled={busy || !text.trim()}>Send</button>
          </div>
        </form>
      ) : <div className="chat-foot row"><span className="grow muted">They have not written in the last 24 hours, so WhatsApp only allows an approved template.</span><Btn kind="primary" onClick={() => setPick(true)}>Send a template</Btn></div>}
      {pick && <SendTemplate id={id} onClose={() => setPick(false)} onSent={sent} />}
    </div>
  );
}

export default function Inbox() {
  const { id } = useParams();
  const nav = useNavigate();
  const { me } = useApp();
  const [show, setShow] = useState('');
  const [q, setQ] = useState('');
  const [find, setFind] = useState('');
  const [older, setOlder] = useState({ rows: [], more: null });
  useEffect(() => { const t = setTimeout(() => setFind(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const path = `/messages/chats?show=${show}&q=${encodeURIComponent(find)}`;
  const { data, error, reload } = useLoad(path, { every: 10_000, on: ['chats-changed'] });
  useEffect(() => { setOlder({ rows: [], more: null }); }, [path]);
  const [busy, save] = useSave();
  const seen = new Set(data?.chats.map((c) => c._id));
  const rows = [...(data?.chats || []), ...older.rows.filter((c) => !seen.has(c._id))];
  const more = older.more ?? data?.more;
  return (
    <div className={`inbox${id ? ' one' : ''}`}>
      <aside className="inbox-list" aria-label="Chats">
        <div className="inbox-top">
          <input type="search" placeholder="Find by name or phone" aria-label="Find a chat" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">{[['', 'All'], ['unread', `Unread${data?.unread ? ` ${num(data.unread)}` : ''}`], ['open', 'Can reply']].map(([k, l]) => <button type="button" key={k} aria-pressed={show === k} title={k === 'open' ? 'Wrote in the last 24 hours, so you can answer in your own words' : undefined} onClick={() => setShow(k)}>{l}</button>)}</div>
        </div>
        {error && <Problem text={error} retry={reload} />}
        {!data ? !error && <Loading rows={6} /> : (
          <ul>
            {rows.map((c) => (
              <li key={c._id}><button type="button" className={`${c._id === id ? 'on' : ''}${c.waUnread ? ' new' : ''}`} onClick={() => nav(`/messages/chat/${c._id}`)}>
                <Avatar name={c.name} size={38} /><span className="grow"><strong>{c.name || c.phone || 'No name'}</strong><small>{c.waText || 'File'}</small></span>
                <span className="inbox-side"><small>{ago(c.waAt)}</small>{c.waUnread > 0 && <b className="count">{c.waUnread}</b>}</span>
              </button></li>
            ))}
            {more && <li><button type="button" className="link pad" disabled={busy} onClick={() => save(() => api.get(`${path}&before=${encodeURIComponent(rows.at(-1).waAt)}`)).then((r) => r && setOlder((o) => ({ rows: [...o.rows, ...r.chats], more: r.more })))}>Show older</button></li>}
          </ul>
        )}
        {data && !rows.length && <Empty title={find || show ? 'No chats match' : 'No chats yet'}>{!find && !show && (data.connected.replies ? 'When someone writes to your WhatsApp number, it shows up here.' : me.role === 'admin' ? 'WhatsApp replies are not connected yet. Once they are, every chat shows up here.' : 'WhatsApp replies are not connected yet.')}</Empty>}
      </aside>
      {id ? <Chat key={id} id={id} connected={data?.connected} /> : <div className="chat empty-chat"><Empty title="Choose a chat" /></div>}
    </div>
  );
}
