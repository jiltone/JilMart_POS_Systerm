const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { r2 }  = require('../lib/money');
const { requireRole } = require('../lib/auth');
const { emitStock } = require('../lib/events');
const { r3, addBatch, consumeBatches } = require('../lib/stock');
const insights = require('../lib/insights');

router.use(requireRole('supervisor'));

const fail = (status, error) => ({ status, error });

// ── Suppliers ────────────────────────────────────────────────────────────────
router.get('/suppliers', (req, res) => {
  res.json(db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM products p WHERE p.supplier_id=s.id AND p.is_active=1) as product_count,
                         (SELECT COALESCE(ROUND(SUM(total),2),0) FROM supplier_returns r WHERE r.supplier_id=s.id AND r.status='CREDIT_DUE') as credit_due
                       FROM suppliers s ORDER BY s.is_active DESC, s.name`).all());
});

function supplierFields(b, before = {}) {
  const name = String(b.name ?? before.name ?? '').trim();
  if (!name) throw fail(400, 'Enter the supplier name');
  const t = (k, n) => String(b[k] ?? before[k] ?? '').slice(0, n);
  const lead = Math.round(Number(b.lead_time_days ?? before.lead_time_days ?? 3));
  if (!(lead >= 0 && lead <= 120)) throw fail(400, 'Lead time must be 0–120 days');
  return [name.slice(0, 80), t('contact', 80), t('phone', 30), t('email', 120), t('address', 200), t('notes', 300), lead];
}

router.post('/suppliers', (req, res) => {
  const r = db.prepare('INSERT INTO suppliers (name,contact,phone,email,address,notes,lead_time_days) VALUES (?,?,?,?,?,?,?)')
    .run(...supplierFields(req.body));
  audit(req, 'SUPPLIER_CREATE', 'supplier', r.lastInsertRowid, { name: req.body.name });
  res.status(201).json(db.prepare('SELECT * FROM suppliers WHERE id=?').get(r.lastInsertRowid));
});

router.put('/suppliers/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM suppliers WHERE id=?').get(req.params.id);
  if (!s) throw fail(404, 'Supplier not found');
  db.prepare('UPDATE suppliers SET name=?,contact=?,phone=?,email=?,address=?,notes=?,lead_time_days=?,is_active=? WHERE id=?')
    .run(...supplierFields(req.body, s), req.body.is_active == null ? s.is_active : (Number(req.body.is_active) ? 1 : 0), s.id);
  audit(req, 'SUPPLIER_UPDATE', 'supplier', s.id, { name: req.body.name ?? s.name });
  res.json(db.prepare('SELECT * FROM suppliers WHERE id=?').get(s.id));
});

// ── Reorder suggestions ──────────────────────────────────────────────────────
// From the sales forecast (lib/insights.js): products that will run out before
// the supplier can deliver, sized to cover lead time + the cover period.
router.get('/suggest', (req, res) => {
  const rows = insights.forecast({ supplierId: req.query.supplier_id ? Number(req.query.supplier_id) : null })
    .filter(r => r.suggested_qty > 0);
  res.json(rows.map(r => ({ id: r.id, name: r.name, barcode: r.barcode, unit: r.unit, is_weighed: r.is_weighed,
    stock_quantity: r.stock, cost_price: r.cost_price, supplier_id: r.supplier_id, suggested_qty: r.suggested_qty,
    status: r.status, days_left: r.days_left, avg_daily: r.avg_daily })));
});

// ── Purchase orders ──────────────────────────────────────────────────────────
function nextNumber(table, column, prefix) {
  const d = new Date();
  const code = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const last = db.prepare(`SELECT ${column} as n FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 1`).get(`${prefix}-${code}-%`);
  const seq = last ? parseInt(last.n.split('-').pop()) + 1 : 1;
  return `${prefix}-${code}-${String(seq).padStart(4, '0')}`;
}
const nextPoNumber = () => nextNumber('purchase_orders', 'po_number', 'PO');

function loadPo(id) {
  const po = db.prepare(`SELECT po.*, s.name as supplier_name, s.phone as supplier_phone, s.email as supplier_email,
      s.address as supplier_address, c.name as created_by_name
    FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id LEFT JOIN cashiers c ON c.id=po.created_by
    WHERE po.id=?`).get(id);
  if (!po) return null;
  po.items = db.prepare(`SELECT i.*, p.name, p.barcode, p.unit, p.is_weighed, p.stock_quantity FROM po_items i
                         JOIN products p ON p.id=i.product_id WHERE i.po_id=? ORDER BY i.id`).all(id);
  po.total = r2(po.items.reduce((s, i) => s + i.qty_ordered * i.unit_cost, 0));
  return po;
}

function cleanItems(items) {
  if (!Array.isArray(items) || !items.length) throw fail(400, 'Add at least one product');
  return items.map(i => {
    const p = db.prepare('SELECT id,name,is_weighed FROM products WHERE id=?').get(i.product_id);
    if (!p) throw fail(400, `Product #${i.product_id} not found`);
    const qty = p.is_weighed ? r3(i.qty_ordered) : Number(i.qty_ordered);
    if (!(qty > 0) || (!p.is_weighed && !Number.isInteger(qty))) throw fail(400, `Enter a quantity for ${p.name}`);
    const cost = r2(i.unit_cost);
    if (cost < 0) throw fail(400, `Cost for ${p.name} cannot be negative`);
    return { product_id: p.id, qty, cost };
  });
}

