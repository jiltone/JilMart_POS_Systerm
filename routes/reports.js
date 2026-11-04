const express = require('express');
const router  = express.Router();
const db      = require('../database/db');
const { requireRole } = require('../lib/auth');

// Timestamps are stored in UTC; reports group by the shop's local day.
const LDATE  = "DATE(t.created_at,'localtime')";
const VALID  = "t.status!='VOIDED'";
const localDay = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const refundsOn = date => db.prepare(`SELECT COUNT(*) as count, COALESCE(SUM(amount),0) as total
  FROM refunds WHERE DATE(created_at,'localtime')=?`).get(date);

// Dashboard is used on the checkout screen too, so every logged-in user can read it
router.get('/dashboard', (req, res) => {
  const today = localDay(), yesterday = localDay(-1);
  const day = d => db.prepare(`SELECT COUNT(*) as count, COALESCE(SUM(total_amount),0) as revenue
                               FROM transactions t WHERE ${LDATE}=? AND ${VALID}`).get(d);
  const t = day(today);
  res.json({
    today:         { ...t, refunds: refundsOn(today).total },
    yesterday:     { revenue: day(yesterday).revenue },
    lowStock:      db.prepare(`SELECT COUNT(*) as count FROM products
                               WHERE stock_quantity<=low_stock_threshold AND is_active=1 AND track_stock=1`).get().count,
    totalProducts: db.prepare(`SELECT COUNT(*) as count FROM products WHERE is_active=1`).get().count,
    totalTxnToday: t.count,
    expiring: db.prepare(`SELECT COUNT(*) as n FROM product_batches b JOIN products p ON p.id=b.product_id
      WHERE b.qty_remaining>0 AND p.is_active=1 AND b.expiry_date IS NOT NULL
        AND b.expiry_date <= DATE('now','localtime','+7 days')`).get().n,
    promoSavingsToday: db.prepare(`SELECT COALESCE(SUM(promo_savings),0) as s FROM transactions t
      WHERE ${LDATE}=? AND ${VALID}`).get(today).s,
  });
});

router.use(requireRole('supervisor'));

router.get('/daily', (req, res) => {
  const date = req.query.date || localDay();
  res.json({
    date,
    summary: db.prepare(`SELECT COUNT(*) as transaction_count,
      COALESCE(SUM(total_amount),0) as total_revenue,
      COALESCE(SUM(discount_applied),0) as total_discounts,
      COALESCE(SUM(tax_amount),0) as total_tax,
      COALESCE(AVG(total_amount),0) as avg_transaction,
      COALESCE(MAX(total_amount),0) as max_transaction
      FROM transactions t WHERE ${LDATE}=? AND ${VALID}`).get(date),
    refunds: refundsOn(date),
    voids: db.prepare(`SELECT COUNT(*) as count, COALESCE(SUM(total_amount),0) as total
      FROM transactions t WHERE ${LDATE}=? AND t.status='VOIDED'`).get(date),
    byPayment: db.prepare(`SELECT payment_method,COUNT(*) as count,SUM(total_amount) as total
      FROM transactions t WHERE ${LDATE}=? AND ${VALID} GROUP BY payment_method`).all(date),
    topProducts: db.prepare(`SELECT COALESCE(ti.description,p.name) as name,p.barcode,
      ROUND(SUM((ti.quantity-ti.refunded_qty)*COALESCE(ti.units_per,1)),3) as qty_sold,
      ROUND(SUM((ti.price_at_sale*ti.quantity-ti.discount_amount)*(ti.quantity-ti.refunded_qty)/ti.quantity),2) as revenue
      FROM transaction_items ti JOIN products p ON ti.product_id=p.id
      JOIN transactions t ON ti.transaction_id=t.id
      WHERE ${LDATE}=? AND ${VALID} GROUP BY p.id ORDER BY qty_sold DESC LIMIT 10`).all(date),
    hourly: db.prepare(`SELECT strftime('%H',t.created_at,'localtime') as hour,COUNT(*) as count,
      SUM(total_amount) as revenue FROM transactions t
      WHERE ${LDATE}=? AND ${VALID} GROUP BY hour ORDER BY hour`).all(date),
    transactions: db.prepare(`SELECT t.*,c.name as cashier_name FROM transactions t
      LEFT JOIN cashiers c ON t.cashier_id=c.id
      WHERE ${LDATE}=? ORDER BY t.id DESC`).all(date),
  });
});

router.get('/weekly', (req, res) => {
  res.json(db.prepare(`SELECT ${LDATE} as date,COUNT(*) as transaction_count,
    SUM(total_amount) as revenue FROM transactions t
    WHERE ${LDATE}>=? AND ${VALID}
    GROUP BY date ORDER BY date`).all(localDay(-6)));
});

router.get('/monthly', (req, res) => {
  const month = req.query.month || localDay().slice(0, 7);
  const LMONTH = "strftime('%Y-%m',t.created_at,'localtime')";
  res.json({
    month,
    days:  db.prepare(`SELECT ${LDATE} as date,COUNT(*) as transaction_count,
             SUM(total_amount) as revenue,SUM(discount_applied) as discounts
             FROM transactions t WHERE ${LMONTH}=? AND ${VALID}
             GROUP BY date ORDER BY date`).all(month),
    total: db.prepare(`SELECT COUNT(*) as transaction_count,
             COALESCE(SUM(total_amount),0) as total_revenue,
             COALESCE(SUM(discount_applied),0) as total_discounts
             FROM transactions t WHERE ${LMONTH}=? AND ${VALID}`).get(month),
    refunds: db.prepare(`SELECT COALESCE(SUM(amount),0) as total FROM refunds
             WHERE strftime('%Y-%m',created_at,'localtime')=?`).get(month).total,
  });
});

router.get('/top-products', (req, res) => {
  const { start_date, end_date, limit = 20 } = req.query;
  let sql = `SELECT COALESCE(ti.description,p.name) as name,p.category,p.barcode,
    ROUND(SUM((ti.quantity-ti.refunded_qty)*COALESCE(ti.units_per,1)),3) as qty_sold,
    ROUND(SUM((ti.price_at_sale*ti.quantity-ti.discount_amount)*(ti.quantity-ti.refunded_qty)/ti.quantity),2) as revenue
    FROM transaction_items ti JOIN products p ON ti.product_id=p.id
    JOIN transactions t ON ti.transaction_id=t.id WHERE ${VALID}`;
  const p = [];
  if (start_date) { sql += ` AND ${LDATE}>=?`; p.push(start_date); }
  if (end_date)   { sql += ` AND ${LDATE}<=?`; p.push(end_date); }
  sql += ' GROUP BY p.id ORDER BY revenue DESC LIMIT ?';
  p.push(+limit);
  res.json(db.prepare(sql).all(...p));
});

module.exports = router;
