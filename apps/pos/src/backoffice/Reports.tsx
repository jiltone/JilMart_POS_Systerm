// Sales reports: today, a chosen day, the week, a month, best sellers, every bill.
import { useCallback, useEffect, useState } from 'react';
import { get } from '../api/client';
import { Modal } from '../components/Modal';
import { dateText, money, timeText } from '../lib/format';
import { toast } from '../store/ui';
import { BarChart } from './BarChart';
import { Card, DataTable, PageHeader, Pill, Stat, Tabs, downloadCsv, errText, isoDate, printPage, todayIso, useServerEvents } from './common';
import type { TaxInvoice } from '../api/types';
import { TaxInvoiceDialog } from '../checkout/TaxInvoiceDialog';
import { taxInvoiceHtml, usDate } from '../lib/taxInvoice';

interface Dashboard { today: { revenue: number; count: number; refunds: number }; yesterday: { revenue: number }; lowStock: number }
interface Daily {
  summary: { transaction_count: number; total_revenue: number; total_discounts: number; total_tax: number; avg_transaction: number };
  refunds: { count?: number; total: number } | number; voids: { count: number; total: number };
  byPayment: { payment_method: string; count: number; total: number }[];
  topProducts: { name: string; barcode: string; qty_sold: number; revenue: number }[];
  hourly: { hour: string; count: number; revenue: number }[];
}
interface DayRow { date: string; transaction_count: number; revenue: number; discounts?: number }
interface TopRow { name: string; category: string; barcode: string; qty_sold: number; revenue: number }
interface TxnRow {
  id: number; receipt_number: string; till?: string; is_offline?: number; offline_receipt?: string; created_at: string; cashier_name?: string;
  payment_method: string; status: string; total_amount: number; discount_applied: number;
}

const PAY: Record<string, string> = { CASH: '💵 Cash', CARD: '💳 Card', MOBILE: '📱 Mobile / QR', SPLIT: '⚡ Split', CREDIT: '📒 On account' };
const shortDate = (d: string) => d.slice(8, 10) + '/' + d.slice(5, 7);

type Tab = 'daily' | 'weekly' | 'monthly' | 'products' | 'history' | 'tax';

export function Reports() {
  const [tab, setTab] = useState<Tab>('daily');
  const [dash, setDash] = useState<Dashboard | null>(null);
  const loadDash = useCallback(() => get<Dashboard>('/api/reports/dashboard').then(setDash).catch(() => {}), []);
  useEffect(() => { void loadDash(); }, [loadDash]);
  useServerEvents(['sale'], () => void loadDash(), 2000);

  const t = dash?.today;
  const diff = t && dash ? t.revenue - dash.yesterday.revenue : 0;
  const pct = dash && dash.yesterday.revenue > 0 ? Math.abs(diff / dash.yesterday.revenue * 100).toFixed(1) : null;

  return (
    <>
      <PageHeader title="Reports" sub="Live — updates as the tills sell." />
      <div className="stats">
        <Stat label="Today's sales" value={t ? money(t.revenue - (t.refunds || 0)) : '—'} tone={diff >= 0 ? 'up' : 'down'}
          meta={pct ? `${diff >= 0 ? '▲' : '▼'} ${pct}% vs yesterday${t?.refunds ? ` · refunds ${money(t.refunds)}` : ''}` : 'no sales yesterday to compare'} />
        <Stat label="Bills" value={t ? t.count : '—'} />
        <Stat label="Average bill" value={t ? money(t.count ? t.revenue / t.count : 0) : '—'} />
        <Stat label="Low-stock items" value={dash ? dash.lowStock : '—'} tone={dash?.lowStock ? 'warn' : undefined} />
      </div>
      <Tabs<Tab> tabs={[['daily', '📅 Day'], ['weekly', '📆 Last 7 days'], ['monthly', '🗓 Month'], ['products', '🏆 Best sellers'], ['history', '🧾 Bills'], ['tax', '🏛 Tax invoices']]}
        value={tab} onChange={setTab} />
      {tab === 'daily' && <DailyTab />}
      {tab === 'weekly' && <WeeklyTab />}
      {tab === 'monthly' && <MonthlyTab />}
      {tab === 'products' && <ProductsTab />}
      {tab === 'history' && <HistoryTab />}
      {tab === 'tax' && <TaxInvoicesTab />}
    </>
  );
}

