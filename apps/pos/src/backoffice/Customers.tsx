// Customers: details, loyalty points, recent purchases and credit accounts
// ("the book": credit limit, what they owe, payments, statement, reminders).
import { useCallback, useEffect, useState, useRef } from 'react';
import { get, post, put } from '../api/client';
import type { CreditAccount, Customer, LedgerRow } from '../api/types';
import { ReceivePaymentDialog } from '../checkout/dialogs';
import { DocDialog } from '../checkout/tillDialogs';
import { Modal } from '../components/Modal';
import { dateText, money, timeText } from '../lib/format';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { DataTable, PageHeader, Pill, Stat, Tabs, downloadCsv, errText, esc, printPage, todayIso, useCan, useServerEvents } from './common';

interface CustomerRow {
  id: number; name: string; phone: string; email: string | null; notes: string | null; is_active: number;
  points: number; visits: number; total_spent: number; last_visit: string | null; created_at: string;
  credit_limit: number; credit_balance: number; credit_days: number; account?: CreditAccount;
  consent_at?: string | null; marketing_ok?: number; sms_opt_out?: number; erased_at?: string | null;
}
interface Recent { receipt_number: string; created_at: string; total_amount: number; credit_amount: number; points_earned: number; points_redeemed: number; status: string }
interface Overview { total_owed: number; customers_owing: number; overdue_count: number; overdue_total: number; credit_customers: number }
type View = 'all' | 'owes';

const KIND: Record<LedgerRow['kind'], string> = { SALE: 'Bought on account', PAYMENT: 'Payment', REFUND: 'Returned goods', VOID: 'Sale cancelled', ADJUST: 'Adjustment' };
const METHOD: Record<string, string> = { CASH: 'cash', CARD: 'card', MOBILE: 'mobile' };
const ledgerText = (r: LedgerRow) => [KIND[r.kind] + (r.method ? ` (${METHOD[r.method]})` : ''), r.receipt_number || '', r.reference ? `ref ${r.reference}` : '', r.note || '']
  .filter(Boolean).join(' · ');

function OwesPill({ a }: { a?: CreditAccount }) {
  if (!a || a.balance <= 0) return null;
  if (a.overdue) return <Pill tone="red" title={`Owing for ${a.owing_days} days`}>Overdue · {a.owing_days}d</Pill>;
  if (a.limit > 0 && a.balance > a.limit) return <Pill tone="amber">Over limit</Pill>;
  return null;
}

