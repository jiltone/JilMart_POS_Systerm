// Products, stock, pack barcodes, batches and expiry.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { del, get, post, put } from '../api/client';
import type { Product } from '../api/types';
import { Modal } from '../components/Modal';
import { money } from '../lib/format';
import { queryParam } from '../router';
import { toast } from '../store/ui';
import { Pricing } from '../lib/shared';
import { barcodeSvg } from '../lib/barcode';
import { usePos } from '../store/pos';
import { DataTable, ExpiryText, PageHeader, Pill, daysUntil, downloadCsv, errText, esc, isoDate, printPage, useCan, useServerEvents } from './common';

export interface InvProduct extends Product { supplier_id?: number | null }
interface Supplier { id: number; name: string; is_active: number }
interface PackRow { id: number; barcode: string; name: string; qty: number; price: number | null }
interface Batch { id: number; batch_no: string; expiry_date: string | null; qty_received: number; qty_remaining: number; po_number?: string; received_at: string }
interface ExpiryRow { id: number; name: string; batch_no: string; expiry_date: string; days_left: number; qty_remaining: number; unit: string }

const CATEGORIES = ['General', 'Groceries', 'Beverages', 'Dairy', 'Bakery', 'Household', 'Personal Care', 'Produce', 'Snacks', 'Bags'];
const UNITS = ['pcs', 'kg', 'g', 'L', 'ml', 'pack', 'bag', 'bottle', 'can', 'loaf', 'bar'];
const REASONS = ['Delivery received', 'Stock count correction', 'Damaged', 'Expired', 'Theft / loss', 'Returned to supplier', 'Other'];

const stockOf = (p: InvProduct) => (p.is_weighed ? Number(p.stock_quantity).toFixed(3) : String(p.stock_quantity));

