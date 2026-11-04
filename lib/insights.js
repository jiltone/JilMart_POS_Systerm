// Sales forecasting & stock insights — plain statistics on the shop's own
// history, so it runs on the server with no internet or AI service.
//
// For each product:
//   level   = recent average units/day (exponentially weighted, half-life 14
//             days, with the shop's day-of-week pattern taken out)
//   demand  = level × day-of-week factor, summed over the days ahead
//   safety  = 1.65 × daily variation × √lead time   (≈95% service level)
//   reorder when stock + on order < demand during the supplier's lead time + safety
const db = require('../database/db');

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const r3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
const pad = n => String(n).padStart(2, '0');
const dayStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const setting = (k, def) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value || def;

const SOLD = `SUM((ti.quantity - ti.refunded_qty) * COALESCE(ti.units_per,1))`;
const NET  = `SUM((ti.price_at_sale*ti.quantity - ti.discount_amount) * (ti.quantity-ti.refunded_qty) / ti.quantity)`;

// The days the averages are taken over: up to `days` long, never before the
// shop's first sale, and ending yesterday (today is only half over)
function window(days) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const first = db.prepare(`SELECT MIN(DATE(created_at,'localtime')) as d FROM transactions WHERE status!='VOIDED'`).get().d;
  let end = addDays(today, -1);
  let start = addDays(today, -days);
  if (first) {
    const f = new Date(first + 'T00:00:00');
    if (f > start) start = f;
    if (f >= today) end = today;          // brand-new shop: use today too
  }
  const n = Math.max(1, Math.round((end - start) / 86400000) + 1);
  return { start, end, n, today, hasHistory: !!first };
}

// How busy each weekday is compared with an average day (whole shop)
function weekdayFactors(start, end) {
  const rows = db.prepare(`SELECT DATE(t.created_at,'localtime') as d, ${SOLD} as q
    FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id
    WHERE t.status!='VOIDED' AND DATE(t.created_at,'localtime') BETWEEN ? AND ? GROUP BY d`).all(dayStr(start), dayStr(end));
  const byDay = new Map(rows.map(r => [r.d, r.q]));
  const sum = Array(7).fill(0), cnt = Array(7).fill(0);
  for (let d = new Date(start); d <= end; d = addDays(d, 1)) {
    sum[d.getDay()] += byDay.get(dayStr(d)) || 0;
    cnt[d.getDay()] += 1;
  }
  const total = sum.reduce((a, b) => a + b, 0), days = cnt.reduce((a, b) => a + b, 0);
  const avg = days ? total / days : 0;
  if (!avg) return Array(7).fill(1);
  // Shrink towards 1 when there are few weeks of data
  return sum.map((s, i) => {
    const k = 2;
    const f = (s + k * avg) / ((cnt[i] + k) * avg);
    return Math.min(2.5, Math.max(0.3, f));
  });
}

function onOrder() {
  const m = new Map();
  db.prepare(`SELECT i.product_id, SUM(MAX(i.qty_ordered - i.qty_received, 0)) as q FROM po_items i
              JOIN purchase_orders po ON po.id=i.po_id WHERE po.status IN ('ORDERED','PARTIAL')
              GROUP BY i.product_id`).all().forEach(r => m.set(r.product_id, r.q || 0));
  return m;
}