export function Customers() {
  const [rows, setRows] = useState<CustomerRow[] | null>(null);
  const [q, setQ] = useState('');
  const [view, setView] = useState<View>('all');
  const [ov, setOv] = useState<Overview | null>(null);
  const [open, setOpen] = useState<number | 'new' | null>(null);

  const load = useCallback(async (term = q) => {
    try {
      const s = term.trim();
      setRows(await get<CustomerRow[]>(view === 'owes' ? '/api/customers?owes=1' : '/api/customers' + (s ? '?q=' + encodeURIComponent(s) : '?limit=500')));
      setOv(await get<Overview>('/api/customers/credit/overview'));
    } catch (e) { toast(errText(e), 'error'); }
  }, [q, view]);
  useEffect(() => { const t = setTimeout(() => void load(q), 250); return () => clearTimeout(t); }, [q, load]);
  useServerEvents(['sale'], () => { if (!open) void load(); }, 3000);

  const shown = view === 'owes' && q.trim()
    ? (rows || []).filter(c => (c.name + c.phone).toLowerCase().includes(q.trim().toLowerCase())) : rows || [];
  const pts = shown.reduce((s, c) => s + c.points, 0);

  return (
    <>
      <PageHeader title="Customers" sub={rows ? `${shown.length} customers shown · ${pts.toLocaleString()} points outstanding` : 'Loading…'}>
        <button className="btn btn-secondary" onClick={() => downloadCsv('jilmart-customers', [
          ['Name', 'Phone', 'Email', 'Points', 'Visits', 'Total spent', 'Credit limit', 'Owes', 'Owing since', 'Last visit', 'Joined'],
          ...shown.map(c => [c.name, c.phone, c.email, c.points, c.visits, c.total_spent, c.credit_limit, c.credit_balance,
            c.account?.owing_since ?? '', c.last_visit, c.created_at])])}>📥 Export CSV</button>
        <button className="btn btn-primary" onClick={() => setOpen('new')}>+ Add customer</button>
      </PageHeader>
      {ov && (ov.credit_customers > 0 || ov.customers_owing > 0) && (
        <div className="stats">
          <Stat label="Owed by customers" value={money(ov.total_owed)} meta={`${ov.customers_owing} customer${ov.customers_owing === 1 ? '' : 's'}`} />
          <Stat label="Overdue" value={money(ov.overdue_total)} meta={`${ov.overdue_count} customer${ov.overdue_count === 1 ? '' : 's'}`} tone={ov.overdue_count ? 'warn' : undefined} />
          <Stat label="Customers with credit" value={ov.credit_customers} />
        </div>
      )}
      <Tabs<View> value={view} onChange={setView} tabs={[['all', 'All customers'], ['owes', `📒 Owe money${ov?.customers_owing ? ` (${ov.customers_owing})` : ''}`]]} />
      <div className="filters">
        <input className="grow" value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 Search by name or phone…" aria-label="Search customers" />
      </div>
      <DataTable colSpan={8} loading={!rows} empty={view === 'owes' ? 'Nobody owes the shop anything 🎉' : 'No customers found'} head={
        <tr><th>Name</th><th>Phone</th><th className="num">Points</th><th className="num">Visits</th><th className="num">Owes</th><th className="num">Credit limit</th><th>Last visit</th><th /></tr>}>
        {shown.map(c => (
          <tr key={c.id} className={c.is_active ? '' : 'faded'}>
            <td className="strong">{c.name}</td><td className="mono">{c.phone}</td>
            <td className="num">⭐ {c.points.toLocaleString()}</td><td className="num">{c.visits}</td>
            <td className="num">{c.credit_balance > 0 ? <strong>{money(c.credit_balance)}</strong> : <span className="muted">—</span>} <OwesPill a={c.account} /></td>
            <td className="num">{c.credit_limit > 0 ? money(c.credit_limit) : <span className="muted">—</span>}</td>
            <td className="muted">{c.last_visit ? dateText(c.last_visit) : '—'}</td>
            <td className="row-actions"><button className="btn btn-secondary btn-xs" onClick={() => setOpen(c.id)} aria-label={'Open ' + c.name}>Open</button></td>
          </tr>
        ))}
      </DataTable>
      {open && <CustomerForm id={open === 'new' ? null : open} onClose={() => setOpen(null)} onSaved={() => void load()} />}
    </>
  );
}

