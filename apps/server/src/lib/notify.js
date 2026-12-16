// SMS / WhatsApp messages: e-receipts and the owner's daily summary.
// Providers: Notify.lk (Sri Lanka), or any gateway with a "send by URL" API.
const crypto = require('crypto');
const db = require('../db');

const cfg = () => {
  const o = {};
  db.prepare('SELECT key,value FROM settings').all().forEach(r => o[r.key] = r.value);
  return o;
};
const money = n => (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// 0771234567 / +94 77 123 4567 / 94771234567 -> 94771234567
function toIntl(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('0') && d.length === 10) d = '94' + d.slice(1);
  if (d.length === 9) d = '94' + d;
  return /^94\d{9}$/.test(d) ? d : null;
}
const toLocal = intl => '0' + intl.slice(2);

// Public link to a receipt (only when the POS is reachable from outside)
function ensureToken(txnId) {
  const t = db.prepare('SELECT receipt_token FROM transactions WHERE id=?').get(txnId);
  if (!t) return null;
  if (t.receipt_token) return t.receipt_token;
  const token = crypto.randomBytes(12).toString('hex');
  db.prepare('UPDATE transactions SET receipt_token=? WHERE id=?').run(token, txnId);
  return token;
}
function receiptUrl(txnId, c = cfg()) {
  const base = String(c.public_url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) return null;
  return `${base}/r/${ensureToken(txnId)}`;
}

// Longest SMS we send (Notify.lk joins up to 4 parts; each part is charged)
const SMS_MAX = 621;

