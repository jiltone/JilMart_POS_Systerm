// The cart being rung up at this till.
import { create } from 'zustand';
import type { Customer, Product } from '../api/types';
import { newClientRef } from '../lib/format';
import { Pricing } from '../lib/shared';
import type { CartLine } from '../lib/totals';

export type AddResult =
  | { ok: true; line: CartLine; merged: boolean }
  | { ok: false; reason: 'needs_weight' | 'out_of_stock' | 'low_stock'; message: string };

interface HeldCart {
  id: number; at: string; label: string; cashier: string;
  cart: CartLine[]; discount: number; customer: Customer | null;
}

interface CartState {
  lines: CartLine[];
  discountPct: number;
  customer: Customer | null;
  usePoints: boolean;
  clientRef: string;                      // one id per sale: a retry can't charge twice

  add(product: Product, qty?: number, allowNegativeStock?: boolean): AddResult;
  addCustom(name: string, price: number): void;
  setQty(index: number, qty: number): void;
  setLineDiscount(index: number, pct: number): void;
  remove(index: number): void;
  setDiscount(pct: number): void;
  setCustomer(c: Customer | null): void;
  setUsePoints(on: boolean): void;
  reset(): void;

  // Parked carts, kept on this computer (same format as the older checkout)
  held(): HeldCart[];
  hold(label: string, cashier: string): void;
  recall(id: number): boolean;
  dropHeld(id: number): void;
}

const HELD_KEY = 'jm_held';
const readHeld = (): HeldCart[] => { try { return JSON.parse(localStorage.getItem(HELD_KEY) || '[]'); } catch { return []; } };
const writeHeld = (list: HeldCart[]) => { try { localStorage.setItem(HELD_KEY, JSON.stringify(list)); } catch { /* storage full/blocked */ } };

const fresh = () => ({ lines: [] as CartLine[], discountPct: 0, customer: null, usePoints: false, clientRef: newClientRef() });

export const useCart = create<CartState>((set, get) => ({
  ...fresh(),

  add(product, qty = 1, allowNegativeStock = false) {
    const pack = product.pack ?? null;
    const weighed = !!product.is_weighed && !pack;
    // Weighed items need a weight: from a scale label, the scale, or typed in
    if (weighed) {
      if (!(product.scale_qty && product.scale_qty > 0))
        return { ok: false, reason: 'needs_weight', message: `Weigh ${product.name}` };
      qty = product.scale_qty;
    }
    const units = qty * (pack ? pack.qty : 1);
    if (product.track_stock !== 0 && !allowNegativeStock && product.stock_quantity < units) {
      return product.stock_quantity <= 0
        ? { ok: false, reason: 'out_of_stock', message: `${product.name} is out of stock` }
        : { ok: false, reason: 'low_stock', message: `Only ${product.stock_quantity} ${product.unit} of ${product.name} in stock` };
    }

    const lines = [...get().lines];
    // Same product (and pack) adds up — each weighing stays its own line
    const at = weighed ? -1 : lines.findIndex(l => l.product_id === product.id && l.pack_id === (pack ? pack.id : null));
    if (at >= 0) {
      lines[at] = { ...lines[at], quantity: lines[at].quantity + qty };
      set({ lines });
      return { ok: true, line: lines[at], merged: true };
    }
    const line: CartLine = {
      product_id: product.id,
      barcode: product.barcode,
      name: pack ? `${product.name} (${pack.name})` : product.name,
      unit: pack ? pack.name : product.unit || 'pcs',
      category: product.category ?? null,
      unit_price: pack ? (pack.price ?? Pricing.r2(product.retail_price * pack.qty)) : product.retail_price,
      quantity: weighed ? Pricing.r3(qty) : qty,
      weighed,
      pack_id: pack ? pack.id : null,
      units_per: pack ? pack.qty : 1,
      item_discount: 0,
      stock: product.stock_quantity,
      tiers: pack ? null : product.price_tiers ?? null,
      vat_exempt: !!product.vat_exempt,
    };
    set({ lines: [...lines, line] });
    return { ok: true, line, merged: false };
  },

  addCustom(name, price) {
    set({ lines: [...get().lines, {
      product_id: null, barcode: 'CUSTOM', name, unit: 'pcs', category: null, unit_price: Pricing.r2(price),
      quantity: 1, weighed: false, pack_id: null, units_per: 1, item_discount: 0,
    }] });
  },

  setQty(index, qty) {
    const lines = [...get().lines];
    const l = lines[index];
    if (!l) return;
    const q = l.weighed ? Pricing.r3(qty) : Math.floor(qty);
    if (!(q > 0)) { lines.splice(index, 1); set({ lines }); return; }
    lines[index] = { ...l, quantity: q };
    set({ lines });
  },

  setLineDiscount(index, pct) {
    const lines = [...get().lines];
    if (!lines[index]) return;
    lines[index] = { ...lines[index], item_discount: Math.max(0, Math.min(100, Number(pct) || 0)) };
    set({ lines });
  },

  remove(index) { set({ lines: get().lines.filter((_, i) => i !== index) }); },
  setDiscount(pct) { set({ discountPct: Math.max(0, Math.min(100, Number(pct) || 0)) }); },
  setCustomer(customer) { set({ customer, usePoints: false }); },
  setUsePoints(usePoints) { set({ usePoints }); },
  reset() { set(fresh()); },

  held: readHeld,
  hold(label, cashier) {
    const s = get();
    if (!s.lines.length) return;
    writeHeld([...readHeld(), { id: Date.now(), at: new Date().toISOString(), label, cashier,
      cart: s.lines, discount: s.discountPct, customer: s.customer }]);
    set(fresh());
  },
  recall(id) {
    const list = readHeld();
    const h = list.find(x => x.id === id);
    if (!h) return false;
    set({ ...fresh(), lines: h.cart, discountPct: h.discount || 0, customer: h.customer || null });
    writeHeld(list.filter(x => x.id !== id));
    return true;
  },
  dropHeld(id) { writeHeld(readHeld().filter(x => x.id !== id)); },
}));
