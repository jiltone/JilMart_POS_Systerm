import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get, post } from '../api/client';
import type { Customer, GiftVoucher, LedgerRow, PaymentExtra, PaymentMethod, Product, Transaction } from '../api/types';
import { Modal } from '../components/Modal';
import { money, timeText } from '../lib/format';
import { qrSvg } from '../lib/qr';
import { TaxInvoiceDialog } from './TaxInvoiceDialog';
import { paymentSlipText, receiptText, receiptUrl, voucherText } from '../lib/receipt';
import { LankaQR, Pricing } from '../lib/shared';
import { useCart } from '../store/cart';
import { usePos } from '../store/pos';
import { toast, withApproval } from '../store/ui';
import { readScale, scaleConfigured } from '../lib/printer';
import { displaySend, printReceipt, sendCartToDisplay } from './actions';

// ── Open shift ───────────────────────────────────────────────────────────────
export function OpenShiftDialog() {
  const [float, setFloat] = useState('');
  const [busy, setBusy] = useState(false);
  const { openShift, logout } = usePos.getState();
  const start = async () => {
    if (float === '' || Number(float) < 0) { toast('Enter the opening cash (0 if none)', 'warning'); return; }
    setBusy(true);
    try { await openShift(Number(float)); toast('Shift started — good luck!'); }
    catch (e) { toast((e as Error).message, 'error'); await usePos.getState().loadShift(); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="🟢 Start your shift" size="sm"
      footer={<>
        <button className="btn btn-secondary" onClick={() => logout()}>Log out</button>
        <button className="btn btn-primary" onClick={start} disabled={busy}>Start shift</button>
      </>}>
      <p className="muted mb-12">Count the cash in your drawer before you start selling.</p>
      <label className="field">
        <span>Opening cash (float) — LKR</span>
        <input type="number" min="0" step="0.01" autoFocus value={float} placeholder="e.g. 5000"
          onChange={e => setFloat(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void start(); }} />
      </label>
    </Modal>
  );
}

// ── Weigh a loose item ───────────────────────────────────────────────────────
export function WeighDialog({ product, onAdd, onClose }: { product: Product; onAdd(kg: number): void; onClose(): void }) {
  const [kg, setKg] = useState('');
  const [reading, setReading] = useState(false);
  const hasScale = scaleConfigured();
  const n = Pricing.r3(Number(kg) || 0);
  const add = () => { if (n > 0) onAdd(n); else toast('Enter the weight in kg', 'warning'); };

  const read = async () => {
    setReading(true);
    try { setKg((await readScale()).toFixed(3)); }
    catch (e) { toast('Scale: ' + (e as Error).message, 'error', 5000); }
    finally { setReading(false); }
  };
  // With a scale connected, read it straight away
  useEffect(() => { if (hasScale) void read(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Modal title={`⚖ ${product.name}`} size="sm" onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={add}>Add to cart</button></>}>
      <p className="muted mb-12">{money(product.retail_price)} per kg</p>
      <label className="field">
        <span>Weight (kg)</span>
        <div className="row-inputs">
          <input className="big-input grow" type="number" min="0.001" step="0.001" autoFocus placeholder="e.g. 1.250" value={kg}
            onChange={e => setKg(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
          {hasScale && <button className="btn btn-secondary" onClick={read} disabled={reading}>{reading ? 'Reading…' : '⚖ Read scale'}</button>}
        </div>
      </label>
      <div className="sum-row"><span>Price</span><strong>{money(Pricing.r2(n * product.retail_price))}</strong></div>
    </Modal>
  );
}

// ── Find or add a loyalty customer ───────────────────────────────────────────
export function CustomerDialog({ onClose }: { onClose(): void }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Customer[] | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [offers, setOffers] = useState(false);
  const notice = usePos(s => s.settings.privacy_notice);
  const setCustomer = useCart(s => s.setCustomer);

  useEffect(() => {
    if (!q.trim()) { setList(null); return; }
    const t = setTimeout(() => get<Customer[]>('/api/customers?q=' + encodeURIComponent(q)).then(setList).catch(() => setList([])), 250);
    return () => clearTimeout(t);
  }, [q]);

  const choose = (c: Customer) => { setCustomer(c); onClose(); };
  const create = async () => {
    if (!name.trim() || !phone.trim()) { toast('Enter a name and phone number', 'warning'); return; }
    if (!consent) { toast('Ask the customer if we may keep their details, then tick the box', 'warning'); return; }
    try { choose(await post<Customer>('/api/customers', { name, phone, consent: true, marketing_ok: offers ? 1 : 0 })); toast(`Welcome, ${name}!`); }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data.customer) { choose(e.data.customer); toast(e.message, 'info'); }
      else toast((e as Error).message, 'error');
    }
  };

  return (
    <Modal title="👤 Customer" onClose={onClose}>
      <input className="w-full" autoFocus placeholder="Phone number or name…" value={q} onChange={e => setQ(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && list?.[0]) choose(list[0]); }} aria-label="Find customer" />
      <div className="pick-list">
        {list === null && <p className="muted center">Type a phone number or name</p>}
        {list?.length === 0 && <p className="muted center">No match — add them below</p>}
        {list?.map(c => (
          <button key={c.id} className="pick-row" onClick={() => choose(c)}>
            <span><strong>{c.name}</strong><small>{c.phone}</small></span>
            <small>⭐ {c.points} pts{c.visits != null ? ` · ${c.visits} visits` : ''}</small>
          </button>
        ))}
      </div>
      <div className="new-customer">
        <strong>New customer</strong>
        <div className="row-inputs">
          <input placeholder="Name" value={name} onChange={e => setName(e.target.value)} aria-label="New customer name" />
          <input placeholder="07X XXX XXXX" type="tel" value={phone} onChange={e => setPhone(e.target.value)} aria-label="New customer phone" />
          <button className="btn btn-primary" onClick={create}>+ Add</button>
        </div>
        {(name || phone) && <>
          {notice && <p className="muted small privacy-notice">🔒 {notice}</p>}
          <label className="check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            The customer agrees we keep their name and phone number</label>
          <label className="check"><input type="checkbox" checked={offers} onChange={e => setOffers(e.target.checked)} />
            OK to send them offers by SMS (optional)</label>
        </>}
      </div>
    </Modal>
  );
}

// ── Payment (cash / card / mobile+LankaQR / split) ───────────────────────────
const TITLE: Record<PaymentMethod, string> = { CASH: '💵 Cash payment', CARD: '💳 Card payment', MOBILE: '📱 Mobile / LankaQR', SPLIT: '⚡ Split payment', CREDIT: '📒 On account' };

export function PaymentDialog({ method, total, onPay, onClose, voucherCode = '' }: {
  method: PaymentMethod; total: number; onPay(extra: PaymentExtra): Promise<void>; onClose(): void; voucherCode?: string;
}) {
  const st = usePos(s => s.settings);
  const customer = useCart(s => s.customer);
  const [busy, setBusy] = useState(false);
  const [onAccount, setOnAccount] = useState('');
  const [vCode, setVCode] = useState(voucherCode);
  const [voucher, setVoucher] = useState<GiftVoucher | null>(null);
  const [vUse, setVUse] = useState('');
  const [vMsg, setVMsg] = useState('');
  const checkVoucher = async (code = vCode) => {
    const c = code.trim();
    if (!c) return;
    setVMsg('Checking…'); setVoucher(null);
    try {
      const v = await get<GiftVoucher>('/api/vouchers/check/' + encodeURIComponent(c));
      if (!v.usable) { setVMsg('❌ ' + v.reason); return; }
      setVoucher(v); setVMsg('');
      setVUse(String(Math.min(v.balance, total)));
    } catch (e) { setVMsg('❌ ' + (e as Error).message); }
  };
  useEffect(() => { if (voucherCode) void checkVoucher(voucherCode); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [mobile, setMobile] = useState('');
  const [ref, setRef] = useState('');
  const [last4, setLast4] = useState('');
  const first = useRef<HTMLInputElement>(null);

  // LankaQR with the bill amount, also shown on the customer display
  const qr = useMemo(() => {
    if (method !== 'MOBILE' || !st.lankaqr_payload) return '';
    try { return LankaQR.withAmount(st.lankaqr_payload, total); } catch { return ''; }
  }, [method, st.lankaqr_payload, total]);
  useEffect(() => { if (qr) displaySend({ type: 'qr', payload: qr, amount: total }); }, [qr, total]);
  useEffect(() => { first.current?.focus(); }, []);

  const tendered = Number(cash) || 0;
  const cardN = Number(card) || 0, mobileN = Number(mobile) || 0, creditN = Number(onAccount) || 0;
  const voucherN = voucher ? Pricing.r2(Number(vUse) || 0) : 0;
  const splitCashPart = Pricing.r2(total - cardN - mobileN - creditN - voucherN);
  const limit = customer?.credit_limit ?? 0, owes = customer?.credit_balance ?? 0;
  const canCredit = !!customer && limit > 0;
  const creditNow = method === 'CREDIT' ? total : creditN;
  const owesAfter = Pricing.r2(owes + creditNow);

  let problem = '';
  if (method === 'CASH' && tendered < total) problem = 'Cash given is less than the total';
  if (method === 'CARD' && last4 && !/^\d{4}$/.test(last4)) problem = 'Card last 4 must be 4 digits';
  if (method === 'CREDIT' && !canCredit) problem = customer ? `${customer.name} has no credit limit (set one in Customers)` : 'Add the customer first';
  if (method === 'SPLIT' && creditN > 0 && !canCredit) problem = 'This customer can\'t buy on account';
  if (method === 'SPLIT' && voucher && voucherN > voucher.balance) problem = `The voucher only has ${money(voucher.balance)}`;
  if (method === 'SPLIT' && !problem) {
    if (Pricing.r2(cardN + mobileN + creditN + voucherN) > total) problem = 'The payments add up to more than the total';
    else if (tendered < splitCashPart) problem = `Cash must cover ${money(splitCashPart)}`;
  }

  const confirm = async () => {
    if (problem || busy) { if (problem) toast(problem, 'warning'); return; }
    setBusy(true);
    const extra: PaymentExtra =
      method === 'CASH' ? { cash_given: tendered }
      : method === 'CARD' ? { payment_ref: ref.trim(), card_last4: last4.trim() }
      : method === 'MOBILE' ? { payment_ref: ref.trim() }
      : method === 'CREDIT' ? {}
      : { cash_given: tendered, card_amount: cardN, mobile_amount: mobileN, credit_amount: creditN,
          ...(voucher && voucherN > 0 ? { voucher_code: voucher.code, voucher_amount: voucherN } : {}) };
    try { await onPay(extra); } finally { setBusy(false); }
  };
  const cancel = () => { onClose(); if (qr) sendCartToDisplay(); };

  const presets = [...new Set([Math.ceil(total / 100) * 100, 500, 1000, 2000, 5000].filter(v => v >= total))].slice(0, 5);

  return (
    <Modal title={TITLE[method]} size="sm" onClose={cancel}
      footer={<>
        <button className="btn btn-secondary" onClick={cancel}>Cancel</button>
        <button className="btn btn-primary btn-lg" onClick={confirm} disabled={busy || !!problem}>{busy ? 'Processing…' : '✔ Confirm payment'}</button>
      </>}>
      <div className="due"><span>Total due</span><strong>{money(total)}</strong></div>

      {method === 'CASH' && (<>
        <div className="presets">
          {presets.map(v => <button key={v} className={tendered === v ? 'on' : ''} onClick={() => setCash(String(v))}>{money(v)}</button>)}
        </div>
        <label className="field"><span>Cash received</span>
          <input ref={first} className="big-input" type="number" min="0" step="0.01" value={cash} onChange={e => setCash(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void confirm(); }} /></label>
        <div className={`change ${tendered >= total ? '' : 'short'}`}>
          <span>{tendered >= total ? 'Change' : 'Still to pay'}</span><strong>{money(Math.abs(tendered - total))}</strong>
        </div>
      </>)}

      {method === 'CARD' && (<>
        <p className="note">Present the card to the card machine and complete it there first.</p>
        <div className="row-inputs">
          <label className="field grow"><span>Approval code (from the slip)</span>
            <input ref={first} value={ref} maxLength={40} onChange={e => setRef(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void confirm(); }} /></label>
          <label className="field"><span>Card last 4</span>
            <input value={last4} maxLength={4} inputMode="numeric" onChange={e => setLast4(e.target.value.replace(/\D/g, ''))} /></label>
        </div>
      </>)}

      {method === 'MOBILE' && (<>
        {qr ? (
          <div className="lankaqr">
            <strong>Scan with any LankaQR banking app</strong>
            <div className="qr" dangerouslySetInnerHTML={{ __html: qrSvg(qr, 5) }} />
            <small>The amount is filled in for the customer. Wait for "payment successful" on their phone.</small>
          </div>
        ) : <p className="note">The customer pays in their mobile app. Confirm once you see it received.</p>}
        <label className="field"><span>Reference (optional)</span>
          <input ref={first} value={ref} maxLength={40} onChange={e => setRef(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void confirm(); }} /></label>
      </>)}

      {method === 'CREDIT' && customer && (<>
        <div className="credit-box">
          <div><span>Customer</span><strong>{customer.name}</strong></div>
          <div><span>Owes now</span><strong>{money(owes)}</strong></div>
          <div><span>Owes after this bill</span><strong>{money(owesAfter)}</strong></div>
          <div><span>Credit limit</span><strong>{limit > 0 ? money(limit) : 'none'}</strong></div>
        </div>
        {limit > 0 && owesAfter > limit && <p className="note warn">This goes {money(owesAfter - limit)} over the limit — a supervisor will need to approve.</p>}
        <p className="muted small">The customer takes the goods now and pays later. The bill is added to their account.</p>
      </>)}

      {method === 'SPLIT' && (<>
        <div className="voucher-box">
          <label className="field grow"><span>🎁 Gift voucher (scan or type the code)</span>
            <input value={vCode} onChange={e => { setVCode(e.target.value); setVoucher(null); setVMsg(''); }} inputMode="numeric"
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void checkVoucher(); } }} aria-label="Gift voucher code" /></label>
          <button className="btn btn-secondary" onClick={() => void checkVoucher()} disabled={!vCode.trim()}>Check</button>
        </div>
        {vMsg && <p className="small">{vMsg}</p>}
        {voucher && <label className="field"><span>Use from the voucher (it has {money(voucher.balance)})</span>
          <input type="number" min="0" step="0.01" value={vUse} onChange={e => setVUse(e.target.value)} aria-label="Voucher amount" /></label>}
        {canCredit && <label className="field"><span>On account ({customer!.name}, owes {money(owes)}, limit {money(limit)})</span>
          <input type="number" min="0" step="0.01" value={onAccount} onChange={e => setOnAccount(e.target.value)} aria-label="On account amount" /></label>}
        <label className="field"><span>Card amount</span><input ref={first} type="number" min="0" step="0.01" value={card} onChange={e => setCard(e.target.value)} /></label>
        <label className="field"><span>Mobile amount</span><input type="number" min="0" step="0.01" value={mobile} onChange={e => setMobile(e.target.value)} /></label>
        <label className="field"><span>Cash received (must cover {money(Math.max(0, splitCashPart))})</span>
          <input type="number" min="0" step="0.01" value={cash} onChange={e => setCash(e.target.value)} /></label>
        {tendered > splitCashPart && splitCashPart >= 0 && <div className="change"><span>Change</span><strong>{money(tendered - splitCashPart)}</strong></div>}
      </>)}

      {problem && (cash || card || mobile || last4 || onAccount || voucher || method === 'CREDIT') && <p className="error-text">{problem}</p>}
    </Modal>
  );
}

