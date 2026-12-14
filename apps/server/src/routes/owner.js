// Everything the owner's phone dashboard shows, in one call.
const express = require('express');
const router  = express.Router();
const db      = require('../db');
const insights = require('../lib/insights');
const ai = require('../lib/ai');
const { requireRole } = require('../lib/auth');
const { summarize } = require('./shifts');

router.use(requireRole('supervisor'));

const pad = n => String(n).padStart(2, '0');
const dayOf = off => { const d = new Date(Date.now() + off * 86400000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const L = "DATE(created_at,'localtime')";

router.get('/summary', (req, res) => {
  const today = dayOf(0), yday = dayOf(-1), lastWeek = dayOf(-7);
  const now = new Date();
  const nowTime = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  // Sales on a day, optionally only up to the current time (fair comparison)
  const sales = (d, untilNow) => db.prepare(`SELECT COUNT(*) as bills, ROUND(COALESCE(SUM(total_amount),0),2) as total
    FROM transactions WHERE status!='VOIDED' AND ${L}=? ${untilNow ? "AND TIME(created_at,'localtime')<=?" : ''}`)
    .get(...(untilNow ? [d, nowTime] : [d]));

  const t = db.prepare(`SELECT COUNT(*) as bills, ROUND(COALESCE(SUM(total_amount),0),2) as total,
      ROUND(COALESCE(SUM(cash_given-change_given),0),2) as cash, ROUND(COALESCE(SUM(card_amount),0),2) as card,
      ROUND(COALESCE(SUM(mobile_amount),0),2) as mobile, ROUND(COALESCE(SUM(promo_savings),0),2) as promo_savings,
      ROUND(COALESCE(SUM(points_value),0),2) as points_value, COUNT(DISTINCT customer_id) as customers
    FROM transactions WHERE status!='VOIDED' AND ${L}=?`).get(today);
  const refunds = db.prepare(`SELECT COUNT(*) as n, ROUND(COALESCE(SUM(amount),0),2) as total FROM refunds WHERE ${L}=?`).get(today);
  const voids = db.prepare(`SELECT COUNT(*) as n, ROUND(COALESCE(SUM(total_amount),0),2) as total FROM transactions
                            WHERE status='VOIDED' AND ${L}=?`).get(today);

  const hourly = d => {
    const rows = db.prepare(`SELECT CAST(strftime('%H',created_at,'localtime') AS INTEGER) as h, ROUND(SUM(total_amount),2) as total
      FROM transactions WHERE status!='VOIDED' AND ${L}=? GROUP BY h`).all(d);
    const out = Array(24).fill(0);
    rows.forEach(r => { out[r.h] = r.total; });
    return out;
  };

  const ov = insights.overview();
  const shifts = db.prepare(`SELECT s.*, c.name as cashier_name FROM shifts s JOIN cashiers c ON c.id=s.cashier_id
                             WHERE s.status='OPEN' ORDER BY s.opened_at`).all()
    .map(s => { const sm = summarize(s); return { id: s.id, cashier: s.cashier_name, opened_at: s.opened_at,
      sales_count: sm.sales_count, gross_sales: sm.gross_sales, expected_cash: sm.expected_cash }; });

  res.json({
    generated_at: new Date().toISOString(),
    today: { ...t, net: Math.round((t.total - refunds.total) * 100) / 100, avg_bill: t.bills ? Math.round(t.total / t.bills * 100) / 100 : 0 },
    compare: { yesterday_so_far: sales(yday, true), last_week_so_far: sales(lastWeek, true),
               yesterday_full: sales(yday, false), last_week_full: sales(lastWeek, false) },
    hourly: { today: hourly(today), last_week: hourly(lastWeek) },
    by_till: db.prepare(`SELECT COALESCE(till,'—') as till, COUNT(*) as bills, ROUND(SUM(total_amount),2) as total
      FROM transactions WHERE status!='VOIDED' AND ${L}=? GROUP BY COALESCE(till,'—') ORDER BY total DESC`).all(today),
    top_products: db.prepare(`SELECT COALESCE(ti.description,p.name) as name, ROUND(SUM(ti.quantity*COALESCE(ti.units_per,1)),3) as qty,
        ROUND(SUM(ti.price_at_sale*ti.quantity - ti.discount_amount),2) as revenue
      FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id JOIN products p ON p.id=ti.product_id
      WHERE t.status!='VOIDED' AND DATE(t.created_at,'localtime')=? GROUP BY p.id ORDER BY revenue DESC LIMIT 5`).all(today),
    open_shifts: shifts,
    recent: db.prepare(`SELECT t.id, t.receipt_number, t.total_amount, t.payment_method, t.status, t.till, t.created_at,
        c.name as cashier FROM transactions t LEFT JOIN cashiers c ON c.id=t.cashier_id ORDER BY t.id DESC LIMIT 10`).all(),
    alerts: {
      refunds, voids,
      low_stock: db.prepare(`SELECT COUNT(*) as n FROM products WHERE is_active=1 AND track_stock=1 AND stock_quantity<=low_stock_threshold`).get().n,
      urgent_reorders: ov.urgent,
      stockouts_7d: ov.stockouts_7d.slice(0, 6),
      expiring_7d: ov.expiring_7d,
      dead_stock_value: ov.dead_stock_value,
      cash_variances: db.prepare(`SELECT c.name as cashier, s.variance, s.closed_at FROM shifts s JOIN cashiers c ON c.id=s.cashier_id
                                  WHERE s.status='CLOSED' AND DATE(s.closed_at,'localtime')=? AND ABS(s.variance)>=0.01`).all(today),
      cloud_backup: require('../lib/cloudBackup').status(),
      credit: require('../lib/credit').overview(),
      sms_failed: db.prepare(`SELECT COUNT(*) as n FROM message_log WHERE status='failed' AND ${L}=?`).get(today).n,
    },
    ai: { enabled: ai.enabled(), configured: ai.configured() },
  });
});

module.exports = router;
