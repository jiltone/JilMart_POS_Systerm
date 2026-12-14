const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { r2 }  = require('../lib/money');
const { atLeast, requireRole } = require('../lib/auth');

// Everything a Z-report needs, worked out from the shift's sales and refunds.
function summarize(shift) {
  const s = db.prepare(`SELECT COUNT(*) as sales_count,
      COALESCE(SUM(total_amount),0)            as gross_sales,
      COALESCE(SUM(discount_applied),0)        as discounts,
      COALESCE(SUM(tax_amount),0)              as tax,
      COALESCE(SUM(cash_given-change_given),0) as cash_sales,
      COALESCE(SUM(card_amount),0)             as card_sales,
      COALESCE(SUM(mobile_amount),0)           as mobile_sales,
      COALESCE(SUM(CASE WHEN card_amount>0 THEN 1 ELSE 0 END),0)   as card_count,
      COALESCE(SUM(CASE WHEN mobile_amount>0 THEN 1 ELSE 0 END),0) as mobile_count,
      COALESCE(SUM(credit_amount),0)           as credit_sales,
      COALESCE(SUM(voucher_amount),0)          as voucher_sales,
      COALESCE(SUM(CASE WHEN credit_amount>0 THEN 1 ELSE 0 END),0) as credit_count
    FROM transactions WHERE shift_id=? AND status!='VOIDED'`).get(shift.id);
  const v = db.prepare(`SELECT COUNT(*) as count, COALESCE(SUM(total_amount),0) as total
    FROM transactions WHERE shift_id=? AND status='VOIDED'`).get(shift.id);
  const refunds = db.prepare(`SELECT method, COUNT(*) as count, SUM(amount) as total
    FROM refunds WHERE shift_id=? GROUP BY method`).all(shift.id);

  // Money customers paid off their credit accounts during this shift
  const pay = db.prepare(`SELECT method, COUNT(*) as count, -SUM(amount) as total FROM credit_ledger
    WHERE shift_id=? AND kind='PAYMENT' GROUP BY method`).all(shift.id);
  const payOf = m => pay.filter(p => p.method === m).reduce((t, p) => t + p.total, 0);
  // Gift vouchers sold during this shift (money held for the customer, not a sale)
  const vs = db.prepare(`SELECT method, COUNT(*) as count, SUM(amount) as total FROM voucher_ledger
    WHERE shift_id=? AND kind='ISSUE' GROUP BY method`).all(shift.id);
  const vsOf = m => vs.filter(v => v.method === m).reduce((t, v) => t + v.total, 0);

  const refundTotal = refunds.reduce((t, r) => t + r.total, 0);
  const cashRefunds = refunds.filter(r => r.method === 'CASH').reduce((t, r) => t + r.total, 0);
  const expected    = r2(shift.opening_float + s.cash_sales - cashRefunds + payOf('CASH') + vsOf('CASH'));

  return {
    sales_count:   s.sales_count,
    gross_sales:   r2(s.gross_sales),
    discounts:     r2(s.discounts),
    tax:           r2(s.tax),
    net_sales:     r2(s.gross_sales - refundTotal),
    cash_sales:    r2(s.cash_sales),
    card_sales:    r2(s.card_sales),
    mobile_sales:  r2(s.mobile_sales),
    card_count:    s.card_count,
    mobile_count:  s.mobile_count,
    credit_sales:  r2(s.credit_sales),
    credit_count:  s.credit_count,
    voucher_sales: r2(s.voucher_sales),
    vouchers_sold: { count: vs.reduce((t, v) => t + v.count, 0), total: r2(vs.reduce((t, v) => t + v.total, 0)),
                     cash: r2(vsOf('CASH')), card: r2(vsOf('CARD')), mobile: r2(vsOf('MOBILE')), free: r2(vsOf('FREE')) },
    credit_payments: { count: pay.reduce((t, p) => t + p.count, 0), total: r2(pay.reduce((t, p) => t + p.total, 0)),
                       cash: r2(payOf('CASH')), card: r2(payOf('CARD')), mobile: r2(payOf('MOBILE')) },
    voids:         { count: v.count, total: r2(v.total) },
    refunds:       refunds.map(r => ({ ...r, total: r2(r.total) })),
    refund_total:  r2(refundTotal),
    cash_refunds:  r2(cashRefunds),
    opening_float: r2(shift.opening_float),
    expected_cash: expected,
  };
}

