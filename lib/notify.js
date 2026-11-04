// SMS / WhatsApp messages: e-receipts and the owner's daily summary.
// Providers: Notify.lk (Sri Lanka), or any gateway with a "send by URL" API.
const crypto = require('crypto');
const db = require('../database/db');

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

function receiptMessage(txnId) {
  const c = cfg();
  const t = db.prepare(`SELECT t.*, cu.name as customer_name, cu.points as customer_points FROM transactions t
                        LEFT JOIN customers cu ON cu.id=t.customer_id WHERE t.id=?`).get(txnId);
  if (!t) return null;
  const store = c.store_name || 'JilMart';
  const first = t.customer_name ? ' ' + t.customer_name.split(' ')[0] : '';
  const parts = [`${store}: Thank you${first}! Total LKR ${money(t.total_amount)} (${t.receipt_number}).`];
  if (t.promo_savings > 0) parts.push(`You saved LKR ${money(t.promo_savings)}.`);
  if (t.customer_id && c.loyalty_enabled !== '0')
    parts.push(`Points +${t.points_earned}, balance ${t.customer_points}.`);
  const url = receiptUrl(t.id, c);
  if (url) parts.push(`Receipt: ${url}`);
  return parts.join(' ');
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
  const text = String(message).slice(0, 621);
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

// After a sale with a loyalty customer, if the shop turned this on
function autoReceipt(txnId) {
  const c = cfg();
  if (c.sms_auto_receipt !== '1' || c.sms_provider === 'none') return;
  const t = db.prepare(`SELECT t.id, cu.phone FROM transactions t JOIN customers cu ON cu.id=t.customer_id
                        WHERE t.id=?`).get(txnId);
  if (!t || !t.phone) return;
  sendSms(t.phone, receiptMessage(t.id), { kind: 'receipt', transaction_id: t.id }).catch(() => {});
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

module.exports = { toIntl, ensureToken, receiptUrl, receiptMessage, sendSms, whatsappLink, autoReceipt, dailySummaryText, cfg };
