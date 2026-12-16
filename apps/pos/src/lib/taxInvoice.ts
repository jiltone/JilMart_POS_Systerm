// IRD tax invoice layouts (Gazette 2481/22): "TAX INVOICE" in bold, supplier
// TIN / name / address, buyer TIN / name / address, serial YYMMM_QQQQ_XXXXX,
// invoice and supply dates as MM/DD/YYYY, items, value without VAT, VAT, total.
import type { Settings, TaxInvoice } from '../api/types';
import { amount, toDate } from './format';

export const usDate = (d: string) => {
  const x = toDate(d);
  return `${String(x.getMonth() + 1).padStart(2, '0')}/${String(x.getDate()).padStart(2, '0')}/${x.getFullYear()}`;
};
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// For the receipt printer (32 or 48 characters wide)
export function taxInvoiceText(inv: TaxInvoice, st: Settings, copy = false): string {
  const W = Number(st.printer_width) || 48;
  const center = (v: string) => ' '.repeat(Math.max(0, Math.floor((W - v.length) / 2))) + v;
  const row = (l: string, v: string) => l.substring(0, W - 14).padEnd(W - 14) + v.substring(0, 14).padStart(14);
  const wrap = (s: string) => { const out: string[] = []; let t = s; while (t.length > W) { out.push(t.slice(0, W)); t = t.slice(W); } out.push(t); return out; };
  const line = '-'.repeat(W), dline = '='.repeat(W);
  return [
    dline, center('*** TAX INVOICE ***'), copy ? center('COPY') : null, dline,
    ...wrap(inv.supplier.name), ...wrap(inv.supplier.address || ''), `TIN: ${inv.supplier.tin}`,
    inv.supplier.vat_number ? `VAT No: ${inv.supplier.vat_number}` : null,
    line,
    `Invoice No: ${inv.invoice_number}`,
    `Invoice date: ${usDate(inv.issued_at)}`,
    `Supply date : ${usDate(inv.supply_date)}`,
    `Receipt: ${inv.receipt_number}`,
    line, 'BUYER', ...wrap(inv.buyer_name), ...wrap(inv.buyer_address), `TIN: ${inv.buyer_tin || '-'}`,
    line,
    ...inv.lines.flatMap(l => [l.name.substring(0, W),
      row(`  ${l.quantity} ${l.unit} x ${amount(l.unit_excl)}`, amount(l.value_excl))]),
    line,
    row('Value excl. VAT:', amount(inv.value_excl)),
    row(`VAT ${inv.rate}%:`, amount(inv.vat)),
    dline,
    row('TOTAL incl. VAT (LKR):', amount(inv.total_incl)),
    dline,
    inv.exempt_count ? `${inv.exempt_count} VAT-exempt item(s) on the receipt are not on this invoice.` : null,
    '', 'Authorised signature: ____________', '',
  ].filter((l): l is string => l !== null).flatMap(l => (l.length > W ? wrap(l) : [l])).join('\n');
}

// A4 page
export function taxInvoiceHtml(inv: TaxInvoice, copy = false): string {
  const m = (n: number) => esc(amount(n));
  return `<style>.ti h1{font-size:26px;letter-spacing:1px;margin:0 0 12px}.ti .two{display:flex;justify-content:space-between;gap:24px}
    .ti .box{border:1px solid #999;padding:10px;font-size:13px;flex:1}.ti .meta td{border:0;padding:2px 8px 2px 0}
    .ti tfoot td{font-weight:bold}.ti .tot td{font-size:15px}</style>
  <div class="ti">
  <h1><strong>TAX INVOICE</strong>${copy ? ' <span class="muted">(COPY)</span>' : ''}</h1>
  <div class="two">
    <div class="box"><strong>Supplier</strong><br>TIN: <strong>${esc(inv.supplier.tin)}</strong><br>${esc(inv.supplier.name)}<br>${esc(inv.supplier.address)}
      ${inv.supplier.phone ? `<br>Tel: ${esc(inv.supplier.phone)}` : ''}${inv.supplier.vat_number ? `<br>VAT No: ${esc(inv.supplier.vat_number)}` : ''}</div>
    <div class="box"><strong>Purchaser</strong><br>TIN: <strong>${esc(inv.buyer_tin || '—')}</strong><br>${esc(inv.buyer_name)}<br>${esc(inv.buyer_address)}</div>
  </div>
  <table class="meta" style="width:auto;margin-top:12px"><tr><td>Invoice No:</td><td><strong>${esc(inv.invoice_number)}</strong></td></tr>
    <tr><td>Date of invoice:</td><td>${esc(usDate(inv.issued_at))}</td></tr><tr><td>Date of supply:</td><td>${esc(usDate(inv.supply_date))}</td></tr>
    <tr><td>Receipt:</td><td>${esc(inv.receipt_number)}</td></tr></table>
  <table><thead><tr><th>Description</th><th class="r">Quantity</th><th class="r">Unit price (excl. VAT)</th><th class="r">Value (excl. VAT)</th></tr></thead>
  <tbody>${inv.lines.map(l => `<tr><td>${esc(l.name)}</td><td class="r">${esc(l.quantity)} ${esc(l.unit)}</td><td class="r">${m(l.unit_excl)}</td><td class="r">${m(l.value_excl)}</td></tr>`).join('')}</tbody>
  <tfoot><tr><td colspan="3" class="r">Total value of supply (excl. VAT)</td><td class="r">${m(inv.value_excl)}</td></tr>
    <tr><td colspan="3" class="r">VAT @ ${esc(inv.rate)}%</td><td class="r">${m(inv.vat)}</td></tr>
    <tr class="tot"><td colspan="3" class="r">Total amount including VAT (LKR)</td><td class="r">${m(inv.total_incl)}</td></tr></tfoot></table>
  ${inv.exempt_count ? `<p class="muted">${inv.exempt_count} VAT-exempt item(s) bought on the same receipt are not part of this tax invoice.</p>` : ''}
  <div class="grid" style="margin-top:60px"><div>Issued by: ${esc(inv.cashier_name || '')}</div><div>Authorised signature: ____________________</div></div>
  </div>`;
}