router.get('/orders', (req, res) => {
  let sql = `SELECT po.*, s.name as supplier_name,
      (SELECT ROUND(SUM(qty_ordered*unit_cost),2) FROM po_items WHERE po_id=po.id) as total,
      (SELECT COUNT(*) FROM po_items WHERE po_id=po.id) as item_count
    FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id WHERE 1=1`;
  const p = [];
  if (req.query.status)      { sql += ' AND po.status=?'; p.push(req.query.status); }
  if (req.query.supplier_id) { sql += ' AND po.supplier_id=?'; p.push(req.query.supplier_id); }
  sql += ' ORDER BY po.id DESC LIMIT 200';
  res.json(db.prepare(sql).all(...p));
});

router.get('/orders/:id', (req, res) => {
  const po = loadPo(req.params.id);
  if (!po) throw fail(404, 'Purchase order not found');
  res.json(po);
});

router.post('/orders', (req, res) => {
  const sup = db.prepare('SELECT id FROM suppliers WHERE id=? AND is_active=1').get(req.body.supplier_id);
  if (!sup) throw fail(400, 'Choose a supplier');
  const items = cleanItems(req.body.items);
  const id = db.transaction(() => {
    const r = db.prepare('INSERT INTO purchase_orders (po_number,supplier_id,notes,created_by) VALUES (?,?,?,?)')
      .run(nextPoNumber(), sup.id, String(req.body.notes || '').slice(0, 300), req.user.id);
    const ins = db.prepare('INSERT INTO po_items (po_id,product_id,qty_ordered,unit_cost) VALUES (?,?,?,?)');
    items.forEach(i => ins.run(r.lastInsertRowid, i.product_id, i.qty, i.cost));
    return r.lastInsertRowid;
  })();
  const po = loadPo(id);
  audit(req, 'PO_CREATE', 'purchase_order', id, { po: po.po_number, supplier: po.supplier_name, total: po.total });
  res.status(201).json(po);
});

router.put('/orders/:id', (req, res) => {
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(req.params.id);
  if (!po) throw fail(404, 'Purchase order not found');
  if (po.status !== 'DRAFT') throw fail(409, 'Only a draft order can be changed');
  const items = cleanItems(req.body.items);
  db.transaction(() => {
    db.prepare('UPDATE purchase_orders SET notes=? WHERE id=?').run(String(req.body.notes ?? po.notes).slice(0, 300), po.id);
    db.prepare('DELETE FROM po_items WHERE po_id=?').run(po.id);
    const ins = db.prepare('INSERT INTO po_items (po_id,product_id,qty_ordered,unit_cost) VALUES (?,?,?,?)');
    items.forEach(i => ins.run(po.id, i.product_id, i.qty, i.cost));
  })();
  res.json(loadPo(po.id));
});

router.post('/orders/:id/send', (req, res) => {
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(req.params.id);
  if (!po) throw fail(404, 'Purchase order not found');
  if (po.status !== 'DRAFT') throw fail(409, 'This order has already been sent');
  db.prepare("UPDATE purchase_orders SET status='ORDERED', ordered_at=CURRENT_TIMESTAMP WHERE id=?").run(po.id);
  audit(req, 'PO_ORDERED', 'purchase_order', po.id, { po: po.po_number });
  res.json(loadPo(po.id));
});

