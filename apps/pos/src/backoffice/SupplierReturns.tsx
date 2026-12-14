// Returns to suppliers: damaged, expired or wrong goods go back; stock goes down
// at once and the supplier owes a credit until it is marked as settled.
import { useCallback, useEffect, useState } from 'react';
import { get, post } from '../api/client';
import { Modal } from '../components/Modal';
import { dateText, money, timeText } from '../lib/format';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { DataTable, Pill, errText, esc, printPage } from './common';
import type { InvProduct } from './Inventory';
import type { Supplier } from './Purchasing';

type RStatus = 'CREDIT_DUE' | 'CREDITED';
interface ReturnRow {
  id: number; return_number: string; supplier_id: number; supplier_name: string; status: RStatus; total: number;
  notes: string | null; credit_note: string | null; created_at: string; credited_at: string | null; item_count?: number;
}
interface ReturnItem {
  id: number; product_id: number; name: string; barcode: string; unit: string; is_weighed: number;
  batch_no: string | null; expiry_date: string | null; qty: number; unit_cost: number; reason: string | null;
}
interface ReturnFull extends ReturnRow { supplier_phone?: string; supplier_address?: string; cashier_name?: string; items: ReturnItem[] }
interface BatchOpt { id: number; batch_no: string; expiry_date: string | null; qty_remaining: number }

const REASONS = ['Damaged', 'Expired', 'Near expiry', 'Wrong item delivered', 'Faulty / bad quality', 'Over-supplied', 'Recalled'];
const when = (d?: string | null) => (d ? `${dateText(d)} ${timeText(d)}` : '');

export function SupplierReturns({ suppliers, products, onChanged }: { suppliers: Supplier[]; products: InvProduct[]; onChanged(): void }) {
  const [rows, setRows] = useState<ReturnRow[] | null>(null);
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const load = useCallback(() => get<ReturnRow[]>('/api/purchasing/returns' + (filter ? '?status=' + filter : ''))
    .then(setRows).catch(e => toast(errText(e), 'error')), [filter]);
  useEffect(() => { void load(); }, [load]);
  const due = (rows || []).filter(r => r.status === 'CREDIT_DUE').reduce((s, r) => s + r.total, 0);

  return <>
    <div className="filters">
      <select value={filter} onChange={e => setFilter(e.target.value)} aria-label="Return status">
        <option value="">All returns</option><option value="CREDIT_DUE">Credit due</option><option value="CREDITED">Settled</option>
      </select>
      {due > 0 && !filter && <span className="note warn">Suppliers still owe <strong>{money(due)}</strong> for returned goods</span>}
      <span className="grow" />
      <button className="btn btn-primary" onClick={() => (suppliers.some(s => s.is_active) ? setCreating(true) : toast('Add a supplier first', 'warning'))}>+ New return</button>
    </div>
    <DataTable colSpan={7} loading={!rows} empty='Nothing returned to suppliers yet. Click "+ New return".' head={
      <tr><th>Return</th><th>Supplier</th><th>Date</th><th className="num">Items</th><th className="num">Value (cost)</th><th>Status</th><th /></tr>}>
      {(rows || []).map(r => (
        <tr key={r.id}>
          <td className="mono strong">{r.return_number}</td><td>{r.supplier_name}</td><td className="muted">{dateText(r.created_at)}</td>
          <td className="num">{r.item_count}</td><td className="num strong">{money(r.total)}</td>
          <td>{r.status === 'CREDIT_DUE' ? <Pill tone="amber">Credit due</Pill> : <Pill tone="green">Settled</Pill>}</td>
          <td className="row-actions"><button className="btn btn-secondary btn-xs" onClick={() => setViewing(r.id)}>Open</button></td>
        </tr>
      ))}
    </DataTable>
    {creating && <ReturnForm suppliers={suppliers} products={products} onClose={() => setCreating(false)}
      onSaved={r => { setCreating(false); void load(); onChanged(); setViewing(r.id); }} />}
    {viewing && <ReturnView id={viewing} onClose={() => setViewing(null)} onChanged={() => { void load(); onChanged(); }} />}
  </>;
}

interface Line { key: number; product: InvProduct; qty: string; cost: string; reason: string; batch: string; batches: BatchOpt[] }

