import { describe, expect, it } from 'vitest';
import type { Transaction } from '../api/types';
import { paymentSlipText, receiptText, receiptUrl, refundText, voucherText, zReportText } from './receipt';

const txn: Transaction = {
  id: 9, receipt_number: 'RCP-20261212-0001', created_at: '2026-12-12 06:30:00', cashier_name: 'Mary', status: 'COMPLETED',
  subtotal: 420, discount_applied: 0, total_amount: 270, tax_amount: 0, payment_method: 'CASH',
  cash_given: 500, change_given: 230, card_amount: 0, mobile_amount: 0, refunded_amount: 0,
  promo_savings: 110, points_earned: 2, points_redeemed: 150, points_value: 150, receipt_token: 'a'.repeat(24),
  customer: { id: 1, name: 'Kamala Silva', phone: '0719876543', points: 52 },
  items: [
    { id: 1, name: 'Coca-Cola 330ml', quantity: 3, price_at_sale: 110, discount_amount: 110, promo_discount: 110, promo_name: 'B2G1' },
    { id: 2, name: 'Carrot 1kg', quantity: 1.25, price_at_sale: 160, discount_amount: 0, promo_discount: 0, promo_name: null, is_weighed: 1 },
  ],
};

describe('receipt', () => {
  const text = receiptText(txn, { store_name: 'JilMart', printer_width: '48', vat_number: '123' });

  it('fits the printer width', () => {
    expect(Math.max(...text.split('\n').map(l => l.length))).toBeLessThanOrEqual(48);
  });

  it('shows promotions, weights, points, savings and a masked phone', () => {
    expect(text).toContain('* B2G1');
    expect(text).toContain('1.250 kg x 160.00/kg');
    expect(text).toContain('Points used (150):');
    expect(text).toContain('YOU SAVED LKR 110.00');
    expect(text).toContain('Kamala Silva (071****543)');
    expect(text).toContain('VAT Reg No: 123');
  });

  it('works on 58mm paper too', () => {
    const narrow = receiptText(txn, { printer_width: '32' });
    expect(Math.max(...narrow.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
  });

  it('links to the digital receipt only with a public address', () => {
    expect(receiptUrl(txn, {})).toBe('');
    expect(receiptUrl(txn, { public_url: 'https://pos.jilmart.lk/' })).toBe('https://pos.jilmart.lk/r/' + 'a'.repeat(24));
  });
});

describe('refund slip and Z-report', () => {
  const st = { store_name: 'JilMart', printer_width: '32' };

  it('refund slip fits narrow paper and shows the amount', () => {
    const t = refundText({ id: 1, refund_number: 'RFD-20261212-0001', receipt_number: 'RCP-20261212-0001', amount: 110,
      method: 'CASH', reason: 'damaged', cashier_name: 'Mary', created_at: '2026-12-12 06:00:00',
      items: [{ transaction_item_id: 1, product_id: 1, name: 'Coca-Cola 330ml', quantity: 1, amount: 110, restock: 1 }] }, st);
    expect(Math.max(...t.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
    expect(t).toContain('REFUNDED (CASH):');
    expect(t).toContain('Customer sign');
  });

  const base = {
      id: 4, cashier_id: 2, cashier_name: 'Mary', status: 'CLOSED' as const, opening_float: 1000, notes: '',
      opened_at: '2026-12-12 03:00:00', closed_at: '2026-12-12 12:00:00',
      summary: { sales_count: 3, gross_sales: 900, discounts: 0, tax: 0, net_sales: 800, cash_sales: 500, card_sales: 400,
        mobile_sales: 0, card_count: 2, mobile_count: 0, voids: { count: 0, total: 0 }, refunds: [{ method: 'CASH', count: 1, total: 100 }],
        refund_total: 100, cash_refunds: 100, opening_float: 1000, expected_cash: 1400, counted_cash: 1380, variance: -20 },
    };

  it('Z-report says whether the drawer is short, over or balanced', () => {
    const short = zReportText(base, { printer_width: '48' });
    expect(short).toMatch(/SHORT by:\s+20\.00/);
    expect(short).toContain('Card (2 slips):');
    expect(zReportText({ ...base, summary: { ...base.summary, variance: 0 } }, {})).toContain('BALANCED');
    expect(zReportText({ ...base, summary: { ...base.summary, variance: 5 } }, {})).toMatch(/OVER by:\s+5\.00/);
  });

  it('shows on-account sales and account payments, and counts cash payments in the drawer', () => {
    for (const w of ['48', '32']) {
      const z = zReportText({ ...base, summary: { ...base.summary, credit_sales: 750, credit_count: 3,
        credit_payments: { count: 2, total: 600, cash: 400, card: 200, mobile: 0 } } }, { printer_width: w });
      expect(z).toMatch(/Account \(3\):\s+750\.00/);
      expect(z).toContain('ACCOUNT PAYMENTS (2)');
      expect(z).toMatch(/\+ Acct paid:\s+400\.00/);
      expect(Math.max(...z.split('\n').map(l => l.length))).toBeLessThanOrEqual(Number(w));
    }
  });
});

describe('credit accounts on paper', () => {
  it('an on-account bill says so and shows what the customer now owes', () => {
    const t = receiptText({ ...txn, payment_method: 'CREDIT', cash_given: 0, change_given: 0, credit_amount: 270, credit_balance_after: 1520 },
      { printer_width: '32', loyalty_enabled: '0' });
    expect(t).toContain('Payment : ON ACCOUNT');
    expect(t).toMatch(/Balance owed:\s+1,520\.00/);
    expect(Math.max(...t.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
  });

  it('a split bill shows the part put on account', () => {
    const t = receiptText({ ...txn, payment_method: 'SPLIT', cash_given: 100, change_given: 0, credit_amount: 170, credit_balance_after: 170 }, {});
    expect(t).toMatch(/On account:\s+170\.00/);
  });

  it('prints a payment slip with the balance still owed', () => {
    const slip = paymentSlipText({ id: 42, kind: 'PAYMENT', amount: -500, balance_after: 1020, method: 'CASH', reference: null, note: null,
      transaction_id: null, cashier_name: 'Mary', created_at: '2026-12-13 05:00:00' }, { id: 1, name: 'Kamala Silva', phone: '0719876543', points: 0 },
      { store_name: 'JilMart', printer_width: '32' });
    expect(slip).toContain('PAY-42');
    expect(slip).toMatch(/Paid \(Cash\):\s+500\.00/);
    expect(slip).toMatch(/Still owed:\s+1,020\.00/);
    expect(Math.max(...slip.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
  });
});

describe('wholesale prices and gift vouchers on paper', () => {
  const gv = { id: 3, code: '2900000000017', initial_value: 2000, balance: 1500, status: 'ACTIVE' as const, expires_on: '2027-12-15',
    issued_to: 'Nimali', note: null, issue_method: 'CASH', created_at: '2026-12-15 04:00:00', usable: true, reason: null };

  it('a wholesale line shows the normal price', () => {
    const t = receiptText({ ...txn, items: [{ id: 3, name: 'Sugar 1kg', quantity: 12, price_at_sale: 90, list_price: 100, discount_amount: 0, promo_discount: 0, promo_name: null }] },
      { printer_width: '32' });
    expect(t).toContain('wholesale (normal 100.00)');
    expect(Math.max(...t.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
  });

  it('a voucher payment shows what is left on the voucher', () => {
    for (const w of ['48', '32']) {
      const t = receiptText({ ...txn, payment_method: 'SPLIT', cash_given: 0, change_given: 0, voucher_amount: 270, voucher: { code: gv.code, balance: 1230 } },
        { printer_width: w });
      expect(t).toMatch(/Gift voucher:\s+270\.00/);
      expect(t).toMatch(/…0017 left:\s+1,230\.00/);
      expect(Math.max(...t.split('\n').map(l => l.length))).toBeLessThanOrEqual(Number(w));
    }
  });

  it('prints the voucher itself, and vouchers sold on the Z-report', () => {
    const v = voucherText(gv, { store_name: 'JilMart', printer_width: '32' });
    expect(v).toContain('GIFT VOUCHER');
    expect(v).toContain('2900000000017');
    expect(Math.max(...v.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
    const z = zReportText({ ...zBase, summary: { ...zBase.summary, voucher_sales: 300,
      vouchers_sold: { count: 2, total: 3000, cash: 2000, card: 1000, mobile: 0, free: 0 } } }, { printer_width: '32' });
    expect(z).toContain('GIFT VOUCHERS SOLD (2)');
    expect(z).toMatch(/\+ Vouchers:\s+2,000\.00/);
    expect(Math.max(...z.split('\n').map(l => l.length))).toBeLessThanOrEqual(32);
  });
});

const zBase = {
  id: 5, cashier_id: 2, cashier_name: 'Mary', status: 'CLOSED' as const, opening_float: 1000, notes: '',
  opened_at: '2026-12-15 03:00:00', closed_at: '2026-12-15 12:00:00',
  summary: { sales_count: 1, gross_sales: 300, discounts: 0, tax: 0, net_sales: 300, cash_sales: 0, card_sales: 0,
    mobile_sales: 0, card_count: 0, mobile_count: 0, voids: { count: 0, total: 0 }, refunds: [],
    refund_total: 0, cash_refunds: 0, opening_float: 1000, expected_cash: 3000, counted_cash: 3000, variance: 0 },
};