export function Inventory() {
  const canEdit = useCan('supervisor');
  const [products, setProducts] = useState<InvProduct[] | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [expiring, setExpiring] = useState(0);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [stock, setStock] = useState(queryParam('filter') === 'lowstock' ? 'low' : '');
  const [editing, setEditing] = useState<InvProduct | 'new' | null>(null);
  const [adjusting, setAdjusting] = useState<InvProduct | null>(null);
  const [packsFor, setPacksFor] = useState<InvProduct | null>(null);
  const [batchesFor, setBatchesFor] = useState<InvProduct | null>(null);
  const [showExpiry, setShowExpiry] = useState(false);
  const [showLabels, setShowLabels] = useState(false);

  const load = useCallback(async () => {
    try { setProducts(await get<InvProduct[]>('/api/products')); }
    catch (e) { toast(errText(e), 'error'); }
    try { const d = await get<{ expiring: number }>('/api/reports/dashboard'); setExpiring(d.expiring || 0); } catch { /* cashiers can't see it */ }
  }, []);

  useEffect(() => {
    void load();
    get<string[]>('/api/products/meta/categories').then(setCats).catch(() => {});
    if (canEdit) get<Supplier[]>('/api/purchasing/suppliers').then(setSuppliers).catch(() => {});
  }, [load, canEdit]);

  // Stock changes from the tills — but don't disturb an open form
  const anyOpen = !!(editing || adjusting || packsFor || batchesFor || showExpiry || showLabels);
  useServerEvents(['stock', 'catalog'], () => { if (!anyOpen) void load(); });

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (products || []).filter(p =>
      (!s || p.name.toLowerCase().includes(s) || p.barcode.includes(s)) &&
      (!cat || p.category === cat) &&
      (stock !== 'low' || (p.stock_quantity > 0 && p.stock_quantity <= p.low_stock_threshold)) &&
      (stock !== 'out' || p.stock_quantity <= 0));
  }, [products, q, cat, stock]);

  const lowCount = (products || []).filter(p => p.stock_quantity > 0 && p.stock_quantity <= p.low_stock_threshold).length;

  async function remove(p: InvProduct) {
    if (!confirm(`Delete "${p.name}"? It will be hidden from inventory and the tills.`)) return;
    try { await del(`/api/products/${p.id}`); toast(`"${p.name}" deleted`); void load(); }
    catch (e) { toast(errText(e), 'error'); }
  }

  function exportCsv() {
    downloadCsv('jilmart-inventory', [
      ['Barcode', 'Name', 'Category', 'Cost Price', 'Retail Price', 'Stock', 'Unit', 'Low Stock Threshold'],
      ...(products || []).map(p => [p.barcode, p.name, p.category, p.cost_price, p.retail_price, p.stock_quantity, p.unit, p.low_stock_threshold]),
    ]);
  }

  return (
    <>
      <PageHeader title="Products" sub={products ? `${products.length} products` : 'Loading…'}>
        {canEdit && <button className="btn btn-secondary" onClick={() => setShowExpiry(true)}>⏰ Expiry {expiring > 0 && <Pill tone="amber">{expiring}</Pill>}</button>}
        <button className="btn btn-secondary" onClick={() => setShowLabels(true)}>🏷 Shelf labels</button>
        <button className="btn btn-secondary" onClick={exportCsv}>📥 Export CSV</button>
        {canEdit && <button className="btn btn-primary" onClick={() => setEditing('new')}>+ Add product</button>}
      </PageHeader>

      <div className="filters">
        <input className="grow" placeholder="🔍 Search by name or barcode…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search products" />
        <select value={cat} onChange={e => setCat(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {cats.map(c => <option key={c}>{c}</option>)}
        </select>
        <select value={stock} onChange={e => setStock(e.target.value)} aria-label="Stock filter">
          <option value="">All stock</option><option value="low">Low stock</option><option value="out">Out of stock</option>
        </select>
        <button className="btn btn-secondary" onClick={() => void load()}>↻ Refresh</button>
      </div>

      {lowCount > 0 && stock !== 'low' && (
        <button className="note warn note-btn" onClick={() => setStock('low')}>⚠ <strong>{lowCount}</strong> products are low on stock — show them</button>
      )}

      <DataTable colSpan={9} loading={!products} empty="No products found" head={
        <tr><th>Barcode</th><th>Product</th><th>Category</th><th className="num">Cost</th><th className="num">Retail</th>
          <th>Unit</th><th className="num">Stock</th><th className="num">Margin</th><th /></tr>}>
        {list.map(p => {
          const out = p.stock_quantity <= 0, low = !out && p.stock_quantity <= p.low_stock_threshold;
          const margin = p.retail_price > 0 ? ((p.retail_price - p.cost_price) / p.retail_price * 100).toFixed(1) + '%' : '—';
          return (
            <tr key={p.id}>
              <td className="mono small">{p.barcode}</td>
              <td className="strong">{p.name}{p.is_weighed ? <> <Pill tone="blue">⚖ kg</Pill></> : null}{p.plu ? <small className="muted"> PLU {p.plu}</small> : null}</td>
              <td><Pill tone="grey">{p.category}</Pill></td>
              <td className="num">{money(p.cost_price)}</td>
              <td className="num strong">{money(p.retail_price)}{Pricing.parseTiers(p.price_tiers).length > 0 && <div><Pill tone="blue" title={tierLine(p)}>📦 wholesale</Pill></div>}</td>
              <td className="muted">{p.unit}</td>
              <td className="num">
                <Pill tone={out ? 'red' : low ? 'amber' : 'green'}>{out ? 'Out' : stockOf(p)}</Pill>
                {canEdit && <button className="btn btn-secondary btn-xs" title="Adjust stock" aria-label={`Adjust stock of ${p.name}`} onClick={() => setAdjusting(p)}>±</button>}
              </td>
              <td className="num">{margin}</td>
              <td className="row-actions">
                {canEdit && <>
                  <button className="btn btn-secondary btn-xs" title="Edit" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>✏️</button>
                  <button className="btn btn-secondary btn-xs" title="Pack sizes (box / case barcodes)" onClick={() => setPacksFor(p)}>📦</button>
                  <button className="btn btn-secondary btn-xs" title="Batches & expiry" onClick={() => setBatchesFor(p)}>🗓</button>
                  <button className="btn btn-danger-soft btn-xs" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => void remove(p)}>🗑</button>
                </>}
              </td>
            </tr>
          );
        })}
      </DataTable>

      {editing && <ProductForm product={editing === 'new' ? null : editing} cats={cats} suppliers={suppliers}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
      {adjusting && <StockAdjust product={adjusting} onClose={() => setAdjusting(null)} onSaved={() => { setAdjusting(null); void load(); }} />}
      {packsFor && <Packs product={packsFor} onClose={() => setPacksFor(null)} />}
      {batchesFor && <Batches product={batchesFor} onClose={() => setBatchesFor(null)} onChanged={load} />}
      {showExpiry && <ExpiryReport onClose={() => setShowExpiry(false)} onChanged={load} />}
      {showLabels && <ShelfLabels products={products || []} cats={cats} onClose={() => setShowLabels(false)} />}
    </>
  );
}

function ProductForm({ product, cats, suppliers, onClose, onSaved }: {
  product: InvProduct | null; cats: string[]; suppliers: Supplier[]; onClose(): void; onSaved(): void;
}) {
  const [f, setF] = useState(() => ({
    barcode: product?.barcode ?? '', name: product?.name ?? '', category: product?.category ?? 'General',
    cost: product ? String(product.cost_price) : '', retail: product ? String(product.retail_price) : '',
    stock: product ? String(product.stock_quantity) : '0', unit: product?.unit ?? 'pcs',
    threshold: product ? String(product.low_stock_threshold) : '10', weighed: !!product?.is_weighed,
    plu: product?.plu ?? '', supplier: product?.supplier_id ? String(product.supplier_id) : '',
    vatExempt: !!product?.vat_exempt,
  }));
  const [tiers, setTiers] = useState<{ qty: string; price: string }[]>(() =>
    Pricing.parseTiers(product?.price_tiers).map(t => ({ qty: String(t.min_qty), price: String(t.price) })));
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const cost = parseFloat(f.cost), retail = parseFloat(f.retail);
  const margin = retail > 0 && cost > 0 ? ((retail - cost) / retail * 100).toFixed(1) + '% margin' : '—';
  const categories = [...new Set([...CATEGORIES, ...cats, f.category])];

  async function save() {
    if (!f.barcode.trim() || !f.name.trim() || isNaN(cost) || isNaN(retail)) {
      toast('Barcode, name, cost price and retail price are needed', 'warning'); return;
    }
    const tierList = tiers.filter(t => t.qty || t.price).map(t => ({ min_qty: Number(t.qty), price: Number(t.price) }));
    if (tierList.some(t => !(t.min_qty > 1) || !(t.price > 0) || t.price >= retail)) {
      toast('Each wholesale price needs a quantity of 2 or more and a price below the retail price', 'warning'); return;
    }
    const body = {
      price_tiers: tierList,
      name: f.name.trim(), category: f.category, cost_price: cost, retail_price: retail,
      stock_quantity: parseFloat(f.stock) || 0, low_stock_threshold: parseInt(f.threshold) || 10, unit: f.unit,
      is_weighed: f.weighed ? 1 : 0, plu: f.plu.trim(), supplier_id: f.supplier ? Number(f.supplier) : null, vat_exempt: f.vatExempt ? 1 : 0,
    };
    setBusy(true);
    try {
      if (product) await put(`/api/products/${product.id}`, body);
      else await post('/api/products', { barcode: f.barcode.trim(), ...body });
      toast(product ? 'Product updated' : 'Product added');
      onSaved();
    } catch (e) { toast(errText(e), 'error'); }
    finally { setBusy(false); }
  }

  return (
    <Modal title={product ? 'Edit product' : 'Add product'} size="lg" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </>}>
      <div className="grid-2">
        <label className="field">Barcode *
          <span className="row-inputs">
            <input value={f.barcode} onChange={set('barcode')} disabled={!!product} autoFocus={!product} placeholder="Scan or type" />
            {!product && <button type="button" className="btn btn-secondary" title="Make a barcode" onClick={() => setF({ ...f, barcode: Date.now().toString().slice(-10) })}>🎲</button>}
          </span>
        </label>
        <label className="field">Category
          <select value={f.category} onChange={set('category')}>{categories.map(c => <option key={c}>{c}</option>)}</select>
        </label>
        <label className="field span-2">Product name *<input value={f.name} onChange={set('name')} autoFocus={!!product} /></label>
        <label className="field">Cost price (LKR) *<input type="number" min="0" step="0.01" value={f.cost} onChange={set('cost')} /></label>
        <label className="field">Retail price (LKR) *<input type="number" min="0" step="0.01" value={f.retail} onChange={set('retail')} /></label>
        <label className="field">Stock quantity<input type="number" step={f.weighed ? '0.001' : '1'} value={f.stock} onChange={set('stock')} /></label>
        <label className="field">Unit<select value={f.unit} onChange={set('unit')}>{UNITS.map(u => <option key={u}>{u}</option>)}</select></label>
        <label className="field">Low-stock level<input type="number" min="0" value={f.threshold} onChange={set('threshold')} /></label>
        <label className="field">Supplier
          <select value={f.supplier} onChange={set('supplier')}>
            <option value="">—</option>
            {suppliers.filter(s => s.is_active || String(s.id) === f.supplier).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={f.weighed} onChange={e => setF({ ...f, weighed: e.target.checked })} /> Sold by weight (price is per kg)</label>
        <label className="check"><input type="checkbox" checked={f.vatExempt} onChange={e => setF({ ...f, vatExempt: e.target.checked })} /> VAT exempt (no VAT; left off tax invoices)</label>
        <label className="field">Scale PLU<input value={f.plu} onChange={set('plu')} maxLength={6} inputMode="numeric" placeholder="e.g. 123" />
          <small className="muted">The item number on the label scale.</small></label>
        <div className="field">Margin<div className="margin-box">{margin}</div></div>
      </div>
      <fieldset className="tiers">
        <legend>📦 Wholesale prices <small className="muted">— a cheaper price per {f.unit} when the customer buys this many or more</small></legend>
        {tiers.map((t, i) => (
          <div className="row-inputs" key={i}>
            <label className="field w-120">Buy at least<input type="number" min="2" step={f.weighed ? '0.5' : '1'} value={t.qty} aria-label={`Wholesale quantity ${i + 1}`}
              onChange={e => setTiers(tiers.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} /></label>
            <label className="field w-120">Price each (LKR)<input type="number" min="0" step="0.01" value={t.price} aria-label={`Wholesale price ${i + 1}`}
              onChange={e => setTiers(tiers.map((x, j) => j === i ? { ...x, price: e.target.value } : x))} /></label>
            <span className="muted small tier-save">{Number(t.price) > 0 && retail > 0 && Number(t.price) < retail ? `${((1 - Number(t.price) / retail) * 100).toFixed(1)}% off` : ''}</span>
            <button type="button" className="icon-btn" aria-label="Remove wholesale price" onClick={() => setTiers(tiers.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        {tiers.length < 5 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTiers([...tiers, { qty: '', price: '' }])}>+ Add a wholesale price</button>}
      </fieldset>
    </Modal>
  );
}

function StockAdjust({ product, onClose, onSaved }: { product: InvProduct; onClose(): void; onSaved(): void }) {
  const [adj, setAdj] = useState('');
  const [reason, setReason] = useState('');
  const [batch, setBatch] = useState('');
  const [expiry, setExpiry] = useState('');
  const n = parseFloat(adj);

  async function save() {
    if (isNaN(n) || n === 0) { toast('Enter how much to add or remove', 'warning'); return; }
    if (!reason) { toast('Choose a reason', 'warning'); return; }
    try {
      await post('/api/inventory/adjust-stock', { product_id: product.id, adjustment: n, reason,
        batch_no: n > 0 ? batch.trim() : '', expiry_date: n > 0 ? expiry : '' });
      toast(`Stock changed by ${n > 0 ? '+' : ''}${n}`);
      onSaved();
    } catch (e) { toast(errText(e), 'error'); }
  }

  return (
    <Modal title={`Adjust stock — ${product.name}`} size="sm" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()}>Save</button>
    </>}>
      <p className="muted">In stock now: <strong>{stockOf(product)} {product.unit}</strong></p>
      <label className="field">Add (+) or remove (−)
        <input type="number" step={product.is_weighed ? '0.001' : '1'} value={adj} onChange={e => setAdj(e.target.value)} autoFocus placeholder="e.g. 24 or -3" />
      </label>
      <label className="field">Reason
        <select value={reason} onChange={e => setReason(e.target.value)}>
          <option value="">Choose…</option>{REASONS.map(r => <option key={r}>{r}</option>)}
        </select>
      </label>
      {n > 0 && <div className="grid-2">
        <label className="field">Batch no. (optional)<input value={batch} onChange={e => setBatch(e.target.value)} maxLength={40} /></label>
        <label className="field">Expiry date (optional)<input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} /></label>
      </div>}
    </Modal>
  );
}

function Packs({ product, onClose }: { product: InvProduct; onClose(): void }) {
  const [packs, setPacks] = useState<PackRow[] | null>(null);
  const [f, setF] = useState({ barcode: '', name: '', qty: '12', price: '' });
  const load = useCallback(() => get<PackRow[]>(`/api/products/${product.id}/packs`).then(setPacks).catch(e => toast(errText(e), 'error')), [product.id]);
  useEffect(() => { void load(); }, [load]);

  async function add() {
    try {
      await post(`/api/products/${product.id}/packs`, { barcode: f.barcode.trim(), name: f.name.trim(), qty: Number(f.qty), price: f.price });
      setF({ barcode: '', name: '', qty: f.qty, price: '' });
      toast('Pack size added');
      void load();
    } catch (e) { toast(errText(e), 'error'); }
  }
  async function remove(id: number) {
    if (!confirm('Remove this pack barcode?')) return;
    try { await del(`/api/products/packs/${id}`); void load(); } catch (e) { toast(errText(e), 'error'); }
  }

  return (
    <Modal title={`📦 Pack sizes — ${product.name}`} onClose={onClose}>
      <p className="muted small">Give a box or case its own barcode. Scanning it sells the whole pack and takes that many units from stock.</p>
      <table className="mini-table">
        <thead><tr><th>Barcode</th><th>Name</th><th className="num">Units</th><th className="num">Price</th><th /></tr></thead>
        <tbody>
          {packs?.length ? packs.map(pk => (
            <tr key={pk.id}><td className="mono">{pk.barcode}</td><td>{pk.name}</td><td className="num">{pk.qty}</td>
              <td className="num">{money(pk.price ?? pk.qty * product.retail_price)}{pk.price == null && <small className="muted"> auto</small>}</td>
              <td><button className="icon-btn" onClick={() => void remove(pk.id)} aria-label="Remove pack">✕</button></td></tr>
          )) : <tr><td colSpan={5} className="empty-row">{packs ? 'No pack sizes yet' : 'Loading…'}</td></tr>}
        </tbody>
      </table>
      <div className="row-inputs">
        <label className="field grow">Barcode<input value={f.barcode} onChange={e => setF({ ...f, barcode: e.target.value })} /></label>
        <label className="field grow">Name<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder="Box of 12" /></label>
        <label className="field w-80">Units<input type="number" min="2" value={f.qty} onChange={e => setF({ ...f, qty: e.target.value })} /></label>
        <label className="field w-120">Price (optional)<input type="number" min="0" step="0.01" value={f.price} onChange={e => setF({ ...f, price: e.target.value })} placeholder="units × price" /></label>
        <button className="btn btn-primary field-btn" onClick={() => void add()}>+ Add</button>
      </div>
    </Modal>
  );
}

// Asks for a reason, then removes what is left of a batch from stock
function useWriteOff(after: () => void) {
  const [target, setTarget] = useState<{ id: number; label: string } | null>(null);
  const [reason, setReason] = useState('Expired');
  const dialog = target && (
    <Modal title={`Write off — ${target.label}`} size="sm" onClose={() => setTarget(null)} footer={<>
      <button className="btn btn-secondary" onClick={() => setTarget(null)}>Cancel</button>
      <button className="btn btn-danger" onClick={async () => {
        try {
          const r = await post<{ qty: number }>(`/api/inventory/batches/${target.id}/write-off`, { reason });
          toast(`Removed ${r.qty} from stock`);
          setTarget(null);
          after();
        } catch (e) { toast(errText(e), 'error'); }
      }}>Write off</button>
    </>}>
      <label className="field">Reason<input value={reason} onChange={e => setReason(e.target.value)} autoFocus /></label>
    </Modal>
  );
  return { ask: (id: number, label: string) => { setReason('Expired'); setTarget({ id, label }); }, dialog };
}

function Batches({ product, onClose, onChanged }: { product: InvProduct; onClose(): void; onChanged(): void }) {
  const [rows, setRows] = useState<Batch[] | null>(null);
  const load = useCallback(() => get<Batch[]>(`/api/products/${product.id}/batches`).then(setRows).catch(e => toast(errText(e), 'error')), [product.id]);
  useEffect(() => { void load(); }, [load]);
  const wo = useWriteOff(() => { void load(); onChanged(); });

  return (
    <Modal title={`🗓 Batches — ${product.name}`} size="lg" onClose={onClose}>
      <table className="mini-table">
        <thead><tr><th>Batch</th><th>Expiry</th><th className="num">Received</th><th className="num">Left</th><th>From</th><th /></tr></thead>
        <tbody>
          {rows?.length ? rows.map(b => (
            <tr key={b.id} className={b.qty_remaining > 0 ? '' : 'faded'}>
              <td>{b.batch_no || '—'}</td>
              <td><ExpiryText date={b.expiry_date} days={b.qty_remaining > 0 ? daysUntil(b.expiry_date) : null} /></td>
              <td className="num">{b.qty_received}</td><td className="num strong">{b.qty_remaining}</td>
              <td className="muted small">{b.po_number || b.received_at?.slice(0, 10)}</td>
              <td>{b.qty_remaining > 0 && <button className="btn btn-secondary btn-xs" onClick={() => wo.ask(b.id, `${product.name} ${b.batch_no || ''}`)}>Write off</button>}</td>
            </tr>
          )) : <tr><td colSpan={6} className="empty-row">{rows ? 'No batches yet. Batches are made when goods arrive with an expiry date.' : 'Loading…'}</td></tr>}
        </tbody>
      </table>
      {wo.dialog}
    </Modal>
  );
}

function ExpiryReport({ onClose, onChanged }: { onClose(): void; onChanged(): void }) {
  const [days, setDays] = useState('30');
  const [rows, setRows] = useState<ExpiryRow[] | null>(null);
  const load = useCallback(() => get<{ batches: ExpiryRow[] }>('/api/inventory/expiry?days=' + days).then(r => setRows(r.batches)).catch(e => toast(errText(e), 'error')), [days]);
  useEffect(() => { void load(); }, [load]);
  const wo = useWriteOff(() => { void load(); onChanged(); });

  return (
    <Modal title="⏰ Expiring stock" size="lg" onClose={onClose}>
      <label className="field inline">Show batches expiring within
        <select value={days} onChange={e => setDays(e.target.value)} aria-label="Days ahead">
          {['7', '14', '30', '60', '90'].map(d => <option key={d} value={d}>{d} days</option>)}
        </select>
      </label>
      <table className="mini-table">
        <thead><tr><th>Product</th><th>Batch</th><th>Expiry</th><th className="num">Days</th><th className="num">Left</th><th /></tr></thead>
        <tbody>
          {rows?.length ? rows.map(b => (
            <tr key={b.id}>
              <td className="strong">{b.name}</td><td>{b.batch_no || '—'}</td>
              <td><ExpiryText date={b.expiry_date} days={b.days_left} /></td>
              <td className="num">{b.days_left}</td><td className="num">{b.qty_remaining} {b.unit}</td>
              <td><button className="btn btn-secondary btn-xs" onClick={() => wo.ask(b.id, b.name)}>Write off</button></td>
            </tr>
          )) : <tr><td colSpan={6} className="empty-row">{rows ? 'Nothing expiring in this period 🎉' : 'Loading…'}</td></tr>}
        </tbody>
      </table>
      {wo.dialog}
    </Modal>
  );
}

const tierLine = (p: InvProduct) => Pricing.parseTiers(p.price_tiers).map(t => `${t.min_qty}+ @ ${money(t.price)}`).join(' · ');

// ── Shelf price labels ───────────────────────────────────────────────────────
const LAYOUTS: Record<string, { cols: number; rows: number; name: string }> = {
  '3x8': { cols: 3, rows: 8, name: 'Small — 24 per A4 sheet (3 × 8)' },
  '2x5': { cols: 2, rows: 5, name: 'Large — 10 per A4 sheet (2 × 5)' },
  '4x10': { cols: 4, rows: 10, name: 'Tiny — 40 per A4 sheet (4 × 10)' },
};

function ShelfLabels({ products, cats, onClose }: { products: InvProduct[]; cats: string[]; onClose(): void }) {
  const st = usePos(s => s.settings);
  const weekAgo = isoDate(new Date(Date.now() - 7 * 86400000));
  const [mode, setMode] = useState<'changed' | 'category' | 'pick'>('changed');
  const [since, setSince] = useState(weekAgo);
  const [cat, setCat] = useState(cats[0] || '');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [layout, setLayout] = useState(st.label_layout && LAYOUTS[st.label_layout] ? st.label_layout : '3x8');
  const [copies, setCopies] = useState('1');

  const chosen = useMemo(() => {
    if (mode === 'changed') return products.filter(p => (p.price_changed_at || '').slice(0, 10) >= since);
    if (mode === 'category') return products.filter(p => p.category === cat);
    return picked.map(id => products.find(p => p.id === id)).filter((p): p is InvProduct => !!p);
  }, [mode, since, cat, picked, products]);
  const found = q.trim().length < 2 ? [] : products.filter(p => !picked.includes(p.id) &&
    (p.name.toLowerCase().includes(q.trim().toLowerCase()) || p.barcode.includes(q.trim()))).slice(0, 8);
  const n = Math.max(1, Math.min(50, parseInt(copies) || 1));

  function print() {
    if (!chosen.length) { toast('No products chosen', 'warning'); return; }
    const L = LAYOUTS[layout];
    const label = (p: InvProduct) => {
      const unit = p.is_weighed ? 'per kg' : `per ${p.unit}`;
      const tiers = Pricing.parseTiers(p.price_tiers);
      const bc = p.barcode && !p.is_weighed ? barcodeSvg(p.barcode, { height: layout === '4x10' ? 22 : 30, text: false }) : '';
      return `<div class="lbl"><div class="nm">${esc(p.name)}</div>
        <div class="pr"><small>Rs.</small>${esc(money(p.retail_price).replace(/^LKR\s*/, ''))}<span class="un">${esc(unit)}</span></div>
        ${tiers.length ? `<div class="ws">${tiers.map(t => `${esc(String(t.min_qty))}+ @ ${esc(money(t.price).replace(/^LKR\s*/, ''))}`).join(' · ')}</div>` : ''}
        <div class="ft">${bc}<span>${esc(p.barcode)}</span></div></div>`;
    };
    const all = chosen.flatMap(p => Array.from({ length: n }, () => label(p)));
    const css = `@page{size:A4;margin:8mm}body{margin:0}
      .sheet{display:grid;grid-template-columns:repeat(${L.cols},1fr);grid-auto-rows:calc((297mm - 16mm) / ${L.rows} - 0.5mm)}
      .lbl{border:1px dashed #999;padding:2mm 3mm;overflow:hidden;display:flex;flex-direction:column;break-inside:avoid}
      .nm{font-weight:bold;font-size:${L.cols >= 4 ? 9 : L.cols === 2 ? 15 : 11}pt;line-height:1.15;max-height:2.4em;overflow:hidden}
      .pr{font-weight:900;font-size:${L.cols >= 4 ? 15 : L.cols === 2 ? 34 : 22}pt;margin-top:auto;line-height:1}
      .pr small{font-size:45%;margin-right:2px}.un{font-size:8pt;font-weight:normal;margin-left:4px;color:#444}
      .ws{font-size:8pt;font-weight:bold;color:#0f766e}.ft{display:flex;align-items:flex-end;gap:4px;font-size:7pt;color:#555}
      .ft svg{height:${layout === '4x10' ? 6 : 8}mm;width:auto}`;
    printPage('Shelf labels', `<div class="sheet">${all.join('')}</div>`, css);
  }

  return (
    <Modal title="🏷 Shelf price labels" size="lg" onClose={onClose} footer={<>
      <span className="muted grow">{chosen.length} products × {n} = <strong>{chosen.length * n}</strong> labels
        ({Math.ceil(chosen.length * n / (LAYOUTS[layout].cols * LAYOUTS[layout].rows)) || 0} sheets)</span>
      <button className="btn btn-secondary" onClick={onClose}>Close</button>
      <button className="btn btn-primary" onClick={print} disabled={!chosen.length}>🖨 Print labels</button>
    </>}>
      <div className="presets">
        <button className={mode === 'changed' ? 'on' : ''} onClick={() => setMode('changed')}>Price changed</button>
        <button className={mode === 'category' ? 'on' : ''} onClick={() => setMode('category')}>A category</button>
        <button className={mode === 'pick' ? 'on' : ''} onClick={() => setMode('pick')}>Choose products</button>
      </div>
      {mode === 'changed' && <label className="field inline">Products whose price changed since
        <input type="date" value={since} onChange={e => setSince(e.target.value)} aria-label="Changed since" /></label>}
      {mode === 'category' && <label className="field inline">Category
        <select value={cat} onChange={e => setCat(e.target.value)}>{cats.map(c => <option key={c}>{c}</option>)}</select></label>}
      {mode === 'pick' && <>
        <input className="grow" placeholder="🔍 Search a product to add…" value={q} onChange={e => setQ(e.target.value)} aria-label="Find product for labels" />
        {found.length > 0 && <ul className="pick-list">{found.map(p => <li key={p.id}><button onClick={() => { setPicked([...picked, p.id]); setQ(''); }}>
          {p.name} <span className="muted">{money(p.retail_price)}</span></button></li>)}</ul>}
      </>}
      <div className="grid-2">
        <label className="field">Label size<select value={layout} onChange={e => setLayout(e.target.value)}>
          {Object.entries(LAYOUTS).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select></label>
        <label className="field">Copies of each<input type="number" min="1" max="50" value={copies} onChange={e => setCopies(e.target.value)} /></label>
      </div>
      <table className="mini-table">
        <thead><tr><th>Product</th><th className="num">Price</th><th>Wholesale</th><th>Changed</th>{mode === 'pick' && <th />}</tr></thead>
        <tbody>
          {chosen.length ? chosen.slice(0, 200).map(p => (
            <tr key={p.id}><td>{p.name}</td><td className="num strong">{money(p.retail_price)}</td><td className="small">{tierLine(p) || '—'}</td>
              <td className="muted small">{(p.price_changed_at || '').slice(0, 10)}</td>
              {mode === 'pick' && <td><button className="icon-btn" aria-label={`Remove ${p.name}`} onClick={() => setPicked(picked.filter(x => x !== p.id))}>✕</button></td>}</tr>
          )) : <tr><td colSpan={5} className="empty-row">{mode === 'pick' ? 'Search above to add products' : 'No products match'}</td></tr>}
        </tbody>
      </table>
    </Modal>
  );
}
