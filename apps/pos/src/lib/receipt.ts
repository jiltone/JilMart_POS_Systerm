// Receipt text in fixed-width columns: the same layout the thermal printers
// use (Settings → Receipt → printer width: 48 for 80mm paper, 32 for 58mm).
import type { ClosedShift, Customer, GiftVoucher, LedgerRow, Refund, Settings, Transaction } from '../api/types';
import { amount, dateText, timeText } from './format';

// Column helpers shared by receipts, refund slips and Z-reports
function layout(st: Settings) {
  const W = Number(st.printer_width) || 48;
  const padR = (v: unknown, n: number) => String(v).substring(0, n).padEnd(n);
  const padL = (v: unknown, n: number) => String(v).substring(0, n).padStart(n);
  const center = (v: string) => ' '.repeat(Math.max(0, Math.floor((W - v.length) / 2))) + v;
  const row = (label: string, value: string) => padR(label, W - 16) + padL(value, 16);
  const header = [center(st.store_name || 'JilMart Supermarket')];
  if (st.store_address) header.push(center(st.store_address));
  if (st.store_phone) header.push(center(st.store_phone));
  if (st.vat_number) header.push(center('VAT Reg No: ' + st.vat_number));
  return { W, padR, padL, center, row, line: '─'.repeat(W), dline: '═'.repeat(W), header };
}

const when = (d: string, W: number) => W >= 40
  ? [`Date    : ${dateText(d)}   Time: ${timeText(d)}`]
  : [`Date    : ${dateText(d)}`, `Time    : ${timeText(d)}`];

export function receiptText(txn: Transaction, st: Settings, copyLabel = ''): string {
  const { W, padR, padL, center, row, line, dline, header } = layout(st);
  const nameW = W - 24;

  const items = txn.items.map(i => {
    const gross = Math.round(i.price_at_sale * i.quantity * 100) / 100;
    const weighed = !!i.is_weighed && !i.pack_id;
    let l: string;
    if (weighed) {
      l = `${padR(i.name, W)}\n${padR(`  ${Number(i.quantity).toFixed(3)} kg x ${amount(i.price_at_sale)}/kg`, W - 11)}${padL(amount(gross), 11)}`;
    } else if (W >= 40) {
      l = `${padR(i.name, nameW)}${padL('×' + i.quantity, 4)}${padL(amount(i.price_at_sale), 9)}${padL(amount(gross), 11)}`;
    } else {
      l = `${i.name}\n${padL(`${i.quantity} × ${amount(i.price_at_sale)}`, W - 11)}${padL(amount(gross), 11)}`;
    }
    const promo = i.promo_discount || 0;
    const manual = Math.round(((i.discount_amount || 0) - promo) * 100) / 100;
    if (i.list_price && i.list_price > i.price_at_sale) l += `\n${padR(`  wholesale (normal ${amount(i.list_price)})`, W)}`;
    if (promo > 0) l += `\n${padR('  * ' + (i.promo_name || 'Promotion'), W - 12)}${padL('-' + amount(promo), 12)}`;
    if (manual > 0) l += `\n${padR('  discount', W - 12)}${padL('-' + amount(manual), 12)}`;
    return l;
  });

  const rate = Number(st.tax_rate) || 0;
  const offline = txn.receipt_number.startsWith('OFF-');
  const customer: string[] = [];
  if (txn.customer) {
    const ph = String(txn.customer.phone || '');
    const masked = ph.length >= 7 ? ph.slice(0, 3) + '****' + ph.slice(-3) : ph;
    const who = `Customer: ${txn.customer.name} (${masked})`;
    // On narrow paper the phone goes on its own line so nothing wraps
    if (who.length <= W) customer.push(line, who);
    else customer.push(line, `Customer: ${txn.customer.name}`.slice(0, W), `          ${masked}`.slice(0, W));
    if ((txn.credit_amount ?? 0) > 0 && txn.credit_balance_after != null)
      customer.push(row('Balance owed:', amount(txn.credit_balance_after)));
    if (st.loyalty_enabled !== '0') {
      if (txn.points_earned > 0) customer.push(row('Points earned:', String(txn.points_earned)));
      customer.push(row('Points balance:', String(txn.customer.points)));
    }
  }

  const out: (string | null)[] = [
    header.join('\n'),
    copyLabel ? center(copyLabel) : null,
    offline ? center('** OFFLINE SALE **') : null,
    dline,
    `Receipt : ${txn.receipt_number}`,
    txn.till ? `Till    : ${txn.till}` : null,
    ...when(txn.created_at, W),
    `Cashier : ${txn.cashier_name || '—'}`,
    line,
    W >= 40 ? `${padR('Product', nameW)}${padL('Qty', 4)}${padL('Price', 9)}${padL('Total', 11)}` : `${padR('Product', W - 11)}${padL('Total', 11)}`,
    line,
    ...items,
    line,
    row('Sub Total:', amount(txn.subtotal)),
    txn.discount_applied > 0 ? row('Discount:', '-' + amount(txn.discount_applied)) : null,
    txn.points_value > 0 ? row(`Points used (${txn.points_redeemed}):`, '-' + amount(txn.points_value)) : null,
    dline,
    row('TOTAL (LKR):', amount(txn.total_amount)),
    txn.tax_amount > 0 ? row(`  incl. VAT ${txn.tax_rate ?? rate}%:`, amount(txn.tax_amount)) : null,
    txn.tax_amount > 0 && /^\d{9}$/.test(st.tin || '') ? center('Need a TAX INVOICE? Ask us.') : null,
    dline,
    `Payment : ${txn.payment_method === 'CREDIT' ? 'ON ACCOUNT' : txn.payment_method}`,
    txn.payment_method === 'SPLIT' && (txn.credit_amount ?? 0) > 0 ? row('On account:', amount(txn.credit_amount!)) : null,
    (txn.voucher_amount ?? 0) > 0 ? row('Gift voucher:', amount(txn.voucher_amount!)) : null,
    (txn.voucher_amount ?? 0) > 0 && txn.voucher ? row(`  …${txn.voucher.code.slice(-4)} left:`, amount(txn.voucher.balance)) : null,
    txn.payment_method === 'SPLIT' && txn.card_amount > 0 ? row('Card:', amount(txn.card_amount)) : null,
    txn.payment_method === 'SPLIT' && txn.mobile_amount > 0 ? row('Mobile:', amount(txn.mobile_amount)) : null,
    txn.cash_given > 0 ? row('Cash:', amount(txn.cash_given)) : null,
    txn.cash_given > 0 ? row('Change:', amount(txn.change_given)) : null,
    txn.status === 'VOIDED' ? center('*** VOIDED ***') : null,
    txn.promo_savings > 0 ? dline : null,
    txn.promo_savings > 0 ? center(`YOU SAVED LKR ${amount(txn.promo_savings)}`) : null,
    ...customer,
    dline,
    ...(st.receipt_footer || 'Thank you!').split('\n').map(center),
  ];
  return out.filter((l): l is string => l !== null).join('\n');
}

