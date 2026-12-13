// Reorder forecast, slow-moving stock and ABC (which products matter most).
import { useCallback, useEffect, useState } from 'react';
import { get, post } from '../api/client';
import { dateText, money, timeText } from '../lib/format';
import { toast } from '../store/ui';
import { DataTable, PageHeader, Pill, Stat, Tabs, errText, useServerEvents, type PillTone } from './common';
import type { Supplier } from './Purchasing';

interface Overview { stock_value: number; urgent: number; stockouts_7d: unknown[]; reorder: number; reorder_value: number; dead_stock_value: number; dead_stock_count: number }
type FStatus = 'urgent' | 'reorder' | 'low' | 'ok' | 'no_sales';
interface ForecastRow {
  id: number; name: string; category: string; supplier_id: number | null; supplier_name: string | null; lead_time: number;
  stock: number; on_order: number; avg_daily: number; trend_pct: number | null; days_left: number | null; stockout_date: string | null;
  suggested_qty: number; order_value: number; status: FStatus; confidence: string; unit: string; is_weighed: number; cost_price: number;
}
interface SlowRow { id: number; name: string; category: string; stock_quantity: number; unit: string; stock_value: number; last_sold: string | null; days_since_sale: number }
interface AbcRow { id: number; class: 'A' | 'B' | 'C'; name: string; qty: number; revenue: number; share_pct: number; profit: number; margin_pct: number }

const STATUS: Record<FStatus, [string, PillTone]> = {
  urgent: ['Order now', 'red'], reorder: ['Reorder', 'amber'], low: ['Low stock', 'amber'], ok: ['OK', 'green'], no_sales: ['No sales', 'grey'],
};
const qty = (q: number | null, w: boolean | number) => (q == null ? '—' : w ? Number(q).toFixed(1) : Number(q).toLocaleString());

