const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const credit  = require('../lib/credit');
const { r2 }  = require('../lib/money');
const { openShiftFor } = require('./shifts');
const { emit } = require('../lib/events');

// Sri Lankan mobile numbers: keep digits, store as 0XXXXXXXXX
function normPhone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('94') && d.length === 11) d = '0' + d.slice(2);
  if (d.length === 9) d = '0' + d;
  return d;
}

const withAccount = c => c && ({ ...c, account: credit.account(c) });

// Search by phone (any part) or name — used at the till
router.get('/', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (req.query.owes === '1') {
    return res.json(db.prepare('SELECT * FROM customers WHERE credit_balance>0.005 ORDER BY credit_balance DESC').all().map(withAccount));
  }
  if (!q) {
    return res.json(db.prepare(`SELECT * FROM customers WHERE is_active=1
                                ORDER BY last_visit IS NULL, last_visit DESC LIMIT ?`).all(Math.min(+req.query.limit || 50, 500)));
  }
  const digits = q.replace(/\D/g, '');
  res.json(db.prepare(`SELECT * FROM customers WHERE is_active=1 AND (name LIKE ? ${digits.length >= 3 ? 'OR phone LIKE ?' : ''})
                       ORDER BY name LIMIT 20`).all(...[`%${q}%`, ...(digits.length >= 3 ? [`%${digits.replace(/^94/, '')}%`] : [])]));
});

// Money owed to the shop across all customers (supervisors)
router.get('/credit/overview', requireRole('supervisor'), (req, res) => res.json(credit.overview()));

router.get('/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  c.recent = db.prepare(`SELECT id,receipt_number,total_amount,credit_amount,points_earned,points_redeemed,status,created_at
                         FROM transactions WHERE customer_id=? ORDER BY id DESC LIMIT 20`).all(c.id);
  res.json(withAccount(c));
});

// Statement: every change to the balance between two dates, with the balance brought forward
router.get('/:id/ledger', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
  const from = day(req.query.from), to = day(req.query.to);
  const L = "DATE(l.created_at,'localtime')";
  const opening = from ? (db.prepare(`SELECT balance_after FROM credit_ledger l WHERE customer_id=? AND ${L}<? ORDER BY id DESC LIMIT 1`)
    .get(c.id, from)?.balance_after ?? 0) : 0;
  const rows = db.prepare(`SELECT l.*, t.receipt_number, ca.name as cashier_name FROM credit_ledger l
      LEFT JOIN transactions t ON t.id=l.transaction_id LEFT JOIN cashiers ca ON ca.id=l.cashier_id
      WHERE l.customer_id=? ${from ? `AND ${L}>=?` : ''} ${to ? `AND ${L}<=?` : ''} ORDER BY l.id`)
    .all(c.id, ...(from ? [from] : []), ...(to ? [to] : []));
  res.json({ customer: withAccount(c), from, to, opening: r2(opening), rows,
             closing: rows.length ? rows[rows.length - 1].balance_after : r2(opening) });
});

// Customer pays off (part of) what they owe — at the till or in the back office
router.post('/:id/payments', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const amount = r2(req.body.amount);
  const method = ['CASH', 'CARD', 'MOBILE'].includes(req.body.method) ? req.body.method : null;
  if (!(amount > 0)) return res.status(400).json({ error: 'Enter the amount paid' });
  if (!method) return res.status(400).json({ error: 'Choose how they paid' });
  if (amount > r2(c.credit_balance))
    return res.status(400).json({ error: `${c.name} only owes ${r2(c.credit_balance).toFixed(2)}` });
  const shift = openShiftFor(req.user.id);
  const needShift = db.prepare("SELECT value FROM settings WHERE key='require_shift'").get()?.value !== '0';
  if (method === 'CASH' && needShift && !shift)
    return res.status(409).json({ error: 'Open your shift before taking cash', needs_shift: true });

  const entry = db.transaction(() => {
    const now = db.prepare('SELECT credit_balance FROM customers WHERE id=?').get(c.id).credit_balance;
    if (amount > r2(now)) throw { status: 409, error: `${c.name}'s account just changed — please try again` };
    return credit.post(c.id, { kind: 'PAYMENT', amount: -amount, method,
      reference: String(req.body.reference || '').trim().slice(0, 40) || null, note: String(req.body.note || '').trim().slice(0, 200) || null,
      cashier_id: req.user.id, shift_id: shift?.id ?? null });
  })();
  audit(req, 'CREDIT_PAYMENT', 'customer', c.id, { name: c.name, amount, method, balance: entry.balance_after });
  emit('sale', { credit_payment: amount });
  const row = db.prepare(`SELECT l.*, ca.name as cashier_name FROM credit_ledger l LEFT JOIN cashiers ca ON ca.id=l.cashier_id WHERE l.id=?`).get(entry.id);
  res.status(201).json({ payment: row, customer: withAccount(db.prepare('SELECT * FROM customers WHERE id=?').get(c.id)) });
});

