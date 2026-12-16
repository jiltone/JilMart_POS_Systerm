// What the cashier does at the till, kept apart from the screen so it can be
// tested and reused (keyboard shortcuts, buttons, scanner all call these).
import { ApiError, get, post } from '../api/client';
import type { PaymentExtra, PaymentMethod, Product, Transaction } from '../api/types';
import { nextOfflineReceipt, offlineLookup, offlineProduct, offlineSearch, queueSale, takeLocalStock } from '../lib/offline';
import { browserPrint, directPrinting, openDrawer, printDirect, tillConfig, type PrintOptions } from '../lib/printer';
import { barcodeSvg, isEan13 } from '../lib/barcode';
import { qrSvg } from '../lib/qr';
import { receiptText, receiptUrl } from '../lib/receipt';
import { Pricing } from '../lib/shared';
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
// Uses this till's product copy when the server can't be reached.
// Scans still waiting for the server. Paying or parking the cart waits for
// them, so "scan the last item, press Cash" never finds an empty cart.
const inFlight = new Set<Promise<unknown>>();
export const scansSettled = () => Promise.allSettled([...inFlight]);

type Lookup = { kind: 'added' } | { kind: 'weigh'; product: Product } | { kind: 'search'; results: Product[] } | { kind: 'voucher'; code: string };
export function lookupCode(code: string): Promise<Lookup> {
  const p = lookup(code);
  inFlight.add(p);
  void p.finally(() => inFlight.delete(p)).catch(() => {});
  return p;
}

async function lookup(code: string): Promise<Lookup> {
  const value = code.trim();
  if (!value) return { kind: 'search', results: [] };
  let product: Product | null = null;
  try {
    product = await get<Product>('/api/products/barcode/' + encodeURIComponent(value));
  } catch (e) {
    if (e instanceof ApiError && e.offline) product = offlineLookup(value, usePos.getState().settings);
  }
  if (product) {
    const needs = addProduct(product);
    return needs ? { kind: 'weigh', product: needs } : { kind: 'added' };
  }
  // A gift voucher barcode: pay with it
  if (isEan13(value) && value.startsWith('29')) return { kind: 'voucher', code: value };
  return { kind: 'search', results: await search(value) };
}

export async function search(q: string): Promise<Product[]> {
  if (!q.trim()) return [];
  try { return await get<Product[]>('/api/products/search?q=' + encodeURIComponent(q.trim())); }
  catch (e) { return e instanceof ApiError && e.offline ? offlineSearch(q) : []; }
}

export async function productById(id: number): Promise<Product | null> {
  try { return await get<Product>(`/api/products/${id}`); }
  catch (e) {
    if (e instanceof ApiError && e.offline) return offlineProduct(id);
    return null;
  }
}

// ── Paying ───────────────────────────────────────────────────────────────────
// Sends the sale. The server prices everything itself; we only say what was
// bought. If the server can't be reached the sale is saved on this till and
// uploaded later — the customer still gets a receipt.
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
    till: tillConfig().name || null,
    ...extra,
  };
  try {
    if (!pos.online) return offlineSale(method, extra);
    let txn: Transaction | null;
    try {
      txn = await withApproval('This sale needs a supervisor.', approval =>
        post<Transaction>('/api/transactions', { ...payload, ...approval }));
    } catch (e) {
      // Connection dropped mid-sale: queue it with the same client_ref. If the
      // server did save it, the upload just returns that same sale.
      if (!(e instanceof ApiError && e.offline)) throw e;
      txn = offlineSale(method, extra);
    }
    if (txn) afterSale(txn);
    return txn;
  } catch (e) {
    if (e instanceof ApiError && e.needsShift) await pos.loadShift();
    toast('Payment failed: ' + (e as Error).message, 'error', 5000);
    return null;
  }
}