export function Insights() {
  const [tab, setTab] = useState<'forecast' | 'slow' | 'abc'>('forecast');
  const [ov, setOv] = useState<Overview | null>(null);
  const [updated, setUpdated] = useState('');
  const [forecast, setForecast] = useState<ForecastRow[] | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [show, setShow] = useState<'action' | 'all'>('action');
  const [sup, setSup] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setOv(await get<Overview>('/api/insights/overview')); setUpdated(timeText(new Date())); } catch (e) { toast(errText(e), 'error'); }
    try { setForecast(await get<ForecastRow[]>('/api/insights/forecast')); } catch (e) { toast(errText(e), 'error'); }
  }, []);
  useEffect(() => { void load(); get<Supplier[]>('/api/purchasing/suppliers').then(setSuppliers).catch(() => {}); }, [load]);
  useServerEvents(['sale'], () => void load(), 10000);

  const rows = (forecast || []).filter(r => (show === 'all' || r.suggested_qty > 0) &&
    (!sup || (sup === 'none' ? !r.supplier_id : String(r.supplier_id) === sup)));

  // One draft purchase order per supplier, from the suggestions on screen
  async function makeOrders() {
    const want = rows.filter(r => r.suggested_qty > 0);
    const bySup = new Map<number, ForecastRow[]>();
    want.forEach(r => { if (r.supplier_id) bySup.set(r.supplier_id, [...(bySup.get(r.supplier_id) || []), r]); });
    const noSup = want.filter(r => !r.supplier_id).length;
    if (!bySup.size) { toast(noSup ? 'Set a supplier on these products first (Inventory → edit product)' : 'Nothing to order', 'warning', 5000); return; }
    if (!confirm(`Create ${bySup.size} draft purchase order(s) for ${want.length - noSup} products?` +
      (noSup ? `\n${noSup} product(s) have no supplier and will be skipped.` : ''))) return;
    setBusy(true);
    let made = 0;
    for (const [sid, items] of bySup) {
      try {
        await post('/api/purchasing/orders', { supplier_id: sid, notes: 'Created from the reorder forecast',
          items: items.map(r => ({ product_id: r.id, qty_ordered: r.suggested_qty, unit_cost: r.cost_price })) });
        made++;
      } catch (e) { toast(errText(e), 'error', 5000); }
    }
    setBusy(false);
    toast(`${made} draft order(s) created — check and send them in Purchasing`, 'success', 6000);
  }

  return (
    <>
      <PageHeader title="Insights" sub={updated ? `What to order, what isn't selling, and what matters most · updated ${updated}` : 'Loading…'} />
      <div className="stats">
        <Stat label="Stock value (cost)" value={ov ? money(ov.stock_value) : '—'} meta="everything on the shelves" />
        <Stat label="Order now" value={ov ? ov.urgent : '—'} tone="down"
          meta={ov ? (ov.stockouts_7d.length ? `${ov.stockouts_7d.length} likely to run out within 7 days` : 'will run out before delivery') : ''} />
        <Stat label="Reorder soon" value={ov ? ov.reorder : '—'} meta={ov ? `all suggested orders ≈ ${money(ov.reorder_value)}` : ''} />
        <Stat label="Dead stock (60 days)" value={ov ? money(ov.dead_stock_value) : '—'} meta={ov ? `${ov.dead_stock_count} products not selling` : ''} />
      </div>
      <Tabs<'forecast' | 'slow' | 'abc'> tabs={[['forecast', '📈 Reorder forecast'], ['slow', '🐢 Slow movers'], ['abc', '🅰 ABC analysis']]} value={tab} onChange={setTab} />

      {tab === 'forecast' && <>
        <div className="filters">
          <select value={show} onChange={e => setShow(e.target.value as 'action' | 'all')} aria-label="Show">
            <option value="action">Needs ordering</option><option value="all">All products</option>
          </select>
          <select value={sup} onChange={e => setSup(e.target.value)} aria-label="Supplier">
            <option value="">All suppliers</option><option value="none">No supplier set</option>
            {suppliers.filter(s => s.is_active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <span className="grow" />
          <button className="btn btn-primary" onClick={() => void makeOrders()} disabled={busy}>🚚 Create purchase orders</button>
        </div>
        <DataTable colSpan={10} loading={!forecast} empty="Nothing needs ordering right now 🎉" head={
          <tr><th>Product</th><th>Supplier</th><th className="num">Stock</th><th className="num">On order</th><th className="num">Sells / day</th>
            <th className="num">Trend</th><th className="num">Lasts</th><th className="num">Order</th><th className="num">Value</th><th>Status</th></tr>}>
          {rows.map(r => (
            <tr key={r.id}>
              <td><div className="strong">{r.name}</div><small className="muted">{r.category}{r.confidence === 'low' ? ' · little history' : ''}</small></td>
              <td className="small">{r.supplier_name || '—'}<div className="muted">{r.lead_time} day delivery</div></td>
              <td className="num">{qty(r.stock, r.is_weighed)}</td>
              <td className="num">{r.on_order ? qty(r.on_order, r.is_weighed) : ''}</td>
              <td className="num">{r.avg_daily ? qty(r.avg_daily, true) : '—'}</td>
              <td className="num" title="Last 14 days vs the 14 before">{r.trend_pct == null ? '' : r.trend_pct === 0 ? '→ 0%'
                : <span className={r.trend_pct > 0 ? 'up' : 'down'}>{r.trend_pct > 0 ? '▲' : '▼'} {Math.abs(r.trend_pct)}%</span>}</td>
              <td className="num">{r.days_left == null ? '—' : <Pill tone={r.days_left < r.lead_time ? 'red' : r.days_left < r.lead_time + 7 ? 'amber' : 'grey'}
                title={`Runs out about ${r.stockout_date || ''}`}>{r.days_left < 1 ? '< 1' : Math.round(r.days_left)} d</Pill>}</td>
              <td className="num strong">{r.suggested_qty ? `${qty(r.suggested_qty, r.is_weighed)} ${r.unit}` : ''}</td>
              <td className="num">{r.order_value ? money(r.order_value) : ''}</td>
              <td><Pill tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Pill></td>
            </tr>
          ))}
        </DataTable>
      </>}
      {tab === 'slow' && <Slow />}
      {tab === 'abc' && <Abc />}
    </>
  );
}

function Slow() {
  const [days, setDays] = useState('60');
  const [rows, setRows] = useState<SlowRow[] | null>(null);
  useEffect(() => { setRows(null); get<SlowRow[]>('/api/insights/slow?days=' + days).then(setRows).catch(e => toast(errText(e), 'error')); }, [days]);
  const total = (rows || []).reduce((s, r) => s + r.stock_value, 0);
  return <>
    <div className="filters">
      <label className="field inline">Not sold in<select value={days} onChange={e => setDays(e.target.value)} aria-label="Days">
        <option value="30">30 days</option><option value="60">60 days</option><option value="90">90 days</option></select></label>
      <span className="muted">{rows && `${rows.length} products · ${money(total)} tied up`}</span>
    </div>
    <DataTable colSpan={5} loading={!rows} empty="Everything is selling 🎉" head={
      <tr><th>Product</th><th>Category</th><th className="num">Stock</th><th className="num">Value</th><th>Last sold</th></tr>}>
      {(rows || []).map(r => (
        <tr key={r.id}><td className="strong">{r.name}</td><td>{r.category}</td><td className="num">{r.stock_quantity} {r.unit}</td>
          <td className="num strong">{money(r.stock_value)}</td>
          <td>{r.last_sold ? <>{dateText(r.last_sold)} <span className="muted">({r.days_since_sale} days)</span></> : <span className="muted">never</span>}</td></tr>
      ))}
    </DataTable>
  </>;
}

function Abc() {
  const [days, setDays] = useState('90');
  const [data, setData] = useState<{ total_revenue: number; products: AbcRow[] } | null>(null);
  useEffect(() => { setData(null); get<{ total_revenue: number; products: AbcRow[] }>('/api/insights/abc?days=' + days).then(setData).catch(e => toast(errText(e), 'error')); }, [days]);
  const tone = { A: 'green', B: 'blue', C: 'grey' } as const;
  return <>
    <div className="filters">
      <label className="field inline">Period<select value={days} onChange={e => setDays(e.target.value)} aria-label="Period">
        <option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">year</option></select></label>
      <span className="muted">{data && `Total sales ${money(data.total_revenue)} · A = top 80% of sales, B = next 15%, C = the rest`}</span>
    </div>
    <DataTable colSpan={7} loading={!data} empty="No sales in this period" head={
      <tr><th>Class</th><th>Product</th><th className="num">Qty</th><th className="num">Sales</th><th className="num">Share</th><th className="num">Profit</th><th className="num">Margin</th></tr>}>
      {(data?.products || []).map(p => (
        <tr key={p.id}><td><Pill tone={tone[p.class]}>{p.class}</Pill></td><td className="strong">{p.name}</td><td className="num">{p.qty}</td>
          <td className="num">{money(p.revenue)}</td><td className="num">{p.share_pct}%</td>
          <td className={p.profit < 0 ? 'num down' : 'num'}>{money(p.profit)}</td><td className="num">{p.margin_pct}%</td></tr>
      ))}
    </DataTable>
  </>;
}
