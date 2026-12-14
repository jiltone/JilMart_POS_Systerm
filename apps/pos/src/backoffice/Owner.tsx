// The owner's phone view: today's sales, alerts, open tills — live.
import { useCallback, useEffect, useState } from 'react';
import { ApiError, get, post } from '../api/client';
import { money, timeText } from '../lib/format';
import { linkProps } from '../router';
import { usePos } from '../store/pos';
import { BarChart } from './BarChart';
import { errText, useServerEvents } from './common';

interface Summary {
  today: { net: number; total: number; bills: number; avg_bill: number; cash: number; card: number; mobile: number; promo_savings: number };
  compare: { yesterday_so_far: { total: number }; last_week_so_far: { total: number } };
  hourly: { today: number[]; last_week: number[] };
  alerts: {
    cash_variances: { cashier: string; variance: number }[]; urgent_reorders: number; stockouts_7d: { name: string; days_left: number }[];
    expiring_7d: number; voids: { n: number; total: number }; refunds: { n: number; total: number }; low_stock: number; sms_failed: number; dead_stock_value: number;
    credit?: { total_owed: number; customers_owing: number; overdue_count: number; overdue_total: number };
    cloud_backup?: { enabled: boolean; stale: boolean; last_ok_at: string | null; last_error: string | null };
  };
  ai: { enabled: boolean; configured: boolean };
  open_shifts: { cashier: string; opened_at: string; sales_count: number; gross_sales: number; expected_cash: number }[];
  by_till: { till: string; bills: number; total: number }[];
  top_products: { name: string; qty: number; revenue: number }[];
  recent: { receipt_number: string; status: string; created_at: string; cashier: string; till: string; payment_method: string; total_amount: number }[];
}

function Compare({ label, now, then }: { label: string; now: number; then: number }) {
  if (!then) return <span>{label}: <strong>{money(then)}</strong></span>;
  const p = Math.round((now - then) / then * 100);
  return <span>{label} <span className={p >= 0 ? 'up' : 'down'}>{p >= 0 ? '▲' : '▼'} {Math.abs(p)}%</span></span>;
}

