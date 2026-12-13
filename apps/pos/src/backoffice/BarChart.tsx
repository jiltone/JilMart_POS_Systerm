// Simple bar chart in SVG — no chart library, so it also works offline.
// One or two series, hover / tap shows the values, and a table view for
// anyone who prefers numbers.
import { useState } from 'react';
import { money } from '../lib/format';

export interface Series { name: string; values: number[] }

const short = (n: number) => {
  const v = Number(n) || 0;
  return v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v));
};
function niceStep(raw: number) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

export function BarChart({ labels, series, label, fmt = money, height = 200, tableHead = 'Period' }: {
  labels: string[]; series: Series[]; label: string; fmt?: (n: number) => string; height?: number; tableHead?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = height, L = 40, R = 8, T = 10, B = 24;
  const max = Math.max(1, ...series.flatMap(s => s.values));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / Math.max(1, labels.length);
  const gap = 2;
  const bw = Math.max(3, Math.min(28, (slot - 6 - gap * (series.length - 1)) / series.length));
  const group = bw * series.length + gap * (series.length - 1);
  const every = Math.ceil(labels.length / 16);

  const bar = (x: number, v: number, k: number) => {
    if (!(v > 0)) return null;
    const yy = y(v), h = H - B - yy, r = Math.min(4, bw / 2, h);
    // Rounded top, square on the baseline
    return <path key={k} className={`bar-${k + 1}`} d={`M${x},${H - B} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${H - B} Z`} />;
  };
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);

  return (
    <div className="chart">
      {series.length > 1 && <div className="chart-legend">{series.map((s, k) => <span key={s.name}><i className={`sw sw-${k + 1}`} />{s.name}</span>)}</div>}
      <div className="chart-wrap" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
          {ticks.map(v => <g key={v}>
            <line className="grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
            <text className="axis" x={L - 6} y={y(v) + 3} textAnchor="end">{short(v)}</text>
          </g>)}
          {labels.map((lb, i) => {
            const x0 = L + slot * i + (slot - group) / 2;
            return <g key={i}>
              {hover === i && <rect className="hover-band" x={L + slot * i} y={T} width={slot} height={H - T - B} />}
              {series.map((s, k) => bar(x0 + k * (bw + gap), s.values[i], k))}
              {i % every === 0 && <text className="axis" x={L + slot * i + slot / 2} y={H - 7} textAnchor="middle">{lb}</text>}
              <rect className="hit" x={L + slot * i} y={T} width={slot} height={H - T - B}
                onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
            </g>;
          })}
        </svg>
        {hover != null && (
          <div className="chart-tip" style={{ left: `${Math.min(85, Math.max(15, (L + slot * hover + slot / 2) / W * 100))}%` }}>
            <strong>{labels[hover]}</strong>
            {series.map((s, k) => <div key={s.name}><i className={`sw sw-${k + 1}`} />{series.length > 1 ? `${s.name} ` : ''}{fmt(s.values[hover] || 0)}</div>)}
          </div>
        )}
      </div>
      <details className="chart-table">
        <summary>Show as a table</summary>
        <table className="mini-table">
          <thead><tr><th>{tableHead}</th>{series.map(s => <th key={s.name} className="num">{s.name}</th>)}</tr></thead>
          <tbody>{labels.map((lb, i) => <tr key={i}><td>{lb}</td>{series.map(s => <td key={s.name} className="num">{fmt(s.values[i] || 0)}</td>)}</tr>)}</tbody>
        </table>
      </details>
    </div>
  );
}