// ── Receipt ──────────────────────────────────────────────────────────────────
export function ReceiptDialog({ txn, onNewSale, onSend }: { txn: Transaction; onNewSale(): void; onSend(): void }) {
  const st = usePos(s => s.settings);
  const text = receiptText(txn, st);
  const link = txn.offline ? '' : receiptUrl(txn, st);
  const [taxInv, setTaxInv] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !(e.target as HTMLElement).closest('input')) { e.preventDefault(); onNewSale(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onNewSale]);

  return (
    <Modal title={txn.offline ? '🧾 Receipt (saved offline)' : '🧾 Receipt'} onClose={onNewSale}
      footer={<>
        <button className="btn btn-secondary" onClick={() => printReceipt(txn)}>🖨️ Print</button>
        {!txn.offline && <button className="btn btn-secondary" onClick={onSend}>📱 Send</button>}
        {!txn.offline && Number(st.tax_rate) > 0 && <button className="btn btn-secondary" onClick={() => setTaxInv(true)}>🧾 Tax invoice</button>}
        <button className="btn btn-primary" onClick={onNewSale} autoFocus>✚ New sale <kbd>Enter</kbd></button>
      </>}>
      <div className="receipt-paper">
        <pre>{text}</pre>
        {link && <div className="receipt-qr"><small>Scan for your digital receipt</small><span dangerouslySetInnerHTML={{ __html: qrSvg(link, 3) }} /></div>}
      </div>
      {taxInv && <TaxInvoiceDialog txnId={txn.id} receipt={txn.receipt_number} onClose={() => setTaxInv(false)} />}
    </Modal>
  );
}