export function Owner() {
  const store = usePos(s => s.settings.store_name);
  const [d, setD] = useState<Summary | null>(null);
  const [state, setState] = useState<{ live: boolean; text: string }>({ live: false, text: 'Loading…' });
  const [ai, setAi] = useState('Ask for a plain-language summary of the day and what to do next.');
  const [thinking, setThinking] = useState(false);

  const load = useCallback(async () => {
    try {
      setD(await get<Summary>('/api/owner/summary'));
      setState({ live: true, text: 'Live · updated ' + timeText(new Date()) });
    } catch (e) {
      setState({ live: false, text: e instanceof ApiError && e.offline ? 'Offline — showing the last figures' : errText(e) });
    }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60000); return () => clearInterval(t); }, [load]);
  useServerEvents(['sale'], () => void load(), 2000);
  useEffect(() => { document.title = `Owner view — ${store || 'JilMart'}`; }, [store]);

  async function explain() {
    setThinking(true);
    try { setAi((await post<{ text: string }>('/api/insights/ai-briefing')).text); } catch (e) { setAi('⚠ ' + errText(e)); }
    setThinking(false);
  }

  const alerts: [string, string, string][] = [];
  if (d) {
    const a = d.alerts;
    if (a.credit?.overdue_count) alerts.push(['warn', '📒', `${a.credit.overdue_count} customer(s) overdue on credit: ${money(a.credit.overdue_total)} (total owed ${money(a.credit.total_owed)})`]);
    if (a.cloud_backup?.stale) alerts.push(['bad', '☁️', a.cloud_backup.last_ok_at
      ? `Cloud backup has not worked since ${new Date(a.cloud_backup.last_ok_at).toLocaleDateString('en-GB')}`
      : 'Cloud backup is on but has not worked yet']);
    a.cash_variances.forEach(v => alerts.push(['bad', '💵', `${v.cashier}'s drawer was ${v.variance < 0 ? 'SHORT' : 'over'} by ${money(Math.abs(v.variance))}`]));
    if (a.urgent_reorders) alerts.push(['bad', '📦', `${a.urgent_reorders} product(s) will run out before the supplier can deliver`]);
    a.stockouts_7d.forEach(s => alerts.push(['warn', '⏳', `${s.name} runs out in about ${s.days_left < 1 ? 'less than a day' : Math.round(s.days_left) + ' days'}`]));
    if (a.expiring_7d) alerts.push(['warn', '🗓', `${a.expiring_7d} batch(es) expire within 7 days`]);
    if (a.voids.n) alerts.push(['warn', '⛔', `${a.voids.n} sale(s) voided today (${money(a.voids.total)})`]);
    if (a.refunds.n) alerts.push(['warn', '↩', `${a.refunds.n} refund(s) today (${money(a.refunds.total)})`]);
    if (a.low_stock) alerts.push(['warn', '📉', `${a.low_stock} product(s) at or below their low-stock level`]);
    if (a.sms_failed) alerts.push(['warn', '✉️', `${a.sms_failed} SMS failed to send today`]);
    if (a.dead_stock_value > 0) alerts.push(['warn', '🐢', `${money(a.dead_stock_value)} of stock hasn't sold in 60 days`]);
    if (!alerts.length) alerts.push(['good', '✅', 'All good — nothing needs attention']);
  }

  // Hours from opening (or 7:00) to closing (or 21:00 / now)
  const hours: number[] = [];
  if (d) {
    const used = d.hourly.today.map((v, h) => (v > 0 || d.hourly.last_week[h] > 0 ? h : -1)).filter(h => h >= 0);
    const h0 = Math.min(7, ...used), h1 = Math.max(Math.min(21, new Date().getHours()), ...used);
    for (let h = h0; h <= h1; h++) hours.push(h);
  }

  return (
    <div className="owner">
      <header className="o-head">
        <div>
          <div className="o-store">{store || 'JilMart'}</div>
          <div className="o-sub"><span className={state.live ? 'o-live on' : 'o-live'}>●</span> {state.text}</div>
        </div>
        <div className="o-head-actions">
          <a className="o-btn" title="Back office" aria-label="Back office" {...linkProps('reports')}>⊞</a>
          <button className="o-btn" title="Refresh" aria-label="Refresh" onClick={() => void load()}>↻</button>
          <button className="o-btn" title="Log out" aria-label="Log out" onClick={() => void usePos.getState().logout()}>⎋</button>
        </div>
      </header>

      <section className="o-hero">
        <div className="o-label">Today's sales</div>
        <div className="o-big">{d ? money(d.today.net) : 'LKR —'}</div>
        {d && <div className="o-compare">
          <Compare label="vs yesterday" now={d.today.total} then={d.compare.yesterday_so_far.total} />
          <Compare label="vs last week" now={d.today.total} then={d.compare.last_week_so_far.total} />
          <span>(same time of day)</span>
        </div>}
      </section>

      <section className="o-tiles">
        {([['Bills', d?.today.bills], ['Average bill', d && money(d.today.avg_bill)], ['Cash', d && money(d.today.cash)],
          ['Card', d && money(d.today.card)], ['Mobile / QR', d && money(d.today.mobile)], ['Promotions given', d && money(d.today.promo_savings)]] as const)
          .map(([l, v]) => <div key={l} className="o-tile"><div className="o-label">{l}</div><div className="o-val">{v ?? '—'}</div></div>)}
      </section>

      <section className="o-card">
        <div className="o-card-title">Sales by hour</div>
        {d && <BarChart label="Hourly sales, today compared with the same day last week" labels={hours.map(String)} tableHead="Hour" height={220}
          series={[{ name: 'Today', values: hours.map(h => d.hourly.today[h]) }, { name: 'Same day last week', values: hours.map(h => d.hourly.last_week[h]) }]} />}
      </section>

      {d?.ai.enabled && d.ai.configured && <section className="o-card">
        <div className="o-card-title">AI briefing</div>
        <div className="o-ai-text">{ai}</div>
        <button className="o-action" onClick={() => void explain()} disabled={thinking}>{thinking ? 'Thinking…' : '✨ Explain my day'}</button>
      </section>}

      <section className="o-card">
        <div className="o-card-title">Needs attention</div>
        <ul className="o-alerts">{alerts.map(([cls, icon, text], i) => <li key={i} className={cls}><span>{icon}</span><span>{text}</span></li>)}</ul>
      </section>

      <section className="o-card">
        <div className="o-card-title">Open shifts</div>
        {d?.open_shifts.length ? d.open_shifts.map((s, i) => (
          <div key={i} className="o-row"><div><strong>{s.cashier}</strong><div className="m">since {timeText(s.opened_at)} · {s.sales_count} sales</div></div>
            <div className="right"><strong>{money(s.gross_sales)}</strong><div className="m">drawer should hold {money(s.expected_cash)}</div></div></div>
        )) : <div className="o-empty">No tills open</div>}
      </section>

      <section className="o-card">
        <div className="o-card-title">Tills today</div>
        {d?.by_till.length ? d.by_till.map(r => (
          <div key={r.till} className="o-row"><span>{r.till === '—' ? 'Unnamed till' : r.till} <span className="m">· {r.bills} bills</span></span><strong>{money(r.total)}</strong></div>
        )) : <div className="o-empty">No sales yet today</div>}
      </section>

      <section className="o-card">
        <div className="o-card-title">Top products today</div>
        {d?.top_products.length ? d.top_products.map((p, i) => (
          <div key={i} className="o-row"><span>{i + 1}. {p.name} <span className="m">· {p.qty}</span></span><strong>{money(p.revenue)}</strong></div>
        )) : <div className="o-empty">No sales yet today</div>}
      </section>

      <section className="o-card">
        <div className="o-card-title">Latest sales</div>
        {d?.recent.length ? d.recent.map(r => (
          <div key={r.receipt_number} className="o-row"><div>{r.receipt_number} {r.status === 'VOIDED' && <span className="void-tag">VOID</span>}
            <div className="m">{timeText(r.created_at)} · {r.cashier}{r.till && ` · ${r.till}`} · {r.payment_method}</div></div>
            <strong>{money(r.total_amount)}</strong></div>
        )) : <div className="o-empty">No sales yet</div>}
      </section>
      <div className="o-foot">Updates live as tills sell · <a {...linkProps('insights')}>Insights</a> · <a {...linkProps('reports')}>Reports</a></div>
    </div>
  );
}