// Link to the digital receipt (only when the POS has a public address)
export function receiptUrl(txn: Transaction, st: Settings): string {
  const base = String(st.public_url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base) || !txn.receipt_token) return '';
  return `${base}/r/${txn.receipt_token}`;
}

// A line to sign on that never runs past the paper edge
const signLine = (label: string, W: number) => label + '_'.repeat(Math.max(8, Math.min(20, W - label.length)));

// Slip for the customer to sign when goods are returned
export function refundText(r: Refund, st: Settings): string {
  const { W, padR, padL, center, row, line, dline, header } = layout(st);
  return [
    header.join('\n'), dline, center('REFUND / RETURN'), dline,
    `Refund  : ${r.refund_number}`,
    `Receipt : ${r.receipt_number ?? ''}`,
    ...when(r.created_at, W),
    `Cashier : ${r.cashier_name ?? ''}`,
    line,
    ...(r.items || []).map(i => `${padR(i.name, W - 20)}${padL('×' + i.quantity, 5)}${padL(amount(i.amount), 15)}`),
    line,
    row(`REFUNDED (${r.method}):`, amount(r.amount)),
    `Reason  : ${r.reason}`,
    dline, '', signLine('Customer sign: ', W),
  ].join('\n');
}

// End-of-shift report: what was sold and whether the drawer balances
export function zReportText(shift: ClosedShift, st: Settings): string {
  const { W, center, row, line, dline, header } = layout(st);
  const s = shift.summary;
  const v = s.variance ?? 0;
  const refundCount = s.refunds.reduce((n, r) => n + r.count, 0);
  return [
    header.join('\n'), dline, center('Z-REPORT  (END OF SHIFT)'), dline,
    `Shift   : #${shift.id}`,
    `Cashier : ${shift.cashier_name}`,
    `Opened  : ${dateText(shift.opened_at)} ${timeText(shift.opened_at)}`,
    `Closed  : ${dateText(shift.closed_at)} ${timeText(shift.closed_at)}`,
    line,
    row('Sales count:', String(s.sales_count)),
    row('Gross sales:', amount(s.gross_sales)),
    row('Discounts given:', amount(s.discounts)),
    s.tax > 0 ? row('VAT included:', amount(s.tax)) : null,
    row(`Refunds (${refundCount}):`, '-' + amount(s.refund_total)),
    row('NET SALES:', amount(s.net_sales)),
    row(`Voided sales (${s.voids.count}):`, amount(s.voids.total)),
    line,
    'BY PAYMENT',
    row('  Cash:', amount(s.cash_sales)),
    row(`  Card${s.card_count != null ? ` (${s.card_count} slips)` : ''}:`, amount(s.card_sales)),
    row(`  Mobile${s.mobile_count != null ? ` (${s.mobile_count})` : ''}:`, amount(s.mobile_sales)),
    s.credit_sales ? row(`  Account (${s.credit_count ?? 0}):`, amount(s.credit_sales)) : null,
    s.voucher_sales ? row('  Gift vouchers:', amount(s.voucher_sales)) : null,
    s.vouchers_sold?.count ? line : null,
    s.vouchers_sold?.count ? `GIFT VOUCHERS SOLD (${s.vouchers_sold.count})` : null,
    s.vouchers_sold?.cash ? row('  Cash:', amount(s.vouchers_sold.cash)) : null,
    s.vouchers_sold?.card ? row('  Card:', amount(s.vouchers_sold.card)) : null,
    s.vouchers_sold?.mobile ? row('  Mobile:', amount(s.vouchers_sold.mobile)) : null,
    s.vouchers_sold?.free ? row('  Free:', amount(s.vouchers_sold.free)) : null,
    s.credit_payments?.count ? line : null,
    s.credit_payments?.count ? `ACCOUNT PAYMENTS (${s.credit_payments.count})` : null,
    s.credit_payments?.cash ? row('  Cash:', amount(s.credit_payments.cash)) : null,
    s.credit_payments?.card ? row('  Card:', amount(s.credit_payments.card)) : null,
    s.credit_payments?.mobile ? row('  Mobile:', amount(s.credit_payments.mobile)) : null,
    line,
    'CASH DRAWER',
    row('  Opening float:', amount(s.opening_float)),
    row('  + Cash sales:', amount(s.cash_sales)),
    s.credit_payments?.cash ? row('  + Acct paid:', amount(s.credit_payments.cash)) : null,
    s.vouchers_sold?.cash ? row('  + Vouchers:', amount(s.vouchers_sold.cash)) : null,
    row('  - Cash refunds:', amount(s.cash_refunds)),
    row('  Expected cash:', amount(s.expected_cash)),
    row('  Counted cash:', amount(s.counted_cash ?? 0)),
    dline,
    row(Math.abs(v) < 0.005 ? 'BALANCED' : v > 0 ? 'OVER by:' : 'SHORT by:', amount(Math.abs(v))),
    dline,
    shift.notes ? 'Notes: ' + shift.notes : null,
    '', signLine('Cashier sign: ', W), '', signLine('Supervisor sign: ', W),
  ].filter((l): l is string => l !== null).join('\n');
}

