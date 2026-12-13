// Loyalty customers: details, points and recent purchases.
import { useCallback, useEffect, useState } from 'react';
import { get, post, put } from '../api/client';
import { Modal } from '../components/Modal';
import { dateText, money, timeText } from '../lib/format';
import { toast } from '../store/ui';
import { DataTable, PageHeader, Pill, downloadCsv, errText, useServerEvents } from './common';

interface CustomerRow {
  id: number; name: string; phone: string; email: string | null; notes: string | null; is_active: number;
  points: number; visits: number; total_spent: number; last_visit: string | null; created_at: string;
}
interface Recent { receipt_number: string; created_at: string; total_amount: number; points_earned: number; points_redeemed: number; status: string }

export function Customers() {
  const [rows, setRows] = useState<CustomerRow[] | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | 'new' | null>(null);

  const load = useCallback(async (term = q) => {
    try {
      const s = term.trim();
      setRows(await get<CustomerRow[]>('/api/customers' + (s ? '?q=' + encodeURIComponent(s) : '?limit=500')));
    } catch (e) { toast(errText(e), 'error'); }
  }, [q]);
  useEffect(() => { const t = setTimeout(() => void load(q), 250); return () => clearTimeout(t); }, [q, load]);
  useServerEvents(['sale'], () => { if (!open) void load(); }, 3000);

  const pts = (rows || []).reduce((s, c) => s + c.points, 0);

  return (
    <>
      <PageHeader title="Customers" sub={rows ? `${rows.length} customers shown · ${pts.toLocaleString()} points outstanding` : 'Loading…'}>
        <button className="btn btn-secondary" onClick={() => downloadCsv('jilmart-customers', [
          ['Name', 'Phone', 'Email', 'Points', 'Visits', 'Total spent', 'Last visit', 'Joined'],
          ...(rows || []).map(c => [c.name, c.phone, c.email, c.points, c.visits, c.total_spent, c.last_visit, c.created_at])])}>📥 Export CSV</button>
        <button className="btn btn-primary" onClick={() => setOpen('new')}>+ Add customer</button>
      </PageHeader>
      <div className="filters">
        <input className="grow" value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 Search by name or phone…" aria-label="Search customers" />
      </div>
      <DataTable colSpan={7} loading={!rows} empty="No customers found" head={
        <tr><th>Name</th><th>Phone</th><th className="num">Points</th><th className="num">Visits</th><th className="num">Total spent</th><th>Last visit</th><th /></tr>}>
        {(rows || []).map(c => (
          <tr key={c.id} className={c.is_active ? '' : 'faded'}>
            <td className="strong">{c.name}</td><td className="mono">{c.phone}</td>
            <td className="num">⭐ {c.points.toLocaleString()}</td><td className="num">{c.visits}</td>
            <td className="num">{money(c.total_spent)}</td>
            <td className="muted">{c.last_visit ? dateText(c.last_visit) : '—'}</td>
            <td className="row-actions"><button className="btn btn-secondary btn-xs" onClick={() => setOpen(c.id)}>Open</button></td>
          </tr>
        ))}
      </DataTable>
      {open && <CustomerForm id={open === 'new' ? null : open} onClose={() => setOpen(null)} onSaved={() => void load()} />}
    </>
  );
}

function CustomerForm({ id, onClose, onSaved }: { id: number | null; onClose(): void; onSaved(): void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', notes: '', active: '1' });
  const [points, setPoints] = useState(0);
  const [recent, setRecent] = useState<Recent[] | null>(null);
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  useEffect(() => {
    if (!id) return;
    get<CustomerRow & { recent: Recent[] }>(`/api/customers/${id}`).then(c => {
      setF({ name: c.name, phone: c.phone, email: c.email || '', notes: c.notes || '', active: String(c.is_active) });
      setPoints(c.points);
      setRecent(c.recent);
    }).catch(e => { toast(errText(e), 'error'); onClose(); });
  }, [id, onClose]);

  async function save() {
    const body = { name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), notes: f.notes.trim(), is_active: Number(f.active) };
    try {
      if (id) await put(`/api/customers/${id}`, body); else await post('/api/customers', body);
      toast('Customer saved');
      onSaved();
      onClose();
    } catch (e) { toast(errText(e), 'error', 5000); }
  }

  async function adjust() {
    const n = Number(change);
    if (!n || !reason.trim()) { toast('Enter the points and a reason', 'warning'); return; }
    try {
      const c = await post<{ points: number }>(`/api/customers/${id}/points`, { change: n, reason: reason.trim() });
      setPoints(c.points); setChange(''); setReason('');
      toast('Points updated');
      onSaved();
    } catch (e) { toast(errText(e), 'error'); }
  }

  return (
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
      </div>
      {id && <>
        <h3 className="section-title">Loyalty points: ⭐ {points.toLocaleString()}</h3>
        <div className="row-inputs">
          <label className="field w-160">Add / remove points<input type="number" step="1" value={change} onChange={e => setChange(e.target.value)} placeholder="e.g. 50 or -20" /></label>
          <label className="field grow">Reason<input value={reason} onChange={e => setReason(e.target.value)} maxLength={100} placeholder="e.g. goodwill" /></label>
          <button className="btn btn-secondary field-btn" onClick={() => void adjust()}>Apply</button>
        </div>
        <h3 className="section-title">Recent purchases</h3>
        <table className="mini-table">
          <thead><tr><th>Receipt</th><th>Date</th><th className="num">Total</th><th className="num">Points</th><th /></tr></thead>
          <tbody>
            {recent?.length ? recent.map(t => (
              <tr key={t.receipt_number}>
                <td className="mono small">{t.receipt_number}</td><td>{dateText(t.created_at)} {timeText(t.created_at)}</td>
                <td className="num">{money(t.total_amount)}</td>
                <td className="num">{t.points_earned ? `+${t.points_earned}` : ''}{t.points_redeemed ? ` −${t.points_redeemed}` : ''}</td>
                <td>{t.status !== 'COMPLETED' && <Pill tone="amber">{t.status.replace('_', ' ')}</Pill>}</td>
              </tr>
            )) : <tr><td colSpan={5} className="empty-row">{recent ? 'No purchases yet' : 'Loading…'}</td></tr>}
          </tbody>
        </table>
      </>}
    </Modal>
  );
}
