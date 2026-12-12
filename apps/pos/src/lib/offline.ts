// Selling while the server can't be reached.
//
// Keeps a copy of the product list (and pack barcodes) on this till so
// scanning still works, and queues sales made offline ("outbox"). Queued sales
// upload by themselves when the server is back. Same storage as the older
// checkout, so a sale queued in either screen uploads from either.
import { create } from 'zustand';
import { ApiError, get, post } from '../api/client';
import type { Pack, Product, Settings } from '../api/types';
import { Pricing } from './shared';

const CAT = 'jm_catalog', OUT = 'jm_outbox', FAILED = 'jm_outbox_failed', SEQ = 'jm_offline_seq';

const load = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const store = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

// ── Product catalogue copy ───────────────────────────────────────────────────
interface PackRow extends Pack { product_id: number; barcode: string }
interface Catalog { at: string | null; products: Product[]; packs: PackRow[] }
let catalog: Catalog = load<Catalog>(CAT, { at: null, products: [], packs: [] });

export async function refreshCatalog() {
  const [products, packs] = await Promise.all([
    get<Product[]>('/api/products'),
    get<PackRow[]>('/api/products/meta/packs').catch(() => catalog.packs || []),
  ]);
  catalog = { at: new Date().toISOString(), products, packs };
  store(CAT, catalog);
}

export const catalogSize = () => catalog.products.length;
const byId = (id: number) => catalog.products.find(p => p.id === id) || null;
export const offlineProduct = byId;

// Same rules as the server: product barcode, then pack barcode, then scale label
export function offlineLookup(code: string, st: Settings): Product | null {
  const p = catalog.products.find(x => x.barcode === code);
  if (p) return p;
  const pk = (catalog.packs || []).find(x => x.barcode === code);
  if (pk) {
    const prod = byId(pk.product_id);
    return prod ? { ...prod, pack: { id: pk.id, name: pk.name, qty: pk.qty, price: pk.price } } : null;
  }
  const label = Pricing.parseScale(code, st);
  if (label) {
    const prod = catalog.products.find(x => x.plu && Pricing.samePlu(x.plu, label.plu));
    if (prod) return { ...prod, scale_qty: Pricing.scaleQty(label, prod.retail_price) };
  }
  return null;
}

export function offlineSearch(q: string): Product[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  return catalog.products.filter(p => p.name.toLowerCase().includes(s) || p.barcode.includes(s)).slice(0, 12);
}

// Sold offline: take it off the local stock count so warnings stay sensible
export function takeLocalStock(items: { product_id: number | null; units: number }[]) {
  for (const i of items) { const p = i.product_id ? byId(i.product_id) : null; if (p) p.stock_quantity -= i.units; }
  store(CAT, catalog);
}

// ── Outbox ───────────────────────────────────────────────────────────────────
export interface QueuedSale { client_ref: string; offline_receipt: string; [k: string]: unknown }
interface FailedSale { sale: QueuedSale; error: string; at: string }

interface OutboxState { pending: number; failed: number; syncing: boolean; refresh(): void }
export const useOutbox = create<OutboxState>(set => ({
  pending: load<QueuedSale[]>(OUT, []).length,
  failed: load<FailedSale[]>(FAILED, []).length,
  syncing: false,
  refresh: () => set({ pending: load<QueuedSale[]>(OUT, []).length, failed: load<FailedSale[]>(FAILED, []).length }),
}));

export function queueSale(sale: QueuedSale) {
  const o = load<QueuedSale[]>(OUT, []);
  o.push(sale);
  if (!store(OUT, o)) throw new Error('Could not save the offline sale — browser storage is full');
  useOutbox.getState().refresh();
}

// OFF-<till>-<YYMMDD>-<seq>: printed on the receipt; the server keeps it so the
// receipt can still be found for returns after upload.
export function nextOfflineReceipt(till: string, now = new Date()): string {
  const d = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const s = load(SEQ, { d: '', n: 0 });
  const n = s.d === d ? s.n + 1 : 1;
  store(SEQ, { d, n });
  const t = till.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'T';
  return `OFF-${t}-${d}-${String(n).padStart(3, '0')}`;
}

// Uploads queued sales one by one. Stops (and keeps them) if the connection
// drops again; a sale the server refuses is set aside so it can't block the rest.
export async function syncOutbox(): Promise<number> {
  const box = useOutbox.getState();
  if (box.syncing) return 0;
  let sent = 0;
  useOutbox.setState({ syncing: true });
  try {
    for (;;) {
      const queue = load<QueuedSale[]>(OUT, []);
      if (!queue.length) break;
      const sale = queue[0];
      try {
        await post('/api/transactions', sale);
        sent++;
      } catch (e) {
        if (e instanceof ApiError && e.offline) break;
        const failed = load<FailedSale[]>(FAILED, []);
        failed.push({ sale, error: (e as Error).message, at: new Date().toISOString() });
        store(FAILED, failed);
      }
      const rest = load<QueuedSale[]>(OUT, []);
      rest.shift();
      store(OUT, rest);
      useOutbox.getState().refresh();
    }
  } finally {
    useOutbox.setState({ syncing: false });
    useOutbox.getState().refresh();
  }
  return sent;
}
