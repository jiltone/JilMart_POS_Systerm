// Suppliers and purchase orders: draft → ordered → received (stock goes up).
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, put } from '../api/client';
import { Modal } from '../components/Modal';
import { dateText, money, qtyText, timeText } from '../lib/format';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { DataTable, PageHeader, Pill, Tabs, errText, esc, printPage, type PillTone } from './common';
import type { InvProduct } from './Inventory';
import { SupplierReturns } from './SupplierReturns';

export interface Supplier {
  id: number; name: string; contact: string; phone: string; email: string; address: string; notes: string;
  lead_time_days: number | null; is_active: number; product_count: number; credit_due?: number;
}
type Status = 'DRAFT' | 'ORDERED' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED';
interface OrderRow { id: number; po_number: string; supplier_name: string; created_at: string; item_count: number; total: number; status: Status }
interface PoItem {
  id: number; product_id: number; name: string; barcode: string; unit: string; is_weighed: number; stock_quantity: number;
  qty_ordered: number; qty_received: number; unit_cost: number;
}
interface Po extends OrderRow {
  supplier_id: number; supplier_phone?: string; supplier_address?: string; notes: string;
  created_by_name?: string; ordered_at?: string; items: PoItem[];
}

const STATUS: Record<Status, [string, PillTone]> = {
  DRAFT: ['Draft', 'grey'], ORDERED: ['Ordered', 'blue'], PARTIAL: ['Part received', 'amber'],
  RECEIVED: ['Received', 'green'], CANCELLED: ['Cancelled', 'red'],
};
const StatusPill = ({ s }: { s: Status }) => <Pill tone={STATUS[s][1]}>{STATUS[s][0]}</Pill>;
const when = (d?: string) => (d ? `${dateText(d)} ${timeText(d)}` : '');

