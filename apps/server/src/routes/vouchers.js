// Gift vouchers: sold at the till (or given free by a supervisor), spent as
// payment later, in one go or bit by bit. The code is a 13-digit EAN starting
// "29", printed as a barcode so the till can scan it.
//
// Selling a voucher is not a sale (no goods leave): the money is held for the
// customer until the voucher is spent, so it is kept apart from sales.
const express = require('express');
const crypto  = require('crypto');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { r2 }  = require('../lib/money');
const { approve, requireRole } = require('../lib/auth');
const { openShiftFor } = require('./shifts');

const fail = (status, error, extra = {}) => ({ status, error, ...extra });
const ean13Check = d12 => (10 - (d12.split('').reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10;

function newCode() {
  for (;;) {
    const body = '29' + String(crypto.randomInt(0, 1e10)).padStart(10, '0');
    const code = body + ean13Check(body);
    if (!db.prepare('SELECT 1 FROM gift_vouchers WHERE code=?').get(code)) return code;
  }
}

const isVoucherCode = c => /^29\d{11}$/.test(String(c || '')) && ean13Check(String(c).slice(0, 12)) === Number(String(c)[12]);
const today = () => db.prepare("SELECT DATE('now','localtime') as d").get().d;

// Whether a voucher can pay right now, and why not
function state(v) {
  if (!v) return { usable: false, reason: 'No voucher has this code' };
  if (v.status === 'CANCELLED') return { usable: false, reason: 'This voucher was cancelled' };
  if (v.expires_on && v.expires_on < today()) return { usable: false, reason: `This voucher expired on ${v.expires_on}` };
  if (!(v.balance > 0.005)) return { usable: false, reason: 'This voucher has been used up' };
  return { usable: true, reason: null };
}
const view = v => ({ id: v.id, code: v.code, initial_value: v.initial_value, balance: r2(v.balance), status: v.status,
  expires_on: v.expires_on, issued_to: v.issued_to, note: v.note, issue_method: v.issue_method, created_at: v.created_at, ...state(v) });

function ledger(v, { kind, amount, method = null, transaction_id = null, cashier_id = null, shift_id = null, note = null }) {
  db.prepare('UPDATE gift_vouchers SET balance=ROUND(balance+?,2) WHERE id=?').run(amount, v.id);
  const bal = db.prepare('SELECT balance FROM gift_vouchers WHERE id=?').get(v.id).balance;
  db.prepare(`INSERT INTO voucher_ledger (voucher_id,kind,amount,balance_after,method,transaction_id,cashier_id,shift_id,note)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(v.id, kind, r2(amount), bal, method, transaction_id, cashier_id, shift_id, note);
  return bal;
}

// ── Sell (or give) a voucher ────────────────────────────────────────────────
router.post('/', (req, res) => {
  const b = req.body || {};
  const amount = r2(b.amount);
  const method = ['CASH', 'CARD', 'MOBILE', 'FREE'].includes(b.method) ? b.method : null;
  if (!(amount >= 1 && amount <= 1000000)) throw fail(400, 'Enter the voucher value');
  if (!method) throw fail(400, 'Choose how it was paid');
  const note = String(b.note || '').trim().slice(0, 200) || null;
  let approvedBy = null;
  if (method === 'FREE') {
    if (!note) throw fail(400, 'Enter why the voucher is free (e.g. competition prize)');
    try { approvedBy = approve(req); }
    catch (e) { throw { ...e, approval_reason: 'A free gift voucher needs a supervisor.' }; }
  }
  const shift = openShiftFor(req.user.id);
  const needShift = db.prepare("SELECT value FROM settings WHERE key='require_shift'").get()?.value !== '0';
  if (method === 'CASH' && needShift && !shift) throw fail(409, 'Open your shift before taking cash', { needs_shift: true });
  const days = Number(db.prepare("SELECT value FROM settings WHERE key='voucher_valid_days'").get()?.value) || 365;

  const v = db.transaction(() => {
    const code = newCode();
    const r = db.prepare(`INSERT INTO gift_vouchers (code,initial_value,balance,expires_on,issued_to,note,issue_method,cashier_id,shift_id)
        VALUES (?,?,0,DATE('now','localtime',?),?,?,?,?,?)`)
      .run(code, amount, `+${days} days`, String(b.issued_to || '').trim().slice(0, 80) || null, note, method, req.user.id, shift?.id ?? null);
    const row = db.prepare('SELECT * FROM gift_vouchers WHERE id=?').get(r.lastInsertRowid);
    ledger(row, { kind: 'ISSUE', amount, method, cashier_id: req.user.id, shift_id: shift?.id ?? null,
                  note: String(b.reference || '').trim().slice(0, 40) || note });
    return db.prepare('SELECT * FROM gift_vouchers WHERE id=?').get(row.id);
  })();
  audit(req, 'VOUCHER_ISSUE', 'voucher', v.id, { code: v.code, amount, method, ...(approvedBy && approvedBy !== req.user.id ? { approved_by: approvedBy } : {}) });
  res.status(201).json(view(v));
});

// ── Look up (till) ───────────────────────────────────────────────────────────
router.get('/check/:code', (req, res) => {
  const code = String(req.params.code).trim();
  const v = db.prepare('SELECT * FROM gift_vouchers WHERE code=?').get(code);
  if (!v) return res.status(404).json({ error: isVoucherCode(code) ? 'No voucher has this code' : 'That is not a gift voucher code' });
  res.json(view(v));
});

// ── Back office ──────────────────────────────────────────────────────────────
router.get('/', requireRole('supervisor'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const rows = db.prepare(`SELECT * FROM gift_vouchers ${q ? 'WHERE code LIKE ? OR issued_to LIKE ?' : ''} ORDER BY id DESC LIMIT 500`)
    .all(...(q ? [`%${q}%`, `%${q}%`] : [])).map(view);
  const t = today();
  const live = db.prepare(`SELECT COUNT(*) as n, COALESCE(ROUND(SUM(balance),2),0) as total FROM gift_vouchers
      WHERE status='ACTIVE' AND balance>0.005 AND (expires_on IS NULL OR expires_on>=?)`).get(t);
  res.json({ vouchers: rows, outstanding: live });
});

router.get('/:id/history', requireRole('supervisor'), (req, res) => {
  const v = db.prepare('SELECT * FROM gift_vouchers WHERE id=?').get(req.params.id);
  if (!v) throw fail(404, 'Voucher not found');
  const rows = db.prepare(`SELECT l.*, t.receipt_number, c.name as cashier_name FROM voucher_ledger l
      LEFT JOIN transactions t ON t.id=l.transaction_id LEFT JOIN cashiers c ON c.id=l.cashier_id
      WHERE l.voucher_id=? ORDER BY l.id`).all(v.id);
  res.json({ voucher: view(v), rows });
});

router.post('/:id/cancel', requireRole('supervisor'), (req, res) => {
  const v = db.prepare('SELECT * FROM gift_vouchers WHERE id=?').get(req.params.id);
  if (!v) throw fail(404, 'Voucher not found');
  if (v.status === 'CANCELLED') throw fail(409, 'Already cancelled');
  const reason = String(req.body.reason || '').trim();
  if (!reason) throw fail(400, 'Enter a reason');
  db.transaction(() => {
    if (v.balance > 0) ledger(v, { kind: 'CANCEL', amount: -v.balance, cashier_id: req.user.id, note: reason.slice(0, 200) });
    db.prepare("UPDATE gift_vouchers SET status='CANCELLED' WHERE id=?").run(v.id);
  })();
  audit(req, 'VOUCHER_CANCEL', 'voucher', v.id, { code: v.code, balance: v.balance, reason });
  res.json(view(db.prepare('SELECT * FROM gift_vouchers WHERE id=?').get(v.id)));
});

module.exports = router;
module.exports.ledger = ledger;
module.exports.state = state;
module.exports.isVoucherCode = isVoucherCode;
