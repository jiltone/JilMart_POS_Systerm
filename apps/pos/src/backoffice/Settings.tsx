// Shop settings (admin): store, users, quick keys, receipt, devices, SMS and
// payments, audit log, backups.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { del, get, post, put, session } from '../api/client';
import type { QuickKey, Role, Settings as SettingsMap, Transaction } from '../api/types';
import { Modal } from '../components/Modal';
import { dateText, timeText } from '../lib/format';
import { receiptText } from '../lib/receipt';
import { LankaQR } from '../lib/shared';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { Card, DataTable, PageHeader, Pill, Tabs, errText, todayIso } from './common';

type Tab = 'store' | 'cashiers' | 'quickkeys' | 'receipt' | 'devices' | 'messages' | 'audit' | 'backups';

export function Settings() {
  const [tab, setTab] = useState<Tab>('store');
  const [s, setS] = useState<SettingsMap | null>(null);
  const load = useCallback(() => get<SettingsMap>('/api/inventory/settings').then(setS).catch(e => toast(errText(e), 'error')), []);
  useEffect(() => { void load(); }, [load]);

  // Saves some settings, then refreshes this screen and the till's copy
  const save = useCallback(async (change: SettingsMap, done = 'Settings saved') => {
    try {
      await put('/api/inventory/settings', change);
      toast(done);
      await Promise.all([load(), usePos.getState().loadSettings()]);
      return true;
    } catch (e) { toast(errText(e), 'error', 5000); return false; }
  }, [load]);

  return (
    <>
      <PageHeader title="Settings" />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[['store', '🏪 Store'], ['cashiers', '👤 Users'], ['quickkeys', '⚡ Quick keys'], ['receipt', '🧾 Receipt'],
        ['devices', '🖨️ Printers & devices'], ['messages', '✉️ Messages & payments'], ['audit', '🕵️ Audit log'], ['backups', '💾 Backups']]} />
      {!s && ['store', 'receipt', 'devices', 'messages', 'backups'].includes(tab) ? <p className="muted">Loading…</p> : <>
        {tab === 'store' && s && <StoreTab s={s} save={save} />}
        {tab === 'receipt' && s && <ReceiptTab s={s} save={save} />}
        {tab === 'devices' && s && <DevicesTab s={s} save={save} />}
        {tab === 'messages' && s && <MessagesTab s={s} save={save} />}
        {tab === 'backups' && s && <BackupsTab s={s} save={save} />}
      </>}
      {tab === 'cashiers' && <UsersTab />}
      {tab === 'quickkeys' && <QuickKeysTab />}
      {tab === 'audit' && <AuditTab />}
    </>
  );
}

type Save = (change: SettingsMap, done?: string) => Promise<boolean>;

// A form over some setting keys, with defaults for keys never saved
function useForm(s: SettingsMap, defaults: SettingsMap) {
  const [f, setF] = useState<SettingsMap>(() => Object.fromEntries(Object.entries(defaults).map(([k, d]) => [k, s[k] ?? d])));
  const bind = (k: string) => ({ value: f[k] ?? '', onChange: (e: { target: { value: string } }) => setF(x => ({ ...x, [k]: e.target.value })) });
  return { f, setF, bind };
}