function CustomerForm({ id, onClose, onSaved }: { id: number | null; onClose(): void; onSaved(): void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', notes: '', active: '1', limit: '0', days: '30' });
  const [priv, setPriv] = useState({ consent: false, offers: false, noSms: false });
  const isAdmin = useCan('admin');
  const notice = usePos(s => s.settings.privacy_notice);
  const [cust, setCust] = useState<CustomerRow | null>(null);
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[] | null>(null);
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const [sub, setSub] = useState<'none' | 'pay' | 'adjust' | 'statement'>('none');
  const [slip, setSlip] = useState<{ title: string; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const reload = useCallback(async () => {
    if (!id) return;
    try {
      const c = await get<CustomerRow & { recent: Recent[] }>(`/api/customers/${id}`);
      setCust(c);
      setF({ name: c.name, phone: c.phone, email: c.email || '', notes: c.notes || '', active: String(c.is_active),
             limit: String(c.credit_limit || 0), days: String(c.credit_days || 30) });
      setPriv({ consent: !!c.consent_at, offers: !!c.marketing_ok, noSms: !!c.sms_opt_out });
      setRecent(c.recent);
      const l = await get<{ rows: LedgerRow[] }>(`/api/customers/${id}/ledger`);
      setLedger(l.rows.slice(-50).reverse());
    } catch (e) { toast(errText(e), 'error'); closeRef.current(); }
  }, [id]);   // not onClose: a new onClose from the page behind must not reload (and wipe what is being typed)
  useEffect(() => { void reload(); }, [reload]);

  async function save() {
    const limit = Number(f.limit), days = Number(f.days);
    if (!(limit >= 0)) { toast('The credit limit cannot be negative', 'warning'); return; }
    if (!(days >= 1 && days <= 365)) { toast('Pay within must be 1–365 days', 'warning'); return; }
    if (!priv.consent && !id) { toast('Ask the customer if we may keep their details, then tick the box', 'warning'); return; }
    const body = { name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), notes: f.notes.trim(), is_active: Number(f.active),
                   credit_limit: limit, credit_days: days,
                   consent: priv.consent, marketing_ok: priv.offers && !priv.noSms ? 1 : 0, sms_opt_out: priv.noSms ? 1 : 0 };
    try {
      if (id) await put(`/api/customers/${id}`, body);
      else {
        const c = await post<{ id: number }>('/api/customers', body);
        if (limit > 0 || days !== 30 || priv.noSms) await put(`/api/customers/${c.id}`, { credit_limit: limit, credit_days: days, sms_opt_out: priv.noSms ? 1 : 0 });
      }
      toast('Customer saved');
      onSaved();
      onClose();
    } catch (e) { toast(errText(e), 'error', 5000); }
  }

  async function adjustPoints() {
    const n = Number(change);
    if (!n || !reason.trim()) { toast('Enter the points and a reason', 'warning'); return; }
    try {
      await post(`/api/customers/${id}/points`, { change: n, reason: reason.trim() });
      setChange(''); setReason('');
      toast('Points updated');
      void reload(); onSaved();
    } catch (e) { toast(errText(e), 'error'); }
  }

  async function remind() {
    if (!cust || !confirm(`Send ${cust.name} an SMS about the ${money(cust.credit_balance)} they owe?`)) return;
    try { await post(`/api/customers/${cust.id}/remind`); toast('Reminder SMS sent'); }
    catch (e) { toast(errText(e), 'error', 6000); }
  }

  async function exportData() {
    if (!cust) return;
    try {
      const data = await get<unknown>(`/api/customers/${cust.id}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `customer-data-${cust.phone}-${todayIso()}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      toast('Data file saved — give it to the customer');
    } catch (e) { toast(errText(e), 'error'); }
  }
  async function erase() {
    if (!cust) return;
    const why = window.prompt(`Erase ${cust.name}'s name, phone and points for good? Their sales stay, without their name.\n\nReason:`, 'Customer asked');
    if (!why?.trim()) return;
    try { await post(`/api/customers/${cust.id}/erase`, { reason: why.trim() }); toast('Personal data erased'); onSaved(); onClose(); }
    catch (e) { toast(errText(e), 'error', 6000); }
  }

  const a = cust?.account;
  return (
    <>
      <Modal title={id ? 'Customer' : 'Add customer'} size="lg" onClose={onClose} footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={() => void save()}>Save</button>
      </>}>
        <div className="grid-2">
          <label className="field">Name *<input value={f.name} onChange={set('name')} maxLength={80} autoFocus /></label>
          <label className="field">Phone *<input type="tel" value={f.phone} onChange={set('phone')} placeholder="0771234567" /></label>
          <label className="field">Email<input type="email" value={f.email} onChange={set('email')} /></label>
          <label className="field">Status<select value={f.active} onChange={set('active')}><option value="1">Active</option><option value="0">Inactive</option></select></label>
          <label className="field span-2">Notes<input value={f.notes} onChange={set('notes')} maxLength={200} /></label>
          <label className="field">Credit limit (LKR)<input type="number" min="0" step="100" value={f.limit} onChange={set('limit')} />
            <small className="muted">0 = can't buy on account. Above the limit needs a supervisor.</small></label>
          <label className="field">Pay within (days)<input type="number" min="1" max="365" value={f.days} onChange={set('days')} />
            <small className="muted">After this the balance shows as overdue.</small></label>
        </div>

        <fieldset className="tiers privacy">
          <legend>🔒 Privacy (PDPA)</legend>
          {notice && !id && <p className="muted small">{notice}</p>}
          {id && cust?.consent_at
            ? <p className="small">✅ Agreed we keep their details on {dateText(cust.consent_at)}</p>
            : <label className="check"><input type="checkbox" checked={priv.consent} onChange={e => setPriv({ ...priv, consent: e.target.checked })} />
              {id ? <>Agreement <strong>not recorded yet</strong> — tick when the customer agrees we keep their details</> : 'The customer agrees we keep their name and phone number *'}</label>}
          <label className="check"><input type="checkbox" checked={priv.offers && !priv.noSms} disabled={priv.noSms}
            onChange={e => setPriv({ ...priv, offers: e.target.checked })} /> OK to send them offers by SMS</label>
          <label className="check"><input type="checkbox" checked={priv.noSms} onChange={e => setPriv({ ...priv, noSms: e.target.checked })} />
            No SMS at all (no receipts, offers or reminders by SMS)</label>
          {id && cust && <div className="row-inputs">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void exportData()}>📄 Copy of their data</button>
            {isAdmin && <button type="button" className="btn btn-danger-soft btn-sm" onClick={() => void erase()}>🗑 Erase personal data</button>}
          </div>}
        </fieldset>

        {id && cust && a && <>
          <h3 className="section-title">📒 Credit account</h3>
          <div className="credit-summary">
            <div><span>Owes</span><strong className={a.overdue ? 'down' : ''}>{money(a.balance)}</strong></div>
            <div><span>Credit limit</span><strong>{a.limit > 0 ? money(a.limit) : '—'}</strong></div>
            <div><span>Can still buy</span><strong>{a.limit > 0 ? money(a.available) : '—'}</strong></div>
            <div><span>Owing since</span><strong>{a.owing_since ? <>{dateText(a.owing_since)} <OwesPill a={a} /></> : '—'}</strong></div>
          </div>
          <div className="row-inputs">
            <button className="btn btn-primary" onClick={() => setSub('pay')} disabled={a.balance <= 0}>💵 Receive payment</button>
            <button className="btn btn-secondary" onClick={() => setSub('adjust')}>± Adjust / opening balance</button>
            <button className="btn btn-secondary" onClick={() => setSub('statement')}>🖨️ Statement</button>
            <button className="btn btn-secondary" onClick={() => void remind()} disabled={a.balance <= 0}>✉️ SMS reminder</button>
          </div>
          <table className="mini-table">
            <thead><tr><th>Date</th><th>What</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
            <tbody>
              {ledger?.length ? ledger.map(r => (
                <tr key={r.id}>
                  <td className="nowrap">{dateText(r.created_at)} {timeText(r.created_at)}</td>
                  <td>{ledgerText(r)}</td>
                  <td className={'num ' + (r.amount < 0 ? 'up' : '')}>{r.amount > 0 ? '+' : '−'}{money(Math.abs(r.amount))}</td>
                  <td className="num">{money(r.balance_after)}</td>
                </tr>
              )) : <tr><td colSpan={4} className="empty-row">{ledger ? 'No credit activity yet' : 'Loading…'}</td></tr>}
            </tbody>
          </table>
        </>}

        {id && cust && <>
          <h3 className="section-title">Loyalty points: ⭐ {cust.points.toLocaleString()}</h3>
          <div className="row-inputs">
            <label className="field w-160">Add / remove points<input type="number" step="1" value={change} onChange={e => setChange(e.target.value)} placeholder="e.g. 50 or -20" /></label>
            <label className="field grow">Reason<input value={reason} onChange={e => setReason(e.target.value)} maxLength={100} placeholder="e.g. goodwill" /></label>
            <button className="btn btn-secondary field-btn" onClick={() => void adjustPoints()}>Apply</button>
          </div>
          <h3 className="section-title">Recent purchases</h3>
          <table className="mini-table">
            <thead><tr><th>Receipt</th><th>Date</th><th className="num">Total</th><th className="num">On account</th><th className="num">Points</th><th /></tr></thead>
            <tbody>
              {recent?.length ? recent.map(t => (
                <tr key={t.receipt_number}>
                  <td className="mono small">{t.receipt_number}</td><td>{dateText(t.created_at)} {timeText(t.created_at)}</td>
                  <td className="num">{money(t.total_amount)}</td>
                  <td className="num">{t.credit_amount > 0 ? money(t.credit_amount) : ''}</td>
                  <td className="num">{t.points_earned ? `+${t.points_earned}` : ''}{t.points_redeemed ? ` −${t.points_redeemed}` : ''}</td>
                  <td>{t.status !== 'COMPLETED' && <Pill tone="amber">{t.status.replace('_', ' ')}</Pill>}</td>
                </tr>
              )) : <tr><td colSpan={6} className="empty-row">{recent ? 'No purchases yet' : 'Loading…'}</td></tr>}
            </tbody>
          </table>
        </>}
      </Modal>

      {sub === 'pay' && cust && <ReceivePaymentDialog customer={cust as Customer} onClose={() => setSub('none')}
        onDone={s => { setSub('none'); setSlip(s); void reload(); onSaved(); }} />}
      {sub === 'adjust' && cust && <AdjustDialog customer={cust} onClose={() => setSub('none')} onDone={() => { setSub('none'); void reload(); onSaved(); }} />}
      {sub === 'statement' && cust && <StatementDialog customer={cust} onClose={() => setSub('none')} />}
      {slip && <DocDialog title={slip.title} text={slip.text} onDone={() => setSlip(null)} />}
    </>
  );
}