function DailyTab() {
  const [date, setDate] = useState(todayIso());
  const [d, setD] = useState<Daily | null>(null);
  const load = useCallback(() => get<Daily>('/api/reports/daily?date=' + date).then(setD).catch(e => toast(errText(e), 'error')), [date]);
  useEffect(() => { setD(null); void load(); }, [load]);
  useServerEvents(['sale'], () => { if (date === todayIso()) void load(); }, 2000);

  const hours: number[] = [];
  const used = (d?.hourly || []).map(h => Number(h.hour));
  const h0 = Math.min(7, ...used), h1 = Math.max(21, ...used);
  for (let h = h0; h <= h1; h++) hours.push(h);
  const byHour = new Map((d?.hourly || []).map(h => [Number(h.hour), h.revenue]));
  const payTotal = (d?.byPayment || []).reduce((s, p) => s + p.total, 0);
  const refundTotal = d ? (typeof d.refunds === 'number' ? d.refunds : d.refunds.total) : 0;

  return <>
    <div className="filters">
      <label className="field inline">Day<input type="date" value={date} max={todayIso()} onChange={e => setDate(e.target.value || todayIso())} /></label>
      {d && <span className="muted">{d.summary.transaction_count} bills · sales {money(d.summary.total_revenue)} · discounts {money(d.summary.total_discounts)}
        {d.summary.total_tax > 0 && ` · VAT ${money(d.summary.total_tax)}`}{refundTotal > 0 && ` · refunds ${money(refundTotal)}`}
        {d.voids.count > 0 && ` · ${d.voids.count} voided`}</span>}
    </div>
    <div className="grid-cards">
      <Card title="Sales by hour" className="span-2">
        {d ? <BarChart label="Sales by hour" labels={hours.map(h => String(h).padStart(2, '0'))} tableHead="Hour"
          series={[{ name: 'Sales', values: hours.map(h => byHour.get(h) || 0) }]} /> : <p className="muted">Loading…</p>}
      </Card>
      <Card title="How customers paid">
        {d && d.byPayment.length ? <ul className="hbars">
          {d.byPayment.map(p => (
            <li key={p.payment_method}>
              <div className="hbar-label"><span>{PAY[p.payment_method] || p.payment_method} <small className="muted">· {p.count} bills</small></span><strong>{money(p.total)}</strong></div>
              <div className="hbar"><span style={{ width: `${payTotal ? p.total / payTotal * 100 : 0}%` }} /></div>
            </li>
          ))}
        </ul> : <p className="muted">{d ? 'No sales on this day' : 'Loading…'}</p>}
      </Card>
    </div>
    <h3 className="section-title">Top products</h3>
    <DataTable colSpan={4} loading={!d} empty="No sales on this day" head={<tr><th>Product</th><th>Barcode</th><th className="num">Qty</th><th className="num">Sales</th></tr>}>
      {(d?.topProducts || []).map(p => <tr key={p.barcode + p.name}><td className="strong">{p.name}</td><td className="mono small muted">{p.barcode}</td>
        <td className="num">{p.qty_sold}</td><td className="num strong">{money(p.revenue)}</td></tr>)}
    </DataTable>
  </>;
}

function WeeklyTab() {
  const [rows, setRows] = useState<DayRow[] | null>(null);
  useEffect(() => { get<DayRow[]>('/api/reports/weekly').then(setRows).catch(e => toast(errText(e), 'error')); }, []);
  // Every one of the last 7 days, even days with no sales
  const days = Array.from({ length: 7 }, (_, i) => isoDate(new Date(Date.now() - (6 - i) * 86400000)));
  const by = new Map((rows || []).map(r => [r.date, r]));
  return <>
    <Card title="Sales in the last 7 days">
      {rows ? <BarChart label="Sales in the last 7 days" labels={days.map(shortDate)} tableHead="Day"
        series={[{ name: 'Sales', values: days.map(d => by.get(d)?.revenue || 0) }]} /> : <p className="muted">Loading…</p>}
    </Card>
    <DataTable colSpan={3} loading={!rows} empty="No sales" head={<tr><th>Day</th><th className="num">Bills</th><th className="num">Sales</th></tr>}>
      {days.slice().reverse().map(d => <tr key={d}><td>{dateText(d + 'T00:00:00')}</td><td className="num">{by.get(d)?.transaction_count || 0}</td>
        <td className="num strong">{money(by.get(d)?.revenue || 0)}</td></tr>)}
    </DataTable>
  </>;
}