const Field = ({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) =>
  <label className={wide ? 'field span-2' : 'field'}>{label}{children}{hint && <small className="muted">{hint}</small>}</label>;

function StoreTab({ s, save }: { s: SettingsMap; save: Save }) {
  const { f, bind } = useForm(s, {
    store_name: '', store_address: '', store_phone: '', store_email: '', currency: 'LKR', tax_rate: '0', vat_number: '',
    max_cashier_discount: '10', allow_negative_stock: '0', require_shift: '1',
    loyalty_enabled: '1', loyalty_points_per_100: '1', loyalty_point_value: '1', loyalty_min_redeem: '100',
    scale_prefix: '20', scale_plu_digits: '5', scale_value: 'weight', scale_price_decimals: '0', expiry_warning_days: '30',
    voucher_valid_days: '365', label_layout: '3x8', attendance_enabled: '0', attendance_max_hours: '14',
    tin: '', invoice_branch_code: 'MAIN', privacy_notice: '', sms_optout_line: '1',
  });
  const per = Number(f.loyalty_points_per_100) || 0, val = Number(f.loyalty_point_value) || 0;
  const pts = Math.floor(5000 * per / 100);

  return <>
    <div className="grid-cards">
      <Card title="Store information">
        <div className="grid-2">
          <Field label="Store name" wide><input {...bind('store_name')} /></Field>
          <Field label="Address" wide><input {...bind('store_address')} /></Field>
          <Field label="Phone"><input {...bind('store_phone')} /></Field>
          <Field label="Email"><input type="email" {...bind('store_email')} /></Field>
          <Field label="Currency"><input {...bind('currency')} maxLength={5} /></Field>
          <Field label="VAT rate (%)" hint="Prices include VAT. 0 if not VAT registered (standard rate 18%)."><input type="number" min="0" max="100" step="0.01" {...bind('tax_rate')} /></Field>
          <Field label="VAT registration no." wide><input {...bind('vat_number')} /></Field>
          <Field label="TIN (9 digits)" hint="Taxpayer Identification Number — printed on tax invoices."><input {...bind('tin')} inputMode="numeric" maxLength={9} /></Field>
          <Field label="Tax invoice branch code" hint="The middle part of the invoice number, e.g. 26DEC_MAIN_15. Letters and numbers."><input {...bind('invoice_branch_code')} maxLength={15} /></Field>
        </div>
      </Card>
      <Card title="Till rules">
        <div className="grid-2">
          <Field label="Max cashier discount (%)" hint="Bigger discounts need a supervisor PIN."><input type="number" min="0" max="100" {...bind('max_cashier_discount')} /></Field>
          <Field label="Selling with no stock"><select {...bind('allow_negative_stock')}><option value="0">Block the sale</option><option value="1">Allow (stock goes below zero)</option></select></Field>
          <Field label="Shifts" wide><select {...bind('require_shift')}><option value="1">Cashiers must open a shift to sell</option><option value="0">Not required</option></select></Field>
        </div>
      </Card>
      <Card title="Loyalty points">
        <div className="grid-2">
          <Field label="Loyalty programme"><select {...bind('loyalty_enabled')}><option value="1">On</option><option value="0">Off</option></select></Field>
          <Field label="Points per LKR 100 spent"><input type="number" min="0" step="0.1" {...bind('loyalty_points_per_100')} /></Field>
          <Field label="Value of 1 point (LKR)"><input type="number" min="0" step="0.01" {...bind('loyalty_point_value')} /></Field>
          <Field label="Fewest points that can be used"><input type="number" min="0" {...bind('loyalty_min_redeem')} /></Field>
        </div>
        <p className="muted small">Example: a LKR 5,000 bill earns {pts} points (worth LKR {(pts * val).toFixed(2)}, {(per * val).toFixed(2)}% back).
          Customers can spend points once they have {Number(f.loyalty_min_redeem) || 0}.</p>
      </Card>
      <Card title="Customer privacy (PDPA)">
        <Field label="What customers are told when they sign up" wide>
          <textarea rows={3} {...bind('privacy_notice')} maxLength={400} aria-label="Privacy notice" /></Field>
        <Field label="Automatic SMS receipts"><select {...bind('sms_optout_line')}>
          <option value="1">End with "Stop SMS: tell us at the counter"</option><option value="0">No stop line</option></select></Field>
        <p className="muted small">New customers can only be saved after they agree. Each customer can say no to offers, or to all SMS.
          A supervisor can give a customer a copy of their data; the admin can erase it (their sales stay, without their name).</p>
      </Card>
      <Card title="Staff attendance (optional)">
        <div className="grid-2">
          <Field label="Staff attendance"><select {...bind('attendance_enabled')} aria-label="Staff attendance">
            <option value="0">Off — not used in this shop</option><option value="1">On — clock in / out on the login screen</option>
          </select></Field>
          <Field label="Missing clock-out after (hours)" hint="Someone still clocked in after this long forgot to clock out.">
            <input type="number" min="4" max="48" {...bind('attendance_max_hours')} /></Field>
        </div>
        <p className="muted small">When it is on, every user (add helpers who don't use the till in Users with a PIN) taps
          <strong> 🕒 Clock in / out</strong> on the login screen. Supervisors see hours in <strong>Attendance</strong>.</p>
      </Card>
      <Card title="Gift vouchers & shelf labels">
        <div className="grid-2">
          <Field label="Gift vouchers are valid for (days)" hint="0 = never expire"><input type="number" min="0" max="3650" {...bind('voucher_valid_days')} /></Field>
          <Field label="Shelf label size"><select {...bind('label_layout')}>
            <option value="3x8">Small — 24 per A4 sheet</option><option value="2x5">Large — 10 per A4 sheet</option><option value="4x10">Tiny — 40 per A4 sheet</option>
          </select></Field>
        </div>
      </Card>
      <Card title="Scale labels & expiry">
        <div className="grid-2">
          <Field label="Scale barcode starts with" hint="Labels from your label-printing scale, e.g. 20 PPPPP WWWWW C."><input {...bind('scale_prefix')} maxLength={3} inputMode="numeric" /></Field>
          <Field label="PLU digits"><select {...bind('scale_plu_digits')}><option>4</option><option>5</option><option>6</option></select></Field>
          <Field label="Label carries"><select {...bind('scale_value')}><option value="weight">Weight (grams)</option><option value="price">Price</option></select></Field>
          <Field label="Price decimals on label"><select {...bind('scale_price_decimals')}><option value="0">0 — whole rupees</option><option value="2">2 — rupees and cents</option></select></Field>
          <Field label="Warn about expiry (days ahead)"><input type="number" min="1" {...bind('expiry_warning_days')} /></Field>
        </div>
      </Card>
    </div>
    <div className="save-bar"><button className="btn btn-primary" onClick={() => void save({ ...f, scale_prefix: f.scale_prefix.replace(/\D/g, '') || '20' }, 'Store settings saved')}>Save store settings</button></div>
  </>;
}

// A made-up bill for the receipt preview
const SAMPLE: Transaction = {
  id: 0, receipt_number: 'RCP-20261213-0001', created_at: '2026-12-13 04:30:00', cashier_name: 'Mary', status: 'COMPLETED',
  subtotal: 2025, discount_applied: 0, total_amount: 1915, tax_amount: 0, payment_method: 'CASH',
  cash_given: 2000, change_given: 85, card_amount: 0, mobile_amount: 0, refunded_amount: 0,
  promo_savings: 110, points_earned: 0, points_redeemed: 0, points_value: 0, receipt_token: '',
  items: [
    { id: 1, name: 'Samba Rice 5kg', quantity: 2, price_at_sale: 780, discount_amount: 0, promo_discount: 0, promo_name: null },
    { id: 2, name: 'Coca-Cola 330ml', quantity: 3, price_at_sale: 110, discount_amount: 110, promo_discount: 110, promo_name: 'Buy 2 get 1' },
    { id: 3, name: 'Carrot 1kg', quantity: 0.5, price_at_sale: 160, discount_amount: 0, promo_discount: 0, promo_name: null, is_weighed: 1 },
  ],
};

function ReceiptTab({ s, save }: { s: SettingsMap; save: Save }) {
  const { f, bind } = useForm(s, { receipt_footer: '', printer_width: '48', low_stock_alert: '1' });
  const preview = useMemo(() => receiptText(SAMPLE, { ...s, ...f }), [s, f]);
  return (
    <div className="grid-cards">
      <Card title="Receipt">
        <Field label="Footer message" hint="Printed at the bottom of every receipt. Use new lines for more than one line.">
          <textarea rows={3} {...bind('receipt_footer')} /></Field>
        <Field label="Paper width"><select {...bind('printer_width')}>
          <option value="32">32 characters (58mm paper)</option><option value="48">48 characters (80mm paper)</option><option value="64">64 characters (wide)</option></select></Field>
        <Field label="Low-stock warnings on the till"><select {...bind('low_stock_alert')}><option value="1">On</option><option value="0">Off</option></select></Field>
        <button className="btn btn-primary" onClick={() => void save(f, 'Receipt settings saved')}>Save receipt settings</button>
      </Card>
      <Card title="Preview">
        <div className="receipt-paper"><pre>{preview}</pre></div>
        <p className="muted small">Store name, address and VAT come from the Store tab.</p>
      </Card>
    </div>
  );
}

interface NetPrinter { id?: string; name: string; host: string; port: number }

function DevicesTab({ s, save }: { s: SettingsMap; save: Save }) {
  const [printers, setPrinters] = useState<NetPrinter[]>(() => { try { return JSON.parse(s.printers || '[]'); } catch { return []; } });
  const [welcome, setWelcome] = useState(s.display_message || '');
  const edit = (i: number, k: keyof NetPrinter, v: string) => setPrinters(ps => ps.map((p, n) => n === i ? { ...p, [k]: k === 'port' ? Number(v) : v } : p));

  function savePrinters() {
    const slug = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'printer';
    const used = new Set<string>();
    const list = printers.filter(p => p.host.trim()).map(p => {
      let id = p.id || slug(p.name || p.host);
      while (used.has(id)) id += '-2';
      used.add(id);
      return { id, name: p.name.trim() || p.host.trim(), host: p.host.trim(), port: Number(p.port) || 9100 };
    });
    void save({ printers: JSON.stringify(list) }, 'Printers saved').then(ok => { if (ok) setPrinters(list); });
  }

  return <>
    <Card title="Network receipt printers" actions={<>
      <button className="btn btn-secondary btn-sm" onClick={() => setPrinters([...printers, { name: '', host: '', port: 9100 }])}>+ Add printer</button>
      <button className="btn btn-primary btn-sm" onClick={savePrinters}>Save</button></>}>
      <p className="muted small">Ethernet / Wi-Fi ESC/POS printers (usually port 9100). Each till picks its printer in <strong>⚙ Till</strong> on the checkout. USB printers don't need to be listed.</p>
      <table className="mini-table">
        <thead><tr><th>Name</th><th>IP address</th><th>Port</th><th /></tr></thead>
        <tbody>
          {printers.length ? printers.map((p, i) => (
            <tr key={i}>
              <td><input value={p.name} onChange={e => edit(i, 'name', e.target.value)} placeholder="e.g. Till 1 printer" aria-label="Printer name" /></td>
              <td><input value={p.host} onChange={e => edit(i, 'host', e.target.value)} placeholder="192.168.1.50" aria-label="Printer IP address" /></td>
              <td><input className="w-80" type="number" min="1" max="65535" value={p.port} onChange={e => edit(i, 'port', e.target.value)} aria-label="Printer port" /></td>
              <td><button className="icon-btn" onClick={() => setPrinters(printers.filter((_, n) => n !== i))} aria-label="Remove printer">✕</button></td>
            </tr>
          )) : <tr><td colSpan={4} className="empty-row">No network printers. Click "+ Add printer".</td></tr>}
        </tbody>
      </table>
    </Card>
    <Card title="Customer display">
      <div className="row-inputs">
        <label className="field grow">Welcome message<input value={welcome} onChange={e => setWelcome(e.target.value)} maxLength={120} placeholder="Welcome to JilMart!" /></label>
        <button className="btn btn-primary field-btn" onClick={() => void save({ display_message: welcome.trim() }, 'Customer display message saved')}>Save</button>
      </div>
      <p className="muted small">Shown on the customer-facing screen between sales. Open the display from <strong>⚙ Till</strong> on the checkout.</p>
    </Card>
    <Card title="Set up a till computer">
      <p className="small">Best: install the <strong>JilMart POS Windows app</strong> on every till and choose “Extra till”. Without the app, open this POS in Chrome or Edge,
        download the launcher and double-click it: <a href="/till-launcher.bat" download>⬇ Till launcher</a> · <a href="/till-launcher.bat?kiosk=1" download>⬇ Kiosk version</a></p>
    </Card>
  </>;
}

interface LogRow { created_at: string; kind: string; to_number: string; status: string; response?: string; message: string }

function MessagesTab({ s, save }: { s: SettingsMap; save: Save }) {
  const { f, bind } = useForm(s, {
    sms_provider: 'none', notify_sender_id: '', notify_user_id: '', sms_http_url: '', sms_auto_receipt: '0',
    owner_phone: '', daily_summary_time: '', public_url: '', lankaqr_payload: '', ai_enabled: '0',
  });
  const [key, setKey] = useState('');
  const [test, setTest] = useState('');
  const [status, setStatus] = useState('');
  const [ai, setAi] = useState<{ configured: boolean } | null>(null);
  const [log, setLog] = useState<LogRow[] | null>(null);
  const loadLog = useCallback(() => get<LogRow[]>('/api/notify/log').then(setLog).catch(() => setLog([])), []);
  useEffect(() => { void loadLog(); get<{ configured: boolean }>('/api/insights/ai-status').then(setAi).catch(() => {}); }, [loadLog]);

  const qr = f.lankaqr_payload.trim();
  const qrInfo = useMemo(() => {
    if (!qr) return null;
    try { return LankaQR.inspect(qr); } catch (e) { return { ok: false, merchant: '', city: '', problems: [errText(e)] }; }
  }, [qr]);

  async function saveAll() {
    if (qrInfo && !qrInfo.ok) { toast('Fix the LankaQR text first (or clear it)', 'warning'); return; }
    const url = f.public_url.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//.test(url)) { toast('The public address must start with https://', 'warning'); return; }
    const change: SettingsMap = { ...f, public_url: url, lankaqr_payload: qr, notify_sender_id: f.notify_sender_id.trim(), notify_user_id: f.notify_user_id.trim() };
    if (key.trim()) change.notify_api_key = key.trim();   // blank = keep the saved key
    if (await save(change, 'Saved')) setKey('');
  }
  async function run(label: string, fn: () => Promise<string>) {
    setStatus(label);
    try { setStatus(await fn()); } catch (e) { setStatus('❌ ' + errText(e)); }
    void loadLog();
  }

  return <>
    <Card title="SMS (e-receipts & owner summary)">
      <div className="grid-2">
        <Field label="SMS provider"><select {...bind('sms_provider')}><option value="none">Off</option><option value="notifylk">Notify.lk</option><option value="http">Other gateway (send-by-URL)</option></select></Field>
        {f.sms_provider === 'notifylk' && <>
          <Field label="Sender ID" hint="Your approved sender name (case sensitive). NotifyDEMO is for testing only."><input {...bind('notify_sender_id')} /></Field>
          <Field label="Notify.lk User ID"><input {...bind('notify_user_id')} /></Field>
          <Field label="Notify.lk API key" hint="From app.notify.lk → Settings → API Keys.">
            <input type="password" value={key} onChange={e => setKey(e.target.value)} autoComplete="off"
              placeholder={s.notify_api_key_set === '1' ? '•••••••• saved (leave blank to keep)' : ''} /></Field>
        </>}
        {f.sms_provider === 'http' && <Field label="Gateway URL" wide hint={<>{'{to}'} = 9477…, {'{to_local}'} = 077…, {'{message}'} = the text. Called with GET.</>}>
          <input {...bind('sms_http_url')} /></Field>}
        <Field label="Text receipts to loyalty customers"><select {...bind('sms_auto_receipt')}><option value="0">Only when the cashier presses Send</option><option value="1">Automatically after every sale</option></select></Field>
        <Field label="Owner's phone (daily summary)"><input type="tel" {...bind('owner_phone')} /></Field>
        <Field label="Send the daily summary at" hint="Leave empty to turn off."><input type="time" {...bind('daily_summary_time')} /></Field>
        <Field label="Public address of this POS (optional)" wide hint="If the POS can be reached from the internet (e.g. Cloudflare Tunnel), receipts get a link and a QR code.">
          <input {...bind('public_url')} placeholder="https://pos.example.lk" /></Field>
      </div>
      <div className="row-inputs">
        <button className="btn btn-primary" onClick={() => void saveAll()}>Save</button>
        <input type="tel" className="w-160" value={test} onChange={e => setTest(e.target.value)} placeholder="Test number" aria-label="Test number" />
        <button className="btn btn-secondary" onClick={() => {
          if (!test.trim()) { toast('Enter a number to send the test to', 'warning'); return; }
          void run('Sending…', async () => { await post('/api/notify/test', { phone: test.trim() }); return '✅ Test SMS sent'; });
        }}>Send test SMS</button>
        <button className="btn btn-secondary" onClick={() => void run('Checking…', async () => {
          const r = await get<{ provider: string; active: boolean; balance: number }>('/api/notify/status');
          return r.provider === 'notifylk' ? `Notify.lk: ${r.active ? 'active' : 'NOT active'} · balance LKR ${Number(r.balance).toFixed(2)}` : 'Balance check is only for Notify.lk';
        })}>Check balance</button>
        <button className="btn btn-secondary" onClick={() => void run('Sending…', async () => { await post('/api/notify/summary-now'); return '✅ Summary sent to the owner'; })}>Send summary now</button>
        <span className="muted small" role="status">{status}</span>
      </div>
    </Card>
    <Card title="LankaQR">
      <p className="muted small">Scan your bank's LankaQR sticker with any phone QR-scanner app, copy the text (it starts with <code>000201</code>) and paste it here.
        The till then shows a QR with the exact bill amount for Mobile payments. Remember to press Save above.</p>
      <textarea rows={3} className="mono" {...bind('lankaqr_payload')} placeholder="00020101021126…6304ABCD" aria-label="LankaQR text" />
      <div className="small">{!qrInfo ? <span className="muted">Not set — Mobile payments show no QR.</span> : <>
        {qrInfo.ok ? '✅ ' : '⚠ '}Merchant: <strong>{qrInfo.merchant || '?'}</strong>{qrInfo.city && `, ${qrInfo.city}`}
        {qrInfo.problems.map(p => <div key={p} className="down">{p}</div>)}</>}</div>
    </Card>
    <Card title="AI daily briefing (optional)">
      <div className="grid-2">
        <Field label="AI briefing on the owner view"><select {...bind('ai_enabled')}><option value="0">Off</option><option value="1">On</option></select></Field>
        <div className="field">Status<span className="small">{ai == null ? '…' : ai.configured ? '✅ API key found on the server' : '⚠ No ANTHROPIC_API_KEY on the server yet'}</span></div>
      </div>
      <p className="muted small">Uses Claude by Anthropic. Only shop totals and product names are sent — never customer names or phone numbers. Press Save above.</p>
    </Card>
    <Card title="Recent messages">
      <table className="mini-table">
        <thead><tr><th>When</th><th>Kind</th><th>To</th><th>Status</th><th>Message</th></tr></thead>
        <tbody>
          {log?.length ? log.slice(0, 30).map((r, i) => (
            <tr key={i}><td className="nowrap">{dateText(r.created_at)} {timeText(r.created_at)}</td><td>{r.kind}</td><td className="mono">{r.to_number}</td>
              <td>{r.status === 'sent' ? <Pill tone="green">sent</Pill> : <Pill tone="red" title={r.response}>failed</Pill>}</td>
              <td className="pre small">{r.message}</td></tr>
          )) : <tr><td colSpan={5} className="empty-row">{log ? 'No messages yet' : 'Loading…'}</td></tr>}
        </tbody>
      </table>
    </Card>
  </>;
}

interface UserRow { id: number; name: string; username: string; role: Role; is_active: number }

function UsersTab() {
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const load = useCallback(() => get<UserRow[]>('/api/inventory/cashiers').then(setRows).catch(e => toast(errText(e), 'error')), []);
  useEffect(() => { void load(); }, [load]);
  const tone = { admin: 'red', supervisor: 'amber', cashier: 'blue' } as const;
  return <>
    <div className="filters"><span className="muted grow">Everyone who can log in to the tills and the back office.</span>
      <button className="btn btn-primary" onClick={() => setEditing('new')}>+ Add user</button></div>
    <DataTable colSpan={5} loading={!rows} empty="No users" head={<tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th /></tr>}>
      {(rows || []).map(c => (
        <tr key={c.id} className={c.is_active ? '' : 'faded'}>
          <td className="strong"><span className="avatar sm">{c.name[0]?.toUpperCase()}</span> {c.name}</td>
          <td className="mono muted">{c.username}</td><td><Pill tone={tone[c.role]}>{c.role}</Pill></td>
          <td>{c.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="grey">Inactive</Pill>}</td>
          <td className="row-actions"><button className="btn btn-secondary btn-xs" onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>✏️ Edit</button></td>
        </tr>
      ))}
    </DataTable>
    {editing && <UserForm user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
  </>;
}

function UserForm({ user, onClose, onSaved }: { user: UserRow | null; onClose(): void; onSaved(): void }) {
  const [f, setF] = useState({ name: user?.name ?? '', username: user?.username ?? '', pin: '', role: user?.role ?? 'cashier', active: String(user?.is_active ?? 1) });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function save() {
    if (!f.name.trim() || !f.username.trim()) { toast('Name and username are needed', 'warning'); return; }
    if (!user && !f.pin) { toast('A PIN is needed for a new user', 'warning'); return; }
    if (f.pin && !/^\d{4}$/.test(f.pin)) { toast('The PIN must be exactly 4 digits', 'warning'); return; }
    try {
      if (user) await put(`/api/inventory/cashiers/${user.id}`, { name: f.name.trim(), role: f.role, is_active: Number(f.active), ...(f.pin ? { pin: f.pin } : {}) });
      else await post('/api/inventory/cashiers', { name: f.name.trim(), username: f.username.trim(), pin: f.pin, role: f.role });
      toast(user ? 'User updated' : 'User added');
      onSaved();
    } catch (e) { toast(errText(e), 'error'); }
  }
  return (
    <Modal title={user ? 'Edit user' : 'Add user'} size="sm" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()}>Save</button>
    </>}>
      <Field label="Full name *"><input value={f.name} onChange={set('name')} autoFocus /></Field>
      <Field label="Username *"><input value={f.username} onChange={set('username')} disabled={!!user} /></Field>
      <Field label={user ? 'New PIN (leave blank to keep)' : 'PIN *'} hint="4 digits">
        <input type="password" inputMode="numeric" maxLength={4} value={f.pin} onChange={set('pin')} autoComplete="new-password" /></Field>
      <Field label="Role"><select value={f.role} onChange={set('role')}><option value="cashier">Cashier</option><option value="supervisor">Supervisor</option><option value="admin">Admin</option></select></Field>
      {user && <Field label="Status"><select value={f.active} onChange={set('active')}><option value="1">Active</option><option value="0">Inactive</option></select></Field>}
    </Modal>
  );
}

function QuickKeysTab() {
  const [keys, setKeys] = useState<QuickKey[] | null>(null);
  const [removed, setRemoved] = useState<number[]>([]);
  const load = useCallback(() => get<QuickKey[]>('/api/inventory/quick-keys').then(k => { setKeys(k); setRemoved([]); }).catch(e => toast(errText(e), 'error')), []);
  useEffect(() => { void load(); }, [load]);
  const edit = (i: number, change: Partial<QuickKey>) => setKeys(ks => ks!.map((k, n) => n === i ? { ...k, ...change } : k));

  async function save() {
    try {
      for (const id of removed) await del(`/api/inventory/quick-keys/${id}`);
      await post('/api/inventory/quick-keys', { keys: keys!.map((k, i) => ({ ...k, position: i + 1 })) });
      toast('Quick keys saved — the tills update straight away');
      void load();
    } catch (e) { toast(errText(e), 'error'); }
  }

  return <>
    <div className="filters"><span className="muted grow">Big buttons on the checkout for items without a barcode. Price 0 = the cashier types the price.</span>
      <button className="btn btn-secondary" onClick={() => setKeys([...(keys || []), { id: 0, product_id: null, name: 'New key', price: 0, color: '#10b981', position: (keys?.length || 0) + 1 } as QuickKey])}>+ Add key</button>
      <button className="btn btn-primary" onClick={() => void save()} disabled={!keys}>Save</button></div>
    {!keys ? <p className="muted">Loading…</p> : <div className="qk-grid">
      {keys.map((k, i) => (
        <div key={k.id || `new-${i}`} className="qk-card">
          <div className="row-inputs">
            <input type="color" value={k.color} onChange={e => edit(i, { color: e.target.value })} aria-label="Button colour" className="color-input" />
            <input className="grow" value={k.name} onChange={e => edit(i, { name: e.target.value })} aria-label="Key name" />
            <button className="icon-btn" aria-label={`Remove ${k.name}`} onClick={() => { if (k.id) setRemoved([...removed, k.id]); setKeys(keys.filter((_, n) => n !== i)); }}>✕</button>
          </div>
          <label className="field">Price (LKR)<input type="number" min="0" step="0.01" value={k.price} onChange={e => edit(i, { price: Number(e.target.value) })} /></label>
          <div className="qk-preview" style={{ background: k.color }}>{k.name}<small>{k.price ? `LKR ${Number(k.price).toFixed(2)}` : 'enter price'}</small></div>
        </div>
      ))}
    </div>}
  </>;
}

const AUDIT: Record<string, string> = {
  LOGIN: '🔓 Login', LOGIN_FAILED: '⚠️ Wrong PIN', LOGOUT: '🔒 Logout', SHIFT_OPEN: '🟢 Shift opened', SHIFT_CLOSE: '🔴 Shift closed',
  SALE_VOIDED: '⛔ Sale voided', REFUND: '↩ Refund', DISCOUNT_APPROVED: '🏷️ Discount approved', PRODUCT_CREATE: '📦 Product added',
  PRODUCT_UPDATE: '✏️ Product changed', PRODUCT_DELETE: '🗑️ Product removed', STOCK_ADJUST: '📊 Stock adjusted', CASHIER_CREATE: '👤 User added',
  CASHIER_UPDATE: '👤 User changed', SETTINGS_UPDATE: '⚙️ Settings changed', QUICK_KEYS_UPDATE: '⚡ Quick keys changed', BACKUP: '💾 Backup', CLOUD_DOWNLOAD: '☁️ Cloud backup downloaded',
  AI_BRIEFING: '✨ AI briefing', BATCH_WRITE_OFF: '🗑️ Batch written off', CUSTOMER_CREATE: '👥 Customer added', CUSTOMER_UPDATE: '👥 Customer changed',
  DRAWER_OPEN: '💵 Drawer opened (no sale)', OFFLINE_SALE_SYNCED: '📴 Offline sale uploaded', PACK_CREATE: '📦 Pack barcode added',
  PACK_DELETE: '📦 Pack barcode removed', POINTS_ADJUST: '⭐ Points changed', CREDIT_PAYMENT: '📒 Account payment', CREDIT_ADJUST: '📒 Account adjusted', CREDIT_LIMIT: '📒 Credit limit changed', CREDIT_OVER_LIMIT: '📒 Over credit limit (approved)', CREDIT_REMINDER: '📒 Reminder SMS sent', PO_CANCELLED: '🚚 Order cancelled', PO_CREATE: '🚚 Order created',
  SUPPLIER_RETURN: '↩ Goods returned to supplier', SUPPLIER_RETURN_CREDITED: '↩ Supplier return settled',
  TAX_INVOICE: '🏛 Tax invoice made', CUSTOMER_PRIVACY: '🔒 Customer privacy choices changed', CUSTOMER_EXPORT: '🔒 Customer data copied', CUSTOMER_ERASE: '🔒 Customer data erased',
  ATTENDANCE_ADD: '🕒 Attendance added by hand', ATTENDANCE_EDIT: '🕒 Attendance fixed', ATTENDANCE_DELETE: '🕒 Attendance deleted', CLOCK_FAILED: '🕒 Clock-in: wrong PIN',
  VOUCHER_ISSUE: '🎁 Gift voucher made', VOUCHER_CANCEL: '🎁 Gift voucher cancelled',
  PO_ORDERED: '🚚 Order sent', PO_RECEIVED: '🚚 Goods received', PROMO_CREATE: '🏷️ Promotion added', PROMO_DELETE: '🏷️ Promotion deleted',
  PROMO_UPDATE: '🏷️ Promotion changed', RECEIPT_WHATSAPP: '📱 Receipt sent', SUPPLIER_CREATE: '🏭 Supplier added', SUPPLIER_UPDATE: '🏭 Supplier changed',
};

function AuditTab() {
  const [date, setDate] = useState(todayIso());
  const [rows, setRows] = useState<{ created_at: string; cashier_name: string; action: string; details: string }[] | null>(null);
  useEffect(() => { setRows(null); get('/api/admin/audit?date=' + date).then(setRows).catch(e => { toast(errText(e), 'error'); setRows([]); }); }, [date]);
  return <>
    <div className="filters"><label className="field inline">Day<input type="date" value={date} max={todayIso()} onChange={e => setDate(e.target.value || todayIso())} /></label>
      <span className="muted">Who did what — logins, refunds, voids, price and stock changes.</span></div>
    <DataTable colSpan={4} loading={!rows} empty="Nothing recorded on this day" head={<tr><th>Time</th><th>User</th><th>Action</th><th>Details</th></tr>}>
      {(rows || []).map((r, i) => <tr key={i}><td className="muted nowrap">{timeText(r.created_at)}</td><td>{r.cashier_name || '—'}</td>
        <td className="nowrap">{AUDIT[r.action] || r.action}</td><td className="mono small muted wrap">{r.details}</td></tr>)}
    </DataTable>
  </>;
}

interface CloudState {
  enabled: boolean; configured: boolean; stale: boolean;
  last_ok_at: string | null; last_file: string | null; last_size: number | null;
  last_error: string | null; last_fail_at: string | null;
  files: { file: string; size: number; created_at: string }[]; list_error: string | null;
}
const kb = (n: number) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const when = (iso: string) => `${dateText(iso)} ${timeText(iso)}`;

function BackupsTab({ s, save }: { s: SettingsMap; save: Save }) {
  const [data, setData] = useState<{ dir: string; backups: { file: string; created_at: string; size: number }[] } | null>(null);
  const [cloud, setCloud] = useState<CloudState | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    get('/api/admin/backups').then(setData).catch(e => toast(errText(e), 'error'));
    get<CloudState>('/api/admin/cloud').then(setCloud).catch(e => toast(errText(e), 'error'));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function now() {
    setBusy('backup');
    try {
      const r = await post<{ file: string; cloud: { ok: boolean; error?: string } | null }>('/api/admin/backups');
      if (r.cloud && !r.cloud.ok) toast('Saved on this computer, but the cloud upload failed: ' + r.cloud.error, 'error', 8000);
      else toast(r.cloud ? 'Backup saved here and in the cloud ☁️' : 'Backup saved: ' + r.file);
      load();
    } catch (e) { toast(errText(e), 'error'); }
    setBusy('');
  }

  return <>
    <CloudCard s={s} save={save} cloud={cloud} reload={load} />
    <Card title="On this computer" actions={<button className="btn btn-primary" onClick={() => void now()} disabled={!!busy}>
      {busy === 'backup' ? 'Backing up…' : '💾 Back up now'}</button>}>
      <p className="muted small">A backup is made automatically every day and kept for 30 days. Folder: <code>{data?.dir || '…'}</code></p>
      <DataTable colSpan={3} loading={!data} empty="No backups yet" head={<tr><th>File</th><th>Made</th><th className="num">Size</th></tr>}>
        {(data?.backups || []).map(b => <tr key={b.file}><td className="mono small">{b.file}</td><td>{when(b.created_at)}</td>
          <td className="num">{kb(b.size)}</td></tr>)}
      </DataTable>
    </Card>
  </>;
}

function CloudCard({ s, save, cloud, reload }: { s: SettingsMap; save: Save; cloud: CloudState | null; reload: () => void }) {
  const { f, setF, bind } = useForm(s, { cloud_enabled: '0', cloud_endpoint: '', cloud_region: '', cloud_bucket: '', cloud_folder: 'jilmart', cloud_access_key: '', cloud_keep_days: '30' });
  const [secret, setSecret] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const hasSecret = s.cloud_secret_key_set === '1', hasPw = s.cloud_password_set === '1';

  async function saveCloud(): Promise<boolean> {
    let endpoint = f.cloud_endpoint.trim().replace(/\/+$/, '');
    const bucket = f.cloud_bucket.trim();
    if (bucket && endpoint.toLowerCase().endsWith('/' + bucket.toLowerCase())) {   // Cloudflare shows it with the bucket on the end
      endpoint = endpoint.slice(0, -(bucket.length + 1)).replace(/\/+$/, '');
      setF(x => ({ ...x, cloud_endpoint: endpoint }));
    }
    if (endpoint && !/^https:\/\//.test(endpoint)) { toast('The endpoint must start with https://', 'warning'); return false; }
    if (pw || pw2) {
      if (pw.length < 10) { toast('Use a backup password of at least 10 characters', 'warning'); return false; }
      if (pw !== pw2) { toast('The two backup passwords are different', 'warning'); return false; }
      if (hasPw && !confirm('Change the backup password? Backups already in the cloud still need the OLD password to open.')) return false;
    }
    if (f.cloud_enabled === '1' && (!endpoint || !f.cloud_bucket.trim() || !f.cloud_access_key.trim() || !(secret || hasSecret) || !(pw || hasPw))) {
      toast('Fill in every box (endpoint, bucket, both keys and the backup password) before turning it on', 'warning'); return false;
    }
    const change: SettingsMap = { ...f, cloud_endpoint: endpoint, cloud_bucket: f.cloud_bucket.trim(), cloud_access_key: f.cloud_access_key.trim(),
      cloud_region: f.cloud_region.trim(), cloud_folder: f.cloud_folder.trim() || 'jilmart' };
    if (secret.trim()) change.cloud_secret_key = secret.trim();
    if (pw) change.cloud_password = pw;
    const ok = await save(change, 'Cloud backup settings saved');
    if (ok) { setSecret(''); setPw(''); setPw2(''); setTimeout(reload, 1500); }
    return ok;
  }
  async function test() {
    setBusy(true); setMsg('Testing… (writes, reads and deletes a small test file)');
    try {
      if (await saveCloud()) { await post('/api/admin/cloud/test'); setMsg('✅ Connected. Backups can be saved and read back.'); }
      else setMsg('');
    } catch (e) { setMsg('❌ ' + errText(e)); }
    setBusy(false);
  }
  async function download(file: string) {
    try {
      const r = await fetch('/api/admin/cloud/download?file=' + encodeURIComponent(file), { headers: { Authorization: 'Bearer ' + session.token() } });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Download failed');
      const url = URL.createObjectURL(await r.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: file.replace(/\.jmb$/, '') });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { toast(errText(e), 'error', 6000); }
  }

  const st = cloud;
  const pill = !st ? null
    : !st.enabled ? <Pill tone="grey">Off</Pill>
    : st.stale ? <Pill tone="red">⚠️ Not working</Pill>
    : <Pill tone="green">✅ Working</Pill>;

  return <Card title={<>☁️ Cloud backup {pill}</>}>
    {st?.enabled && <p className={st.stale ? 'note bad' : 'muted small'}>
      {st.last_ok_at ? <>Last cloud backup: <b>{when(st.last_ok_at)}</b>{st.last_size ? ` (${kb(st.last_size)})` : ''}. </> : 'No cloud backup yet. '}
      {st.last_error && st.last_fail_at && (!st.last_ok_at || st.last_fail_at > st.last_ok_at) && <>Last try failed: {st.last_error}</>}
    </p>}
    <p className="muted small">Every daily backup is also locked with your backup password and sent to cloud storage, so a fire, theft or broken disk can't lose the shop's data.
      Works with Cloudflare R2, Backblaze B2, AWS S3 or Wasabi (Cloudflare R2 and Backblaze B2 are free up to 10 GB).</p>
    <div className="grid-2">
      <Field label="Cloud backup"><select {...bind('cloud_enabled')}><option value="0">Off</option><option value="1">On: upload every backup</option></select></Field>
      <Field label="Keep cloud backups for (days)" hint="At least the newest 7 are always kept."><input type="number" min="7" {...bind('cloud_keep_days')} /></Field>
      <Field label="Endpoint (S3 address)" wide hint={<>Without the bucket name on the end. R2: https://&lt;account-id&gt;.r2.cloudflarestorage.com · B2: https://s3.&lt;region&gt;.backblazeb2.com</>}>
        <input {...bind('cloud_endpoint')} placeholder="https://…" /></Field>
      <Field label="Bucket name"><input {...bind('cloud_bucket')} /></Field>
      <Field label="Folder in the bucket" hint="Use a different folder for each shop."><input {...bind('cloud_folder')} /></Field>
      <Field label="Access key ID"><input {...bind('cloud_access_key')} autoComplete="off" /></Field>
      <Field label="Secret access key"><input type="password" value={secret} onChange={e => setSecret(e.target.value)} autoComplete="new-password"
        placeholder={hasSecret ? '•••••••• saved (leave blank to keep)' : ''} /></Field>
      <Field label="Region" hint="Leave blank: worked out from the endpoint (R2 uses auto)."><input {...bind('cloud_region')} placeholder="auto" /></Field>
      <span />
      <Field label="Backup password" hint="Locks every backup. Write it down and keep it somewhere safe outside the shop: without it the backups can't be opened, by anyone.">
        <input type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="new-password" placeholder={hasPw ? '•••••••• saved (leave blank to keep)' : 'At least 10 characters'} /></Field>
      <Field label="Backup password again"><input type="password" value={pw2} onChange={e => setPw2(e.target.value)} autoComplete="new-password" /></Field>
    </div>
    <div className="row-inputs">
      {msg && <span className="grow small">{msg}</span>}
      <button className="btn btn-secondary" onClick={() => void test()} disabled={busy}>🔌 Save & test connection</button>
      <button className="btn btn-primary" onClick={() => void saveCloud()} disabled={busy}>Save</button>
    </div>
    {st?.configured && <>
      <h3 className="sub-head">Backups in the cloud</h3>
      {st.list_error ? <p className="note bad">Couldn't read the cloud list: {st.list_error}</p>
        : <DataTable colSpan={4} empty="Nothing in the cloud yet" head={<tr><th>File</th><th>Uploaded</th><th className="num">Size</th><th /></tr>}>
          {st.files.map(b => <tr key={b.file}><td className="mono small">{b.file}</td><td>{b.created_at ? when(b.created_at) : '—'}</td><td className="num">{kb(b.size)}</td>
            <td className="num"><button className="btn btn-secondary btn-sm" onClick={() => void download(b.file)} aria-label={'Download ' + b.file}>⬇ Download</button></td></tr>)}
        </DataTable>}
      <p className="muted small">To restore: download a backup (it is unlocked for you), then in the JilMart POS app press Ctrl+Shift+S →
        Main computer → Use existing data… and pick the downloaded file.</p>
    </>}
  </Card>;
}
