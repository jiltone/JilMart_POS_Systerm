// Small pieces every back-office screen uses.
import { useEffect, useRef, type ReactNode } from 'react';
import { session } from '../api/client';
import type { Role } from '../api/types';
import { usePos } from '../store/pos';

const RANK: Record<Role, number> = { cashier: 1, supervisor: 2, admin: 3 };
export const can = (role: Role | undefined, need: Role) => !!role && RANK[role] >= RANK[need];
export const useCan = (need: Role) => can(usePos(s => s.user?.role), need);

// Today as YYYY-MM-DD on this computer (Sri Lanka time in the shop)
export const isoDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const todayIso = () => isoDate();

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Live updates from the server: run handler when any of these events arrive.
// Several quick events (a busy till) are merged into one call.
export function useServerEvents(events: string[], handler: () => void, waitMs = 1500) {
  const fn = useRef(handler);
  fn.current = handler;
  const key = events.join(',');
  useEffect(() => {
    const token = session.token();
    if (!token || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events?token=' + encodeURIComponent(token));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = () => { clearTimeout(timer); timer = setTimeout(() => fn.current(), waitMs); };
    key.split(',').forEach(ev => es.addEventListener(ev, fire));
    return () => { clearTimeout(timer); es.close(); };
  }, [key, waitMs]);
}

export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  // BOM so Excel opens Sinhala / Tamil names correctly
  const blob = new Blob(['﻿' + rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name}-${todayIso()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function PageHeader({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </div>
  );
}

export type PillTone = 'green' | 'amber' | 'red' | 'blue' | 'grey';
export const Pill = ({ tone, children, title }: { tone: PillTone; children: ReactNode; title?: string }) =>
  <span className={`tag tag-${tone}`} title={title}>{children}</span>;

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange(v: T): void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([id, label]) => (
        <button key={id} role="tab" aria-selected={value === id} className={value === id ? 'tab on' : 'tab'} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

// A table with an empty / loading row built in
export function DataTable({ head, children, empty, loading, colSpan, foot }: {
  head: ReactNode; children: ReactNode[] | ReactNode; empty: ReactNode; loading?: boolean; colSpan: number; foot?: ReactNode;
}) {
  const rows = Array.isArray(children) ? children : [children];
  const none = rows.filter(Boolean).length === 0;
  return (
    <div className="card table-card">
      <table className="data-table">
        <thead>{head}</thead>
        <tbody>
          {loading && none ? <tr><td colSpan={colSpan} className="empty-row">Loading…</td></tr>
            : none ? <tr><td colSpan={colSpan} className="empty-row">{empty}</td></tr>
            : children}
        </tbody>
        {foot && <tfoot>{foot}</tfoot>}
      </table>
    </div>
  );
}

export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && <div className="card-head"><h2>{title}</h2>{actions && <div className="page-actions">{actions}</div>}</div>}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Stat({ label, value, meta, tone }: { label: string; value: ReactNode; meta?: ReactNode; tone?: 'up' | 'down' | 'warn' }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {meta && <div className={`stat-meta ${tone || ''}`}>{meta}</div>}
    </div>
  );
}

// Days from today to a YYYY-MM-DD date (negative = past)
export function daysUntil(d: string | null | undefined): number | null {
  if (!d) return null;
  return Math.round((new Date(d + 'T00:00:00').getTime() - new Date(todayIso() + 'T00:00:00').getTime()) / 86400000);
}

export function ExpiryText({ date, days }: { date: string | null; days: number | null }) {
  if (!date) return <span className="muted">—</span>;
  const tone: PillTone | null = days == null ? null : days < 0 ? 'red' : days <= 7 ? 'amber' : 'grey';
  return <>{date} {tone && <Pill tone={tone}>{days! < 0 ? 'expired' : `${days}d`}</Pill>}</>;
}

// Print a full A4 page (purchase orders, reports) through the normal print window
export function printPage(title: string, body: string, css = '') {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:24px;color:#111}h1{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:18px}
    th,td{border-bottom:1px solid #ddd;padding:7px;text-align:left;font-size:13px}.r{text-align:right}.muted{color:#666;font-size:13px}
    .grid{display:flex;justify-content:space-between;gap:24px;margin-top:18px;font-size:13px}${css}</style></head><body>${body}</body></html>`);
  doc.close();
  const go = () => { frame.contentWindow?.focus(); frame.contentWindow?.print(); setTimeout(() => frame.remove(), 60000); };
  if (doc.readyState === 'complete') setTimeout(go, 50); else frame.onload = go;
}

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
