import { useMemo, useRef, useState } from 'react';
import { nice } from './lib.js';
import { Btn, Field, Icon, IconBtn, Loading, Modal, Problem, useApp, useLoad } from './ui.jsx';

/* ── What can be filled in ──────────────────────────────────────────────── */

const PERSON = [['first_name', 'First name'], ['name', 'Full name'], ['campaign', 'Campaign'], ['course', 'Course'], ['city', 'City'], ['phone', 'Phone'], ['email', 'Email'], ['report_link', 'Aptitude report link']];
const EVENT = [['event_name', 'Event name'], ['event_date', 'Event date'], ['event_time', 'Event time'], ['event_clock', 'Event time without “IST”'], ['event_day', 'Event weekday'], ['zoom_link', 'Zoom link']];
const JOURNEY = [['resource', 'Name of the PDF'], ['resource_link', 'Link to the PDF'], ['form', 'Form or button'], ['answer', 'Their last answer']];
const OWNER = [['owner_name', 'Salesperson’s name'], ['lead_link', 'Link to the lead']];
export function useBlanks({ journey, owner } = {}) {
  const { settings } = useApp();
  return useMemo(() => [...(owner ? OWNER : []), PERSON[0], ...(journey ? EVENT : []), ...PERSON.slice(1), ...(journey ? JOURNEY : []), ...(settings.fields || []).map((f) => [f.key, f.label])], [settings.fields, journey, owner]);
}
const BLANK = /\{\{(\d+)\}\}|\{(\w+)\}/g;
export const blanksIn = (text) => [...new Set([...String(text || '').matchAll(BLANK)].map((m) => m[1] || m[2]))];

/** One box that can mix typed words with things filled in for each person. */
function Slot({ label, value, onChange, blanks, placeholder, hint }) {
  return (
    <div className="mf-slot">
      <Field label={label} hint={hint}><input maxLength={1000} placeholder={placeholder || 'Type it, or fill it in from the lead'} value={value} onChange={(e) => onChange(e.target.value)} /></Field>
      <select aria-label={`Fill in ${label} from the lead`} value="" onChange={(e) => onChange(value ? `${value}{${e.target.value}}` : `{${e.target.value}}`)}>
        <option value="">Fill in…</option>{blanks.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
    </div>
  );
}

/** A message box with buttons that drop a blank in where the cursor is. */
export function Words({ label, value = '', onChange, rows = 6, max, hint, blanks }) {
  const ref = useRef(null);
  const [all, setAll] = useState(false);
  const put = (k) => {
    const el = ref.current;
    const at = el.selectionStart ?? value.length;
    onChange(`${value.slice(0, at)}{${k}}${value.slice(el.selectionEnd ?? at)}`);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + k.length + 2, at + k.length + 2); });
  };
  const shown = all || blanks.length < 10 ? blanks : blanks.slice(0, 7);
  return (
    <div className="stack jb-words">
      <Field label={label} hint={hint}><textarea ref={ref} rows={rows} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} /></Field>
      <div className="chips" aria-label="Put in">{shown.map(([k, l]) => <button type="button" className="chip" key={k} onClick={() => put(k)}>{l}</button>)}{shown.length < blanks.length && <button type="button" className="link" onClick={() => setAll(true)}>More</button>}</div>
    </div>
  );
}

/* ── WhatsApp ───────────────────────────────────────────────────────────── */

const LANGS = [['en', 'English'], ['en_US', 'English (US)'], ['en_GB', 'English (UK)'], ['hi', 'Hindi'], ['te', 'Telugu'], ['ta', 'Tamil'], ['kn', 'Kannada'], ['mr', 'Marathi']];
const FILES = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document' };
export const STATUS = { APPROVED: 'Approved', PENDING: 'Waiting for Meta', REJECTED: 'Rejected by Meta', PAUSED: 'Paused by Meta', DISABLED: 'Switched off by Meta', REMOVED: 'Not on the account' };

/** A template from the library, as the settings of a message. Everything the last one needed is cleared. */
export function fromTemplate(t) {
  const link = t.buttons.findIndex((b) => b.type === 'URL' && b.url.includes('{{'));
  return {
    mode: '', template: t.name, lang: t.lang, text: t.body, category: t.category, buttons: t.buttons.map((b) => b.text),
    values: Object.fromEntries(blanksIn(t.body).filter((b) => /^\d+$/.test(b)).map((n) => [n, n === '1' ? '{first_name}' : ''])),
    needsHeader: !!FILES[t.header], headerType: FILES[t.header] || 'image', header: '', needsButton: link >= 0, buttonIndex: Math.max(link, 0), buttonValue: '',
  };
}

/** What it will look like, with the blanks still showing as their names. */
export function Bubble({ d, blanks }) {
  const names = Object.fromEntries(blanks);
  const say = (text) => String(text || '').replace(BLANK, (m, n, k) => (n ? (d.values?.[n] ? say(d.values[n]) : m) : `[${names[k] || nice(k)}]`));
  return (
    <div className="mf-bubble" aria-label="How it looks">
      {d.needsHeader && <span className="mf-file"><Icon name={d.headerType === 'video' ? 'video' : 'note'} size={16} />{{ image: 'Picture', video: 'Video', document: 'File' }[d.headerType]}</span>}
      <p>{say(d.text)}</p>
      {(d.buttons || []).filter(Boolean).map((b, i) => <span className="mf-tap" key={i}>{b}</span>)}
    </div>
  );
}