router.post('/orders/:id/cancel', (req, res) => {
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(req.params.id);
  if (!po) throw fail(404, 'Purchase order not found');
  if (!['DRAFT', 'ORDERED'].includes(po.status)) throw fail(409, 'Goods have already been received on this order');
  db.prepare("UPDATE purchase_orders SET status='CANCELLED' WHERE id=?").run(po.id);
  audit(req, 'PO_CANCELLED', 'purchase_order', po.id, { po: po.po_number });
  res.json(loadPo(po.id));
});

// Goods arrived: add to stock, record batches with expiry, update cost prices
router.post('/orders/:id/receive', (req, res) => {
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(req.params.id);
  if (!po) throw fail(404, 'Purchase order not found');
  if (!['ORDERED', 'PARTIAL', 'DRAFT'].includes(po.status)) throw fail(409, `Cannot receive a ${po.status.toLowerCase()} order`);
  const lines = (req.body.items || []).filter(i => Number(i.qty) > 0);
  if (!lines.length) throw fail(400, 'Enter the quantity received for at least one item');

  const touched = [];
  db.transaction(() => {
    for (const l of lines) {
      const it = db.prepare(`SELECT i.*, p.name, p.is_weighed FROM po_items i JOIN products p ON p.id=i.product_id
                             WHERE i.id=? AND i.po_id=?`).get(l.po_item_id, po.id);
      if (!it) throw fail(400, 'Item is not on this order');
      const qty = it.is_weighed ? r3(l.qty) : Number(l.qty);
      if (!it.is_weighed && !Number.isInteger(qty)) throw fail(400, `Whole numbers only for ${it.name}`);
      if (l.expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(l.expiry_date)) throw fail(400, `Invalid expiry date for ${it.name}`);
      const cost = l.unit_cost != null && l.unit_cost !== '' ? r2(l.unit_cost) : it.unit_cost;

      db.prepare('UPDATE po_items SET qty_received=ROUND(qty_received+?,3), unit_cost=? WHERE id=?').run(qty, cost, it.id);
      db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity+?,3), cost_price=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(qty, cost, it.product_id);
      addBatch({ product_id: it.product_id, qty, batch_no: l.batch_no, expiry_date: l.expiry_date || null, unit_cost: cost, po_id: po.id });
      touched.push(it.product_id);
    }
    const open = db.prepare('SELECT COUNT(*) as n FROM po_items WHERE po_id=? AND qty_received < qty_ordered').get(po.id).n;
    db.prepare(`UPDATE purchase_orders SET status=?, received_at=CURRENT_TIMESTAMP,
                ordered_at=COALESCE(ordered_at,CURRENT_TIMESTAMP) WHERE id=?`).run(open ? 'PARTIAL' : 'RECEIVED', po.id);
  })();
  audit(req, 'PO_RECEIVED', 'purchase_order', po.id, { po: po.po_number, lines: lines.length });
  emitStock(touched);
  res.json(loadPo(po.id));
});

// ── Returns to suppliers ─────────────────────────────────────────────────────
// Damaged, expired or wrong goods go back: stock comes down and the supplier
// owes the cost back until they give a credit note.
function loadReturn(id) {
  const r = db.prepare(`SELECT r.*, s.name as supplier_name, s.phone as supplier_phone, s.address as supplier_address,
      c.name as cashier_name FROM supplier_returns r JOIN suppliers s ON s.id=r.supplier_id
      LEFT JOIN cashiers c ON c.id=r.cashier_id WHERE r.id=?`).get(id);
  if (!r) return null;
  r.items = db.prepare(`SELECT i.*, p.name, p.barcode, p.unit, p.is_weighed, b.batch_no, b.expiry_date FROM supplier_return_items i
      JOIN products p ON p.id=i.product_id LEFT JOIN product_batches b ON b.id=i.batch_id WHERE i.return_id=? ORDER BY i.id`).all(id);
  return r;
}

router.get('/returns', (req, res) => {
  const status = ['CREDIT_DUE', 'CREDITED'].includes(req.query.status) ? req.query.status : null;
  res.json(db.prepare(`SELECT r.*, s.name as supplier_name, (SELECT COUNT(*) FROM supplier_return_items i WHERE i.return_id=r.id) as item_count
      FROM supplier_returns r JOIN suppliers s ON s.id=r.supplier_id ${status ? 'WHERE r.status=?' : ''}
      ORDER BY r.id DESC LIMIT 300`).all(...(status ? [status] : [])));
});

