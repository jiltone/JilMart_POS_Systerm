// Make (or reprint) the IRD tax invoice for a sale, when the buyer asks for one.
import { useEffect, useState } from 'react';
import { ApiError, get, post } from '../api/client';
import type { TaxInvoice } from '../api/types';
import { printPage } from '../backoffice/common';
import { Modal } from '../components/Modal';
import { money } from '../lib/format';
import { taxInvoiceHtml, taxInvoiceText } from '../lib/taxInvoice';
import { usePos } from '../store/pos';
import { toast } from '../store/ui';
import { printText } from './actions';

export function TaxInvoiceDialog({ txnId, receipt, onClose }: { txnId: number; receipt: string; onClose(): void }) {
  const st = usePos(s => s.settings);
  const [inv, setInv] = useState<TaxInvoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState({ name: '', address: '', tin: '', noTin: false });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<TaxInvoice>(`/api/tax-invoices/sale/${txnId}`).then(x => setInv({ ...x, copy: true }))
      .catch(e => { if (!(e instanceof ApiError && e.status === 404)) toast((e as Error).message, 'error'); })
      .finally(() => setLoading(false));
  }, [txnId]);

  async function make() {
    const tin = f.tin.replace(/\s/g, '');
    if (!f.name.trim() || !f.address.trim()) { toast("Enter the buyer's name and address", 'warning'); return; }
    if (!f.noTin && !/^\d{9}$/.test(tin)) { toast("The buyer's TIN must be 9 digits", 'warning'); return; }
    setBusy(true);
    try {
      setInv(await post<TaxInvoice>(`/api/tax-invoices/sale/${txnId}`, { buyer_name: f.name.trim(), buyer_address: f.address.trim(),
        buyer_tin: f.noTin ? '' : tin, no_tin: f.noTin }));
      toast('Tax invoice made');
    } catch (e) { toast((e as Error).message, 'error', 6000); }
    finally { setBusy(false); }
  }

  const copy = !!inv?.copy;
  return (
    <Modal title={`🧾 Tax invoice — ${receipt}`} size={inv ? 'lg' : 'md'} onClose={onClose} footer={inv ? <>
      <button className="btn btn-secondary" onClick={() => void printText(taxInvoiceText(inv, st, copy))}>🖨️ Receipt printer</button>
      <button className="btn btn-secondary" onClick={() => printPage(`Tax invoice ${inv.invoice_number}`, taxInvoiceHtml(inv, copy))}>🖨️ A4</button>
      <button className="btn btn-primary" onClick={onClose}>Done</button>
    </> : <>
      <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn btn-primary" onClick={() => void make()} disabled={busy || loading}>{busy ? 'Making…' : '✔ Make tax invoice'}</button>
    </>}>
      {loading ? <p className="muted">Loading…</p> : inv ? <>
        {copy && <p className="note">This sale already has tax invoice <strong>{inv.invoice_number}</strong> — printing gives a copy.</p>}
        <div className="receipt-paper"><pre>{taxInvoiceText(inv, st, copy)}</pre></div>
      </> : <>
        <p className="muted small">For a buyer who asks for one (a VAT-registered business, or a government office). Only the items that carry VAT go on it.</p>
        <label className="field">Buyer's name *<input value={f.name} autoFocus maxLength={120} onChange={e => setF({ ...f, name: e.target.value })} aria-label="Buyer name" /></label>
        <label className="field">Buyer's address *<input value={f.address} maxLength={250} onChange={e => setF({ ...f, address: e.target.value })} aria-label="Buyer address" /></label>
        <label className="field">Buyer's TIN (9 digits)<input value={f.tin} inputMode="numeric" maxLength={11} disabled={f.noTin}
          onChange={e => setF({ ...f, tin: e.target.value })} aria-label="Buyer TIN" /></label>
        <label className="check"><input type="checkbox" checked={f.noTin} onChange={e => setF({ ...f, noTin: e.target.checked })} /> The buyer has no TIN (e.g. a government office)</label>
        {!/^\d{9}$/.test(st.tin || '') && <p className="error-text">The shop's TIN is not set yet — the admin adds it in Settings → Store.</p>}
      </>}
      {inv && <p className="muted small">Total incl. VAT {money(inv.total_incl)} · VAT {money(inv.vat)}</p>}
    </Modal>
  );
}