// Opening balance from the paper book, or a correction
function AdjustDialog({ customer, onClose, onDone }: { customer: CustomerRow; onClose(): void; onDone(): void }) {
  const [dir, setDir] = useState<'add' | 'take'>('add');
  const [amt, setAmt] = useState('');
  const [note, setNote] = useState('');
  const n = Number(amt) || 0;
  async function save() {
    if (!(n > 0) || !note.trim()) { toast('Enter the amount and a reason', 'warning'); return; }
    try {
      await post(`/api/customers/${customer.id}/credit-adjust`, { amount: dir === 'add' ? n : -n, note: note.trim() });
      toast('Account updated'); onDone();
    } catch (e) { toast(errText(e), 'error'); }
  }
  return (
    <Modal title={`± Adjust ${customer.name}'s account`} size="sm" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()}>Save</button>
    </>}>
      <p className="muted small">Use this to bring across what they already owe from the paper book, or to correct a mistake. Every change is kept in the audit log.</p>
      <label className="field">Change<select value={dir} onChange={e => setDir(e.target.value as 'add' | 'take')}>
        <option value="add">Add to what they owe (e.g. opening balance)</option><option value="take">Take off what they owe (e.g. correction)</option></select></label>
      <label className="field">Amount (LKR)<input type="number" min="0" step="0.01" value={amt} onChange={e => setAmt(e.target.value)} autoFocus /></label>
      <label className="field">Reason<input value={note} onChange={e => setNote(e.target.value)} maxLength={200} placeholder="e.g. Balance from the old book" /></label>
      <p className="muted small">Owes now {money(customer.credit_balance)} → after: <strong>{money(customer.credit_balance + (dir === 'add' ? n : -n))}</strong></p>
    </Modal>
  );
}

