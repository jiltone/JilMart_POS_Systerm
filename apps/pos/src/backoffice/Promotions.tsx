// Offers that every till applies automatically (also while offline).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { del, get, post, put } from '../api/client';
import { Modal } from '../components/Modal';
import { money } from '../lib/format';
import { Pricing, type Promotion } from '../lib/shared';
import { queryParam } from '../router';
import { toast } from '../store/ui';
import { DataTable, PageHeader, Pill, Tabs, errText, todayIso, useServerEvents, type PillTone } from './common';
import { GiftVouchers } from './GiftVouchers';
import type { InvProduct } from './Inventory';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_ORDER = ['1', '2', '3', '4', '5', '6', '0'];
const ids = (p: Promotion): number[] => {
  if (Array.isArray(p.product_ids)) return p.product_ids;
  try { return JSON.parse(p.product_ids || '[]'); } catch { return []; }
};

export function offerText(p: Promotion) {
  switch (p.type) {
    case 'percent': return `${p.percent}% off`;
    case 'special_price': return `${money(p.price)} each`;
    case 'multibuy': return `Buy ${p.buy_qty} get ${p.get_qty} free`;
    case 'bundle': return `${p.bundle_qty} for ${money(p.price)}`;
  }
}

function whenText(p: Promotion) {
  const parts: string[] = [];
  if (p.starts_on || p.ends_on) parts.push(`${p.starts_on || '…'} → ${p.ends_on || '…'}`);
  if (p.days) parts.push([...p.days].map(d => DAY[Number(d)]).join(' '));
  if (p.time_from) parts.push(`${p.time_from}–${p.time_to}`);
  return parts.length ? parts.join(' · ') : 'Always';
}

function statusOf(p: Promotion): [string, PillTone] {
  if (!p.is_active) return ['Off', 'grey'];
  if (Pricing.isActive(p, new Date())) return ['Running now', 'green'];
  if (p.ends_on && p.ends_on < todayIso()) return ['Ended', 'red'];
  return ['Scheduled', 'blue'];
}

