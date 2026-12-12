// What the cashier does at the till, kept apart from the screen so it can be
// tested and reused (keyboard shortcuts, buttons, scanner all call these).
import { ApiError, get, post } from '../api/client';
import type { PaymentExtra, PaymentMethod, Product, Transaction } from '../api/types';
import { cartTotals } from '../lib/totals';
import { useCart } from '../store/cart';
import { usePos } from '../store/pos';
import { toast, withApproval } from '../store/ui';

export function currentTotals() {
  const c = useCart.getState(), p = usePos.getState();
  return cartTotals({ cart: c.lines, discountPct: c.discountPct, promos: p.promos, customer: c.customer,
                      usePoints: c.usePoints, settings: p.settings, online: p.online });
}

// Adds a product; returns the product when it still needs weighing
export function addProduct(product: Product): Product | null {
  const allowNeg = usePos.getState().settings.allow_negative_stock === '1';
  const r = useCart.getState().add(product, 1, allowNeg);
  if (r.ok) {
    toast(r.merged ? `${r.line.name} ×${r.line.quantity}` : `Added: ${r.line.name}`, 'success', 1200);
    return null;
  }
  if (r.reason === 'needs_weight') return product;
  toast(r.message, 'warning');
  return null;
}

// A scanned or typed code: product barcode, pack barcode or scale label.
// Returns 'added', the product to weigh, or search results to choose from.
export async function lookupCode(code: string): Promise<{ kind: 'added' } | { kind: 'weigh'; product: Product } | { kind: 'search'; results: Product[] }> {
  const value = code.trim();
  if (!value) return { kind: 'search', results: [] };
  try {
    const p = await get<Product>('/api/products/barcode/' + encodeURIComponent(value));
    const needs = addProduct(p);
    return needs ? { kind: 'weigh', product: needs } : { kind: 'added' };
  } catch (e) {
    if (e instanceof ApiError && e.offline) { usePos.getState().setOnline(false); toast('Server not reachable', 'error'); }
  }
  return { kind: 'search', results: await search(value) };
}

export async function search(q: string): Promise<Product[]> {
  if (!q.trim()) return [];
  try { return await get<Product[]>('/api/products/search?q=' + encodeURIComponent(q.trim())); }
  catch { return []; }
}

// Sends the sale. The server prices everything itself; we only say what was bought.
export async function pay(method: PaymentMethod, extra: PaymentExtra = {}): Promise<Transaction | null> {
  const cart = useCart.getState(), pos = usePos.getState();
  const totals = currentTotals();
  const payload = {
    items: cart.lines.map(i => i.product_id === null
      ? { product_id: null, custom_name: i.name, custom_price: i.unit_price, quantity: i.quantity, discount_pct: i.item_discount }
      : { product_id: i.product_id, pack_id: i.pack_id, quantity: i.quantity, discount_pct: i.item_discount }),
    payment_method: method,
    discount_pct: cart.discountPct,
    client_ref: cart.clientRef,
    customer_id: cart.customer?.id ?? null,
    points_redeem: totals.points,
    till: tillName() || null,
    ...extra,
  };
  try {
    const txn = await withApproval('This discount is above the cashier limit.', approval =>
      post<Transaction>('/api/transactions', { ...payload, ...approval }));
    if (txn) displaySend({ type: 'paid', total: txn.total_amount, cash: txn.cash_given, change: txn.change_given, method });
    return txn;
  } catch (e) {
    if (e instanceof ApiError && e.needsShift) await pos.loadShift();
    toast('Payment failed: ' + (e as Error).message, 'error', 5000);
    return null;
  }
}

// Till name set in the older checkout's Till Setup (same computer)
export function tillName(): string {
  try { return JSON.parse(localStorage.getItem('jm_till') || '{}').name || ''; } catch { return ''; }
}

// ── Customer display (/display on a second screen) ───────────────────────────
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('jilmart-display') : null;

export function displaySend(msg: Record<string, unknown>) {
  if (!channel) return;
  const st = usePos.getState().settings;
  channel.postMessage({ ...msg, store: st.store_name || 'JilMart', welcome: st.display_message || '' });
}

export function sendCartToDisplay() {
  const t = currentTotals();
  const cart = useCart.getState();
  displaySend({
    type: 'cart', subtotal: t.subtotal, discount: t.discountAmt + t.pointsValue, total: t.total, savings: t.promoSavings,
    customer: cart.customer?.name ?? null,
    items: cart.lines.map((l, k) => ({ name: l.name, qty: l.weighed ? `${l.quantity.toFixed(3)} kg` : l.quantity,
      price: l.unit_price, total: t.lines[k].net, promo: t.lines[k].promo_name })),
  });
}
if (channel) channel.onmessage = e => { if (e.data?.type === 'hello') sendCartToDisplay(); };
