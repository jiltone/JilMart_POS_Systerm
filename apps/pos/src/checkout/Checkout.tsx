import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../api/client';
import type { ClosedShift, Dashboard, PaymentExtra, PaymentMethod, Product, Transaction } from '../api/types';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { useScanner } from '../hooks/useScanner';
import { money, timeText, todayCode } from '../lib/format';
import { syncOutbox, useOutbox } from '../lib/offline';
import { tillConfig } from '../lib/printer';
import { cartTotals } from '../lib/totals';
import { linkProps } from '../router';
import { useCart } from '../store/cart';
import { usePos } from '../store/pos';
import { toast, useUi } from '../store/ui';
import { addProduct, lookupCode, pay, scansSettled, sendCartToDisplay } from './actions';
import { CartTable } from './CartTable';
import { CustomerDialog, OpenShiftDialog, PaymentDialog, ReceiptDialog, ReceivePaymentDialog, RecallDialog, SellVoucherDialog, WeighDialog } from './dialogs';
import { SidePanel, type SearchHandle } from './SidePanel';
import {
  AddProductDialog, CloseShiftDialog, DocDialog, ReturnsDialog, SendReceiptDialog, TillSetupDialog, zReport,
} from './tillDialogs';

type Dialog =
  | { kind: 'none' }
  | { kind: 'pay'; method: PaymentMethod; voucher?: string }
  | { kind: 'sell-voucher' }
  | { kind: 'weigh'; product: Product }
  | { kind: 'customer' }
  | { kind: 'receive' }
  | { kind: 'recall' }
  | { kind: 'receipt'; txn: Transaction }
  | { kind: 'send'; txn: Transaction }
  | { kind: 'returns' }
  | { kind: 'doc'; title: string; text: string; barcode?: string; then?: () => void }
  | { kind: 'close-shift' }
  | { kind: 'till' }
  | { kind: 'add-product'; barcode?: string };