export function Promotions() {
  const [promos, setPromos] = useState<Promotion[] | null>(null);
  const [products, setProducts] = useState<InvProduct[]>([]);
  const [cats, setCats] = useState<string[]>([]);
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const [tab, setTab] = useState<'promos' | 'vouchers'>(queryParam('tab') === 'vouchers' ? 'vouchers' : 'promos');

  const load = useCallback(() => get<Promotion[]>('/api/promotions').then(setPromos).catch(e => toast(errText(e), 'error')), []);
  useEffect(() => {
    void load();
    get<InvProduct[]>('/api/products').then(setProducts).catch(() => {});
    get<string[]>('/api/products/meta/categories').then(setCats).catch(() => {});
  }, [load]);
  useServerEvents(['promotions'], () => { if (!editing) void load(); }, 300);

  const nameOf = useMemo(() => new Map(products.map(p => [p.id, p.name])), [products]);
  const appliesText = (p: Promotion) => {
    if (p.scope === 'all') return 'Everything';
    if (p.scope === 'category') return `Category: ${p.category}`;
    const names = ids(p).map(id => nameOf.get(id) || `#${id}`);
    return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3} more` : '');
  };

  async function toggle(p: Promotion) {
    try { await put(`/api/promotions/${p.id}`, { is_active: p.is_active ? 0 : 1 }); void load(); }
    catch (e) { toast(errText(e), 'error'); }
  }
  async function remove(p: Promotion) {
    if (!confirm(`Delete "${p.name}"? (Turning it off keeps it for later.)`)) return;
    try { await del(`/api/promotions/${p.id}`); void load(); } catch (e) { toast(errText(e), 'error'); }
  }

  return (
    <>
      <PageHeader title="Promotions" sub="Offers apply automatically at every till — also while offline.">
        {tab === 'promos' && <button className="btn btn-primary" onClick={() => setEditing('new')}>+ New promotion</button>}
      </PageHeader>
      <Tabs<'promos' | 'vouchers'> tabs={[['promos', '🏷️ Offers'], ['vouchers', '🎁 Gift vouchers']]} value={tab} onChange={setTab} />
      {tab === 'vouchers' && <GiftVouchers />}
      {tab === 'promos' && <DataTable colSpan={6} loading={!promos} empty='No promotions yet. Click "+ New promotion".' head={
        <tr><th>Promotion</th><th>Offer</th><th>Applies to</th><th>When</th><th>Status</th><th /></tr>}>
        {(promos || []).map(p => {
          const [label, tone] = statusOf(p);
          return (
            <tr key={p.id}>
              <td className="strong">{p.name}{p.priority ? <small className="muted"> priority {p.priority}</small> : null}</td>
              <td>{offerText(p)}</td>
              <td className="clip">{appliesText(p)}</td>
              <td className="muted small">{whenText(p)}</td>
              <td><Pill tone={tone}>{label}</Pill></td>
              <td className="row-actions">
                <button className="btn btn-secondary btn-xs" onClick={() => void toggle(p)}>{p.is_active ? 'Turn off' : 'Turn on'}</button>
                <button className="btn btn-secondary btn-xs" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>✏️</button>
                <button className="btn btn-danger-soft btn-xs" aria-label={`Delete ${p.name}`} onClick={() => void remove(p)}>🗑</button>
              </td>
            </tr>
          );
        })}
      </DataTable>}
      {editing && <PromoForm promo={editing === 'new' ? null : editing} products={products} cats={cats}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </>
  );
}

function PromoForm({ promo, products, cats, onClose, onSaved }: {
  promo: Promotion | null; products: InvProduct[]; cats: string[]; onClose(): void; onSaved(): void;
}) {
  const p = promo;
  const [f, setF] = useState({
    name: p?.name ?? '', type: p?.type ?? 'percent', scope: p?.scope ?? 'products',
    percent: p?.percent != null ? String(p.percent) : '',
    special: p?.type === 'special_price' && p.price != null ? String(p.price) : '',
    buy: String(p?.buy_qty ?? 2), get: String(p?.get_qty ?? 1),
    bundleQty: String(p?.bundle_qty ?? 3), bundlePrice: p?.type === 'bundle' && p.price != null ? String(p.price) : '',
    category: p?.category ?? cats[0] ?? '', starts: p?.starts_on ?? '', ends: p?.ends_on ?? '',
    from: p?.time_from ?? '', to: p?.time_to ?? '', priority: String(p?.priority ?? 0), active: p ? (p.is_active ? '1' : '0') : '1',
  });
  const [days, setDays] = useState<string[]>(p?.days ? [...p.days] : DAY_ORDER);
  const [chosen, setChosen] = useState<number[]>(p ? ids(p) : []);
  const [search, setSearch] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const s = search.trim().toLowerCase();
  const hits = s ? products.filter(x => !chosen.includes(x.id) && (x.name.toLowerCase().includes(s) || x.barcode.includes(s))).slice(0, 8) : [];

  async function save() {
    const body = {
      name: f.name.trim(), type: f.type, scope: f.scope, product_ids: chosen, category: f.category,
      percent: f.percent,
      price: f.type === 'special_price' ? f.special : f.type === 'bundle' ? f.bundlePrice : '',
      buy_qty: Number(f.buy), get_qty: Number(f.get), bundle_qty: Number(f.bundleQty),
      starts_on: f.starts, ends_on: f.ends,
      days: days.length === 7 || !days.length ? '' : DAY_ORDER.filter(d => days.includes(d)).join(''),
      time_from: f.from, time_to: f.to, priority: Number(f.priority) || 0, is_active: Number(f.active),
    };
    try {
      if (promo) await put(`/api/promotions/${promo.id}`, body);
      else await post('/api/promotions', body);
      toast('Promotion saved — the tills update straight away');
      onSaved();
    } catch (e) { toast(errText(e), 'error', 5000); }
  }

  return (
    <Modal title={promo ? 'Edit promotion' : 'New promotion'} size="lg" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()}>Save</button>
    </>}>
      <div className="grid-2">
        <label className="field span-2">Name (printed on receipts) *
          <input value={f.name} onChange={set('name')} maxLength={60} autoFocus placeholder="e.g. Coca-Cola Buy 2 Get 1" /></label>
        <label className="field">Type of offer
          <select value={f.type} onChange={set('type')}>
            <option value="percent">% off</option><option value="special_price">Special price each</option>
            <option value="multibuy">Buy N, get M free</option><option value="bundle">N for a fixed price</option>
          </select></label>
        {f.type === 'percent' && <label className="field">Percent off<input type="number" min="1" max="100" step="0.5" value={f.percent} onChange={set('percent')} placeholder="10" /></label>}
        {f.type === 'special_price' && <label className="field">Special price (LKR each)<input type="number" min="0" step="0.01" value={f.special} onChange={set('special')} /></label>}
        {f.type === 'multibuy' && <div className="field">Buy … get … free
          <span className="row-inputs"><input aria-label="Buy" type="number" min="1" value={f.buy} onChange={set('buy')} /> get
            <input aria-label="Get free" type="number" min="1" value={f.get} onChange={set('get')} /> free</span></div>}
        {f.type === 'bundle' && <div className="field">… items for LKR …
          <span className="row-inputs"><input aria-label="Items" type="number" min="2" value={f.bundleQty} onChange={set('bundleQty')} /> for LKR
            <input aria-label="Bundle price" type="number" min="0" step="0.01" value={f.bundlePrice} onChange={set('bundlePrice')} /></span></div>}
        <label className="field">Applies to
          <select value={f.scope} onChange={set('scope')}>
            <option value="products">Chosen products</option><option value="category">A whole category</option><option value="all">Everything</option>
          </select></label>
        {f.scope === 'category' && <label className="field">Category
          <select value={f.category} onChange={set('category')}>{cats.map(c => <option key={c}>{c}</option>)}</select></label>}
        {f.scope === 'products' && <div className="field span-2">Products
          <div className="picker">
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search a product to add…" aria-label="Search a product to add" />
            {hits.length > 0 && <ul className="pick-menu">{hits.map(x => (
              <li key={x.id}><button type="button" onClick={() => { setChosen([...chosen, x.id]); setSearch(''); }}>
                <span>{x.name}</span><span className="muted">{money(x.retail_price)}</span></button></li>))}</ul>}
          </div>
          <div className="chips">
            {chosen.length ? chosen.map(id => (
              <span key={id} className="chip">{products.find(x => x.id === id)?.name ?? `#${id}`}
                <button type="button" onClick={() => setChosen(chosen.filter(c => c !== id))} aria-label="Remove">✕</button></span>
            )) : <span className="muted small">No products chosen yet</span>}
          </div>
        </div>}
        <label className="field">From date<input type="date" value={f.starts} onChange={set('starts')} /></label>
        <label className="field">Until date<input type="date" value={f.ends} onChange={set('ends')} /></label>
        <div className="field span-2">Days (leave all ticked for every day)
          <div className="day-picks">{DAY_ORDER.map(d => (
            <label key={d}><input type="checkbox" checked={days.includes(d)}
              onChange={e => setDays(e.target.checked ? [...days, d] : days.filter(x => x !== d))} /> {DAY[Number(d)]}</label>))}
          </div>
        </div>
        <label className="field">Happy hour from (optional)<input type="time" value={f.from} onChange={set('from')} /></label>
        <label className="field">Happy hour until<input type="time" value={f.to} onChange={set('to')} /></label>
        <label className="field">Priority<input type="number" step="1" value={f.priority} onChange={set('priority')} />
          <small className="muted">If two offers cover the same item, the higher priority wins.</small></label>
        <label className="field">Status<select value={f.active} onChange={set('active')}><option value="1">On</option><option value="0">Off</option></select></label>
      </div>
    </Modal>
  );
}