// Sale time in Sri Lanka time, e.g. "12/12/2026 7:59 PM"
function saleTime(createdAt) {
  const d = new Date(String(createdAt).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return '';
  return d.toLocaleString('en-GB', { timeZone: 'Asia/Colombo', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true }).replace(',', '').replace(/\b(am|pm)\b/, m => m.toUpperCase());
}
const qtyText = n => String(Math.round(Number(n) * 1000) / 1000);

// The bill as a text message: items, discounts, total, payment, points.
// maxLen (for SMS) drops items from the end and says how many are left out,
// so the total and the receipt link always fit.
function receiptMessage(txnId, { maxLen = Infinity } = {}) {
  const c = cfg();
  const t = db.prepare(`SELECT t.*, cu.name as customer_name, cu.points as customer_points,
                        (SELECT balance_after FROM credit_ledger WHERE transaction_id=t.id AND kind='SALE' ORDER BY id LIMIT 1) as credit_after
                        FROM transactions t
                        LEFT JOIN customers cu ON cu.id=t.customer_id WHERE t.id=?`).get(txnId);
  if (!t) return null;
  const items = db.prepare(`SELECT ti.quantity, ti.price_at_sale, ti.pack_id, COALESCE(ti.description,p.name) as name,
      p.is_weighed FROM transaction_items ti JOIN products p ON p.id=ti.product_id WHERE ti.transaction_id=? ORDER BY ti.id`).all(t.id);

  const head = [c.store_name || 'JilMart', `Bill ${t.receipt_number}`, saleTime(t.created_at)].filter(Boolean);
  const lines = items.map(i => {
    const gross = i.price_at_sale * i.quantity;
    const q = i.is_weighed && !i.pack_id ? ` - ${qtyText(i.quantity)}kg` : Number(i.quantity) !== 1 ? ` x${qtyText(i.quantity)}` : '';
    return `${String(i.name).slice(0, 24)}${q} ${money(gross)}`;
  });
  const grossTotal = items.reduce((s, i) => s + i.price_at_sale * i.quantity, 0);

  const foot = [];
  const pointsValue = Number(t.points_value) || 0;
  const discounts = Math.round((grossTotal - t.total_amount - pointsValue) * 100) / 100;
  if (discounts >= 0.01) foot.push(`Discounts -${money(discounts)}`);
  if (pointsValue >= 0.01) foot.push(`Points used -${money(pointsValue)}`);
  foot.push(`TOTAL LKR ${money(t.total_amount)}`);
  if (t.payment_method === 'CASH') foot.push(`Cash ${money(t.cash_given)} Change ${money(t.change_given)}`);
  else if (t.payment_method === 'CARD') foot.push('Paid by card');
  else if (t.payment_method === 'MOBILE') foot.push('Paid by mobile/QR');
  else if (t.payment_method === 'CREDIT') foot.push('On your account');
  else {
    const paid = [];
    if (t.cash_given - t.change_given > 0) paid.push(`Cash ${money(t.cash_given - t.change_given)}`);
    if (t.card_amount > 0) paid.push(`Card ${money(t.card_amount)}`);
    if (t.mobile_amount > 0) paid.push(`Mobile ${money(t.mobile_amount)}`);
    if (t.credit_amount > 0) paid.push(`On account ${money(t.credit_amount)}`);
    if (t.voucher_amount > 0) paid.push(`Gift voucher ${money(t.voucher_amount)}`);
    if (paid.length) foot.push(paid.join(' '));
  }
  if (t.credit_amount > 0 && t.credit_after != null) foot.push(`Account balance owed ${money(t.credit_after)}`);
  if (t.customer_id && c.loyalty_enabled !== '0') foot.push(`Points +${t.points_earned || 0}, balance ${t.customer_points}`);
  const url = receiptUrl(t.id, c);
  if (url) foot.push(`Receipt: ${url}`);
  foot.push('Thank you!');

  const build = n => [...head, ...lines.slice(0, n), ...(n < lines.length ? [`+${lines.length - n} more items`] : []), ...foot].join('\n');
  let n = lines.length;
  while (n > 0 && build(n).length > maxLen) n--;
  return build(n);
}

function log(row) {
  db.prepare(`INSERT INTO message_log (channel,kind,to_number,message,status,response,transaction_id,cashier_id)
              VALUES (?,?,?,?,?,?,?,?)`).run('sms', row.kind, row.to, row.message, row.status,
                String(row.response || '').slice(0, 500), row.transaction_id || null, row.cashier_id || null);
}

async function sendSms(phone, message, { kind = 'receipt', transaction_id = null, cashier_id = null } = {}) {
  const c = cfg();
  const to = toIntl(phone);
  if (!to) throw { status: 400, error: 'Enter a valid Sri Lankan mobile number' };
  const text = String(message).slice(0, SMS_MAX);
  let ok = false, response = '';
  try {
    if (c.sms_provider === 'notifylk') {
      if (!c.notify_user_id || !c.notify_api_key) throw new Error('Notify.lk user ID / API key not set');
      const q = new URLSearchParams({ user_id: c.notify_user_id, api_key: c.notify_api_key,
        sender_id: c.notify_sender_id || 'NotifyDEMO', to, message: text });
      if (/[^\x00-\x7f]/.test(text)) q.set('type', 'unicode');          // Sinhala / Tamil
      const r = await fetch('https://app.notify.lk/api/v1/send?' + q, { signal: AbortSignal.timeout(15000) });
      const j = await r.json().catch(() => ({}));
      ok = r.ok && j.status === 'success';
      response = JSON.stringify(j).slice(0, 300);
    } else if (c.sms_provider === 'http') {
      if (!/^https?:\/\//.test(c.sms_http_url || '')) throw new Error('SMS gateway URL not set');
      const url = c.sms_http_url
        .replace(/\{to\}/g, encodeURIComponent(to))
        .replace(/\{to_local\}/g, encodeURIComponent(toLocal(to)))
        .replace(/\{message\}/g, encodeURIComponent(text));
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      ok = r.ok;
      response = `HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`;
    } else {
      throw new Error('SMS is not set up (Settings → Messages & Payments)');
    }
  } catch (e) {
    response = e.message || String(e);
  }
  log({ kind, to, message: text, status: ok ? 'sent' : 'failed', response, transaction_id, cashier_id });
  if (!ok) throw { status: 502, error: 'SMS not sent: ' + response };
  return { ok: true };
}

function whatsappLink(phone, message) {
  const to = toIntl(phone);
  if (!to) throw { status: 400, error: 'Enter a valid Sri Lankan mobile number' };
  return `https://wa.me/${to}?text=${encodeURIComponent(message)}`;
}

// How to stop automatic messages (PDPA: every message sent without being asked for says how)
const OPT_OUT = '\nStop SMS: tell us at the counter';

// After a sale with a loyalty customer, if the shop turned this on
function autoReceipt(txnId) {
  const c = cfg();
  if (c.sms_auto_receipt !== '1' || c.sms_provider === 'none') return;
  const t = db.prepare(`SELECT t.id, cu.phone, cu.sms_opt_out, cu.erased_at FROM transactions t JOIN customers cu ON cu.id=t.customer_id
                        WHERE t.id=?`).get(txnId);
  if (!t || !t.phone || t.sms_opt_out || t.erased_at) return;        // the customer asked for no SMS (PDPA)
  const stop = c.sms_optout_line === '0' ? '' : OPT_OUT;
  sendSms(t.phone, receiptMessage(t.id, { maxLen: SMS_MAX - stop.length }) + stop, { kind: 'receipt', transaction_id: t.id }).catch(() => {});
}

// ── End-of-day summary for the owner ─────────────────────────────────────────
function dailySummaryText(day) {
  const c = cfg();
  const s = db.prepare(`SELECT COUNT(*) as n, COALESCE(SUM(total_amount),0) as total,
      COALESCE(SUM(cash_given-change_given),0) as cash, COALESCE(SUM(card_amount),0) as card,
      COALESCE(SUM(mobile_amount),0) as mobile FROM transactions
    WHERE status!='VOIDED' AND DATE(created_at,'localtime')=?`).get(day);
  const ref = db.prepare(`SELECT COALESCE(SUM(amount),0) as a FROM refunds WHERE DATE(created_at,'localtime')=?`).get(day).a;
  const voids = db.prepare(`SELECT COUNT(*) as n FROM transactions WHERE status='VOIDED' AND DATE(created_at,'localtime')=?`).get(day).n;
  const varSum = db.prepare(`SELECT COALESCE(SUM(variance),0) as v FROM shifts WHERE status='CLOSED' AND DATE(closed_at,'localtime')=?`).get(day).v;
  const top = db.prepare(`SELECT COALESCE(ti.description,p.name) as name, SUM(ti.quantity*COALESCE(ti.units_per,1)) as q
    FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id JOIN products p ON p.id=ti.product_id
    WHERE t.status!='VOIDED' AND DATE(t.created_at,'localtime')=? GROUP BY p.id ORDER BY q DESC LIMIT 3`).all(day);
  const low = db.prepare(`SELECT COUNT(*) as n FROM products WHERE is_active=1 AND track_stock=1 AND stock_quantity<=low_stock_threshold`).get().n;
  const lines = [
    `${c.store_name || 'JilMart'} ${day}`,
    `Sales LKR ${money(s.total - ref)} (${s.n} bills)`,
    `Cash ${money(s.cash)} | Card ${money(s.card)} | Mobile ${money(s.mobile)}`,
  ];
  if (ref > 0 || voids > 0) lines.push(`Refunds ${money(ref)}, voids ${voids}`);
  if (Math.abs(varSum) >= 0.01) lines.push(`Cash ${varSum > 0 ? 'over' : 'SHORT'} ${money(Math.abs(varSum))}`);
  if (top.length) lines.push('Top: ' + top.map(t => t.name).join(', '));
  if (low > 0) lines.push(`${low} items low on stock`);
  return lines.join('\n');
}

module.exports = { OPT_OUT, SMS_MAX, toIntl, ensureToken, receiptUrl, receiptMessage, sendSms, whatsappLink, autoReceipt, dailySummaryText, cfg };