// ── Parked carts ─────────────────────────────────────────────────────────────
export function RecallDialog({ onClose }: { onClose(): void }) {
  const cart = useCart.getState();
  const [list, setList] = useState(cart.held());
  const promos = usePos(s => s.promos);

  const totalOf = (h: (typeof list)[number]) =>
    Pricing.price({ lines: h.cart.map(i => ({ product_id: i.product_id, category: i.category, price: i.unit_price, qty: i.quantity,
      weighed: i.weighed, pack: !!i.pack_id, discount_pct: i.item_discount })), promos, globalPct: h.discount || 0 }).total;

  const recall = (id: number) => {
    if (useCart.getState().lines.length && !window.confirm('Replace the items in the current cart?')) return;
    if (cart.recall(id)) { toast('Cart recalled'); onClose(); }
  };
  const drop = (id: number) => {
    if (!window.confirm('Delete this parked cart?')) return;
    cart.dropHeld(id);
    setList(cart.held());
  };

  return (
    <Modal title="▶ Parked carts" onClose={onClose}>
      {list.length === 0 && <p className="muted center">No parked carts</p>}
      {list.map(h => (
        <div key={h.id} className="held-row">
          <div className="grow">
            <strong>{h.label || 'Parked cart'} · {money(totalOf(h))}</strong>
            <small>{h.cart.length} items · {timeText(h.at)} · {h.cashier}</small>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => recall(h.id)}>Recall</button>
          <button className="btn btn-secondary btn-sm" onClick={() => drop(h.id)} aria-label="Delete parked cart">🗑</button>
        </div>
      ))}
    </Modal>
  );
}