export function Purchasing() {
  const [tab, setTab] = useState<'orders' | 'returns' | 'suppliers'>('orders');
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null);
  const [products, setProducts] = useState<InvProduct[]>([]);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [filter, setFilter] = useState('');
  const [poForm, setPoForm] = useState<Po | 'new' | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [supForm, setSupForm] = useState<Supplier | 'new' | null>(null);

  const loadSuppliers = useCallback(() => get<Supplier[]>('/api/purchasing/suppliers').then(setSuppliers).catch(e => toast(errText(e), 'error')), []);
  const loadOrders = useCallback(() => get<OrderRow[]>('/api/purchasing/orders' + (filter ? '?status=' + filter : '')).then(setOrders).catch(e => toast(errText(e), 'error')), [filter]);
  useEffect(() => { void loadSuppliers(); get<InvProduct[]>('/api/products').then(setProducts).catch(() => {}); }, [loadSuppliers]);
  useEffect(() => { void loadOrders(); }, [loadOrders]);

  function newOrder() {
    if (!suppliers?.some(s => s.is_active)) { toast('Add a supplier first (Suppliers tab)', 'warning'); return; }
    setPoForm('new');
  }

  return (
    <>
      <PageHeader title="Purchasing" sub="Order from suppliers and receive the goods into stock." />
      <Tabs<'orders' | 'returns' | 'suppliers'> tabs={[['orders', '📋 Purchase orders'], ['returns', '↩ Returns to suppliers'], ['suppliers', '🏭 Suppliers']]} value={tab} onChange={setTab} />
      {tab === 'returns' && <SupplierReturns suppliers={suppliers || []} products={products}
        onChanged={() => { void loadSuppliers(); get<InvProduct[]>('/api/products').then(setProducts).catch(() => {}); }} />}

      {tab === 'orders' && <>
        <div className="filters">
          <select value={filter} onChange={e => setFilter(e.target.value)} aria-label="Order status">
            <option value="">All orders</option>
            {(Object.keys(STATUS) as Status[]).map(s => <option key={s} value={s}>{STATUS[s][0]}</option>)}
          </select>
          <span className="grow" />
          <button className="btn btn-primary" onClick={newOrder}>+ New order</button>
        </div>
        <DataTable colSpan={7} loading={!orders} empty='No purchase orders yet. Click "+ New order".' head={
          <tr><th>Order</th><th>Supplier</th><th>Created</th><th className="num">Items</th><th className="num">Total</th><th>Status</th><th /></tr>}>
          {(orders || []).map(o => (
            <tr key={o.id}>
              <td className="mono strong">{o.po_number}</td><td>{o.supplier_name}</td><td className="muted">{dateText(o.created_at)}</td>
              <td className="num">{o.item_count}</td><td className="num strong">{money(o.total)}</td>
              <td><StatusPill s={o.status} /></td>
              <td className="row-actions"><button className="btn btn-secondary btn-xs" onClick={() => setViewing(o.id)}>Open</button></td>
            </tr>
          ))}
        </DataTable>
      </>}

      {tab === 'suppliers' && <>
        <div className="filters"><span className="grow" /><button className="btn btn-primary" onClick={() => setSupForm('new')}>+ Add supplier</button></div>
        <DataTable colSpan={8} loading={!suppliers} empty='No suppliers yet. Click "+ Add supplier".' head={
          <tr><th>Supplier</th><th>Contact</th><th>Phone</th><th>Email</th><th className="num">Products</th><th className="num">Owes us</th><th>Status</th><th /></tr>}>
          {(suppliers || []).map(s => (
            <tr key={s.id} className={s.is_active ? '' : 'faded'}>
              <td className="strong">{s.name}</td><td>{s.contact}</td><td>{s.phone}</td><td>{s.email}</td>
              <td className="num">{s.product_count} <small className="muted">· {s.lead_time_days ?? 3}d delivery</small></td>
              <td className="num">{s.credit_due ? <Pill tone="amber" title="Returned goods not yet credited">{money(s.credit_due)}</Pill> : <span className="muted">—</span>}</td>
              <td>{s.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="grey">Inactive</Pill>}</td>
              <td className="row-actions"><button className="btn btn-secondary btn-xs" aria-label={`Edit ${s.name}`} onClick={() => setSupForm(s)}>✏️</button></td>
            </tr>
          ))}
        </DataTable>
      </>}

      {poForm && <PoForm po={poForm === 'new' ? null : poForm} suppliers={suppliers || []} products={products}
        onClose={() => setPoForm(null)} onSaved={po => { setPoForm(null); void loadOrders(); setViewing(po.id); }} />}
      {viewing && <PoView id={viewing} onClose={() => setViewing(null)} onChanged={loadOrders}
        onEdit={po => { setViewing(null); setPoForm(po); }} />}
      {supForm && <SupplierForm supplier={supForm === 'new' ? null : supForm} onClose={() => setSupForm(null)}
        onSaved={() => { setSupForm(null); void loadSuppliers(); }} />}
    </>
  );
}

interface Line { product_id: number; name: string; unit: string; weighed: boolean; stock: number; qty: number; cost: number }