function MonthlyTab() {
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [data, setData] = useState<{ days: DayRow[]; total: { transaction_count: number; total_revenue: number; total_discounts: number }; refunds: number } | null>(null);
  useEffect(() => { setData(null); get('/api/reports/monthly?month=' + month).then(setData).catch(e => toast(errText(e), 'error')); }, [month]);
  const [y, m] = month.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  const days = Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const by = new Map((data?.days || []).map(r => [r.date, r]));
  return <>
    <div className="filters">
      <label className="field inline">Month<input type="month" value={month} max={todayIso().slice(0, 7)} onChange={e => setMonth(e.target.value || todayIso().slice(0, 7))} /></label>
      {data && <span className="muted">{data.total.transaction_count} bills · sales {money(data.total.total_revenue)} · discounts {money(data.total.total_discounts)}
        {data.refunds > 0 && ` · refunds ${money(data.refunds)}`}</span>}
      <span className="grow" />
      {data && <button className="btn btn-secondary" onClick={() => downloadCsv(`jilmart-sales-${month}`, [['Date', 'Bills', 'Sales', 'Discounts'],
        ...data.days.map(d => [d.date, d.transaction_count, d.revenue, d.discounts])])}>📥 Export CSV</button>}
    </div>
    <Card title="Sales each day">
      {data ? <BarChart label={`Sales each day of ${month}`} labels={days.map(d => String(Number(d.slice(8))))} tableHead="Day"
        series={[{ name: 'Sales', values: days.map(d => by.get(d)?.revenue || 0) }]} /> : <p className="muted">Loading…</p>}
    </Card>
    <DataTable colSpan={4} loading={!data} empty="No sales this month" head={<tr><th>Day</th><th className="num">Bills</th><th className="num">Sales</th><th className="num">Discounts</th></tr>}>
      {(data?.days || []).map(d => <tr key={d.date}><td>{dateText(d.date + 'T00:00:00')}</td><td className="num">{d.transaction_count}</td>
        <td className="num strong">{money(d.revenue)}</td><td className="num down">{money(d.discounts)}</td></tr>)}
    </DataTable>
  </>;
}