// A4 statement for a date range, ready to print or hand over
function StatementDialog({ customer, onClose }: { customer: CustomerRow; onClose(): void }) {
  const settings = usePos(s => s.settings);
  const first = todayIso().slice(0, 8) + '01';
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(todayIso());
  const [busy, setBusy] = useState(false);

  async function print() {
    setBusy(true);
    try {
      const s = await get<{ opening: number; closing: number; rows: LedgerRow[] }>(`/api/customers/${customer.id}/ledger?from=${from}&to=${to}`);
      const line = (r: LedgerRow) => `<tr><td>${esc(dateText(r.created_at))}</td><td>${esc(ledgerText(r))}</td>
        <td class="r">${r.amount > 0 ? esc(money(r.amount)) : ''}</td><td class="r">${r.amount < 0 ? esc(money(-r.amount)) : ''}</td><td class="r">${esc(money(r.balance_after))}</td></tr>`;
      printPage(`Statement ${customer.name}`, `
        <h1>Account statement</h1><div class="muted">${esc(dateText(from))} – ${esc(dateText(to))}</div>
        <div class="grid"><div><strong>${esc(settings.store_name || 'JilMart Supermarket')}</strong><br>${esc(settings.store_address)}<br>${esc(settings.store_phone)}</div>
          <div><strong>${esc(customer.name)}</strong><br>${esc(customer.phone)}<br>Credit limit: ${esc(customer.credit_limit > 0 ? money(customer.credit_limit) : '—')}</div></div>
        <table><thead><tr><th>Date</th><th>Details</th><th class="r">Bought</th><th class="r">Paid / credit</th><th class="r">Balance</th></tr></thead><tbody>
          <tr><td>${esc(dateText(from))}</td><td><em>Balance brought forward</em></td><td></td><td></td><td class="r">${esc(money(s.opening))}</td></tr>
          ${s.rows.map(line).join('')}
        </tbody><tfoot><tr><th colspan="4" class="r">Balance owed on ${esc(dateText(to))}</th><th class="r">${esc(money(s.closing))}</th></tr></tfoot></table>
        <p class="muted" style="margin-top:32px">Please settle your balance at the counter. Thank you for shopping with us.</p>`);
      onClose();
    } catch (e) { toast(errText(e), 'error'); }
    setBusy(false);
  }
  return (
    <Modal title={`🖨️ Statement for ${customer.name}`} size="sm" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void print()} disabled={busy}>🖨️ Print</button>
    </>}>
      <div className="grid-2">
        <label className="field">From<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
        <label className="field">To<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
      </div>
    </Modal>
  );
}
