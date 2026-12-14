// Right side of the till: total, customer, search, quick keys, payment buttons.
import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { PaymentMethod, Product } from '../api/types';
import { money } from '../lib/format';
import type { CartTotals } from '../lib/totals';
import { useCart } from '../store/cart';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { addProduct, lookupCode, productById, search } from './actions';

export interface SearchHandle { focus(): void }

interface Props {
  totals: CartTotals;
  onPay(method: PaymentMethod): void;
  onWeigh(p: Product): void;
  onCustomer(): void;
  onReceive(): void;
  onVoucher(code: string): void;
  onCustomItem(name: string, price: number): void;
}

export const SidePanel = forwardRef<SearchHandle, Props>(function SidePanel({ totals, onPay, onWeigh, onCustomer, onReceive, onVoucher, onCustomItem }, ref) {
  const { discountPct, customer, usePoints } = useCart();
  const { setDiscount, setCustomer, setUsePoints } = useCart.getState();
  const { settings, quickKeys, online } = usePos();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Each search/scan gets a number; answers to older ones are ignored, so a
  // slow search can't pop up results after the item was already scanned.
  const seq = useRef(0);

  // Never pull the cursor out of an open dialog (e.g. Returns opened right
  // after New sale) — a scanned receipt would land in the product search
  useImperativeHandle(ref, () => ({
    focus: () => { if (!document.querySelector('[aria-modal="true"]')) inputRef.current?.focus(); },
  }));

  const reset = () => { seq.current++; clearTimeout(timer.current); setQ(''); setResults([]); };

  const pick = (p: Product) => {
    const needs = addProduct(p);
    if (needs) onWeigh(needs);
    reset();
    inputRef.current?.focus();
  };

  // Takes the box's text as it is when Enter is pressed: a scanner types the
  // code and Enter faster than the screen updates
  // The box is emptied at once, before the server answers, so the next scan
  // starts in an empty box (otherwise it was joined to this code, or cleared
  // half-way and lost).
  const submit = async (code = q) => {
    const mine = ++seq.current;
    clearTimeout(timer.current);
    setQ(''); setResults([]);
    const r = await lookupCode(code);
    if (r.kind === 'added') return;
    if (r.kind === 'weigh') { onWeigh(r.product); return; }
    if (r.kind === 'voucher') { onVoucher(r.code); return; }
    if (mine !== seq.current) return;          // something newer was scanned or typed meanwhile
    if (r.results.length === 1) pick(r.results[0]);
    else { setQ(code); setResults(r.results); if (!r.results.length) toast('No product found', 'warning'); }
  };

  const typed = (v: string) => {
    setQ(v);
    clearTimeout(timer.current);
    const mine = ++seq.current;
    if (!v.trim()) { setResults([]); return; }
    timer.current = setTimeout(async () => {
      const found = await search(v);
      if (mine === seq.current) setResults(found);
    }, 250);
  };

  const quickKey = async (k: (typeof quickKeys)[number]) => {
    if (k.product_id) {
      const p = await productById(k.product_id);
      if (p) pick(p); else toast('Product not found', 'error');
    } else {
      const price = k.price > 0 ? k.price : Number(window.prompt(`Price for "${k.name}" (LKR):`) || 0);
      if (price > 0) onCustomItem(k.name, price);
    }
  };

  const loyalty = settings.loyalty_enabled !== '0';
  const minRedeem = Number(settings.loyalty_min_redeem) || 0;
  const canUsePoints = !!customer && loyalty && customer.points >= minRedeem && online;
  const empty = totals.lines.length === 0;
  const limit = customer?.credit_limit ?? 0, owes = customer?.credit_balance ?? 0;
  const onCredit = limit > 0 || owes > 0;

  return (
    <aside className="side">
      <section className="total-box" aria-label="Total due">
        <div className="total-label">Total due</div>
        <div className="total-amount">{money(totals.total)}</div>
        <dl className="total-rows">
          <div><dt>Subtotal</dt><dd>{money(totals.subtotal)}</dd></div>
          {totals.promoSavings > 0 && <div className="t-promo"><dt>Promotions</dt><dd>− {money(totals.promoSavings)}</dd></div>}
          {totals.discountAmt > 0 && <div className="t-disc"><dt>Discount</dt><dd>− {money(totals.discountAmt)}</dd></div>}
          {totals.pointsValue > 0 && <div className="t-points"><dt>Points ({totals.points})</dt><dd>− {money(totals.pointsValue)}</dd></div>}
        </dl>
        <label className="cart-disc">
          Cart discount
          <input type="number" min="0" max="100" value={discountPct} onChange={e => setDiscount(Number(e.target.value))} aria-label="Cart discount percent" />
          %
        </label>
      </section>

      <section className="customer-bar">
        {customer ? (
          <div className="customer-on">
            <div className="customer-who"><strong>👤 {customer.name}</strong><span>{customer.phone}{loyalty && ` · ⭐ ${customer.points} pts`}</span></div>
            {loyalty && (
              <label className="use-points" title={canUsePoints ? '' : online ? `Needs at least ${minRedeem} points` : 'Needs the server'}>
                <input type="checkbox" checked={usePoints && canUsePoints} disabled={!canUsePoints} onChange={e => setUsePoints(e.target.checked)} /> Use points
              </label>
            )}
            <button className="icon-btn" onClick={() => setCustomer(null)} aria-label="Remove customer">✕</button>
            {onCredit && (
              <div className={`customer-credit ${limit > 0 && owes > limit ? 'over' : ''}`}>
                <span>📒 Owes <strong>{money(owes)}</strong>{limit > 0 ? ` · limit ${money(limit)}` : ' · no credit limit'}</span>
                {owes > 0 && <button className="btn btn-secondary btn-sm" onClick={onReceive} disabled={!online}>Receive payment</button>}
              </div>
            )}
          </div>
        ) : (
          <button className="customer-add" onClick={onCustomer}>👤 Add customer <span>loyalty points</span></button>
        )}
      </section>

      <section className="search">
        <div className="search-box">
          <span aria-hidden>🔍</span>
          <input ref={inputRef} value={q} placeholder="Scan barcode or type to search…" autoComplete="off" aria-label="Scan or search"
            onChange={e => typed(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); void submit(e.currentTarget.value); }
              if (e.key === 'Escape') { setQ(''); setResults([]); }
            }} />
          <kbd>F3</kbd>
        </div>
        {results.length > 0 && (
          <ul className="results">
            {results.map(p => (
              <li key={p.id}>
                <button onClick={() => pick(p)}>
                  <span><strong>{p.name}</strong><small>{p.barcode}</small></span>
                  <span className="r-right">{money(p.retail_price)}{p.is_weighed ? '/kg' : ''}
                    <small className={p.stock_quantity <= 0 ? 'out' : p.stock_quantity <= p.low_stock_threshold ? 'low' : ''}>
                      {p.stock_quantity <= 0 ? 'OUT' : `${p.stock_quantity} ${p.unit}`}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="quick-keys" aria-label="Quick keys">
        {quickKeys.map(k => (
          <button key={k.id} className="qk" style={{ background: k.color }} onClick={() => quickKey(k)}>
            <span>{k.name}</span><small>{k.price > 0 ? money(k.price) : 'custom'}</small>
          </button>
        ))}
      </section>

      <section className="pay-buttons">
        <button className="pay pay-cash" disabled={empty} onClick={() => onPay('CASH')}>💵 Cash <kbd>F4</kbd></button>
        <button className="pay pay-card" disabled={empty} onClick={() => onPay('CARD')}>💳 Card <kbd>F5</kbd></button>
        <button className="pay pay-mobile" disabled={empty} onClick={() => onPay('MOBILE')}>📱 Mobile / QR <kbd>F6</kbd></button>
        <button className="pay pay-split" disabled={empty} onClick={() => onPay('SPLIT')}>⚡ Split <kbd>F7</kbd></button>
        {limit > 0 && <button className="pay pay-credit" disabled={empty || !online} title={online ? '' : 'Needs the server'}
          onClick={() => onPay('CREDIT')}>📒 On account · {customer!.name.split(' ')[0]}</button>}
      </section>
    </aside>
  );
});
