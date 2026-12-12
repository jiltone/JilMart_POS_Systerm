import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PaymentExtra, PaymentMethod, Product, Transaction } from '../api/types';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { useScanner } from '../hooks/useScanner';
import { money, timeText, todayCode } from '../lib/format';
import { cartTotals } from '../lib/totals';
import { useCart } from '../store/cart';
import { usePos } from '../store/pos';
import { toast, useUi } from '../store/ui';
import { addProduct, lookupCode, pay, sendCartToDisplay } from './actions';
import { CartTable } from './CartTable';
import { CustomerDialog, OpenShiftDialog, PaymentDialog, ReceiptDialog, RecallDialog, WeighDialog } from './dialogs';
import { SidePanel, type SearchHandle } from './SidePanel';

type Dialog =
  | { kind: 'none' }
  | { kind: 'pay'; method: PaymentMethod }
  | { kind: 'weigh'; product: Product }
  | { kind: 'customer' }
  | { kind: 'recall' }
  | { kind: 'receipt'; txn: Transaction };

export function Checkout() {
  const cart = useCart();
  const { user, settings, promos, shift, shiftChecked, online, logout } = usePos();
  const approvalOpen = useUi(s => !!s.approval);
  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' });
  const [clock, setClock] = useState(timeText());
  const searchRef = useRef<SearchHandle>(null);

  useLiveEvents();
  useEffect(() => { const t = setInterval(() => setClock(timeText()), 15000); return () => clearInterval(t); }, []);
  // Happy-hour promotions start and stop on the clock
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick(n => n + 1), 60000); return () => clearInterval(t); }, []);

  const totals = useMemo(() => cartTotals({
    cart: cart.lines, discountPct: cart.discountPct, promos, customer: cart.customer,
    usePoints: cart.usePoints, settings, online,
  }), [cart.lines, cart.discountPct, cart.customer, cart.usePoints, promos, settings, online, tick]);

  // Keep the customer-facing screen in step with the cart
  useEffect(() => { if (dialog.kind !== 'pay') sendCartToDisplay(); }, [totals, dialog.kind]);

  const needShift = shiftChecked && !shift && settings.require_shift !== '0';
  const busy = dialog.kind !== 'none' || approvalOpen || needShift;
  const close = useCallback(() => { setDialog({ kind: 'none' }); setTimeout(() => searchRef.current?.focus(), 50); }, []);

  const openPay = useCallback((method: PaymentMethod) => {
    if (!useCart.getState().lines.length) { toast('Cart is empty', 'warning'); return; }
    setDialog({ kind: 'pay', method });
  }, []);

  const confirmPay = async (method: PaymentMethod, extra: PaymentExtra) => {
    const txn = await pay(method, extra);
    if (txn) { setDialog({ kind: 'receipt', txn }); toast('Payment received'); }
  };

  const newSale = useCallback(() => { useCart.getState().reset(); close(); }, [close]);

  const hold = useCallback(() => {
    if (!useCart.getState().lines.length) { toast('Cart is empty', 'warning'); return; }
    const label = window.prompt('Name for this cart (optional), e.g. "lady in blue":');
    if (label === null) return;
    useCart.getState().hold(label.trim(), user?.name || '');
    toast('Cart parked — press F10 to bring it back');
  }, [user]);

  const clear = useCallback(() => {
    const c = useCart.getState();
    if (!c.lines.length && !c.customer) return;
    if (window.confirm('Clear all items from the cart?')) c.reset();
  }, []);

  // Scanner: a fast burst of keys while no text box has focus
  useScanner(async code => {
    const r = await lookupCode(code);
    if (r.kind === 'weigh') setDialog({ kind: 'weigh', product: r.product });
    else if (r.kind === 'search') toast(`No product with barcode ${code}`, 'warning');
  }, !busy);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy) return;
      const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName);
      const keys: Record<string, () => void> = {
        F3: () => searchRef.current?.focus(),
        F4: () => openPay('CASH'), F5: () => openPay('CARD'), F6: () => openPay('MOBILE'), F7: () => openPay('SPLIT'),
        F9: hold, F10: () => setDialog({ kind: 'recall' }),
      };
      if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
      else if (e.key === 'Delete' && !inField) { e.preventDefault(); clear(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, openPay, hold, clear]);

  useEffect(() => { searchRef.current?.focus(); }, []);

  return (
    <div className="pos">
      <header className="topbar">
        <div className="brand"><span className="brand-icon">🛒</span> JilMart <span className="beta">new checkout</span></div>
        <div className="topbar-right">
          <span className={`pill ${online ? 'pill-ok' : 'pill-bad'}`}>● {online ? 'Online' : 'Offline'}</span>
          {shift && <span className="pill pill-ok">Shift #{shift.id} · since {timeText(shift.opened_at)}</span>}
          <span className="receipt-no">RCP-{todayCode()}-…</span>
          <a className="btn btn-secondary btn-sm" href="/" title="Returns, close shift, till setup and back office">Full menu ↗</a>
          <span className="clock">{clock}</span>
          <button className="user-chip" onClick={() => { if (window.confirm('Log out?')) void logout(); }} title="Log out">
            <span className="avatar">{user?.name[0]?.toUpperCase()}</span>
            <span>{user?.name}<small>{user?.role}</small></span>
          </button>
        </div>
      </header>

      <main className="cart-area">
        <div className="cart-scroll"><CartTable totals={totals} /></div>
        <footer className="cart-footer">
          <span>Items: <strong>{cart.lines.length}</strong></span>
          <span>Units: <strong>{totals.units}</strong></span>
          <span>Subtotal: <strong>{money(totals.subtotal)}</strong></span>
          <span className="grow" />
          <button className="btn btn-secondary" onClick={hold}>⏸ Hold <kbd>F9</kbd></button>
          <button className="btn btn-secondary" onClick={() => setDialog({ kind: 'recall' })}>▶ Recall <kbd>F10</kbd></button>
          <button className="btn btn-danger-soft" onClick={clear}>✕ Clear</button>
        </footer>
      </main>

      <SidePanel ref={searchRef} totals={totals} onPay={openPay}
        onWeigh={p => setDialog({ kind: 'weigh', product: p })}
        onCustomer={() => (online ? setDialog({ kind: 'customer' }) : toast('Finding customers needs the server', 'warning'))}
        onCustomItem={(name, price) => { useCart.getState().addCustom(name, price); toast(`Added: ${name}`, 'success', 1200); }} />

      {needShift && <OpenShiftDialog />}
      {dialog.kind === 'pay' && <PaymentDialog method={dialog.method} total={totals.total} onClose={close}
        onPay={extra => confirmPay(dialog.method, extra)} />}
      {dialog.kind === 'weigh' && <WeighDialog product={dialog.product} onClose={close}
        onAdd={kg => { addProduct({ ...dialog.product, scale_qty: kg }); close(); }} />}
      {dialog.kind === 'customer' && <CustomerDialog onClose={close} />}
      {dialog.kind === 'recall' && <RecallDialog onClose={close} />}
      {dialog.kind === 'receipt' && <ReceiptDialog txn={dialog.txn} onNewSale={newSale} />}
    </div>
  );
}