function forecast({ days, supplierId = null } = {}) {
  days = Math.min(Math.max(Number(days) || Number(setting('forecast_days', 56)), 14), 365);
  const cover = Math.max(1, Number(setting('reorder_cover_days', 14)));
  const w = window(days);
  const factors = weekdayFactors(w.start, w.end);
  const ordered = onOrder();

  const sales = new Map();   // product_id -> Map(day -> qty)
  db.prepare(`SELECT ti.product_id, DATE(t.created_at,'localtime') as d, ${SOLD} as q
    FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id
    WHERE t.status!='VOIDED' AND DATE(t.created_at,'localtime') BETWEEN ? AND ?
    GROUP BY ti.product_id, d`).all(dayStr(w.start), dayStr(w.end)).forEach(r => {
      if (!sales.has(r.product_id)) sales.set(r.product_id, new Map());
      sales.get(r.product_id).set(r.d, r.q || 0);
    });

  let sql = `SELECT p.*, s.name as supplier_name, COALESCE(s.lead_time_days, 3) as lead_time
    FROM products p LEFT JOIN suppliers s ON s.id=p.supplier_id
    WHERE p.is_active=1 AND p.track_stock=1`;
  const params = [];
  if (supplierId) { sql += ' AND p.supplier_id=?'; params.push(supplierId); }

  const rank = { urgent: 0, reorder: 1, low: 2, ok: 3, no_sales: 4 };
  return db.prepare(sql).all(...params).map(p => {
    const lead = Math.max(1, Number(p.lead_time) || 3);
    const daily = sales.get(p.id) || new Map();
    // De-seasonalised daily series, oldest first
    const xs = [];
    for (let i = 0; i < w.n; i++) {
      const d = addDays(w.start, i);
      xs.push((daily.get(dayStr(d)) || 0) / factors[d.getDay()]);
    }
    let ws = 0, wsum = 0;
    xs.forEach((x, i) => { const wt = Math.pow(0.5, (w.n - 1 - i) / 14); ws += wt; wsum += wt * x; });
    const level = ws ? wsum / ws : 0;
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
    const salesDays = [...daily.values()].filter(q => q > 0).length;

    // Trend: last 14 days vs the 14 before
    let trend = null;
    if (w.n >= 28) {
      const recent = xs.slice(-14).reduce((a, b) => a + b, 0), before = xs.slice(-28, -14).reduce((a, b) => a + b, 0);
      if (before > 0) trend = Math.round((recent / before - 1) * 100);
    }

    const demandOver = n => { let s = 0; for (let i = 1; i <= n; i++) s += level * factors[addDays(w.today, i).getDay()]; return s; };
    const leadDemand = demandOver(lead);
    const safety = 1.65 * sd * Math.sqrt(lead);
    const reorderPoint = leadDemand + safety;
    const incoming = ordered.get(p.id) || 0;
    const position = p.stock_quantity + incoming;
    const daysLeft = level > 0.0001 ? p.stock_quantity / level : null;

    let status, suggested = 0;
    if (level <= 0.0001) {
      status = p.stock_quantity <= p.low_stock_threshold ? 'low' : 'no_sales';
      if (status === 'low') suggested = Math.max(1, p.low_stock_threshold * 2 - p.stock_quantity) - incoming;
    } else {
      status = daysLeft < lead ? 'urgent' : position < reorderPoint ? 'reorder' : 'ok';
      if (status !== 'ok') suggested = demandOver(lead + cover) + safety - position;
    }
    suggested = suggested > 0 ? (p.is_weighed ? Math.ceil(suggested * 10) / 10 : Math.ceil(suggested)) : 0;

    return {
      id: p.id, name: p.name, barcode: p.barcode, unit: p.unit, category: p.category, is_weighed: p.is_weighed,
      supplier_id: p.supplier_id, supplier_name: p.supplier_name, lead_time: lead,
      stock: p.stock_quantity, on_order: r3(incoming), cost_price: p.cost_price,
      avg_daily: r3(level), trend_pct: trend, next_7_days: r3(demandOver(7)),
      days_left: daysLeft == null ? null : Math.round(daysLeft * 10) / 10,
      stockout_date: daysLeft == null ? null : dayStr(addDays(w.today, Math.floor(daysLeft))),
      reorder_point: r3(reorderPoint), safety_stock: r3(safety),
      suggested_qty: suggested, order_value: r2(suggested * p.cost_price),
      status, confidence: salesDays >= 14 ? 'good' : salesDays >= 5 ? 'fair' : 'low',
    };
  }).sort((a, b) => rank[a.status] - rank[b.status] || (a.days_left ?? 1e9) - (b.days_left ?? 1e9));
}