// Opening balances from the paper book, and corrections — supervisors only, always logged
router.post('/:id/credit-adjust', requireRole('supervisor'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const amount = r2(req.body.amount);
  const note = String(req.body.note || '').trim();
  if (!amount) return res.status(400).json({ error: 'Enter the amount to add (+) or take off (−)' });
  if (!note) return res.status(400).json({ error: 'Enter a reason' });
  const entry = db.transaction(() => credit.post(c.id, { kind: 'ADJUST', amount, note: note.slice(0, 200), cashier_id: req.user.id }))();
  audit(req, 'CREDIT_ADJUST', 'customer', c.id, { name: c.name, amount, note, balance: entry.balance_after });
  res.status(201).json(withAccount(db.prepare('SELECT * FROM customers WHERE id=?').get(c.id)));
});

// SMS reminder of what they owe
router.post('/:id/remind', requireRole('supervisor'), async (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  if (!(c.credit_balance > 0.005)) return res.status(400).json({ error: `${c.name} doesn't owe anything` });
  if (c.sms_opt_out) return res.status(400).json({ error: `${c.name} asked not to get SMS — remind them in person` });
  const notify = require('../lib/notify');
  const store = db.prepare("SELECT value FROM settings WHERE key='store_name'").get()?.value || 'JilMart';
  const a = credit.account(c);
  const msg = `Dear ${c.name}, your account at ${store} has a balance of LKR ${a.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    + (a.owing_since ? ` (since ${new Date(String(a.owing_since).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB')})` : '')
    + '. Please settle it at your next visit. Thank you!';
  try {
    await notify.sendSms(c.phone, msg, { kind: 'reminder', cashier_id: req.user.id });
    audit(req, 'CREDIT_REMINDER', 'customer', c.id, { name: c.name, balance: a.balance });
    res.json({ sent: true, message: msg });
  } catch (e) { res.status(400).json({ error: e.error || e.message || 'SMS failed' }); }
});

// Cashiers can sign customers up at the till
router.post('/', (req, res) => {
  const name  = String(req.body.name || '').trim();
  const phone = normPhone(req.body.phone);
  if (!name) return res.status(400).json({ error: 'Enter the customer name' });
  if (!/^0\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a 10-digit phone number, e.g. 0771234567' });
  // PDPA: the customer must agree before we keep their details
  if (req.body.consent !== true && req.body.consent !== 1 && req.body.consent !== '1')
    return res.status(400).json({ error: 'Ask the customer if we may keep their name and phone number, and tick the box' });
  try {
    const r = db.prepare(`INSERT INTO customers (name,phone,email,notes,consent_at,consent_by,marketing_ok)
                          VALUES (?,?,?,?,CURRENT_TIMESTAMP,?,?)`)
      .run(name.slice(0, 80), phone, String(req.body.email || '').slice(0, 120), String(req.body.notes || '').slice(0, 200),
           req.user.id, Number(req.body.marketing_ok) ? 1 : 0);
    audit(req, 'CUSTOMER_CREATE', 'customer', r.lastInsertRowid, { name, phone, consent: true, marketing_ok: Number(req.body.marketing_ok) ? 1 : 0 });
    res.status(201).json(db.prepare('SELECT * FROM customers WHERE id=?').get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes('UNIQUE')) {
      const ex = db.prepare('SELECT * FROM customers WHERE phone=?').get(phone);
      return res.status(409).json({ error: `${phone} already belongs to ${ex.name}`, customer: ex });
    }
    throw e;
  }
});

router.put('/:id', requireRole('supervisor'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  if (c.erased_at) return res.status(400).json({ error: "This customer's details were erased" });
  const phone = req.body.phone != null ? normPhone(req.body.phone) : c.phone;
  if (!/^0\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a 10-digit phone number' });
  try {
    const limit = req.body.credit_limit == null ? c.credit_limit : r2(req.body.credit_limit);
    const days  = req.body.credit_days == null ? c.credit_days : Math.trunc(Number(req.body.credit_days));
    if (!(limit >= 0)) return res.status(400).json({ error: 'The credit limit cannot be negative' });
    if (!(days >= 1 && days <= 365)) return res.status(400).json({ error: 'Pay within must be 1–365 days' });
    db.prepare('UPDATE customers SET name=?,phone=?,email=?,notes=?,is_active=?,credit_limit=?,credit_days=? WHERE id=?').run(
      String(req.body.name ?? c.name).trim().slice(0, 80) || c.name, phone,
      String(req.body.email ?? c.email).slice(0, 120), String(req.body.notes ?? c.notes).slice(0, 200),
      req.body.is_active == null ? c.is_active : (Number(req.body.is_active) ? 1 : 0), limit, days, c.id);
    if (limit !== c.credit_limit) audit(req, 'CREDIT_LIMIT', 'customer', c.id, { name: c.name, from: c.credit_limit, to: limit });
    // PDPA choices; each change is logged
    const flag = (k) => (req.body[k] == null ? c[k] : (Number(req.body[k]) ? 1 : 0));
    const mk = flag('marketing_ok'), out = flag('sms_opt_out');
    const consentNow = !c.consent_at && (req.body.consent === true || req.body.consent === 1 || req.body.consent === '1');
    db.prepare(`UPDATE customers SET marketing_ok=?, sms_opt_out=?,
        consent_at=CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE consent_at END, consent_by=CASE WHEN ? THEN ? ELSE consent_by END WHERE id=?`)
      .run(out ? 0 : mk, out, consentNow ? 1 : 0, consentNow ? 1 : 0, req.user.id, c.id);
    if (mk !== c.marketing_ok || out !== c.sms_opt_out || consentNow)
      audit(req, 'CUSTOMER_PRIVACY', 'customer', c.id, { name: c.name, marketing_ok: out ? 0 : mk, sms_opt_out: out, consent_recorded: consentNow || undefined });
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Another customer has that phone number' });
    throw e;
  }
  audit(req, 'CUSTOMER_UPDATE', 'customer', c.id, { name: req.body.name, phone });
  res.json(withAccount(db.prepare('SELECT * FROM customers WHERE id=?').get(c.id)));
});

// Manual points correction (e.g. goodwill, fixing a mistake) — always logged
// PDPA: everything we hold about one customer (a copy for them, on request)
router.get('/:id/export', requireRole('supervisor'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const by = id => (id ? db.prepare('SELECT name FROM cashiers WHERE id=?').get(id)?.name || null : null);
  const out = {
    exported_at: new Date().toISOString(),
    shop: db.prepare("SELECT value FROM settings WHERE key='store_name'").get()?.value || 'JilMart Supermarket',
    customer: { name: c.name, phone: c.phone, email: c.email || null, notes: c.notes || null, joined: c.created_at,
      consent_recorded: c.consent_at, consent_recorded_by: by(c.consent_by), offers_by_sms: !!c.marketing_ok, no_sms: !!c.sms_opt_out,
      loyalty_points: c.points, total_spent: c.total_spent, visits: c.visits, last_visit: c.last_visit,
      credit_limit: c.credit_limit, amount_owed: c.credit_balance },
    purchases: db.prepare(`SELECT receipt_number, created_at, total_amount, payment_method, points_earned, points_redeemed, status
        FROM transactions WHERE customer_id=? ORDER BY id`).all(c.id),
    account: db.prepare('SELECT created_at, kind, amount, balance_after, method, note FROM credit_ledger WHERE customer_id=? ORDER BY id').all(c.id),
    messages_sent: db.prepare(`SELECT created_at, channel, kind, status, message FROM message_log WHERE to_number IN (?,?) ORDER BY id`).all(c.phone, '94' + c.phone.slice(1)),
  };
  audit(req, 'CUSTOMER_EXPORT', 'customer', c.id, { name: c.name });
  res.json(out);
});

// PDPA: erase a customer's personal data. Sales stay (the law needs the
// records) but no longer point to a person. Not while they owe money.
router.post('/:id/erase', requireRole('admin'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  if (c.erased_at) return res.status(409).json({ error: 'Already erased' });
  if (c.credit_balance > 0.005) return res.status(400).json({ error: `${c.name} still owes LKR ${c.credit_balance.toFixed(2)} — settle the account first` });
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Enter the reason (e.g. the customer asked)' });
  db.transaction(() => {
    db.prepare(`UPDATE customers SET name=?, phone=?, email='', notes='', is_active=0, marketing_ok=0, sms_opt_out=1,
        points=0, erased_at=CURRENT_TIMESTAMP WHERE id=?`).run(`Erased customer #${c.id}`, `ERASED-${c.id}`, c.id);
    db.prepare("UPDATE message_log SET to_number=?, message='[erased]' WHERE to_number IN (?,?)").run(`ERASED-${c.id}`, c.phone, '94' + c.phone.slice(1));
  })();
  audit(req, 'CUSTOMER_ERASE', 'customer', c.id, { reason });   // the log keeps no name or phone
  res.json({ success: true });
});

router.post('/:id/points', requireRole('supervisor'), (req, res) => {
  const change = Math.trunc(Number(req.body.change));
  const reason = String(req.body.reason || '').trim();
  if (!change) return res.status(400).json({ error: 'Enter the points to add or remove' });
  if (!reason) return res.status(400).json({ error: 'Enter a reason' });
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  db.prepare('UPDATE customers SET points=MAX(0,points+?) WHERE id=?').run(change, c.id);
  audit(req, 'POINTS_ADJUST', 'customer', c.id, { name: c.name, from: c.points, change, reason });
  res.json(db.prepare('SELECT * FROM customers WHERE id=?').get(c.id));
});

module.exports = router;
module.exports.normPhone = normPhone;