/** `chat`: free words are allowed here, for people who have just written. `own`: a template may be typed by hand. */
export function WhatsAppFields({ d, set, templates, blanks, chat, own }) {
  const { toast } = useApp();
  const list = (templates || []).filter((t) => t.channel === 'whatsapp' && t.category !== 'AUTHENTICATION');
  const approved = list.filter((t) => t.status === 'APPROVED');
  const chosen = d.mode === 'chat' ? null : list.find((t) => t.name === d.template && t.lang === d.lang);
  const [hand, setHand] = useState(false);
  const typing = own && !chosen && (hand || !!d.text || !approved.length);
  let k = 0;
  const forMeta = typing ? String(d.text || '').replace(/\{(\w+)\}/g, () => `{{${k += 1}}}`) : '';
  const value = (key, v) => set({ values: { ...(d.values || {}), [key]: v } });
  const nums = blanksIn(d.text).filter((b) => /^\d+$/.test(b)).sort((a, b) => a - b);
  return (
    <>
      {chat && <div className="seg wide-seg" role="group" aria-label="Kind of message"><button type="button" aria-pressed={d.mode !== 'chat'} onClick={() => d.mode === 'chat' && set({ mode: '', text: '', buttons: [], template: '', lang: 'en', values: {} })}>Approved template</button><button type="button" aria-pressed={d.mode === 'chat'} onClick={() => d.mode !== 'chat' && set({ mode: 'chat', text: '', buttons: [], template: '', needsHeader: false, header: '', needsButton: false, buttonValue: '', values: {} })}>Reply in the chat</button></div>}
      {d.mode === 'chat' ? (
        <>
          <Words label="Message" value={d.text} max={1024} onChange={(text) => set({ text })} blanks={blanks} />
          <div className="stack jb-words"><span className="field-label">Buttons to tap (up to 3)</span>
            {(d.buttons || []).map((b, i) => <div className="row nowrap" key={i}><input aria-label={`Button ${i + 1}`} maxLength={20} value={b} onChange={(e) => set({ buttons: d.buttons.map((x, n) => (n === i ? e.target.value : x)) })} /><IconBtn icon="x" size={15} label="Remove this button" onClick={() => set({ buttons: d.buttons.filter((_, n) => n !== i) })} /></div>)}
            {(d.buttons || []).length < 3 && <div><Btn icon="plus" onClick={() => set({ buttons: [...(d.buttons || []), ''] })}>Add a button</Btn></div>}
          </div>
          <p className="muted jb-note">This needs no approval, but only reaches people who wrote to you in the last 24 hours. Put it after “Wait for a reply”.</p>
        </>
      ) : (
        <>
          <Field label="Template" hint={!list.length ? 'Templates show up here once WhatsApp is connected and read from Meta' : ''}>
            <select value={chosen ? `${chosen.name}|${chosen.lang}` : typing ? 'own' : ''} onChange={(e) => {
              if (e.target.value === 'own') { setHand(true); set({ template: '', text: '', values: {}, buttons: [], needsHeader: false, header: '', needsButton: false, buttonValue: '' }); return; }
              const t = list.find((x) => `${x.name}|${x.lang}` === e.target.value);
              if (t) { setHand(false); set(fromTemplate(t)); }
            }}>
              <option value="">Choose a template</option>
              {own && <option value="own">Write a new one</option>}
              {[['MARKETING', 'Promotions'], ['UTILITY', 'Updates and reminders']].map(([c, l]) => approved.some((t) => t.category === c) && <optgroup key={c} label={l}>{approved.filter((t) => t.category === c).map((t) => <option key={t._id} value={`${t.name}|${t.lang}`}>{nice(t.name)}</option>)}</optgroup>)}
              {chosen && chosen.status !== 'APPROVED' && <option value={`${chosen.name}|${chosen.lang}`}>{nice(chosen.name)} ({STATUS[chosen.status] || chosen.status})</option>}
            </select>
          </Field>
          {typing && (
            <>
              <Words label="Message" value={d.text} max={1024} onChange={(text) => set({ text })} blanks={blanks} />
              <div className="two"><Field label="Template name in Meta"><input placeholder="webinar_registered" value={d.template || ''} onChange={(e) => set({ template: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></Field>
                <Field label="Language"><select value={d.lang || 'en'} onChange={(e) => set({ lang: e.target.value })}>{LANGS.map(([x, l]) => <option key={x} value={x}>{l}</option>)}</select></Field></div>
              <details className="fold"><summary>Text to give Meta for approval</summary><p className="muted jb-note">WhatsApp only lets a business start a chat with a message Meta has approved. It must be exactly this, so change both together.</p><pre className="secret">{forMeta || 'Write the message first.'}</pre><Btn disabled={!forMeta} onClick={() => navigator.clipboard.writeText(forMeta).then(() => toast('Copied'))}>Copy</Btn></details>
            </>
          )}
          {chosen && (
            <>
              <Bubble d={d} blanks={blanks} />
              {nums.map((n) => <Slot key={n} label={`Goes in {{${n}}}`} value={d.values?.[n] || ''} onChange={(v) => value(n, v)} blanks={blanks} />)}
              {d.needsHeader && <Slot label={`Link to the ${{ image: 'picture', video: 'video', document: 'file' }[d.headerType]} on top`} placeholder="https://menler.in/email-banner.jpg" value={d.header || ''} onChange={(header) => set({ header })} blanks={blanks} />}
              {d.needsButton && <Slot label={`Where “${d.buttons?.[d.buttonIndex] || 'the button'}” leads`} hint={`It is added to the end of ${chosen.buttons[d.buttonIndex]?.url.replace(/\{\{.*$/, '') || 'the link'}`} placeholder="" value={d.buttonValue || ''} onChange={(buttonValue) => set({ buttonValue })} blanks={blanks} />}
            </>
          )}
        </>
      )}
    </>
  );
}

/* ── Email ──────────────────────────────────────────────────────────────── */

/** The design as it will arrive. It is somebody's HTML, so it can run nothing and open nothing. */
export function EmailPreview({ id, html, title = 'Preview', onClose }) {
  const { data, error } = useLoad(id ? `/templates/${id}` : null);
  const [narrow, setNarrow] = useState(false);
  const page = html ?? data?.template.html;
  return (
    <Modal title={data?.template.name || title} size="mail-modal" onClose={onClose}>
      <div className="stack">
        <div className="row"><div className="seg"><button type="button" aria-pressed={!narrow} onClick={() => setNarrow(false)}>Computer</button><button type="button" aria-pressed={narrow} onClick={() => setNarrow(true)}>Phone</button></div><small>Words in {'{brackets}'} are filled in for each person.</small></div>
        {error ? <Problem text={error} /> : page === undefined ? <Loading rows={5} /> : <iframe className={`mail-page${narrow ? ' narrow' : ''}`} title="Email preview" sandbox="" srcDoc={page} />}
      </div>
    </Modal>
  );
}

const KNOWN = ['unsubscribe', ...[...PERSON, ...EVENT, ...JOURNEY].map(([k]) => k)];
export function EmailFields({ d, set, templates, blanks }) {
  const { settings } = useApp();
  const [look, setLook] = useState(false);
  const list = (templates || []).filter((t) => t.channel === 'email');
  const folders = [...new Set(list.map((t) => t.folder || ''))].sort();
  const { data } = useLoad(d.templateId ? `/templates/${d.templateId}` : null);
  const full = d.templateId && data?.template._id === d.templateId ? data.template : null;
  const known = new Set([...KNOWN, ...(settings.fields || []).map((f) => f.key)]);
  const ask = [...new Set([...(full ? blanksIn(`${full.html} ${full.subject} ${d.subject || ''}`).filter((b) => !known.has(b)) : []), ...Object.keys(d.values || {})])];
  return (
    <>
      {(list.length > 0 || d.templateId) && (
        <Field label="Email">
          <select value={d.templateId || ''} onChange={(e) => set(e.target.value ? { templateId: e.target.value, subject: '', values: {} } : { templateId: '', subject: '', text: '', button: '', url: '', values: {} })}>
            <option value="">Write it here</option>
            {folders.map((f) => <optgroup key={f} label={f || 'From the library'}>{list.filter((t) => (t.folder || '') === f).map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</optgroup>)}
          </select>
        </Field>
      )}
      {d.templateId ? (
        <>
          <div><Btn onClick={() => setLook(true)}>See this email</Btn></div>
          <Field label="Subject" hint="Leave it empty to use the one saved with the email"><input maxLength={200} placeholder={full?.subject || ''} value={d.subject || ''} onChange={(e) => set({ subject: e.target.value })} /></Field>
          {ask.map((k) => <Slot key={k} label={nice(k)} value={d.values?.[k] || ''} onChange={(v) => set({ values: { ...(d.values || {}), [k]: v } })} blanks={blanks} />)}
          {look && <EmailPreview id={d.templateId} onClose={() => setLook(false)} />}
        </>
      ) : (
        <>
          <Field label="Subject"><input maxLength={200} value={d.subject || ''} onChange={(e) => set({ subject: e.target.value })} /></Field>
          <Words label="Email" rows={9} max={8000} value={d.text} onChange={(text) => set({ text })} blanks={blanks} hint="The Menler banner goes on top. Leave an empty line between paragraphs." />
          <div className="two"><Field label="Button (optional)"><input maxLength={60} placeholder="Join on Zoom" value={d.button || ''} onChange={(e) => set({ button: e.target.value })} /></Field><Field label="Button link"><input placeholder="https://menler.in" value={d.url || ''} onChange={(e) => set({ url: e.target.value })} /></Field></div>
        </>
      )}
    </>
  );
}
