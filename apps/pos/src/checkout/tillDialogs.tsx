import { TaxInvoiceDialog } from './TaxInvoiceDialog';
import { barcodeSvg } from '../lib/barcode';
// Till operations: returns & voids, closing the shift, till setup, sending
// receipts, adding a product.
import { useEffect, useState } from 'react';
import { ApiError, get, post } from '../api/client';
import type { ClosedShift, PrinterInfo, Product, Refund, Transaction } from '../api/types';
import type { DesktopInfo, DesktopPrinter, UpdateStatus } from '../types/desktop';
import { Modal } from '../components/Modal';
import { dateText, money, timeText } from '../lib/format';
import { useOutbox } from '../lib/offline';
import {
  connectScale, connectSerialPrinter, desktop, directPrinting, openDrawer, printDirect, saveTill,
  scaleConfigured, serialSupported, tillConfig, type TillConfig,
} from '../lib/printer';
import { receiptText, refundText, zReportText } from '../lib/receipt';
import { Pricing } from '../lib/shared';
import { usePos } from '../store/pos';
import { toast, withApproval } from '../store/ui';
import { printReceipt, printText } from './actions';

// ── A printable document (Z-report, refund slip, receipt copy) ───────────────
export function DocDialog({ title, text, barcode, onDone }: { title: string; text: string; barcode?: string; onDone(): void }) {
  return (
    <Modal title={title} onClose={onDone}
      footer={<>
        <button className="btn btn-secondary" onClick={() => printText(text, { barcode })}>🖨️ Print</button>
        <button className="btn btn-primary" onClick={onDone} autoFocus>Done</button>
      </>}>
      <div className="receipt-paper"><pre>{text}</pre>
        {barcode && <div className="print-qr" dangerouslySetInnerHTML={{ __html: barcodeSvg(barcode) }} />}</div>
    </Modal>
  );
}

// ── Returns, voids and reprints (F8) ─────────────────────────────────────────
type ReturnResult = { title: string; text: string; barcode?: string };