function ProductsTab() {
  const [from, setFrom] = useState(isoDate(new Date(Date.now() - 30 * 86400000)));
  const [to, setTo] = useState(todayIso());
  const [rows, setRows] = useState<TopRow[] | null>(null);
  const load = useCallback(() => {
    setRows(null);
    let url = '/api/reports/top-products?limit=50';
    if (from) url += '&start_date=' + from;
    if (to) url += '&end_date=' + to;
    get<TopRow[]>(url).then(setRows).catch(e => toast(errText(e), 'error'));
  }, [from, to]);
  useEffect(() => { load(); }, [load]);
  return <>
    <div className="filters">
      <label className="field inline">From<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label className="field inline">To<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <button className="btn btn-secondary" onClick={() => { setFrom(''); setTo(''); }}>All time</button>
      <span className="grow" />
      {rows && <button className="btn btn-secondary" onClick={() => downloadCsv('jilmart-best-sellers', [['Rank', 'Product', 'Category', 'Qty', 'Sales'],
        ...rows.map((p, i) => [i + 1, p.name, p.category, p.qty_sold, p.revenue])])}>📥 Export CSV</button>}
    </div>
    <DataTable colSpan={5} loading={!rows} empty="No sales in this period" head={<tr><th>#</th><th>Product</th><th>Category</th><th className="num">Qty</th><th className="num">Sales</th></tr>}>
      {(rows || []).map((p, i) => <tr key={p.barcode + p.name}><td className="strong">{i + 1}</td><td className="strong">{p.name}</td>
        <td><Pill tone="grey">{p.category}</Pill></td><td className="num">{p.qty_sold}</td><td className="num strong">{money(p.revenue)}</td></tr>)}
    </DataTable>
  </>;
}

function HistoryTab() {
  const [date, setDate] = useState(todayIso());
  const [rows, setRows] = useState<TxnRow[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(() => get<TxnRow[]>(`/api/transactions?date=${date}&limit=500`).then(setRows).catch(e => toast(errText(e), 'error')), [date]);
  useEffect(() => { setRows(null); void load(); }, [load]);
  useServerEvents(['sale'], () => { if (date === todayIso()) void load(); }, 2000);
  return <>
    <div className="filters">
      <label className="field inline">Day<input type="date" value={date} max={todayIso()} onChange={e => setDate(e.target.value || todayIso())} /></label>
      {rows && <span className="muted">{rows.length} bills</span>}
    </div>
    <DataTable colSpan={7} loading={!rows} empty="No bills on this day" head={
      <tr><th>Receipt</th><th>Time</th><th>Cashier</th><th>Payment</th><th className="num">Total</th><th className="num">Discount</th><th /></tr>}>
      {(rows || []).map(t => (
        <tr key={t.id}>
          <td className="mono small">{t.receipt_number}{t.till && <span className="muted"> {t.till}</span>}
            {!!t.is_offline && <div className="small warn-text" title="Made while the till was offline">📴 {t.offline_receipt || 'offline'}</div>}</td>
          <td className="muted">{timeText(t.created_at)}</td><td>{t.cashier_name || '—'}</td>
          <td>{PAY[t.payment_method] || t.payment_method} {t.status !== 'COMPLETED' && <Pill tone={t.status === 'PARTIAL_REFUND' ? 'amber' : 'red'}>{t.status.replace('_', ' ')}</Pill>}</td>
          <td className={t.status === 'VOIDED' ? 'num struck' : 'num strong'}>{money(t.total_amount)}</td>
          <td className="num down">{t.discount_applied > 0 ? money(t.discount_applied) : '—'}</td>
          <td className="row-actions"><button className="btn btn-secondary btn-xs" onClick={() => setOpen(t.id)}>View</button></td>
        </tr>
      ))}
    </DataTable>
    {open && <TxnDetail id={open} onClose={() => setOpen(null)} />}
  </>;
}

interface TxnFull extends TxnRow {
  subtotal: number; tax_amount: number; cash_given: number; change_given: number; void_reason?: string;
  items: { name: string; quantity: number; price_at_sale: number; discount_amount: number }[];
  refunds?: { refund_number: string; reason: string; amount: number }[];
}

function TxnDetail({ id, onClose }: { id: number; onClose(): void }) {
  const [t, setT] = useState<TxnFull | null>(null);
  const [taxInv, setTaxInv] = useState(false);
  useEffect(() => { get<TxnFull>(`/api/transactions/${id}`).then(setT).catch(e => { toast(errText(e), 'error'); onClose(); }); }, [id, onClose]);
  if (!t) return null;
  return (
    <Modal title={`Bill ${t.receipt_number}`} onClose={onClose}
      footer={t.status !== 'VOIDED' && t.tax_amount > 0 ? <button className="btn btn-secondary" onClick={() => setTaxInv(true)}>🧾 Tax invoice</button> : undefined}>
      {taxInv && <TaxInvoiceDialog txnId={t.id} receipt={t.receipt_number} onClose={() => setTaxInv(false)} />}
      <dl className="facts">
        <div><dt>Date</dt><dd>{dateText(t.created_at)} {timeText(t.created_at)}</dd></div>
        <div><dt>Cashier</dt><dd>{t.cashier_name || '—'}</dd></div>
        <div><dt>Payment</dt><dd>{PAY[t.payment_method] || t.payment_method}</dd></div>
        {t.cash_given > 0 && <div><dt>Cash / change</dt><dd>{money(t.cash_given)} / {money(t.change_given)}</dd></div>}
      </dl>
      <table className="mini-table">
        <thead><tr><th>Product</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
        <tbody>{t.items.map((i, k) => <tr key={k}><td>{i.name}</td><td className="num">{i.quantity}</td><td className="num">{money(i.price_at_sale)}</td>
          <td className="num strong">{money(i.price_at_sale * i.quantity - (i.discount_amount || 0))}</td></tr>)}</tbody>
      </table>
      <dl className="totals">
        <div><dt>Subtotal</dt><dd>{money(t.subtotal)}</dd></div>
        {t.discount_applied > 0 && <div className="down"><dt>Discount</dt><dd>− {money(t.discount_applied)}</dd></div>}
        <div className="grand"><dt>Total</dt><dd>{money(t.total_amount)}</dd></div>
        {t.tax_amount > 0 && <div><dt>incl. VAT</dt><dd>{money(t.tax_amount)}</dd></div>}
        {t.status === 'VOIDED' && <div className="down"><dt>VOIDED</dt><dd>{t.void_reason}</dd></div>}
        {(t.refunds || []).map(r => <div key={r.refund_number} className="down"><dt>Refund {r.refund_number} ({r.reason})</dt><dd>− {money(r.amount)}</dd></div>)}
      </dl>
    </Modal>
  );
}

// Tax invoices issued in a month, for the VAT return
interface TaxRow { id: number; invoice_number: string; receipt_number: string; buyer_name: string; buyer_tin: string | null;
  issued_at: string; supply_date: string; value_excl: number; vat: number; total_incl: number; cashier_name: string | null }
function TaxInvoicesTab() {
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [d, setD] = useState<{ rows: TaxRow[]; totals: { value_excl: number; vat: number; total_incl: number }; sales: { vat: number; taxable: number } } | null>(null);
  useEffect(() => { get<typeof d>('/api/tax-invoices?month=' + month).then(setD).catch(e => toast(errText(e), 'error')); }, [month]);
  async function reprint(id: number) {
    try { const inv = await get<TaxInvoice>('/api/tax-invoices/' + id); printPage(`Tax invoice ${inv.invoice_number}`, taxInvoiceHtml(inv, true)); }
    catch (e) { toast(errText(e), 'error'); }
  }
  return <>
    <div className="filters">
      <input type="month" value={month} onChange={e => setMonth(e.target.value)} aria-label="Month" />
      <span className="grow" />
      <button className="btn btn-secondary" disabled={!d?.rows.length} onClick={() => downloadCsv(`jilmart-tax-invoices-${month}`, [
        ['Invoice No', 'Invoice date', 'Supply date', 'Receipt', 'Buyer', 'Buyer TIN', 'Value excl VAT', 'VAT', 'Total incl VAT'],
        ...(d?.rows || []).map(r => [r.invoice_number, usDate(r.issued_at), usDate(r.supply_date), r.receipt_number, r.buyer_name, r.buyer_tin || '',
          r.value_excl.toFixed(2), r.vat.toFixed(2), r.total_incl.toFixed(2)]),
      ])}>📥 Export CSV</button>
    </div>
    <div className="stats">
      <Stat label="Tax invoices" value={d?.rows.length ?? '…'} meta={d ? `VAT ${money(d.totals.vat)} on ${money(d.totals.value_excl)}` : ''} />
      <Stat label="VAT on all sales this month" value={d ? money(d.sales.vat) : '…'} meta={d ? `Sales that carry VAT: ${money(d.sales.taxable)} (incl. VAT)` : ''} />
    </div>
    <DataTable colSpan={8} loading={!d} empty="No tax invoices this month. Make one from a bill (🧾 Bills → open a bill, or at the till)." head={
      <tr><th>Invoice No</th><th>Date</th><th>Receipt</th><th>Buyer</th><th>TIN</th><th className="num">Excl. VAT</th><th className="num">VAT</th><th /></tr>}>
      {(d?.rows || []).map(r => (
        <tr key={r.id}><td className="mono strong">{r.invoice_number}</td><td>{usDate(r.issued_at)}</td><td className="mono small">{r.receipt_number}</td>
          <td>{r.buyer_name}</td><td className="mono">{r.buyer_tin || '—'}</td><td className="num">{money(r.value_excl)}</td><td className="num strong">{money(r.vat)}</td>
          <td className="row-actions"><button className="btn btn-secondary btn-xs" aria-label={`Print ${r.invoice_number}`} onClick={() => void reprint(r.id)}>🖨</button></td></tr>
      ))}
    </DataTable>
  </>;
}