// ── Customer pays off their credit account ──────────────────────────────────
export function ReceivePaymentDialog({ customer, onClose, onDone }: {
  customer: Customer; onClose(): void; onDone(slip: { title: string; text: string }): void;
}) {
  const st = usePos(s => s.settings);
  const owes = customer.credit_balance ?? 0;
  const [amt, setAmt] = useState(owes.toFixed(2));
  const [method, setMethod] = useState<'CASH' | 'CARD' | 'MOBILE'>('CASH');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const n = Pricing.r2(Number(amt) || 0);
  const problem = !(n > 0) ? 'Enter the amount paid' : n > owes ? `${customer.name} only owes ${money(owes)}` : '';

  const save = async () => {
    if (problem || busy) { if (problem) toast(problem, 'warning'); return; }
    setBusy(true);
    try {
      const r = await post<{ payment: LedgerRow; customer: Customer }>(`/api/customers/${customer.id}/payments`, { amount: n, method, reference: ref.trim() });
      if (useCart.getState().customer?.id === customer.id) useCart.getState().setCustomer(r.customer);
      toast(`Payment of ${money(n)} received`);
      onDone({ title: '📒 Account payment', text: paymentSlipText(r.payment, r.customer, st) });
    } catch (e) {
      if (e instanceof ApiError && e.needsShift) await usePos.getState().loadShift();
      toast((e as Error).message, 'error', 5000);
    } finally { setBusy(false); }
  };

  return (
    <Modal title={`📒 Payment from ${customer.name}`} size="sm" onClose={onClose}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary btn-lg" onClick={save} disabled={busy || !!problem}>{busy ? 'Saving…' : '✔ Receive payment'}</button>
      </>}>
      <div className="due"><span>Owes now</span><strong>{money(owes)}</strong></div>
      <label className="field"><span>Amount paid</span>
        <input className="big-input" type="number" min="0" step="0.01" autoFocus value={amt} onChange={e => setAmt(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void save(); }} /></label>
      <div className="presets">
        {(['CASH', 'CARD', 'MOBILE'] as const).map(m => <button key={m} className={method === m ? 'on' : ''} onClick={() => setMethod(m)}>
          {{ CASH: '💵 Cash', CARD: '💳 Card', MOBILE: '📱 Mobile' }[m]}</button>)}
      </div>
      {method !== 'CASH' && <label className="field"><span>Reference (optional)</span>
        <input value={ref} maxLength={40} onChange={e => setRef(e.target.value)} /></label>}
      {n > 0 && n <= owes && <div className="change"><span>Still owed after this</span><strong>{money(owes - n)}</strong></div>}
      {problem && amt && <p className="error-text">{problem}</p>}
    </Modal>
  );
}

