import { describe, expect, it } from 'vitest';
import type { TaxInvoice } from '../api/types';
import { taxInvoiceHtml, taxInvoiceText, usDate } from './taxInvoice';

const inv: TaxInvoice = {
  id: 1, invoice_number: '26DEC_MAIN_15', seq: 15, transaction_id: 9, receipt_number: 'RCP-20261217-0004',
  buyer_name: 'ABC Traders (Pvt) Ltd', buyer_address: '12 Main Street, Kandy', buyer_tin: '123456789',
  rate: 18, value_excl: 200, vat: 36, total_incl: 236, issued_at: '2026-12-17 04:00:00', supply_date: '2026-12-16 04:00:00',
  cashier_name: 'Mary', lines: [{ name: 'Milo 400g', quantity: 2, unit: 'pcs', unit_excl: 100, value_excl: 200, vat: 36, total_incl: 236 }],
  exempt_count: 1, supplier: { name: 'JilMart Supermarket', address: 'Colombo', tin: '987654321', vat_number: '', phone: '' },
};

describe('tax invoice', () => {
  it('dates are MM/DD/YYYY in local time', () => {
    expect(usDate('2026-12-17 04:00:00')).toBe('12/17/2026');
  });
  it('the receipt-printer copy has every IRD detail and fits narrow paper', () => {
    for (const w of ['32', '48']) {
      const t = taxInvoiceText(inv, { printer_width: w });
      for (const s of ['TAX INVOICE', '26DEC_MAIN_15', 'TIN: 987654321', 'TIN: 123456789', 'Invoice date: 12/17/2026', 'Supply date : 12/16/2026'])
        expect(t).toContain(s);
      expect(t).toMatch(/Value excl\. VAT:\s+200\.00/);
      expect(t).toMatch(/VAT 18%:\s+36\.00/);
      expect(t).toContain('VAT-exempt');
      expect(Math.max(...t.split('\n').map(l => l.length))).toBeLessThanOrEqual(Number(w));
    }
  });
  it('the A4 page shows TAX INVOICE in bold and escapes names', () => {
    const h = taxInvoiceHtml({ ...inv, buyer_name: '<b>x</b>' }, true);
    expect(h).toContain('<strong>TAX INVOICE</strong>');
    expect(h).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(h).toContain('(COPY)');
  });
});
