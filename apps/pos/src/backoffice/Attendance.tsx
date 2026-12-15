// Staff attendance: who is in now, hours per person for any dates, every
// clock-in / out, and corrections (a reason is always kept and logged).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { del, get, post, put } from '../api/client';
import { Modal } from '../components/Modal';
import { dateText, timeText, toDate } from '../lib/format';
import { hoursText } from '../screens/Login';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { Card, DataTable, PageHeader, Pill, Stat, downloadCsv, errText, esc, isoDate, printPage, useCan, useServerEvents } from './common';

interface Row {
  id: number; cashier_id: number; name: string; clock_in: string; clock_out: string | null; minutes: number; day: string;
  forgot: number; source: 'PIN' | 'MANUAL'; note: string | null; edited_by_name: string | null; edited_at: string | null;
}
interface Person { cashier_id: number; name: string; days: number; minutes: number; open: number; forgot: number; shift_minutes: number }
interface Data { from: string; to: string; max_hours: number; rows: Row[]; summary: Person[]; in_now: { id: number; name: string; clock_in: string; minutes: number }[]; forgotten: number }
interface Staff { id: number; name: string }

// datetime-local input <-> the server's UTC "YYYY-MM-DD HH:MM:SS"
const toLocalInput = (utc: string | null) => {
  if (!utc) return '';
  const d = toDate(utc);
  return `${isoDate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const toUtc = (local: string) => (local ? new Date(local).toISOString().slice(0, 19).replace('T', ' ') : '');
const weekStart = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDate(d); };   // Monday

export function Attendance() {
  const isAdmin = useCan('admin');
  const st = usePos(s => s.settings);
  const [from, setFrom] = useState(weekStart());
  const [to, setTo] = useState(isoDate());
  const [who, setWho] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [editing, setEditing] = useState<Row | 'new' | null>(null);

  const load = useCallback(() => get<Data>(`/api/attendance?from=${from}&to=${to}${who ? '&cashier_id=' + who : ''}`)
    .then(setData).catch(e => toast(errText(e), 'error')), [from, to, who]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { get<Staff[]>('/api/auth/users').then(setStaff).catch(() => {}); }, []);
  useServerEvents(['attendance'], () => { if (!editing) void load(); });

  const total = useMemo(() => (data?.summary || []).reduce((s, p) => s + p.minutes, 0), [data]);
  const presets: [string, () => [string, string]][] = [
    ['Today', () => [isoDate(), isoDate()]],
    ['This week', () => [weekStart(), isoDate()]],
    ['This month', () => { const d = new Date(); return [isoDate(new Date(d.getFullYear(), d.getMonth(), 1)), isoDate()]; }],
    ['Last month', () => { const d = new Date(); return [isoDate(new Date(d.getFullYear(), d.getMonth() - 1, 1)), isoDate(new Date(d.getFullYear(), d.getMonth(), 0))]; }],
  ];

  function exportCsv() {
    downloadCsv(`jilmart-attendance-${from}-to-${to}`, [
      ['Name', 'Date', 'Clock in', 'Clock out', 'Hours', 'Added / changed by', 'Note'],
      ...(data?.rows || []).slice().reverse().map(r => [r.name, r.day, timeText(r.clock_in), r.clock_out ? timeText(r.clock_out) : (r.forgot ? 'MISSING' : 'still in'),
        r.forgot ? '' : (r.minutes / 60).toFixed(2), r.edited_by_name || '', r.note || '']),
    ]);
  }
  function print() {
    if (!data) return;
    printPage('Staff hours', `<h1>Staff hours</h1>
      <div class="muted">${esc(st.store_name || 'JilMart Supermarket')} · ${esc(dateText(from + 'T00:00'))} – ${esc(dateText(to + 'T00:00'))}</div>
      <table><thead><tr><th>Name</th><th class="r">Days</th><th class="r">Hours</th><th class="r">Till shifts</th><th>Missing clock-outs</th><th>Signature</th></tr></thead><tbody>
      ${data.summary.map(p => `<tr><td>${esc(p.name)}</td><td class="r">${p.days}</td><td class="r">${esc(hoursText(p.minutes))}</td>
        <td class="r">${esc(hoursText(p.shift_minutes))}</td><td>${p.forgot || ''}</td><td style="width:30%"></td></tr>`).join('')}
      <tr><td><strong>Total</strong></td><td></td><td class="r"><strong>${esc(hoursText(total))}</strong></td><td></td><td></td><td></td></tr></tbody></table>`);
  }

  return <>
    <PageHeader title="Staff attendance" sub="Staff clock in and out on the login screen with their PIN.">
      <button className="btn btn-secondary" onClick={print} disabled={!data}>🖨 Print hours</button>
      <button className="btn btn-secondary" onClick={exportCsv} disabled={!data}>📥 Export CSV</button>
      <button className="btn btn-primary" onClick={() => setEditing('new')}>+ Add by hand</button>
    </PageHeader>

    <div className="stats">
      <Stat label="In now" value={data?.in_now.length ?? '…'} meta={data?.in_now.map(p => `${p.name} (since ${timeText(p.clock_in)})`).join(', ') || 'Nobody is clocked in'} />
      <Stat label="Hours in this period" value={hoursText(total)} meta={`${data?.summary.length ?? 0} ${data?.summary.length === 1 ? "person" : "people"}`} />
      <Stat label="Missing clock-outs" value={data?.forgotten ?? '…'} tone={data?.forgotten ? 'warn' : undefined}
        meta={data?.forgotten ? `Open more than ${data.max_hours} h — fix them below` : 'None'} />
    </div>

    <div className="filters">
      <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} aria-label="From" />
      <input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} aria-label="To" />
      {presets.map(([label, f]) => <button key={label} className="btn btn-secondary btn-sm" onClick={() => { const [a, b] = f(); setFrom(a); setTo(b); }}>{label}</button>)}
      <select value={who} onChange={e => setWho(e.target.value)} aria-label="Person">
        <option value="">Everyone</option>{staff.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
    </div>

    <Card title="Hours per person">
      <table className="mini-table">
        <thead><tr><th>Name</th><th className="num">Days</th><th className="num">Hours</th><th className="num" title="Time with a till shift open">Till shifts</th><th /></tr></thead>
        <tbody>{data?.summary.length ? data.summary.map(p => (
          <tr key={p.cashier_id}><td className="strong">{p.name}</td><td className="num">{p.days}</td><td className="num strong">{hoursText(p.minutes)}</td>
            <td className="num muted">{p.shift_minutes ? hoursText(p.shift_minutes) : '—'}</td>
            <td>{p.open > 0 && <Pill tone="green">in now</Pill>} {p.forgot > 0 && <Pill tone="amber">{p.forgot} missing clock-out</Pill>}</td></tr>
        )) : <tr><td colSpan={5} className="empty-row">{data ? 'Nobody clocked in during these days' : 'Loading…'}</td></tr>}</tbody>
      </table>
    </Card>

    <DataTable colSpan={7} loading={!data} empty="No clock-ins in these days" head={
      <tr><th>Name</th><th>Date</th><th>In</th><th>Out</th><th className="num">Hours</th><th>Note</th><th /></tr>}>
      {(data?.rows || []).map(r => (
        <tr key={r.id} className={r.forgot ? 'row-warn' : ''}>
          <td className="strong">{r.name}</td><td>{dateText(r.clock_in)}</td><td>{timeText(r.clock_in)}</td>
          <td>{r.clock_out ? timeText(r.clock_out) : r.forgot ? <Pill tone="amber">missing</Pill> : <Pill tone="green">still in</Pill>}</td>
          <td className="num">{r.forgot ? '—' : hoursText(r.minutes)}</td>
          <td className="small">{r.source === 'MANUAL' && <Pill tone="blue">by hand</Pill>} {r.note}
            {r.edited_by_name && <div className="muted">changed by {r.edited_by_name}</div>}</td>
          <td className="row-actions">
            <button className="btn btn-secondary btn-xs" aria-label={`Fix ${r.name} ${dateText(r.clock_in)}`} onClick={() => setEditing(r)}>{r.forgot ? 'Fix' : '✏️'}</button>
            {isAdmin && <DeleteBtn row={r} onDone={load} />}
          </td>
        </tr>
      ))}
    </DataTable>

    {editing && <EditRecord row={editing === 'new' ? null : editing} staff={staff} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); void load(); }} />}
  </>;
}

function DeleteBtn({ row, onDone }: { row: Row; onDone(): void }) {
  return <button className="btn btn-danger-soft btn-xs" aria-label={`Delete ${row.name} ${dateText(row.clock_in)}`} onClick={async () => {
    const reason = window.prompt(`Delete ${row.name}'s record of ${dateText(row.clock_in)}? Give a reason:`);
    if (!reason?.trim()) return;
    try { await del(`/api/attendance/${row.id}?reason=${encodeURIComponent(reason.trim())}`); toast('Record deleted'); onDone(); }
    catch (e) { toast(errText(e), 'error'); }
  }}>🗑</button>;
}