router.get('/returns/:id', (req, res) => {
  const r = loadReturn(req.params.id);
  if (!r) throw fail(404, 'Return not found');
  res.json(r);
});

router.post('/returns', (req, res) => {
  const b = req.body || {};
  const sup = db.prepare('SELECT * FROM suppliers WHERE id=?').get(b.supplier_id);
  if (!sup) throw fail(400, 'Choose the supplier');
  if (!Array.isArray(b.items) || !b.items.length) throw fail(400, 'Add at least one item to return');

  const id = db.transaction(() => {
    const lines = b.items.map(it => {
      const p = db.prepare('SELECT * FROM products WHERE id=?').get(it.product_id);
      if (!p) throw fail(400, 'Product not found');
      const qty = p.is_weighed ? r3(it.qty) : Number(it.qty);
      if (!(qty > 0) || (!p.is_weighed && !Number.isInteger(qty))) throw fail(400, `Enter how many ${p.name} go back`);
      if (p.track_stock && qty > r3(p.stock_quantity)) throw fail(400, `Only ${p.stock_quantity} ${p.name} in stock`);
      let batch = null;
      if (it.batch_id) {
        batch = db.prepare('SELECT * FROM product_batches WHERE id=? AND product_id=?').get(it.batch_id, p.id);
        if (!batch) throw fail(400, `That batch is not ${p.name}`);
        if (qty > r3(batch.qty_remaining)) throw fail(400, `Only ${batch.qty_remaining} left in batch ${batch.batch_no || '#' + batch.id}`);
      }
      const cost = it.unit_cost == null || it.unit_cost === '' ? r2(batch?.unit_cost ?? p.cost_price) : r2(it.unit_cost);
      if (!(cost >= 0)) throw fail(400, 'Cost cannot be negative');
      return { p, qty, batch, cost, reason: String(it.reason || '').trim().slice(0, 100) || null };
    });
    const total = r2(lines.reduce((s, l) => s + l.qty * l.cost, 0));
    const r = db.prepare(`INSERT INTO supplier_returns (return_number,supplier_id,total,notes,cashier_id) VALUES (?,?,?,?,?)`)
      .run(nextNumber('supplier_returns', 'return_number', 'SRN'), sup.id, total, String(b.notes || '').slice(0, 300), req.user.id);
    for (const l of lines) {
      db.prepare('INSERT INTO supplier_return_items (return_id,product_id,batch_id,qty,unit_cost,reason) VALUES (?,?,?,?,?,?)')
        .run(r.lastInsertRowid, l.p.id, l.batch?.id ?? null, l.qty, l.cost, l.reason);
      db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity-?,3),updated_at=CURRENT_TIMESTAMP WHERE id=?').run(l.qty, l.p.id);
      if (l.batch) db.prepare('UPDATE product_batches SET qty_remaining=ROUND(qty_remaining-?,3) WHERE id=?').run(l.qty, l.batch.id);
      else consumeBatches(l.p.id, l.qty);
    }
    return r.lastInsertRowid;
  })();
  const ret = loadReturn(id);
  audit(req, 'SUPPLIER_RETURN', 'supplier', sup.id, { return: ret.return_number, supplier: sup.name, total: ret.total,
    items: ret.items.map(i => `${i.name} x${i.qty}`).join(', ') });
  emitStock(ret.items.map(i => i.product_id));
  res.status(201).json(ret);
});

// The supplier gave a credit note, refund or replacement
router.post('/returns/:id/credited', (req, res) => {
  const r = db.prepare('SELECT * FROM supplier_returns WHERE id=?').get(req.params.id);
  if (!r) throw fail(404, 'Return not found');
  if (r.status !== 'CREDIT_DUE') throw fail(409, 'This return is already settled');
  const note = String(req.body.credit_note || '').trim();
  if (!note) throw fail(400, 'Enter the credit note number or how it was settled');
  db.prepare("UPDATE supplier_returns SET status='CREDITED', credit_note=?, credited_by=?, credited_at=CURRENT_TIMESTAMP WHERE id=?")
    .run(note.slice(0, 120), req.user.id, r.id);
  audit(req, 'SUPPLIER_RETURN_CREDITED', 'supplier', r.supplier_id, { return: r.return_number, total: r.total, credit_note: note });
  res.json(loadReturn(r.id));
});

module.exports = router;