// Stock that isn't selling: money sitting on the shelf
function slowMovers(days = 30) {
  days = Math.min(Math.max(Number(days) || 30, 7), 365);
  return db.prepare(`SELECT p.id, p.name, p.barcode, p.unit, p.category, p.stock_quantity, p.cost_price,
      ROUND(p.stock_quantity * p.cost_price, 2) as stock_value,
      (SELECT MAX(t.created_at) FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id
         WHERE ti.product_id=p.id AND t.status!='VOIDED') as last_sold,
      (SELECT COALESCE(${SOLD},0) FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id
         WHERE ti.product_id=p.id AND t.status!='VOIDED' AND t.created_at >= datetime('now', ?)) as sold_recent
    FROM products p WHERE p.is_active=1 AND p.track_stock=1 AND p.stock_quantity > 0`).all(`-${days} days`)
    .filter(r => !r.sold_recent)
    .map(r => ({ ...r, days_since_sale: r.last_sold ? Math.floor((Date.now() - Date.parse(r.last_sold.replace(' ', 'T') + 'Z')) / 86400000) : null }))
    .sort((a, b) => b.stock_value - a.stock_value);
}

// ABC: A = products making the first 80% of sales, B = next 15%, C = the rest
function abc(days = 90) {
  days = Math.min(Math.max(Number(days) || 90, 7), 365);
  const rows = db.prepare(`SELECT p.id, p.name, p.category, p.cost_price, ${SOLD} as qty, ${NET} as revenue
    FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id JOIN products p ON p.id=ti.product_id
    WHERE t.status!='VOIDED' AND t.created_at >= datetime('now', ?) AND p.barcode!='MISC'
    GROUP BY p.id HAVING revenue > 0 ORDER BY revenue DESC`).all(`-${days} days`);
  const total = rows.reduce((s, r) => s + r.revenue, 0);
  let run = 0;
  return {
    days, total_revenue: r2(total),
    products: rows.map(r => {
      run += r.revenue;
      const share = total ? run / total : 0;
      const profit = r.revenue - r.qty * r.cost_price;
      return { id: r.id, name: r.name, category: r.category, qty: r3(r.qty), revenue: r2(r.revenue),
               profit: r2(profit), margin_pct: r.revenue ? Math.round(profit / r.revenue * 1000) / 10 : 0,
               share_pct: total ? Math.round(r.revenue / total * 1000) / 10 : 0,
               class: share <= 0.8 || run === r.revenue ? 'A' : share <= 0.95 ? 'B' : 'C' };
    }),
  };
}

function overview() {
  const f = forecast();
  const slow = slowMovers(60);
  const value = db.prepare(`SELECT COALESCE(SUM(stock_quantity*cost_price),0) as v FROM products
                            WHERE is_active=1 AND track_stock=1 AND stock_quantity>0`).get().v;
  const in7 = dayStr(addDays(new Date(), 7));
  return {
    stock_value: r2(value),
    dead_stock_value: r2(slow.reduce((s, r) => s + r.stock_value, 0)),
    dead_stock_count: slow.length,
    urgent: f.filter(r => r.status === 'urgent').length,
    reorder: f.filter(r => r.status === 'reorder' || r.status === 'low').length,
    reorder_value: r2(f.reduce((s, r) => s + r.order_value, 0)),
    stockouts_7d: f.filter(r => r.stockout_date && r.stockout_date <= in7)
                   .map(r => ({ id: r.id, name: r.name, stockout_date: r.stockout_date, days_left: r.days_left })),
    expiring_7d: db.prepare(`SELECT COUNT(*) as n FROM product_batches b JOIN products p ON p.id=b.product_id
      WHERE b.qty_remaining>0 AND p.is_active=1 AND b.expiry_date IS NOT NULL
        AND b.expiry_date <= DATE('now','localtime','+7 days')`).get().n,
  };
}

module.exports = { forecast, slowMovers, abc, overview };