function PoForm({ po, suppliers, products, onClose, onSaved }: {
  po: Po | null; suppliers: Supplier[]; products: InvProduct[]; onClose(): void; onSaved(po: Po): void;
}) {
  const active = suppliers.filter(s => s.is_active);
  const [supplier, setSupplier] = useState(String(po?.supplier_id ?? active[0]?.id ?? ''));
  const [notes, setNotes] = useState(po?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(() => (po?.items || []).map(i => ({
    product_id: i.product_id, name: i.name, unit: i.unit, weighed: !!i.is_weighed, stock: i.stock_quantity, qty: i.qty_ordered, cost: i.unit_cost })));
  const [search, setSearch] = useState('');

  const add = (p: InvProduct | (InvProduct & { suggested_qty: number }), qty = 1) => setLines(ls => {
    const ex = ls.find(l => l.product_id === p.id);
    if (ex) return ls.map(l => l === ex ? { ...l, qty: l.qty + qty } : l);
    return [...ls, { product_id: p.id, name: p.name, unit: p.unit, weighed: !!p.is_weighed, stock: p.stock_quantity, qty, cost: p.cost_price }];
  });
  const change = (i: number, k: 'qty' | 'cost', v: string) => setLines(ls => ls.map((l, n) => n === i ? { ...l, [k]: Number(v) } : l));

  const s = search.trim().toLowerCase();
  const hits = s ? products.filter(p => p.name.toLowerCase().includes(s) || p.barcode.includes(s)).slice(0, 8) : [];
  const total = lines.reduce((t, l) => t + l.qty * l.cost, 0);

  async function suggest() {
    try {
      const list = await get<(InvProduct & { suggested_qty: number })[]>('/api/purchasing/suggest?supplier_id=' + supplier);
      const fresh = list.filter(p => !lines.some(l => l.product_id === p.id));
      if (!fresh.length) { toast("None of this supplier's products are low on stock", 'info'); return; }
      fresh.forEach(p => add(p, p.suggested_qty));
      toast(`Added ${fresh.length} low-stock item(s)`);
    } catch (e) { toast(errText(e), 'error'); }
  }

  async function save() {
    const items = lines.filter(l => l.qty > 0).map(l => ({ product_id: l.product_id, qty_ordered: l.qty, unit_cost: l.cost }));
    if (!items.length) { toast('Add at least one product', 'warning'); return; }
    const body = { supplier_id: Number(supplier), notes: notes.trim(), items };
    try {
      const saved = po ? await put<Po>(`/api/purchasing/orders/${po.id}`, body) : await post<Po>('/api/purchasing/orders', body);
      toast(`${saved.po_number} saved as draft`);
      onSaved(saved);
    } catch (e) { toast(errText(e), 'error', 5000); }
  }

  return (
    <Modal title={po ? `Edit ${po.po_number}` : 'New purchase order'} size="lg" onClose={onClose} footer={<>
      <span className="grow strong">Total {money(total)}</span>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()}>Save draft</button>
    </>}>
      <div className="grid-2">
        <label className="field">Supplier
          <select value={supplier} onChange={e => setSupplier(e.target.value)} disabled={!!po}>
            {(po ? suppliers : active).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>
        <label className="field">Notes<input value={notes} onChange={e => setNotes(e.target.value)} /></label>
      </div>
      <div className="row-inputs">
        <div className="picker grow">
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 Search a product to add…" aria-label="Search a product to add" autoFocus />
          {hits.length > 0 && <ul className="pick-menu">{hits.map(p => (
            <li key={p.id}><button type="button" onClick={() => { add(p); setSearch(''); }}>
              <span>{p.name}</span><span className="muted">stock {qtyText(p.stock_quantity, !!p.is_weighed)} · cost {money(p.cost_price)}</span></button></li>))}</ul>}
        </div>
        <button className="btn btn-secondary" onClick={() => void suggest()}>⚡ Add low-stock items</button>
      </div>
      <table className="mini-table">
        <thead><tr><th>Product</th><th className="num">In stock</th><th>Qty</th><th>Cost each</th><th className="num">Line total</th><th /></tr></thead>
        <tbody>
          {lines.length ? lines.map((l, i) => (
            <tr key={l.product_id}>
              <td>{l.name}</td><td className="num muted">{qtyText(l.stock, l.weighed)} {l.unit}</td>
              <td><input className="qty-input" type="number" min="0" step={l.weighed ? '0.001' : '1'} value={l.qty} aria-label={`Quantity of ${l.name}`} onChange={e => change(i, 'qty', e.target.value)} /></td>
              <td><input className="qty-input" type="number" min="0" step="0.01" value={l.cost} aria-label={`Cost of ${l.name}`} onChange={e => change(i, 'cost', e.target.value)} /></td>
              <td className="num">{money(l.qty * l.cost)}</td>
              <td><button className="icon-btn" onClick={() => setLines(lines.filter((_, n) => n !== i))} aria-label={`Remove ${l.name}`}>✕</button></td>
            </tr>
          )) : <tr><td colSpan={6} className="empty-row">Search above to add products</td></tr>}
        </tbody>
      </table>
    </Modal>
  );
}

interface Rcv { qty: string; batch: string; expiry: string; cost: string }

function PoView({ id, onClose, onChanged, onEdit }: { id: number; onClose(): void; onChanged(): void; onEdit(po: Po): void }) {
  const [po, setPo] = useState<Po | null>(null);
  const [rcv, setRcv] = useState<Rcv[]>([]);
  const settings = usePos(s => s.settings);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const load = useCallback(async () => {
    try {
      const p = await get<Po>(`/api/purchasing/orders/${id}`);
      setPo(p);
      setRcv(p.items.map(i => {
        const left = Math.max(0, i.qty_ordered - i.qty_received);
        return { qty: left ? qtyText(left, !!i.is_weighed) : '0', batch: '', expiry: '', cost: String(i.unit_cost) };
      }));
    } catch (e) { toast(errText(e), 'error'); closeRef.current(); }
  }, [id]);   // not onClose: the list behind refreshing must not wipe typed quantities
  useEffect(() => { void load(); }, [load]);

  if (!po) return null;
  const receiving = po.status === 'ORDERED' || po.status === 'PARTIAL';
  const setR = (k: number, f: keyof Rcv, v: string) => setRcv(r => r.map((x, n) => n === k ? { ...x, [f]: v } : x));

  async function act(path: string, done: string) {
    try { await post(`/api/purchasing/orders/${po!.id}/${path}`); toast(done); onChanged(); await load(); }
    catch (e) { toast(errText(e), 'error'); }
  }
  async function cancel() {
    if (!confirm(`Cancel ${po!.po_number}?`)) return;
    await act('cancel', 'Order cancelled');
  }
  async function receive() {
    const items = po!.items.map((i, k) => ({ po_item_id: i.id, qty: Number(rcv[k].qty) || 0, batch_no: rcv[k].batch.trim(),
      expiry_date: rcv[k].expiry, unit_cost: rcv[k].cost })).filter(i => i.qty > 0);
    if (!items.length) { toast('Enter the quantity that arrived', 'warning'); return; }
    try {
      const r = await post<Po>(`/api/purchasing/orders/${po!.id}/receive`, { items });
      toast(r.status === 'RECEIVED' ? 'All goods received — stock updated' : 'Part received — stock updated');
      onChanged();
      await load();
    } catch (e) { toast(errText(e), 'error', 5000); }
  }

  function print() {
    const p = po!;
    printPage(p.po_number, `
      <h1>Purchase Order</h1><div class="muted">${esc(p.po_number)} · ${esc(dateText(p.created_at))}</div>
      <div class="grid"><div><strong>From</strong><br>${esc(settings.store_name || 'JilMart Supermarket')}<br>${esc(settings.store_address)}<br>${esc(settings.store_phone)}</div>
        <div><strong>To</strong><br>${esc(p.supplier_name)}<br>${esc(p.supplier_address)}<br>${esc(p.supplier_phone)}</div></div>
      <table><thead><tr><th>#</th><th>Product</th><th>Barcode</th><th class="r">Qty</th><th class="r">Unit cost</th><th class="r">Total</th></tr></thead><tbody>
      ${p.items.map((i, k) => `<tr><td>${k + 1}</td><td>${esc(i.name)}</td><td>${esc(i.barcode)}</td><td class="r">${qtyText(i.qty_ordered, !!i.is_weighed)} ${esc(i.unit)}</td>
        <td class="r">${i.unit_cost.toFixed(2)}</td><td class="r">${(i.qty_ordered * i.unit_cost).toFixed(2)}</td></tr>`).join('')}
      </tbody><tfoot><tr><th colspan="5" class="r">Total (LKR)</th><th class="r">${p.total.toLocaleString('en-LK', { minimumFractionDigits: 2 })}</th></tr></tfoot></table>
      ${p.notes ? `<p><strong>Notes:</strong> ${esc(p.notes)}</p>` : ''}
      <p style="margin-top:48px">Authorised by: ______________________</p>`);
  }

  return (
    <Modal title={<>{po.po_number} <StatusPill s={po.status} /></>} size="lg" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={print}>🖨️ Print</button>
      <span className="grow" />
      {po.status === 'DRAFT' && <>
        <button className="btn btn-secondary" onClick={() => onEdit(po)}>✏️ Edit</button>
        <button className="btn btn-secondary" onClick={() => void cancel()}>Cancel order</button>
        <button className="btn btn-primary" onClick={() => void act('send', 'Marked as ordered')}>📨 Mark as ordered</button>
      </>}
      {po.status === 'ORDERED' && <button className="btn btn-secondary" onClick={() => void cancel()}>Cancel order</button>}
      {receiving && <button className="btn btn-primary" onClick={() => void receive()}>📦 Receive goods</button>}
    </>}>
      <dl className="facts">
        <div><dt>Supplier</dt><dd>{po.supplier_name}</dd></div>
        <div><dt>Created</dt><dd>{when(po.created_at)} {po.created_by_name && `by ${po.created_by_name}`}</dd></div>
        {po.supplier_phone && <div><dt>Phone</dt><dd>{po.supplier_phone}</dd></div>}
        {po.ordered_at && <div><dt>Ordered</dt><dd>{when(po.ordered_at)}</dd></div>}
        {po.notes && <div className="span-2"><dt>Notes</dt><dd>{po.notes}</dd></div>}
      </dl>
      <div className="scroll-x">
        <table className="mini-table">
          <thead><tr><th>Product</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Cost</th>
            {receiving && <><th>Receive now</th><th>Batch no.</th><th>Expiry</th><th>Cost each</th></>}</tr></thead>
          <tbody>
            {po.items.map((i, k) => (
              <tr key={i.id}>
                <td>{i.name}</td>
                <td className="num">{qtyText(i.qty_ordered, !!i.is_weighed)}</td>
                <td className="num">{qtyText(i.qty_received, !!i.is_weighed)}</td>
                <td className="num">{money(i.unit_cost)}</td>
                {receiving && rcv[k] && <>
                  <td><input className="qty-input" type="number" min="0" step={i.is_weighed ? '0.001' : '1'} value={rcv[k].qty} aria-label={`Received ${i.name}`} onChange={e => setR(k, 'qty', e.target.value)} /></td>
                  <td><input className="w-110" value={rcv[k].batch} maxLength={40} aria-label={`Batch for ${i.name}`} onChange={e => setR(k, 'batch', e.target.value)} /></td>
                  <td><input type="date" value={rcv[k].expiry} aria-label={`Expiry for ${i.name}`} onChange={e => setR(k, 'expiry', e.target.value)} /></td>
                  <td><input className="qty-input" type="number" min="0" step="0.01" value={rcv[k].cost} aria-label={`Cost for ${i.name}`} onChange={e => setR(k, 'cost', e.target.value)} /></td>
                </>}
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={3} className="num strong">Order total</td><td className="num strong">{money(po.total)}</td></tr></tfoot>
        </table>
      </div>
      {receiving && <p className="muted small">Enter what actually arrived. Stock goes up, the cost price is updated, and the expiry date is tracked.</p>}
    </Modal>
  );
}

function SupplierForm({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose(): void; onSaved(): void }) {
  const s = supplier;
  const [f, setF] = useState({
    name: s?.name ?? '', contact: s?.contact ?? '', phone: s?.phone ?? '', email: s?.email ?? '', address: s?.address ?? '',
    notes: s?.notes ?? '', lead: String(s?.lead_time_days ?? 3), active: String(s?.is_active ?? 1),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save() {
    const body = { name: f.name.trim(), contact: f.contact.trim(), phone: f.phone.trim(), email: f.email.trim(), address: f.address.trim(),
      notes: f.notes.trim(), lead_time_days: Number(f.lead) || 0, is_active: Number(f.active) };
    try {
      if (s) await put(`/api/purchasing/suppliers/${s.id}`, body); else await post('/api/purchasing/suppliers', body);
      toast('Supplier saved');
      onSaved();
    } catch (e) { toast(errText(e), 'error'); }
  }

  return (
    <Modal title={s ? 'Edit supplier' : 'Add supplier'} onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()}>Save</button>
    </>}>
      <div className="grid-2">
        <label className="field span-2">Name *<input value={f.name} onChange={set('name')} autoFocus /></label>
        <label className="field">Contact person<input value={f.contact} onChange={set('contact')} /></label>
        <label className="field">Phone<input type="tel" value={f.phone} onChange={set('phone')} /></label>
        <label className="field">Email<input type="email" value={f.email} onChange={set('email')} /></label>
        <label className="field">Delivery time (days)<input type="number" min="0" value={f.lead} onChange={set('lead')} />
          <small className="muted">Used by the reorder forecast.</small></label>
        <label className="field span-2">Address<input value={f.address} onChange={set('address')} /></label>
        <label className="field">Notes<input value={f.notes} onChange={set('notes')} /></label>
        <label className="field">Status<select value={f.active} onChange={set('active')}><option value="1">Active</option><option value="0">Inactive</option></select></label>
      </div>
    </Modal>
  );
}