// ── Sell a gift voucher ──────────────────────────────────────────────────────
export function SellVoucherDialog({ onClose, onDone }: { onClose(): void; onDone(doc: { title: string; text: string; barcode: string }): void }) {
  const st = usePos(s => s.settings);
  const [amt, setAmt] = useState('');
  const [method, setMethod] = useState<'CASH' | 'CARD' | 'MOBILE' | 'FREE'>('CASH');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const n = Pricing.r2(Number(amt) || 0);
  const save = async () => {
    if (!(n >= 1)) { toast('Enter the voucher value', 'warning'); return; }
    if (method === 'FREE' && !note.trim()) { toast('Enter why it is free', 'warning'); return; }
    setBusy(true);
    try {
      const v = await withApproval('A free gift voucher needs a supervisor.', a =>
        post<GiftVoucher>('/api/vouchers', { amount: n, method, issued_to: to.trim(), note: note.trim(), ...a }));
      if (v) { toast(`Gift voucher ${money(v.initial_value)} made`); onDone({ title: '🎁 Gift voucher', text: voucherText(v, st), barcode: v.code }); }
    } catch (e) {
      if (e instanceof ApiError && e.needsShift) await usePos.getState().loadShift();
      toast((e as Error).message, 'error', 5000);
    } finally { setBusy(false); }
  };
  return (
    <Modal title="🎁 Sell a gift voucher" size="sm" onClose={onClose}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary btn-lg" onClick={save} disabled={busy}>{busy ? 'Saving…' : `✔ ${method === 'FREE' ? 'Give' : 'Sell'} voucher`}</button>
      </>}>
      <div className="presets">
        {[500, 1000, 2000, 5000].map(v => <button key={v} className={n === v ? 'on' : ''} onClick={() => setAmt(String(v))}>{money(v)}</button>)}
      </div>
      <label className="field"><span>Voucher value</span>
        <input className="big-input" type="number" min="1" step="1" autoFocus value={amt} onChange={e => setAmt(e.target.value)} /></label>
      <div className="presets">
        {(['CASH', 'CARD', 'MOBILE', 'FREE'] as const).map(m => <button key={m} className={method === m ? 'on' : ''} onClick={() => setMethod(m)}>
          {{ CASH: '💵 Cash', CARD: '💳 Card', MOBILE: '📱 Mobile', FREE: '🎉 Free' }[m]}</button>)}
      </div>
      <label className="field"><span>For (name on the voucher, optional)</span><input value={to} maxLength={80} onChange={e => setTo(e.target.value)} /></label>
      {method === 'FREE' && <label className="field"><span>Why it is free (needs a supervisor)</span>
        <input value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder="e.g. Avurudu raffle prize" /></label>}
      <p className="muted small">Valid for {st.voucher_valid_days || 365} days. It prints with a barcode the till can scan.</p>
    </Modal>
  );
}
