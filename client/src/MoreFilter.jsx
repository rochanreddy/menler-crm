import { useState } from 'react';
import { nice } from './lib.js';
import { Btn, IconBtn, Modal, useApp } from './ui.jsx';

/* The finer conditions: "campaign contains rag AND city is not Delhi", in groups. */

const FIELDS = [['campaign', 'Campaign or form'], ['city', 'City'], ['source', 'Source'], ['utm_source', 'UTM source'], ['utm_medium', 'UTM medium'], ['utm_campaign', 'Ad or message name'], ['background', 'Background'], ['college', 'College'], ['attended', 'Webinars attended']];
const OPS = [['contains', 'contains'], ['not_contains', 'does not contain'], ['is', 'is'], ['is_not', 'is not'], ['gte', 'is at least'], ['lte', 'is at most'], ['empty', 'is empty'], ['not_empty', 'is filled in']];
const COUNT = ['is', 'is_not', 'gte', 'lte', 'empty', 'not_empty'];
const bare = (op) => op === 'empty' || op === 'not_empty';

export function readMore(text) {
  try { const g = JSON.parse(text || '[]'); return Array.isArray(g) ? g.filter((x) => Array.isArray(x?.[1])).map((x) => [x[0] === 'or' ? 'or' : 'and', x[1].filter(Array.isArray).map((c) => [c[0] || '', c[1] || '', c[2] || ''])]) : []; } catch { return []; }
}
const fieldsOf = (settings) => [...FIELDS, ...(settings.fields || []).map((f) => [f.key, f.label])];
/** In words, for a chip or a tooltip. */
export function sayMore(text, settings) {
  const names = Object.fromEntries(fieldsOf(settings));
  const one = ([f, op, v]) => `${names[f] || nice(f)} ${OPS.find(([k]) => k === op)?.[1] || op}${bare(op) ? '' : ` “${v}”`}`;
  return readMore(text).map(([join, rows]) => rows.map(one).join(` ${join} `)).join('; and ');
}
export const countMore = (text) => readMore(text).reduce((n, [, rows]) => n + rows.length, 0);

export default function MoreFilter({ value, onChange, onClose }) {
  const { settings } = useApp();
  const [groups, setGroups] = useState(() => { const g = readMore(value); return g.length ? g : [['and', [['campaign', 'contains', '']]]]; });
  const fields = fieldsOf(settings);
  const edit = (i, group) => setGroups(groups.map((g, n) => (n === i ? group : g)).filter(([, rows]) => rows.length));
  const row = (i, r, next) => edit(i, [groups[i][0], groups[i][1].map((c, n) => (n === r ? next : c)).filter(Boolean)]);
  const own = (key) => (settings.fields || []).find((f) => f.key === key);
  const opsOf = (key) => (key === 'attended' ? OPS.filter(([k]) => COUNT.includes(k)) : OPS.filter(([k]) => !['gte', 'lte'].includes(k) || own(key)?.type === 'number'));
  const ready = groups.every(([, rows]) => rows.every(([, op, v]) => bare(op) || v.trim()));
  const submit = () => { onChange(groups.length ? JSON.stringify(groups.map(([j, rows]) => [j, rows.map(([f, op, v]) => (bare(op) ? [f, op] : [f, op, v.trim()]))])) : ''); onClose(); };
  return (
    <Modal title="Conditions" size="wide-modal" onClose={onClose} footer={<>{value && <Btn onClick={() => { onChange(''); onClose(); }}>Remove all</Btn>}<Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={!ready} onClick={submit}>Show these leads</Btn></>}>
      <div className="stack">
        <p className="muted">These add to the other filters. Every group has to fit.</p>
        {groups.map(([join, rows], i) => (
          <div className="more-group" key={i}>
            {rows.length > 1 && <div className="seg" role="group" aria-label="How these join"><button type="button" aria-pressed={join === 'and'} onClick={() => edit(i, ['and', rows])}>All of these</button><button type="button" aria-pressed={join === 'or'} onClick={() => edit(i, ['or', rows])}>Any of these</button></div>}
            {rows.map(([f, op, v], r) => (
              <div className="more-row" key={r}>
                <select aria-label="What" value={f} onChange={(e) => { const key = e.target.value; const ops = opsOf(key).map(([k]) => k); row(i, r, [key, ops.includes(op) ? op : key === 'attended' ? 'gte' : ops[0], own(key)?.type === 'choice' || own(f)?.type === 'choice' ? '' : v]); }}>
                  {!fields.some(([k]) => k === f) && <option value={f}>A field that was removed</option>}{fields.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <select aria-label="How" value={op} onChange={(e) => row(i, r, [f, e.target.value, v])}>{opsOf(f).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                {bare(op) ? <span /> : own(f)?.type === 'choice' && ['is', 'is_not'].includes(op) ? <select aria-label="Value" value={v} onChange={(e) => row(i, r, [f, op, e.target.value])}><option value="">Choose</option>{own(f).options.map((o) => <option key={o}>{o}</option>)}</select>
                  : <input aria-label="Value" type={f === 'attended' ? 'number' : 'text'} min="0" maxLength={200} value={v} onChange={(e) => row(i, r, [f, op, e.target.value])} />}
                <IconBtn icon="x" size={15} label="Remove this condition" onClick={() => row(i, r, null)} />
              </div>
            ))}
            <div><button type="button" className="link" onClick={() => edit(i, [join, [...rows, [rows.at(-1)[0], 'contains', '']]])}>Add a condition</button></div>
          </div>
        ))}
        <div><Btn icon="plus" onClick={() => setGroups([...groups, ['and', [['campaign', 'contains', '']]]])}>Add a group</Btn></div>
      </div>
    </Modal>
  );
}