// Slip for a customer paying off their credit account
export function paymentSlipText(p: LedgerRow, c: Customer, st: Settings): string {
  const { W, center, row, line, dline, header } = layout(st);
  const how = { CASH: 'Cash', CARD: 'Card', MOBILE: 'Mobile' }[p.method || 'CASH'];
  return [
    header.join('\n'), dline, center('ACCOUNT PAYMENT RECEIVED'), dline,
    `Payment : PAY-${p.id}`,
    ...when(p.created_at, W),
    `Cashier : ${p.cashier_name ?? ''}`,
    `Customer: ${c.name}`.slice(0, W),
    line,
    row(`Paid (${how}):`, amount(-p.amount)),
    p.reference ? `Ref     : ${p.reference}` : null,
    row('Still owed:', amount(p.balance_after)),
    dline,
    center('Thank you!'),
  ].filter((l): l is string => l !== null).join('\n');
}

// The gift voucher itself (printed with its barcode underneath)
export function voucherText(v: GiftVoucher, st: Settings): string {
  const { W, center, row, dline, header } = layout(st);
  return [
    header.join('\n'), dline, center('GIFT VOUCHER'), dline, '',
    center(`LKR ${amount(v.initial_value)}`), '',
    v.issued_to ? center(`For: ${v.issued_to}`.slice(0, W)) : null,
    row('Voucher no:', v.code),
    v.expires_on ? row('Valid until:', dateText(v.expires_on)) : null,
    ...when(v.created_at, W),
    dline,
    center('Spend all or part of it on'),
    center('any bill. Keep it safe: it is'),
    center('like cash. No cash refunds.'),
  ].filter((l): l is string => l !== null).join('\n');
}