function ReturnForm({ suppliers, products, onClose, onSaved }: {
  suppliers: Supplier[]; products: InvProduct[]; onClose(): void; onSaved(r: ReturnFull): void;
}) {
  const active = suppliers.filter(s => s.is_active);
  const [sup, setSup] = useState(String(active[0]?.id ?? ''));
  const [lines, setLines] = useState<Line[]>([]);
  const [q, setQ] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const s = q.trim().toLowerCase();
  const found = s.length < 2 ? [] : products.filter(p => !lines.some(l => l.product.id === p.id) &&
    (p.name.toLowerCase().includes(s) || p.barcode === q.trim())).slice(0, 8);
  // This supplier's products first
  found.sort((a, b) => Number(String(b.supplier_id) === sup) - Number(String(a.supplier_id) === sup));

  async function add(p: InvProduct) {
    setQ('');
    let batches: BatchOpt[] = [];
    try { batches = (await get<BatchOpt[]>(`/api/products/${p.id}/batches`)).filter(b => b.qty_remaining > 0); } catch { /* none */ }
    setLines(ls => [...ls, { key: Date.now(), product: p, qty: '1', cost: String(p.cost_price), reason: 'Damaged', batch: '', batches }]);
  }
  const upd = (key: number, patch: Partial<Line>) => setLines(ls => ls.map(l => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((t, l) => t + (Number(l.qty) || 0) * (Number(l.cost) || 0), 0);

  async function save() {
    if (!sup) { toast('Choose the supplier', 'warning'); return; }
    if (!lines.length) { toast('Add the items going back', 'warning'); return; }
    setBusy(true);
    try {
      const r = await post<ReturnFull>('/api/purchasing/returns', {
        supplier_id: Number(sup), notes: notes.trim(),
        items: lines.map(l => ({ product_id: l.product.id, qty: Number(l.qty), unit_cost: l.cost === '' ? null : Number(l.cost),
          reason: l.reason, batch_id: l.batch ? Number(l.batch) : null })),
      });
      toast(`Return ${r.return_number} saved — stock taken off`);
      onSaved(r);
    } catch (e) { toast(errText(e), 'error', 6000); }
    finally { setBusy(false); }
  }

  return (
    <Modal title="↩ Return goods to a supplier" size="lg" onClose={onClose} footer={<>
      <span className="grow muted">Value at cost: <strong>{money(total)}</strong></span>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : '✔ Save return'}</button>
    </>}>
      <div className="grid-2">
        <label className="field">Supplier
          <select value={sup} onChange={e => setSup(e.target.value)} aria-label="Supplier">
            {active.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>
        <label className="field">Notes (optional)<input value={notes} maxLength={300} onChange={e => setNotes(e.target.value)} placeholder="e.g. Collected by the rep" /></label>
      </div>
      <input className="grow" placeholder="🔍 Search or scan a product to return…" value={q} onChange={e => setQ(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && found[0]) void add(found[0]); }} aria-label="Find product to return" />
      {found.length > 0 && <ul className="pick-list">{found.map(p => <li key={p.id}><button onClick={() => void add(p)}>
        {p.name} <span className="muted">· {p.stock_quantity} {p.unit} in stock</span></button></li>)}</ul>}
      <table className="mini-table">
        <thead><tr><th>Product</th><th>Batch</th><th className="num">Qty</th><th className="num">Cost each</th><th>Reason</th><th className="num">Value</th><th /></tr></thead>
        <tbody>
          {lines.length ? lines.map(l => (
            <tr key={l.key}>
              <td>{l.product.name}<div className="muted small">{l.product.stock_quantity} {l.product.unit} in stock</div></td>
              <td>{l.batches.length ? <select value={l.batch} aria-label={`Batch of ${l.product.name}`} onChange={e => upd(l.key, { batch: e.target.value })}>
                <option value="">Oldest first</option>
                {l.batches.map(b => <option key={b.id} value={b.id}>{b.batch_no || '#' + b.id}{b.expiry_date ? ` · exp ${b.expiry_date}` : ''} · {b.qty_remaining} left</option>)}
              </select> : <span className="muted small">—</span>}</td>
              <td className="num"><input className="w-80" type="number" min="0" step={l.product.is_weighed ? '0.001' : '1'} value={l.qty}
                aria-label={`Quantity of ${l.product.name}`} onChange={e => upd(l.key, { qty: e.target.value })} /></td>
              <td className="num"><input className="w-100" type="number" min="0" step="0.01" value={l.cost}
                aria-label={`Cost of ${l.product.name}`} onChange={e => upd(l.key, { cost: e.target.value })} /></td>
              <td><select value={l.reason} onChange={e => upd(l.key, { reason: e.target.value })} aria-label={`Reason for ${l.product.name}`}>
                {REASONS.map(r => <option key={r}>{r}</option>)}</select></td>
              <td className="num">{money((Number(l.qty) || 0) * (Number(l.cost) || 0))}</td>
              <td><button className="icon-btn" aria-label={`Remove ${l.product.name}`} onClick={() => setLines(lines.filter(x => x.key !== l.key))}>✕</button></td>
            </tr>
          )) : <tr><td colSpan={7} className="empty-row">Search above to add the items going back</td></tr>}
        </tbody>
      </table>
      <p className="muted small">Saving takes these items off stock straight away. The supplier then owes you the value until you mark it as settled.</p>
    </Modal>
  );
}

function ReturnView({ id, onClose, onChanged }: { id: number; onClose(): void; onChanged(): void }) {
  const st = usePos(s => s.settings);
  const [r, setR] = useState<ReturnFull | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { get<ReturnFull>('/api/purchasing/returns/' + id).then(setR).catch(e => toast(errText(e), 'error')); }, [id]);

  async function credited() {
    setBusy(true);
    try {
      const x = await post<ReturnFull>(`/api/purchasing/returns/${id}/credited`, { credit_note: note.trim() });
      setR(x); toast('Marked as settled'); onChanged();
    } catch (e) { toast(errText(e), 'error'); }
    finally { setBusy(false); }
  }

  function print() {
    if (!r) return;
    printPage(r.return_number, `
      <h1>Goods return note</h1>
      <div class="muted">${esc(st.store_name || 'JilMart Supermarket')} · ${esc(st.store_address || '')} · ${esc(st.store_phone || '')}</div>
      <div class="grid">
        <div><strong>To:</strong> ${esc(r.supplier_name)}<br>${esc(r.supplier_address || '')}<br>${esc(r.supplier_phone || '')}</div>
        <div class="r"><strong>${esc(r.return_number)}</strong><br>${esc(when(r.created_at))}<br>By ${esc(r.cashier_name || '')}</div>
      </div>
      <table><thead><tr><th>Item</th><th>Batch / expiry</th><th>Reason</th><th class="r">Qty</th><th class="r">Cost</th><th class="r">Value</th></tr></thead><tbody>
      ${r.items.map(i => `<tr><td>${esc(i.name)}<br><span class="muted">${esc(i.barcode)}</span></td>
        <td>${esc(i.batch_no || '')} ${esc(i.expiry_date || '')}</td><td>${esc(i.reason || '')}</td>
        <td class="r">${esc(i.qty)} ${esc(i.unit)}</td><td class="r">${esc(money(i.unit_cost))}</td><td class="r">${esc(money(i.qty * i.unit_cost))}</td></tr>`).join('')}
      <tr><td colspan="5" class="r"><strong>Total credit due</strong></td><td class="r"><strong>${esc(money(r.total))}</strong></td></tr></tbody></table>
      ${r.notes ? `<p>Notes: ${esc(r.notes)}</p>` : ''}
      <div class="grid" style="margin-top:60px"><div>Handed over by: ____________________</div><div>Received by (supplier): ____________________</div></div>`);
  }

  return (
    <Modal title={r ? `↩ ${r.return_number}` : 'Return'} size="lg" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={print} disabled={!r}>🖨 Print return note</button>
      <span className="grow" />
      <button className="btn btn-secondary" onClick={onClose}>Close</button>
    </>}>
      {!r ? <p className="muted">Loading…</p> : <>
        <p><strong>{r.supplier_name}</strong> · {when(r.created_at)} · {r.status === 'CREDIT_DUE'
          ? <Pill tone="amber">Credit due {money(r.total)}</Pill> : <Pill tone="green">Settled {r.credited_at ? dateText(r.credited_at) : ''}</Pill>}</p>
        <table className="mini-table">
          <thead><tr><th>Item</th><th>Batch</th><th>Reason</th><th className="num">Qty</th><th className="num">Cost</th><th className="num">Value</th></tr></thead>
          <tbody>{r.items.map(i => (
            <tr key={i.id}><td>{i.name}</td><td className="small">{i.batch_no || '—'}{i.expiry_date ? ` · ${i.expiry_date}` : ''}</td><td>{i.reason}</td>
              <td className="num">{i.qty} {i.unit}</td><td className="num">{money(i.unit_cost)}</td><td className="num strong">{money(i.qty * i.unit_cost)}</td></tr>
          ))}</tbody>
        </table>
        {r.notes && <p className="muted">Notes: {r.notes}</p>}
        {r.status === 'CREDITED'
          ? <p className="note">✅ Settled{r.credit_note ? <> — {r.credit_note}</> : null}</p>
          : <div className="row-inputs">
            <label className="field grow">Credit note no. / how it was settled
              <input value={note} maxLength={120} onChange={e => setNote(e.target.value)} placeholder="e.g. CN-5521, or deducted from next bill" /></label>
            <button className="btn btn-primary field-btn" onClick={() => void credited()} disabled={busy}>✔ Mark settled</button>
          </div>}
      </>}
    </Modal>
  );
}