function withDetails(shift) {
  const cashier = db.prepare('SELECT name FROM cashiers WHERE id=?').get(shift.cashier_id);
  const summary = shift.status === 'CLOSED' && shift.summary ? JSON.parse(shift.summary) : summarize(shift);
  return { ...shift, cashier_name: cashier?.name, summary };
}

function openShiftFor(cashierId) {
  return db.prepare("SELECT * FROM shifts WHERE cashier_id=? AND status='OPEN'").get(cashierId);
}

router.get('/current', (req, res) => {
  const s = openShiftFor(req.user.id);
  res.json(s ? withDetails(s) : null);
});

router.post('/open', (req, res) => {
  if (openShiftFor(req.user.id)) return res.status(409).json({ error: 'You already have an open shift' });
  const float = r2(req.body.opening_float);
  if (float < 0) return res.status(400).json({ error: 'Opening float cannot be negative' });
  const r = db.prepare('INSERT INTO shifts (cashier_id,opening_float) VALUES (?,?)').run(req.user.id, float);
  audit(req, 'SHIFT_OPEN', 'shift', r.lastInsertRowid, { opening_float: float });
  res.status(201).json(withDetails(db.prepare('SELECT * FROM shifts WHERE id=?').get(r.lastInsertRowid)));
});

router.post('/:id/close', (req, res) => {
  const shift = db.prepare('SELECT * FROM shifts WHERE id=?').get(req.params.id);
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (shift.status !== 'OPEN') return res.status(409).json({ error: 'Shift is already closed' });
  if (shift.cashier_id !== req.user.id && !atLeast(req.user.role, 'supervisor'))
    return res.status(403).json({ error: 'You can only close your own shift' });

  const counted = Number(req.body.counted_cash);
  if (!Number.isFinite(counted) || counted < 0) return res.status(400).json({ error: 'Enter the counted cash amount' });

  const summary  = summarize(shift);
  const variance = r2(counted - summary.expected_cash);
  summary.counted_cash = r2(counted);
  summary.variance     = variance;

  db.prepare(`UPDATE shifts SET status='CLOSED', expected_cash=?, counted_cash=?, variance=?,
              summary=?, notes=?, closed_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(summary.expected_cash, r2(counted), variance, JSON.stringify(summary), req.body.notes || '', shift.id);
  audit(req, 'SHIFT_CLOSE', 'shift', shift.id, { expected: summary.expected_cash, counted: r2(counted), variance });
  res.json(withDetails(db.prepare('SELECT * FROM shifts WHERE id=?').get(shift.id)));
});

router.get('/', requireRole('supervisor'), (req, res) => {
  const { date } = req.query;
  let sql = `SELECT s.*, c.name as cashier_name FROM shifts s JOIN cashiers c ON c.id=s.cashier_id`;
  const p = [];
  if (date) { sql += ` WHERE DATE(s.opened_at,'localtime')=?`; p.push(date); }
  sql += ' ORDER BY s.opened_at DESC LIMIT 100';
  res.json(db.prepare(sql).all(...p).map(s => ({ ...s, summary: s.summary ? JSON.parse(s.summary) : null })));
});

router.get('/:id', (req, res) => {
  const shift = db.prepare('SELECT * FROM shifts WHERE id=?').get(req.params.id);
  if (!shift) return res.status(404).json({ error: 'Shift not found' });
  if (shift.cashier_id !== req.user.id && !atLeast(req.user.role, 'supervisor'))
    return res.status(403).json({ error: 'Not allowed' });
  res.json(withDetails(shift));
});

module.exports = router;
module.exports.openShiftFor = openShiftFor;
module.exports.summarize = summarize;