// Same maths as the server; the sale is queued with what the customer paid
export function offlineSale(method: PaymentMethod, extra: PaymentExtra): Transaction {
  const cart = useCart.getState(), pos = usePos.getState(), st = pos.settings;
  if (st.require_shift !== '0' && !pos.shift) throw new Error('Open your shift before selling');
  if ((extra.voucher_amount ?? 0) > 0) throw new Error('Gift vouchers need the server — take another payment while offline');
  if (method === 'CREDIT' || (extra.credit_amount ?? 0) > 0)
    throw new Error('Selling on account needs the server — take another payment while offline');
  const t = currentTotals();
  const maxPct = Math.max(cart.discountPct, ...cart.lines.map(l => l.item_discount));
  const role = pos.user?.role;
  if (maxPct > (Number(st.max_cashier_discount) || 0) && role === 'cashier')
    throw new Error(`Discounts above ${st.max_cashier_discount}% need a supervisor — not possible while offline`);

  let cash_given = 0, change_given = 0, card_amount = 0, mobile_amount = 0;
  if (method === 'CASH') { cash_given = extra.cash_given ?? t.total; change_given = Pricing.r2(cash_given - t.total); }
  else if (method === 'CARD') card_amount = t.total;
  else if (method === 'MOBILE') mobile_amount = t.total;
  else {
    card_amount = extra.card_amount ?? 0; mobile_amount = extra.mobile_amount ?? 0; cash_given = extra.cash_given ?? 0;
    change_given = Pricing.r2(cash_given - Pricing.r2(t.total - card_amount - mobile_amount));
  }
  const till = tillConfig().name;
  const receipt = nextOfflineReceipt(till);
  const created_at = new Date().toISOString();

  queueSale({
    offline: true, offline_receipt: receipt, created_at, till, client_ref: cart.clientRef,
    cashier_id: pos.user?.id, shift_id: pos.shift?.id ?? null,
    payment_method: method, discount_pct: cart.discountPct, cash_given, card_amount, mobile_amount,
    payment_ref: extra.payment_ref, card_last4: extra.card_last4, customer_id: cart.customer?.id ?? null,
    items: cart.lines.map(i => i.product_id === null
      ? { product_id: null, custom_name: i.name, custom_price: i.unit_price, quantity: i.quantity, discount_pct: i.item_discount }
      : { product_id: i.product_id, pack_id: i.pack_id, name: i.name, unit_price: i.unit_price, quantity: i.quantity, discount_pct: i.item_discount }),
  });
  takeLocalStock(cart.lines.map(i => ({ product_id: i.product_id, units: i.quantity * (i.units_per || 1) })));
  toast(`Server not reachable — sale saved as ${receipt}, it uploads by itself`, 'warning', 6000);

  const rate = Number(st.tax_rate) || 0;
  return {
    id: 0, receipt_number: receipt, created_at, cashier_name: pos.user?.name, till, status: 'COMPLETED', offline: true,
    subtotal: t.subtotal, discount_applied: t.discountAmt, total_amount: t.total,
    tax_amount: Pricing.vat(cart.lines.map((i, k) => ({ net: t.lines[k].net, vat_exempt: i.vat_exempt })), t.total, rate).tax,
    payment_method: method, cash_given, change_given, card_amount, mobile_amount, refunded_amount: 0,
    promo_savings: t.promoSavings, points_earned: 0, points_redeemed: 0, points_value: 0,
    customer: cart.customer,
    items: cart.lines.map((i, k) => ({
      id: k, name: i.name, quantity: i.quantity, price_at_sale: i.unit_price, discount_amount: t.lines[k].discount,
      promo_discount: t.lines[k].promo_discount, promo_name: t.lines[k].promo_name,
      is_weighed: i.weighed ? 1 : 0, pack_id: i.pack_id,
    })),
  };
}

// After every sale: customer display, then print / open the drawer as this till is set up
export function afterSale(txn: Transaction) {
  displaySend({ type: 'paid', total: txn.total_amount, cash: txn.cash_given, change: txn.change_given, method: txn.payment_method });
  const cfg = tillConfig();
  const kick = cfg.drawerOnCash && txn.cash_given > 0;
  if (directPrinting()) {
    const job = cfg.autoPrint ? printDirect(receiptText(txn, usePos.getState().settings), printOptions(txn, kick))
              : kick ? openDrawer() : null;
    job?.catch(e => {
      // A network printer is reached through the server, so it fails while the
      // server is down. The customer still needs a receipt: use the print window.
      toast('Printer: ' + (e as Error).message + (cfg.autoPrint ? ' — using the Windows printer instead' : ''), 'error', 6000);
      if (cfg.autoPrint) setTimeout(() => printReceipt(txn, true), 300);
    });
  } else if (cfg.autoPrint) {
    setTimeout(() => printReceipt(txn, true), 300);
  }
}

function printOptions(txn: Transaction, drawer = false): PrintOptions {
  return { barcode: txn.receipt_number, qr: txn.offline ? '' : receiptUrl(txn, usePos.getState().settings), drawer };
}

const escape = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));

// Prints any text document: on the thermal printer if this till has one,
// otherwise through the print window (forceBrowser skips the thermal printer)
export async function printText(text: string, opts: PrintOptions = {}, forceBrowser = false) {
  if (directPrinting() && !forceBrowser) {
    try { await printDirect(text, opts); toast('Printed', 'success', 1200); }
    catch (e) { toast('Printer: ' + (e as Error).message, 'error', 6000); }
    return;
  }
  try {
    await browserPrint(`<pre>${escape(text)}</pre>${opts.barcode ? `<div class="print-qr">${barcodeSvg(opts.barcode, { height: 36 })}</div>` : ''}`
      + `${opts.qr ? `<div class="print-qr">${qrSvg(opts.qr, 3)}</div>` : ''}`);
  }
  catch (e) { toast('Printer: ' + (e as Error).message, 'error', 6000); }
}

export function printReceipt(txn: Transaction, forceBrowser = false, copyLabel = '') {
  return printText(receiptText(txn, usePos.getState().settings, copyLabel), printOptions(txn), forceBrowser);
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
