import { useState } from 'react';
import { ago, api, nice, num } from '../lib.js';
import { Btn, Confirm, Empty, Field, Icon, IconBtn, Loading, Modal, Problem, useLoad, useSave } from '../ui.jsx';
import { Bubble, EmailPreview, STATUS, fromTemplate, useBlanks } from '../MessageFields.jsx';

const KIND = { MARKETING: 'Promotion', UTILITY: 'Update or reminder', AUTHENTICATION: 'Login code' };

function EmailEditor({ id, folders, onClose, onDone }) {
  const { data, error } = useLoad(id ? `/templates/${id}` : null);
  const [v, setV] = useState(id ? null : { name: '', folder: '', subject: '', html: '' });
  const [look, setLook] = useState(false);
  const [busy, save] = useSave();
  const now = v || data?.template;
  const f = (k) => ({ value: now[k] || '', onChange: (e) => setV({ ...now, [k]: e.target.value }) });
  const submit = async () => { const body = { name: now.name, folder: now.folder, subject: now.subject, html: now.html }; if (await save(() => (id ? api.put(`/templates/${id}`, body) : api.post('/templates', body)), 'Email saved')) onDone(); };
  return (
    <Modal title={id ? 'Change this email' : 'Add an email'} size="wide-modal" onClose={onClose} footer={<><Btn disabled={!now?.html?.trim()} onClick={() => setLook(true)}>See it</Btn><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!now?.name?.trim() || !now?.html?.trim()} onClick={submit}>Save email</Btn></>}>
      {error ? <Problem text={error} /> : !now ? <Loading rows={5} /> : (
        <div className="stack">
          <div className="form-grid"><Field label="Name"><input maxLength={160} {...f('name')} /></Field><Field label="Folder"><input maxLength={60} list="folders" {...f('folder')} /></Field></div>
          <datalist id="folders">{folders.map((x) => <option key={x} value={x} />)}</datalist>
          <Field label="Subject"><input maxLength={200} {...f('subject')} /></Field>
          <Field label="HTML" hint="Write {first_name}, {event_name} and so on where they should be filled in. A “Stop these emails” link is added if you leave out {unsubscribe}."><textarea className="code" rows={14} spellCheck="false" {...f('html')} /></Field>
          {id && <p className="muted jb-note">A journey that is already published keeps the old version until you publish it again.</p>}
        </div>
      )}
      {look && <EmailPreview html={now.html} title={now.name} onClose={() => setLook(false)} />}
    </Modal>
  );
}

export default function Templates() {
  const { data, error, reload } = useLoad('/templates');
  const [channel, setChannel] = useState('whatsapp');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null); // { see | edit | gone: template }
  const [busy, save] = useSave();
  const blanks = useBlanks();
  const all = data?.templates || [];
  const rows = all.filter((t) => t.channel === channel && `${t.name} ${t.folder} ${t.subject} ${t.body}`.toLowerCase().replace(/_/g, ' ').includes(q.trim().toLowerCase().replace(/_/g, ' ')));
  const folders = [...new Set(all.map((t) => t.folder).filter(Boolean))].sort();
  const done = () => { setOpen(null); reload(); };
  return (
    <>
      {error && <Problem text={error} retry={reload} />}
      <div className="jl-bar">
        <div className="seg">{[['whatsapp', 'WhatsApp'], ['email', 'Email']].map(([k, l]) => <button type="button" key={k} aria-pressed={channel === k} onClick={() => setChannel(k)}>{l} {num(all.filter((t) => t.channel === k).length)}</button>)}</div>
        <input className="filter-search" placeholder="Find a template" aria-label="Find a template" value={q} onChange={(e) => setQ(e.target.value)} />
        {channel === 'email' ? <Btn icon="plus" kind="primary" onClick={() => setOpen({ edit: {} })}>Add an email</Btn> : <Btn icon="refresh" busy={busy} disabled={!data?.connected.templates} onClick={() => save(async () => { const r = await api.post('/templates/sync'); reload(); return r; }, 'Read from Meta')}>Read from Meta</Btn>}
      </div>
      {channel === 'whatsapp' && data && <p className="muted">{data.connected.templates ? 'These are written and approved in Meta’s WhatsApp Manager. Read them again here after a change.' : 'WhatsApp is not connected yet. Once it is, “Read from Meta” brings in every template on your account.'}</p>}
      {!data ? !error && <Loading rows={5} /> : !rows.length ? <section className="card"><Empty title={q ? 'No templates match' : 'No templates yet'} /></section> : (
        <div className="table-wrap"><table className="tl">
          {channel === 'whatsapp' ? (
            <><thead><tr><th>Name</th><th>What it says</th><th>Kind</th><th>Meta</th></tr></thead>
              <tbody>{rows.map((t) => <tr key={t._id}><td><button type="button" className="name" onClick={() => setOpen({ see: t })}>{nice(t.name)}</button><small>{t.lang}</small></td><td className="tl-text"><span>{t.body}</span></td><td>{KIND[t.category] || nice(t.category)}</td><td><span className={`jb-status ${t.status === 'APPROVED' ? 'active' : ['REJECTED', 'DISABLED', 'PAUSED'].includes(t.status) ? 'paused' : ''}`}>{STATUS[t.status] || nice(t.status)}</span></td></tr>)}</tbody></>
          ) : (
            <><thead><tr><th>Name</th><th>Subject</th><th>Folder</th><th>Changed</th><th aria-label="Actions" /></tr></thead>
              <tbody>{rows.map((t) => <tr key={t._id}><td><button type="button" className="name" onClick={() => setOpen({ see: t })}>{t.name}</button></td><td className="tl-text"><span>{t.subject}</span></td><td>{t.folder || '–'}</td><td>{ago(t.updatedAt)}</td><td className="jl-acts"><IconBtn icon="edit" size={16} label={`Change ${t.name}`} onClick={() => setOpen({ edit: t })} /><IconBtn icon="trash" size={16} label={`Delete ${t.name}`} onClick={() => setOpen({ gone: t })} /></td></tr>)}</tbody></>
          )}
        </table></div>
      )}
      {open?.see && (open.see.channel === 'email' ? <EmailPreview id={open.see._id} onClose={() => setOpen(null)} /> : (
        <Modal title={nice(open.see.name)} size="small" onClose={() => setOpen(null)}><div className="stack"><Bubble d={{ ...fromTemplate(open.see), values: {} }} blanks={blanks} />{open.see.footer && <small>{open.see.footer}</small>}{open.see.buttons.filter((b) => b.url).map((b) => <p className="muted jb-note" key={b.text}><Icon name="link" size={13} /> {b.text}: {b.url}</p>)}{open.see.source === 'amplifeed' && <p className="muted jb-note">Copied from Amplifeed. It sends from here once its WhatsApp account is connected.</p>}</div></Modal>
      ))}
      {open?.edit && <EmailEditor id={open.edit._id} folders={folders} onClose={() => setOpen(null)} onDone={done} />}
      {open?.gone && <Confirm title={`Delete “${open.gone.name}”?`} yes="Delete" danger busy={busy} onClose={() => setOpen(null)} onYes={async () => { if (await save(() => api.del(`/templates/${open.gone._id}`), 'Email deleted')) done(); }}><p>It cannot be brought back. Emails that already went out are not affected.</p></Confirm>}
    </>
  );
}