function EditRecord({ row, staff, onClose, onSaved }: { row: Row | null; staff: Staff[]; onClose(): void; onSaved(): void }) {
  const [person, setPerson] = useState(String(row?.cashier_id ?? staff[0]?.id ?? ''));
  const [inAt, setIn] = useState(toLocalInput(row?.clock_in ?? null));
  const [outAt, setOut] = useState(toLocalInput(row?.clock_out ?? null));
  const [note, setNote] = useState(row?.forgot ? 'Forgot to clock out' : '');
  const [busy, setBusy] = useState(false);
  const mins = inAt && outAt ? (new Date(outAt).getTime() - new Date(inAt).getTime()) / 60000 : null;

  async function save() {
    if (!inAt) { toast('Enter the clock-in time', 'warning'); return; }
    if (!note.trim()) { toast('Say why (it is kept with the record)', 'warning'); return; }
    setBusy(true);
    try {
      const body = { clock_in: toUtc(inAt), clock_out: outAt ? toUtc(outAt) : null, note: note.trim() };
      if (row) await put(`/api/attendance/${row.id}`, body);
      else await post('/api/attendance', { cashier_id: Number(person), ...body });
      toast(row ? 'Record fixed' : 'Record added');
      onSaved();
    } catch (e) { toast(errText(e), 'error', 5000); }
    finally { setBusy(false); }
  }

  return (
    <Modal title={row ? `🕒 Fix — ${row.name}` : '🕒 Add a record by hand'} size="sm" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </>}>
      {!row && <label className="field">Person
        <select value={person} onChange={e => setPerson(e.target.value)} aria-label="Person">{staff.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>}
      <label className="field">Clock in<input type="datetime-local" value={inAt} onChange={e => setIn(e.target.value)} aria-label="Clock in" /></label>
      <label className="field">Clock out<input type="datetime-local" value={outAt} onChange={e => setOut(e.target.value)} aria-label="Clock out" />
        <small className="muted">Leave empty if they are still at work.</small></label>
      {mins != null && <p className={mins > 0 ? 'muted' : 'error-text'}>{mins > 0 ? `${hoursText(mins)} worked` : 'Clock-out must be after clock-in'}</p>}
      <label className="field">Reason (kept with the record)<input value={note} maxLength={200} onChange={e => setNote(e.target.value)}
        placeholder="e.g. Forgot to clock out — left at 6 pm" aria-label="Reason" /></label>
    </Modal>
  );
}