export function ReturnsDialog({ onClose, onDone }: { onClose(): void; onDone(r: ReturnResult): void }) {
  const st = usePos(s => s.settings);
  const [no, setNo] = useState('');
  const [txn, setTxn] = useState<Transaction | null>(null);
  const [error, setError] = useState('');
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<'CASH' | 'CARD' | 'MOBILE' | 'CREDIT'>('CASH');
  const [restock, setRestock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [taxInv, setTaxInv] = useState(false);

  const find = async (value = no) => {         // value: the box's text when Enter was pressed (scanners are fast)
    if (!value.trim()) return;
    setError(''); setTxn(null); setQty({});
    try {
      const t = await get<Transaction>('/api/transactions/receipt/' + encodeURIComponent(value.trim()));
      setTxn(t);
      setMethod(t.payment_method === 'CARD' ? 'CARD' : t.payment_method === 'MOBILE' ? 'MOBILE' : t.payment_method === 'CREDIT' ? 'CREDIT' : 'CASH');
    } catch (e) { setError(e instanceof ApiError && e.offline ? 'Returns need the server — try again when it is back' : (e as Error).message); }
  };

  const open = !!txn && (txn.status === 'COMPLETED' || txn.status === 'PARTIAL_REFUND');
  const chosen = txn ? txn.items.map(i => ({ i, q: Number(qty[i.id]) || 0 })).filter(x => x.q > 0) : [];

  const refund = async () => {
    if (!txn) return;
    if (!chosen.length) { toast('Enter a return quantity for at least one item', 'warning'); return; }
    if (!reason.trim()) { toast('Enter a reason', 'warning'); return; }
    setBusy(true);
    try {
      const r = await withApproval('A supervisor must approve this refund.', approval =>
        post<Refund>(`/api/transactions/${txn.id}/refund`, {
          items: chosen.map(x => ({ transaction_item_id: x.i.id, quantity: x.q, restock })),
          reason: reason.trim(), method, ...approval,
        }));
      if (r) { toast(`Refunded ${money(r.amount)}`); onDone({ title: '↩ Refund slip', text: refundText(r, st), barcode: r.refund_number }); }
    } catch (e) { toast((e as Error).message, 'error', 6000); }
    finally { setBusy(false); }
  };

  const voidSale = async () => {
    if (!txn) return;
    if (!reason.trim()) { toast('Enter a reason', 'warning'); return; }
    if (!window.confirm(`Void the whole sale ${txn.receipt_number} (${money(txn.total_amount)})? Give the customer their money back.`)) return;
    setBusy(true);
    try {
      const v = await withApproval('A supervisor must approve voiding this sale.', approval =>
        post<Transaction>(`/api/transactions/${txn.id}/void`, { reason: reason.trim(), ...approval }));
      if (v) { toast('Sale voided'); onDone({ title: '⛔ Voided sale', text: receiptText(v, st, '*** VOID ***'), barcode: v.receipt_number }); }
    } catch (e) { toast((e as Error).message, 'error', 6000); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="↩ Returns, void & reprint" size="lg" onClose={onClose}
      footer={txn ? <>
        <button className="btn btn-secondary" onClick={() => printReceipt(txn, false, '** COPY **')}>🖨️ Reprint</button>
        {txn.status !== 'VOIDED' && Number(st.tax_rate) > 0 && <button className="btn btn-secondary" onClick={() => setTaxInv(true)}>🧾 Tax invoice</button>}
        {txn.status === 'COMPLETED' && <button className="btn btn-danger" onClick={voidSale} disabled={busy}>⛔ Void whole sale</button>}
        {open && <button className="btn btn-primary" onClick={refund} disabled={busy}>↩ Refund selected</button>}
      </> : undefined}>
      <div className="row-inputs mb-12">
        <input className="grow" autoFocus value={no} placeholder="Scan the receipt barcode or type its number" aria-label="Receipt number"
          onChange={e => setNo(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void find(e.currentTarget.value); }} />
        <button className="btn btn-primary" onClick={() => void find()}>Find</button>
      </div>
      {error && <p className="error-text">{error}</p>}
      {!txn && !error && <p className="muted center">Receipts from this till, other tills and offline sales (OFF-…) can all be found.</p>}
      {txn && (<>
        <div className="txn-head">
          <span><strong>{txn.receipt_number}</strong> · {dateText(txn.created_at)} {timeText(txn.created_at)} · {txn.cashier_name}</span>
          <span className={`status status-${txn.status}`}>{txn.status.replace('_', ' ')}</span>
        </div>
        <table className="mini-table">
          <thead><tr><th>Product</th><th className="num">Sold</th><th className="num">Returned</th><th className="num">Paid</th><th className="num">Return qty</th></tr></thead>
          <tbody>
            {txn.items.map(i => {
              const left = Pricing.r3(i.quantity - (i.refunded_qty || 0));
              const weighed = !!i.is_weighed && !i.pack_id;
              return (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td className="num">{i.quantity}</td>
                  <td className="num">{i.refunded_qty || 0}</td>
                  <td className="num">{money(i.price_at_sale * i.quantity - i.discount_amount)}</td>
                  <td className="num">
                    {open && left > 0
                      ? <input className="qty-input" type="number" min="0" max={left} step={weighed ? '0.001' : '1'} aria-label={`Return quantity of ${i.name}`}
                          value={qty[i.id] ?? ''} placeholder="0" onChange={e => setQty({ ...qty, [i.id]: e.target.value })} />
                      : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="txn-foot">
          <span>Total paid: <strong>{money(txn.total_amount)}</strong> ({txn.payment_method})</span>
          {txn.refunded_amount > 0 && <span>Already refunded: <strong>{money(txn.refunded_amount)}</strong></span>}
        </div>
        {(txn.refunds || []).map(r => <div key={r.id} className="muted small">{r.refund_number} · {money(r.amount)} {r.method} · {r.reason}</div>)}
        {txn.status === 'VOIDED' && <p className="error-text">Voided: {txn.void_reason}</p>}
        {open && (
          <div className="return-form">
            <label className="field grow"><span>Reason *</span>
              <input value={reason} maxLength={200} placeholder="e.g. damaged, expired, wrong item" onChange={e => setReason(e.target.value)} /></label>
            <label className="field"><span>Refund as</span>
              <select value={method} onChange={e => setMethod(e.target.value as typeof method)}>
                <option value="CASH">Cash</option><option value="CARD">Card</option><option value="MOBILE">Mobile</option>
                {txn.customer && <option value="CREDIT">Back on {txn.customer.name}'s account</option>}
              </select></label>
            <label className="check"><input type="checkbox" checked={restock} onChange={e => setRestock(e.target.checked)} /> Put back in stock</label>
          </div>
        )}
      </>)}
      {taxInv && txn && <TaxInvoiceDialog txnId={txn.id} receipt={txn.receipt_number} onClose={() => setTaxInv(false)} />}
    </Modal>
  );
}

// ── Close shift → Z-report ───────────────────────────────────────────────────
export function CloseShiftDialog({ onClose, onClosed }: { onClose(): void; onClosed(z: ClosedShift): void }) {
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useOutbox(s => s.pending);

  const close = async () => {
    if (pending) { toast(`${pending} offline sale(s) still waiting to upload. Reconnect to the server first.`, 'warning', 6000); return; }
    if (counted === '' || Number(counted) < 0) { toast('Enter the cash you counted', 'warning'); return; }
    setBusy(true);
    try { onClosed(await usePos.getState().closeShift(Number(counted), notes.trim())); }
    catch (e) { toast((e as Error).message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="🔒 Close shift" size="sm" onClose={onClose}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-danger" onClick={close} disabled={busy}>Close shift &amp; print Z-report</button>
      </>}>
      {pending > 0 && <p className="note warn">{pending} offline sale(s) haven't uploaded yet — the shift can be closed once they have.</p>}
      <p className="muted mb-12">Count all the cash in your drawer and enter the total. The system compares it with what should be there.</p>
      <label className="field"><span>Counted cash — LKR *</span>
        <input className="big-input" type="number" min="0" step="0.01" autoFocus value={counted} onChange={e => setCounted(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void close(); }} /></label>
      <label className="field"><span>Notes</span><input value={notes} maxLength={200} placeholder="Optional" onChange={e => setNotes(e.target.value)} /></label>
    </Modal>
  );
}

export const zReport = (z: ClosedShift) => zReportText(z, usePos.getState().settings);

// ── Till setup (printer, drawer, scale, customer display) ────────────────────
export function TillSetupDialog({ onClose }: { onClose(): void }) {
  const [cfg, setCfg] = useState<TillConfig>(tillConfig());
  const [printers, setPrinters] = useState<PrinterInfo[] | null>(null);
  const [serialState, setSerialState] = useState('');
  const [scaleState, setScaleState] = useState(scaleConfigured() ? '✅ Set up' : '');
  const change = (c: Partial<TillConfig>) => setCfg(x => ({ ...x, ...c }));

  useEffect(() => { get<PrinterInfo[]>('/api/print/printers').then(setPrinters).catch(() => setPrinters([])); }, []);

  // Inside the JilMart desktop app: Windows printers for silent printing, version, updates
  const app = desktop();
  const [winPrinters, setWinPrinters] = useState<DesktopPrinter[] | null>(null);
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [update, setUpdate] = useState('');
  useEffect(() => {
    if (!app) return;
    app.printers().then(setWinPrinters).catch(() => setWinPrinters([]));
    app.info().then(setInfo).catch(() => {});
  }, [app]);
  const checkUpdates = async () => {
    setUpdate('Checking…');
    const r: UpdateStatus | null = await app!.checkForUpdates().catch(e => ({ status: 'error: ' + (e as Error).message }));
    setUpdate(!r ? '' : r.status === 'latest' ? `✅ Up to date (${r.version})` : r.status === 'downloading' ? `⬇ Downloading version ${r.version} — it installs when JilMart restarts`
      : r.status === 'ready' ? `✅ Version ${r.version} is ready — restart JilMart to install` : r.status === 'dev' ? 'Updates work in the installed app only' : r.status.replace(/^error: /, '⚠ '));
  };

  const save = () => { saveTill(cfg); toast('Till setup saved on this computer'); onClose(); };

  const connectPrinter = async () => {
    saveTill({ baud: cfg.baud });
    try { await connectSerialPrinter(); setSerialState('✅ Connected'); }
    catch (e) { if ((e as Error).name !== 'NotFoundError') toast((e as Error).message, 'error', 6000); }
  };
  const connectTheScale = async () => {
    saveTill({ scaleBaud: cfg.scaleBaud, scaleCmd: cfg.scaleCmd });
    try { await connectScale(); setScaleState('✅ Connected'); }
    catch (e) { if ((e as Error).name !== 'NotFoundError') toast((e as Error).message, 'error', 6000); }
  };

  const testPrint = async () => {
    saveTill(cfg);
    const st = usePos.getState().settings;
    const W = Number(st.printer_width) || 48;
    const text = [st.store_name || 'JilMart', '═'.repeat(W), 'PRINTER TEST', '═'.repeat(W),
      `Till    : ${cfg.name || '—'}`, `Mode    : ${cfg.mode}`, `Width   : ${W} characters`,
      `Time    : ${dateText()} ${timeText()}`, '─'.repeat(W), '1234567890'.repeat(Math.ceil(W / 10)).slice(0, W)].join('\n');
    if (directPrinting()) {
      try { await printDirect(text, { barcode: 'TEST-123' }); toast('Test page sent'); }
      catch (e) { toast('Printer: ' + (e as Error).message, 'error', 6000); }
    } else void printText(text);
  };

  const noSale = async () => {
    saveTill(cfg);
    const reason = window.prompt('Reason for opening the drawer (e.g. give change):');
    if (!reason?.trim()) return;
    try {
      const ok = await withApproval('A supervisor must approve opening the drawer without a sale.', approval =>
        post('/api/print/drawer', { reason, till: cfg.name, ...approval }));
      if (!ok) return;
      await openDrawer();
      toast('Drawer opened');
    } catch (e) { toast((e as Error).message, 'error', 6000); }
  };

  const openDisplay = () => {
    const w = window.open('/app/display', 'jm-customer-display', 'popup,width=1024,height=768');
    if (!w) toast('Allow pop-ups to open the customer display', 'warning');
    else toast('Drag the new window to the customer screen and press F11', 'info', 5000);
  };

  return (
    <Modal title="⚙ Till setup (this computer)" size="lg" onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Save</button></>}>
      <div className="grid-2">
        <label className="field"><span>Till name</span>
          <input value={cfg.name} maxLength={8} placeholder="e.g. T1" onChange={e => change({ name: e.target.value.toUpperCase() })} /></label>
        <label className="field"><span>Print receipts with</span>
          <select aria-label="Print receipts with" value={cfg.mode} onChange={e => change({ mode: e.target.value as TillConfig['mode'] })}>
            <option value="browser">{app ? 'Windows printer (silent)' : 'Windows printer (print window / silent)'}</option>
            <option value="network">Network printer (IP address)</option>
            <option value="serial">USB / COM printer (direct)</option>
          </select></label>
      </div>
      {cfg.mode === 'network' && (
        <label className="field"><span>Network printer</span>
          <select aria-label="Network printer" value={cfg.printerId} onChange={e => change({ printerId: e.target.value })}>
            <option value="">{printers === null ? 'Loading…' : printers.length ? 'Choose…' : 'No printers — an admin adds them in Settings → Printers'}</option>
            {printers?.map(p => <option key={p.id} value={p.id}>{p.name} ({p.host}:{p.port})</option>)}
          </select></label>
      )}
      {cfg.mode === 'serial' && (
        <div className="field"><span>USB / COM printer</span>
          <div className="row-inputs">
            <button className="btn btn-secondary btn-sm" onClick={connectPrinter}>🔌 Connect printer</button>
            <select value={cfg.baud} onChange={e => change({ baud: Number(e.target.value) })} aria-label="Printer speed (baud)">
              {[9600, 19200, 38400, 115200].map(b => <option key={b}>{b}</option>)}
            </select>
            <span className="muted small">{serialSupported() ? serialState : 'Needs the JilMart Till launcher'}</span>
          </div>
        </div>
      )}
      {cfg.mode === 'browser' && app && (
        <label className="field"><span>Windows printer</span>
          <select aria-label="Windows printer" value={cfg.windowsPrinter} onChange={e => change({ windowsPrinter: e.target.value })}>
            <option value="">{winPrinters === null ? 'Loading…' : 'Default printer'}</option>
            {winPrinters?.map(p => <option key={p.name} value={p.name}>{p.displayName}{p.isDefault ? ' (default)' : ''}</option>)}
          </select></label>
      )}
      {cfg.mode === 'browser' && <p className="note">{app
        ? 'Receipts print straight away, without the print window.'
        : 'Receipts print without the print window when the till is opened with the JilMart Till launcher.'}
        {' '}To open the cash drawer, turn on "Open cash drawer" in the printer's Windows driver.</p>}
      <div className="field"><span>Weighing scale (USB / COM, optional)</span>
        <div className="row-inputs">
          <button className="btn btn-secondary btn-sm" onClick={connectTheScale}>⚖ Connect scale</button>
          <select value={cfg.scaleBaud} onChange={e => change({ scaleBaud: Number(e.target.value) })} aria-label="Scale speed (baud)">
            {[2400, 4800, 9600, 19200].map(b => <option key={b}>{b}</option>)}
          </select>
          <select value={cfg.scaleCmd} onChange={e => change({ scaleCmd: e.target.value as TillConfig['scaleCmd'] })} aria-label="How to ask the scale">
            <option value="">Scale sends weight by itself</option><option value="W">Ask with "W"</option>
            <option value="P">Ask with "P"</option><option value="ENQ">Ask with ENQ</option>
          </select>
          <span className="muted small">{serialSupported() ? scaleState : 'Needs the JilMart Till launcher'}</span>
        </div>
      </div>
      <div className="checks">
        <label className="check"><input type="checkbox" checked={cfg.autoPrint} onChange={e => change({ autoPrint: e.target.checked })} /> Print the receipt automatically after each sale</label>
        <label className="check"><input type="checkbox" checked={cfg.drawerOnCash} onChange={e => change({ drawerOnCash: e.target.checked })} /> Open the cash drawer on cash sales</label>
      </div>
      <div className="row-inputs">
        <button className="btn btn-secondary btn-sm" onClick={testPrint}>🧾 Test print</button>
        <button className="btn btn-secondary btn-sm" onClick={noSale}>💰 Open drawer (no sale)</button>
        <button className="btn btn-secondary btn-sm" onClick={openDisplay}>🖥 Open customer display</button>
      </div>
      {app ? (
        <div className="muted small launcher row-inputs">
          <span className="grow">🖥 JilMart desktop app {info ? `${info.version} · ${info.mode === 'server' ? 'main computer (shop server)' : 'till'}` : ''}
            {update && <><br />{update}</>}</span>
          <button className="btn btn-secondary btn-sm" onClick={checkUpdates}>Check for updates</button>
          <button className="btn btn-secondary btn-sm" onClick={() => void app.openSettings()}>Desktop settings…</button>
        </div>
      ) : (
      <p className="muted small launcher">
        <strong>Set up a new till:</strong> on that computer, download the launcher and double-click it — the POS opens
        full-screen with silent printing, offline selling and USB devices. <a href="/till-launcher.bat" download>⬇ Till launcher</a> ·{' '}
        <a href="/till-launcher.bat?kiosk=1" download>⬇ Kiosk version</a>
      </p>)}
    </Modal>
  );
}

// ── Send the receipt by SMS / WhatsApp ───────────────────────────────────────
export function SendReceiptDialog({ txn, onClose }: { txn: Transaction; onClose(): void }) {
  const st = usePos(s => s.settings);
  const [phone, setPhone] = useState(txn.customer?.phone ?? '');
  const sms = !!st.sms_provider && st.sms_provider !== 'none';
  const send = async (channel: 'sms' | 'whatsapp') => {
    if (!phone.trim()) { toast('Enter the mobile number', 'warning'); return; }
    try {
      const r = await post<{ url?: string }>(`/api/notify/receipt/${txn.id}`, { phone: phone.trim(), channel });
      if (channel === 'whatsapp' && r.url) window.open(r.url, '_blank');
      else toast('Receipt sent by SMS');
      onClose();
    } catch (e) { toast((e as Error).message, 'error', 6000); }
  };
  return (
    <Modal title="📱 Send receipt" size="sm" onClose={onClose}
      footer={<>
        <button className="btn btn-secondary" onClick={() => send('whatsapp')}>💬 WhatsApp</button>
        {sms && <button className="btn btn-primary" onClick={() => send('sms')}>✉️ Send SMS</button>}
      </>}>
      <label className="field"><span>Customer's mobile number</span>
        <input className="big-input" type="tel" autoFocus value={phone} placeholder="07X XXX XXXX" onChange={e => setPhone(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void send(sms ? 'sms' : 'whatsapp'); }} /></label>
      <p className="muted small">{sms ? 'SMS is sent by the shop. WhatsApp opens on this computer for you to press Send.'
        : 'SMS is not set up (Settings → Messages & Payments). WhatsApp opens on this computer.'}</p>
    </Modal>
  );
}

// ── Add a product at the till (F2, supervisors) ──────────────────────────────
const CATEGORIES = ['General', 'Groceries', 'Beverages', 'Dairy', 'Bakery', 'Household', 'Personal Care', 'Produce', 'Snacks', 'Bags'];
const UNITS = ['pcs', 'kg', 'g', 'L', 'ml', 'pack', 'bag', 'bottle', 'can', 'loaf', 'bar'];

export function AddProductDialog({ barcode = '', onClose, onAdded }: { barcode?: string; onClose(): void; onAdded(p: Product | null): void }) {
  const [f, setF] = useState({ barcode, name: '', category: 'General', cost: '', retail: '', stock: '0', unit: 'pcs', threshold: '10' });
  const [addToCart, setAddToCart] = useState(true);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = async () => {
    if (!f.barcode.trim() || !f.name.trim() || f.cost === '' || f.retail === '') { toast('Barcode, name, cost and price are needed', 'warning'); return; }
    if (!(Number(f.retail) > 0)) { toast('Price must be above 0', 'warning'); return; }
    setBusy(true);
    try {
      const p = await post<Product>('/api/products', {
        barcode: f.barcode.trim(), name: f.name.trim(), category: f.category, unit: f.unit,
        cost_price: Number(f.cost), retail_price: Number(f.retail), stock_quantity: Number(f.stock) || 0,
        low_stock_threshold: Number(f.threshold) || 10, is_weighed: f.unit === 'kg' ? 1 : 0,
      });
      toast(`Product "${p.name}" added`);
      onAdded(addToCart ? p : null);
    } catch (e) { toast((e as Error).message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="📦 Add new product" size="lg" onClose={onClose}
      footer={<>
        <label className="check grow"><input type="checkbox" checked={addToCart} onChange={e => setAddToCart(e.target.checked)} /> Add to the cart after saving</label>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save} disabled={busy}>Save product</button>
      </>}>
      <div className="grid-2">
        <label className="field"><span>Barcode *</span>
          <div className="row-inputs">
            <input className="grow" value={f.barcode} onChange={set('barcode')} autoFocus={!barcode} />
            <button className="btn btn-secondary btn-sm" onClick={() => setF({ ...f, barcode: Date.now().toString().slice(-10) })} title="Make a barcode">🎲</button>
          </div></label>
        <label className="field"><span>Category</span>
          <select value={f.category} onChange={set('category')}>{CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></label>
        <label className="field span-2"><span>Product name *</span><input value={f.name} onChange={set('name')} autoFocus={!!barcode} /></label>
        <label className="field"><span>Cost price (LKR) *</span><input type="number" min="0" step="0.01" value={f.cost} onChange={set('cost')} /></label>
        <label className="field"><span>Selling price (LKR) *</span><input type="number" min="0" step="0.01" value={f.retail} onChange={set('retail')} /></label>
        <label className="field"><span>Stock</span><input type="number" min="0" value={f.stock} onChange={set('stock')} /></label>
        <label className="field"><span>Unit</span>
          <select value={f.unit} onChange={set('unit')}>{UNITS.map(u => <option key={u}>{u}</option>)}</select></label>
        <label className="field"><span>Low-stock level</span><input type="number" min="0" value={f.threshold} onChange={set('threshold')} /></label>
        {Number(f.retail) > 0 && Number(f.cost) > 0 && (
          <div className="field"><span>Margin</span><strong>{(((Number(f.retail) - Number(f.cost)) / Number(f.retail)) * 100).toFixed(1)}%</strong></div>
        )}
      </div>
    </Modal>
  );
}
