// Gift vouchers: what is still owed to voucher holders, each voucher's history, cancel and reprint.
import { useCallback, useEffect, useState } from 'react';
import { get, post } from '../api/client';
import type { GiftVoucher } from '../api/types';
import { SellVoucherDialog } from '../checkout/dialogs';
import { Modal } from '../components/Modal';
import { barcodeSvg } from '../lib/barcode';
import { dateText, money, timeText } from '../lib/format';
import { voucherText } from '../lib/receipt';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { DataTable, Pill, Stat, errText, esc, printPage, useCan } from './common';

interface HistoryRow {
  id: number; kind: 'ISSUE' | 'REDEEM' | 'VOID' | 'CANCEL'; amount: number; balance_after: number; method: string | null;
  receipt_number: string | null; cashier_name: string | null; note: string | null; created_at: string;
}
const KIND: Record<HistoryRow['kind'], string> = { ISSUE: '🎁 Sold', REDEEM: '🛒 Spent', VOID: '↩ Sale voided (given back)', CANCEL: '✖ Cancelled' };

function statusPill(v: GiftVoucher) {
  if (v.status === 'CANCELLED') return <Pill tone="red">Cancelled</Pill>;
  if (v.usable) return <Pill tone="green">Valid</Pill>;
  return <Pill tone="grey">{v.reason === 'expired' ? 'Expired' : v.reason === 'used up' ? 'Used up' : v.reason || 'Not valid'}</Pill>;
}

export function printVoucher(v: GiftVoucher, st: Record<string, string>) {
  printPage('Gift voucher ' + v.code, `<div style="max-width:320px;margin:auto;text-align:center">
    <pre style="font-family:monospace;font-size:13px;text-align:left;white-space:pre-wrap">${esc(voucherText(v, st))}</pre>
    ${barcodeSvg(v.code, { height: 50 })}</div>`);
}

export function GiftVouchers() {
  const st = usePos(s => s.settings);
  const canCancel = useCan('supervisor');
  const [data, setData] = useState<{ vouchers: GiftVoucher[]; outstanding: { n: number; total: number } } | null>(null);
  const [q, setQ] = useState('');
  const [selling, setSelling] = useState(false);
  const [history, setHistory] = useState<GiftVoucher | null>(null);
  const [cancelling, setCancelling] = useState<GiftVoucher | null>(null);

  const load = useCallback(() => get<typeof data>('/api/vouchers' + (q.trim() ? '?q=' + encodeURIComponent(q.trim()) : ''))
    .then(setData).catch(e => toast(errText(e), 'error')), [q]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);

  return <>
    <div className="stats">
      <Stat label="Still to be spent" value={money(data?.outstanding.total ?? 0)} meta={`${data?.outstanding.n ?? 0} valid vouchers — money you owe to holders`} />
    </div>
    <div className="filters">
      <input className="grow" placeholder="🔍 Search by code or name…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search vouchers" />
      <button className="btn btn-primary" onClick={() => setSelling(true)}>+ Sell / give a voucher</button>
    </div>
    <DataTable colSpan={8} loading={!data} empty="No gift vouchers yet." head={
      <tr><th>Code</th><th>For</th><th>Made</th><th>Expires</th><th className="num">Value</th><th className="num">Left</th><th>Status</th><th /></tr>}>
      {(data?.vouchers || []).map(v => (
        <tr key={v.id} className={v.usable ? '' : 'faded'}>
          <td className="mono strong">{v.code}</td><td>{v.issued_to || <span className="muted">—</span>}
            {v.issue_method === 'FREE' && <> <Pill tone="blue">free</Pill></>}</td>
          <td className="muted">{dateText(v.created_at)}</td><td className="muted">{v.expires_on || '—'}</td>
          <td className="num">{money(v.initial_value)}</td><td className="num strong">{money(v.balance)}</td>
          <td>{statusPill(v)}</td>
          <td className="row-actions">
            <button className="btn btn-secondary btn-xs" onClick={() => setHistory(v)}>History</button>
            {v.usable && <button className="btn btn-secondary btn-xs" title="Print again" aria-label={`Print voucher ${v.code}`} onClick={() => printVoucher(v, st)}>🖨</button>}
            {canCancel && v.status !== 'CANCELLED' && v.balance > 0 && <button className="btn btn-danger-soft btn-xs" aria-label={`Cancel voucher ${v.code}`} onClick={() => setCancelling(v)}>Cancel</button>}
          </td>
        </tr>
      ))}
    </DataTable>
    {selling && <SellVoucherDialog onClose={() => setSelling(false)} onDone={() => { setSelling(false); void load(); }} />}
    {history && <VoucherHistory v={history} onClose={() => setHistory(null)} />}
    {cancelling && <CancelVoucher v={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); void load(); }} />}
  </>;
}

function VoucherHistory({ v, onClose }: { v: GiftVoucher; onClose(): void }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useEffect(() => { get<{ rows: HistoryRow[] }>(`/api/vouchers/${v.id}/history`).then(r => setRows(r.rows)).catch(e => toast(errText(e), 'error')); }, [v.id]);
  return (
    <Modal title={`🎁 Voucher ${v.code}`} onClose={onClose}>
      <p>{v.issued_to ? <><strong>{v.issued_to}</strong> · </> : null}Value {money(v.initial_value)} · Left <strong>{money(v.balance)}</strong> {statusPill(v)}</p>
      <table className="mini-table">
        <thead><tr><th>When</th><th>What</th><th className="num">Amount</th><th className="num">Left after</th><th>By</th></tr></thead>
        <tbody>{rows?.length ? rows.map(r => (
          <tr key={r.id}>
            <td className="small">{dateText(r.created_at)} {timeText(r.created_at)}</td>
            <td>{KIND[r.kind]}{r.receipt_number ? <span className="mono small"> {r.receipt_number}</span> : null}
              {r.method && r.kind === 'ISSUE' ? <span className="muted small"> · {r.method.toLowerCase()}</span> : null}
              {r.note ? <div className="muted small">{r.note}</div> : null}</td>
            <td className={r.amount < 0 ? 'num down' : 'num'}>{r.amount > 0 ? '+' : ''}{money(r.amount)}</td>
            <td className="num">{money(r.balance_after)}</td><td className="small">{r.cashier_name}</td>
          </tr>
        )) : <tr><td colSpan={5} className="empty-row">{rows ? 'No history' : 'Loading…'}</td></tr>}</tbody>
      </table>
    </Modal>
  );
}

function CancelVoucher({ v, onClose, onDone }: { v: GiftVoucher; onClose(): void; onDone(): void }) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={`Cancel voucher ${v.code}`} size="sm" onClose={onClose} footer={<>
      <button className="btn btn-secondary" onClick={onClose}>Keep it</button>
      <button className="btn btn-danger" disabled={!reason.trim()} onClick={async () => {
        try { await post(`/api/vouchers/${v.id}/cancel`, { reason: reason.trim() }); toast('Voucher cancelled'); onDone(); }
        catch (e) { toast(errText(e), 'error'); }
      }}>Cancel voucher</button>
    </>}>
      <p>The {money(v.balance)} left on it can no longer be spent.</p>
      <label className="field">Reason<input value={reason} autoFocus maxLength={200} onChange={e => setReason(e.target.value)} placeholder="e.g. Lost — reissued as a new voucher" /></label>
    </Modal>
  );
}
