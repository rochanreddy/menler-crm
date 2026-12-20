import { useEffect, useRef, useState } from 'react';
import { num } from './lib.js';

/** Bars across, with the name and the number always written out. One colour: length is the message. */
export function Bars({ rows, format = num, extra }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.name} title={`${r.name}: ${format(r.value)}${r.note ? `, ${r.note}` : ''}`}>
          <span className="bar-name">{r.name}</span>
          <span className="bar-track"><i style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <span className="bar-value">{format(r.value)}{extra && <small>{r.note}</small>}</span>
        </li>
      ))}
    </ul>
  );
}

/** Columns over time or hours. Hover, touch or the arrow keys read out the exact figure. */
export function Columns({ rows, format = num, height = 180, label, second }) {
  const box = useRef(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const top = Math.max(1, ...rows.map((r) => r.value));
  // A round number at or above the tallest column, so the grid lines mean something.
  const unit = 10 ** Math.floor(Math.log10(top));
  const max = Math.max([1, 2, 2.500, 5, 10].map((m) => m * unit).find((m) => m >= top), 2);
  const left = 8 + format(max).length * 7;
  const bottom = 24;
  const plot = height - bottom - 8;
  const step = (w - left) / Math.max(1, rows.length);
  const bar = Math.min(28, Math.max(1, step - 2));
  const y = (v) => 8 + plot - (v / max) * plot;
  const every = Math.ceil(rows.length / Math.max(2, Math.floor((w - left) / 70)));
  const move = (e) => {
    const x = e.clientX - box.current.getBoundingClientRect().left - left;
    const i = Math.floor(x / step);
    setHover(i >= 0 && i < rows.length ? i : null);
  };
  const tip = hover === null ? null : rows[hover];
  const column = (v, x, cls) => {
    if (!v) return null;
    const h = Math.max(2, (v / max) * plot);
    const r = Math.min(4, bar / 2, h);
    const t = 8 + plot - h;
    return <path className={cls} d={`M${x} ${8 + plot}V${t + r}Q${x} ${t} ${x + r} ${t}H${x + bar - r}Q${x + bar} ${t} ${x + bar} ${t + r}V${8 + plot}Z`} />;
  };
  return (
    <div className="columns" ref={box}>
      {second && <p className="legend"><span><i />{label}</span><span><i className="second" />{second}</span></p>}
      <svg width={w} height={height} role="img" aria-label={`${label}. ${rows.map((r) => `${r.name}: ${format(r.value)}`).join(', ')}`} tabIndex={0}
        onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') setHover((h) => Math.min(rows.length - 1, (h ?? -1) + 1));
          if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? rows.length) - 1));
        }}>
        {[0, 0.500, 1].map((g) => (
          <g key={g}>
            <line className="grid" x1={left} x2={w} y1={y(max * g)} y2={y(max * g)} />
            <text className="axis" x={left - 8} y={y(max * g) + 4} textAnchor="end">{format(max * g)}</text>
          </g>
        ))}
        {hover !== null && <rect className="hover-band" x={left + hover * step} y={8} width={step} height={plot} />}
        {rows.map((r, i) => {
          const x = left + i * step + (step - bar) / 2;
          return <g key={r.name}>{column(r.value, x, 'col')}{r.second > 0 && column(r.second, x, 'col second')}</g>;
        })}
        {rows.map((r, i) => (i % every === 0 ? <text key={r.name} className="axis" x={left + i * step + step / 2} y={height - 6} textAnchor="middle">{r.name}</text> : null))}
      </svg>
      {tip && (
        <div className="tip" style={{ left: Math.min(Math.max(left + (hover + 0.500) * step, 70), w - 70) }}>
          <strong>{format(tip.value)}</strong> {label.toLowerCase()}
          {second && <><br /><strong>{format(tip.second)}</strong> {second.toLowerCase()}</>}
          <br /><span>{tip.full || tip.name}</span>
        </div>
      )}
    </div>
  );
}

export function Progress({ value, target, label, format = num }) {
  const share = target ? Math.min(1, value / target) : 0;
  return (
    <div className="progress">
      <div><span>{label}</span><strong>{format(value)}{target ? <small> of {format(target)}</small> : null}</strong></div>
      {target > 0 && <span className="bar-track" role="progressbar" aria-label={label} aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100}><i className={share >= 1 ? 'done' : ''} style={{ width: `${share * 100}%` }} /></span>}
    </div>
  );
}
