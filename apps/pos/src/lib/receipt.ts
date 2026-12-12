// Receipt text in fixed-width columns: the same layout the thermal printers
// use (Settings → Receipt → printer width: 48 for 80mm paper, 32 for 58mm).
import type { Settings, Transaction } from '../api/types';
import { amount, dateText, timeText } from './format';

export function receiptText(txn: Transaction, st: Settings, copyLabel = ''): string {
  const W = Number(st.printer_width) || 48;
  const padR = (v: unknown, n: number) => String(v).substring(0, n).padEnd(n);
  const padL = (v: unknown, n: number) => String(v).substring(0, n).padStart(n);
  const center = (v: string) => ' '.repeat(Math.max(0, Math.floor((W - v.length) / 2))) + v;
  const row = (label: string, value: string) => padR(label, W - 16) + padL(value, 16);
  const line = '─'.repeat(W), dline = '═'.repeat(W);
  const nameW = W - 24;

  const header = [center(st.store_name || 'JilMart Supermarket')];
  if (st.store_address) header.push(center(st.store_address));
  if (st.store_phone) header.push(center(st.store_phone));
  if (st.vat_number) header.push(center('VAT Reg No: ' + st.vat_number));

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
    ...(W >= 40
      ? [`Date    : ${dateText(txn.created_at)}   Time: ${timeText(txn.created_at)}`]
      : [`Date    : ${dateText(txn.created_at)}`, `Time    : ${timeText(txn.created_at)}`]),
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
    txn.tax_amount > 0 ? row(`  incl. VAT ${rate}%:`, amount(txn.tax_amount)) : null,
    dline,
    `Payment : ${txn.payment_method}`,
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