export function Checkout() {
  const cart = useCart();
  const { user, settings, promos, shift, shiftChecked, online, logout } = usePos();
  const outbox = useOutbox();
  const approvalOpen = useUi(s => !!s.approval);
  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' });
  const [clock, setClock] = useState(timeText());
  const [alerts, setAlerts] = useState<Dashboard | null>(null);
  const searchRef = useRef<SearchHandle>(null);
  const isSupervisor = user?.role === 'supervisor' || user?.role === 'admin';

  useLiveEvents();
  useEffect(() => { const t = setInterval(() => setClock(timeText()), 15000); return () => clearInterval(t); }, []);
  // Happy-hour promotions start and stop on the clock
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick(n => n + 1), 60000); return () => clearInterval(t); }, []);
  // Low stock / expiring stock warning, refreshed every few minutes
  useEffect(() => {
    const load = () => get<Dashboard>('/api/reports/dashboard').then(setAlerts).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60000);
    return () => clearInterval(t);
  }, []);
  // Upload anything left over from an earlier offline spell
  useEffect(() => { if (online && useOutbox.getState().pending) void syncOutbox(); }, [online]);

  const totals = useMemo(() => cartTotals({
    cart: cart.lines, discountPct: cart.discountPct, promos, customer: cart.customer,
    usePoints: cart.usePoints, settings, online,
  }), [cart.lines, cart.discountPct, cart.customer, cart.usePoints, promos, settings, online, tick]);

  // Keep the customer-facing screen in step with the cart
  useEffect(() => { if (dialog.kind !== 'pay') sendCartToDisplay(); }, [totals, dialog.kind]);

  const needShift = shiftChecked && !shift && settings.require_shift !== '0' && dialog.kind !== 'doc';
  const busy = dialog.kind !== 'none' || approvalOpen || needShift;
  const close = useCallback(() => { setDialog({ kind: 'none' }); setTimeout(() => searchRef.current?.focus(), 50); }, []);

  const openPay = useCallback(async (method: PaymentMethod) => {
    await scansSettled();
    if (!useCart.getState().lines.length) { toast('Cart is empty', 'warning'); return; }
    setDialog({ kind: 'pay', method });
  }, []);

  // A gift voucher was scanned: pay (part of) the bill with it
  const payWithVoucher = useCallback(async (code: string) => {
    await scansSettled();
    if (!useCart.getState().lines.length) { toast('Scan the items first, then the gift voucher', 'warning'); return; }
    setDialog({ kind: 'pay', method: 'SPLIT', voucher: code });
  }, []);

  const confirmPay = async (method: PaymentMethod, extra: PaymentExtra) => {
    const txn = await pay(method, extra);
    if (txn) { setDialog({ kind: 'receipt', txn }); if (!txn.offline) toast('Payment received'); }
  };

  const newSale = useCallback(() => { useCart.getState().reset(); close(); }, [close]);

  const hold = useCallback(async () => {
    await scansSettled();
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

  const shiftClosed = (z: ClosedShift) => {
    setDialog({ kind: 'doc', title: '🔒 Z-report', text: zReport(z), then: () => { void logout(); } });
  };

  const openAddProduct = useCallback((barcode?: string) => {
    if (!isSupervisor) { toast('Only a supervisor can add products', 'warning'); return; }
    setDialog({ kind: 'add-product', barcode });
  }, [isSupervisor]);

  // Scanner: a fast burst of keys while no text box has focus
  useScanner(async code => {
    const r = await lookupCode(code);
    if (r.kind === 'weigh') setDialog({ kind: 'weigh', product: r.product });
    else if (r.kind === 'voucher') void payWithVoucher(r.code);
    else if (r.kind === 'search') {
      if (isSupervisor && online && window.confirm(`No product has barcode ${code}. Add it now?`)) openAddProduct(code);
      else toast(`No product with barcode ${code}`, 'warning');
    }
  }, !busy);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy) return;
      const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName);
      const keys: Record<string, () => void> = {
        F2: () => openAddProduct(),
        F3: () => searchRef.current?.focus(),
        F4: () => openPay('CASH'), F5: () => openPay('CARD'), F6: () => openPay('MOBILE'), F7: () => openPay('SPLIT'),
        F8: () => setDialog({ kind: 'returns' }),
        F9: hold, F10: () => setDialog({ kind: 'recall' }),
      };
      if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
      else if (e.key === 'Delete' && !inField) { e.preventDefault(); clear(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, openPay, hold, clear, openAddProduct]);

  useEffect(() => { searchRef.current?.focus(); }, []);

  const till = tillConfig().name;
  const netText = !online ? `● Offline${outbox.pending ? ` · ${outbox.pending} waiting` : ''}`
    : outbox.syncing ? `↻ Uploading ${outbox.pending}` : outbox.pending ? `● ${outbox.pending} waiting` : '● Online';
  const warnings = alerts && (alerts.lowStock > 0 || alerts.expiring > 0)
    ? [alerts.lowStock ? `${alerts.lowStock} low stock` : '', alerts.expiring ? `${alerts.expiring} expiring` : ''].filter(Boolean).join(' · ')
    : '';

  return (
    <div className="pos">
      <header className="topbar">
        <div className="brand"><span className="brand-icon">🛒</span> JilMart{till && <span className="till-tag">{till}</span>}</div>
        <div className="topbar-right">
          <button className={`pill ${!online ? 'pill-bad' : outbox.pending ? 'pill-warn' : 'pill-ok'}`}
            onClick={() => void syncOutbox()} title={outbox.failed ? `${outbox.failed} offline sale(s) were refused by the server — see Settings → Audit Log` : 'Connection to the server (click to upload waiting sales)'}>
            {netText}{outbox.failed ? ` · ⚠ ${outbox.failed}` : ''}
          </button>
          {warnings && <a className="pill pill-warn" {...linkProps('/app/inventory?filter=lowstock')} title="Open Inventory">⚠ {warnings}</a>}
          {shift && <span className="pill pill-ok">Shift #{shift.id} · {timeText(shift.opened_at)}</span>}
          <span className="receipt-no">RCP-{todayCode()}-…</span>
          <button className="btn btn-secondary btn-sm" onClick={() => setDialog({ kind: 'returns' })}>↩ Returns <kbd>F8</kbd></button>
          <button className="btn btn-secondary btn-sm" onClick={() => (online ? setDialog({ kind: 'sell-voucher' }) : toast('Gift vouchers need the server', 'warning'))}>🎁 Voucher</button>
          {shift && <button className="btn btn-secondary btn-sm" onClick={() => setDialog({ kind: 'close-shift' })}>🔒 Close shift</button>}
          {isSupervisor && <button className="btn btn-secondary btn-sm" onClick={() => setDialog({ kind: 'till' })}>⚙ Till</button>}
          <a className="btn btn-secondary btn-sm" {...linkProps('inventory')} title="Inventory, reports, settings…">Back office ↗</a>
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
        onReceive={() => setDialog({ kind: 'receive' })}
        onVoucher={code => void payWithVoucher(code)}
        onCustomItem={(name, price) => { useCart.getState().addCustom(name, price); toast(`Added: ${name}`, 'success', 1200); }} />

      {needShift && <OpenShiftDialog />}
      {dialog.kind === 'pay' && <PaymentDialog method={dialog.method} total={totals.total} onClose={close} voucherCode={dialog.voucher}
        onPay={extra => confirmPay(dialog.method, extra)} />}
      {dialog.kind === 'weigh' && <WeighDialog product={dialog.product} onClose={close}
        onAdd={kg => { addProduct({ ...dialog.product, scale_qty: kg }); close(); }} />}
      {dialog.kind === 'customer' && <CustomerDialog onClose={close} />}
      {dialog.kind === 'sell-voucher' && <SellVoucherDialog onClose={close} onDone={d => setDialog({ kind: 'doc', ...d })} />}
      {dialog.kind === 'receive' && cart.customer && <ReceivePaymentDialog customer={cart.customer} onClose={close}
        onDone={slip => setDialog({ kind: 'doc', ...slip })} />}
      {dialog.kind === 'recall' && <RecallDialog onClose={close} />}
      {dialog.kind === 'receipt' && <ReceiptDialog txn={dialog.txn} onNewSale={newSale} onSend={() => setDialog({ kind: 'send', txn: dialog.txn })} />}
      {dialog.kind === 'send' && <SendReceiptDialog txn={dialog.txn} onClose={() => setDialog({ kind: 'receipt', txn: dialog.txn })} />}
      {dialog.kind === 'returns' && <ReturnsDialog onClose={close} onDone={r => setDialog({ kind: 'doc', ...r })} />}
      {dialog.kind === 'doc' && <DocDialog title={dialog.title} text={dialog.text} barcode={dialog.barcode}
        onDone={() => { const then = dialog.then; close(); then?.(); }} />}
      {dialog.kind === 'close-shift' && <CloseShiftDialog onClose={close} onClosed={shiftClosed} />}
      {dialog.kind === 'till' && <TillSetupDialog onClose={close} />}
      {dialog.kind === 'add-product' && <AddProductDialog barcode={dialog.barcode} onClose={close}
        onAdded={p => { close(); if (p) { const needs = addProduct(p); if (needs) setDialog({ kind: 'weigh', product: needs }); } }} />}
    </div>
  );
}
