const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const { emit } = require('../lib/events');
const Pricing = require('@jilmart/shared/pricing');

function scaleSettings() {
  const o = {};
  db.prepare("SELECT key,value FROM settings WHERE key LIKE 'scale_%'").all().forEach(r => o[r.key] = r.value);
  return o;
}

// Optional Phase 3 fields: sold by weight, scale PLU, preferred supplier
function extraFields(b) {
  const plu = b.plu == null || b.plu === '' ? null : String(b.plu).trim();
  if (plu != null && !/^\d{1,6}$/.test(plu)) throw { status: 400, error: 'PLU must be 1–6 digits' };
  return { is_weighed: b.is_weighed ? 1 : 0, plu, supplier_id: b.supplier_id ? Number(b.supplier_id) : null, vat_exempt: Number(b.vat_exempt) ? 1 : 0 };
}

// Wholesale prices: [{min_qty, price}] — each cheaper than the normal price, quantities different
function tiersField(b, retail) {
  if (b.price_tiers == null || b.price_tiers === '') return null;
  let list = b.price_tiers;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { throw { status: 400, error: 'Wholesale prices are not valid' }; } }
  if (!Array.isArray(list)) throw { status: 400, error: 'Wholesale prices are not valid' };
  const tiers = list.map(t => ({ min_qty: Number(t.min_qty), price: Math.round(Number(t.price) * 100) / 100 }));
  for (const t of tiers) {
    if (!(t.min_qty > 1)) throw { status: 400, error: 'A wholesale price needs a quantity of 2 or more' };
    if (!(t.price > 0) || t.price >= Number(retail)) throw { status: 400, error: `The wholesale price for ${t.min_qty}+ must be below the normal price` };
  }
  if (new Set(tiers.map(t => t.min_qty)).size !== tiers.length) throw { status: 400, error: 'Two wholesale prices have the same quantity' };
  tiers.sort((x, y) => x.min_qty - y.min_qty);
  return tiers.length ? JSON.stringify(tiers.slice(0, 5)) : null;
}

function badNumbers(b) {
  for (const k of ['cost_price', 'retail_price', 'stock_quantity', 'low_stock_threshold']) {
    if (b[k] != null && (!Number.isFinite(Number(b[k])) || Number(b[k]) < 0)) return `${k.replace(/_/g, ' ')} must be 0 or more`;
  }
  return null;
}

router.get('/', (req, res) => {
  const { category, search, lowstock } = req.query;
  let sql = 'SELECT * FROM products WHERE is_active=1';
  const p = [];
  if (category)        { sql += ' AND category=?';                    p.push(category); }
  if (search)          { sql += ' AND (name LIKE ? OR barcode LIKE ?)'; p.push(`%${search}%`, `%${search}%`); }
  if (lowstock === '1'){ sql += ' AND stock_quantity <= low_stock_threshold'; }
  sql += ' ORDER BY name';
  res.json(db.prepare(sql).all(...p));
});

router.get('/search', (req, res) => {
  const { q } = req.query;
  if (!q) return res.json([]);
  res.json(db.prepare(
    'SELECT * FROM products WHERE is_active=1 AND (name LIKE ? OR barcode LIKE ?) LIMIT 12'
  ).all(`%${q}%`, `%${q}%`));
});

router.get('/meta/categories', (req, res) => {
  res.json(db.prepare(
    'SELECT DISTINCT category FROM products WHERE is_active=1 ORDER BY category'
  ).all().map(r => r.category));
});

// A scan can be a product barcode, a pack barcode (box/case), or a
// weighing-scale label carrying the PLU and the weight or price.
router.get('/barcode/:barcode', (req, res) => {
  const code = req.params.barcode.trim();
  const p = db.prepare('SELECT * FROM products WHERE barcode=? AND is_active=1').get(code);
  if (p) return res.json(p);

  const pack = db.prepare(`SELECT pk.*, p.id as pid FROM product_packs pk JOIN products p ON p.id=pk.product_id
                           WHERE pk.barcode=? AND p.is_active=1`).get(code);
  if (pack) {
    const prod = db.prepare('SELECT * FROM products WHERE id=?').get(pack.pid);
    return res.json({ ...prod, pack: { id: pack.id, name: pack.name, qty: pack.qty, price: pack.price } });
  }

  const scale = Pricing.parseScale(code, scaleSettings());
  if (scale) {
    const prod = db.prepare(`SELECT * FROM products WHERE is_active=1 AND plu IS NOT NULL
                             AND LTRIM(plu,'0')=LTRIM(?,'0')`).get(scale.plu);
    if (prod) return res.json({ ...prod, scale_qty: Pricing.scaleQty(scale, prod.retail_price) });
    return res.status(404).json({ error: `No product has scale PLU ${scale.plu}` });
  }
  res.status(404).json({ error: 'Product not found' });
});

// All pack barcodes, so tills can recognise them while offline
router.get('/meta/packs', (req, res) => {
  res.json(db.prepare(`SELECT pk.* FROM product_packs pk JOIN products p ON p.id=pk.product_id
                       WHERE p.is_active=1`).all());
});

router.get('/:id/packs', (req, res) => {
  res.json(db.prepare('SELECT * FROM product_packs WHERE product_id=? ORDER BY qty').all(req.params.id));
});

router.post('/:id/packs', requireRole('supervisor'), (req, res) => {
  const { barcode, name, qty, price } = req.body;
  const n = Number(qty);
  if (!barcode || !name || !Number.isInteger(n) || n < 2) return res.status(400).json({ error: 'Pack needs a barcode, a name and a size of 2 or more' });
  if (price != null && price !== '' && !(Number(price) > 0)) return res.status(400).json({ error: 'Pack price must be above 0' });
  if (db.prepare('SELECT 1 FROM products WHERE barcode=?').get(String(barcode).trim()))
    return res.status(409).json({ error: 'A product already uses that barcode' });
  try {
    const r = db.prepare('INSERT INTO product_packs (product_id,barcode,name,qty,price) VALUES (?,?,?,?,?)')
      .run(req.params.id, String(barcode).trim(), String(name).slice(0, 40), n, price === '' || price == null ? null : Number(price));
    audit(req, 'PACK_CREATE', 'product', Number(req.params.id), { barcode, name, qty: n, price });
    emit('catalog', { id: Number(req.params.id) });
    res.status(201).json(db.prepare('SELECT * FROM product_packs WHERE id=?').get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'That barcode is already used by another pack' });
    throw e;
  }
});

router.delete('/packs/:packId', requireRole('supervisor'), (req, res) => {
  const pk = db.prepare('SELECT * FROM product_packs WHERE id=?').get(req.params.packId);
  if (!pk) return res.status(404).json({ error: 'Pack not found' });
  db.prepare('DELETE FROM product_packs WHERE id=?').run(pk.id);
  audit(req, 'PACK_DELETE', 'product', pk.product_id, { barcode: pk.barcode, name: pk.name });
  emit('catalog', { id: pk.product_id });
  res.json({ success: true });
});

router.get('/:id/batches', (req, res) => {
  res.json(db.prepare(`SELECT b.*, po.po_number FROM product_batches b LEFT JOIN purchase_orders po ON po.id=b.po_id
                       WHERE b.product_id=? ORDER BY b.qty_remaining=0, b.expiry_date IS NULL, b.expiry_date, b.id DESC`)
    .all(req.params.id));
});

router.get('/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  res.json(p);
});

router.post('/', requireRole('supervisor'), (req, res) => {
  const { barcode, name, category, cost_price, retail_price, stock_quantity, low_stock_threshold, unit } = req.body;
  if (!barcode || !name || cost_price == null || retail_price == null)
    return res.status(400).json({ error: 'barcode, name, cost_price and retail_price are required' });
  const bad = badNumbers(req.body);
  if (bad) return res.status(400).json({ error: bad });
  const x = extraFields(req.body);
  const tiers = tiersField(req.body, retail_price);
  try {
    const r = db.prepare(`INSERT INTO products
      (barcode,name,category,cost_price,retail_price,stock_quantity,low_stock_threshold,unit,is_weighed,plu,supplier_id,price_tiers,vat_exempt,price_changed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`
    ).run(barcode, name, category||'General', cost_price, retail_price,
          stock_quantity||0, low_stock_threshold||10, unit||'pcs', x.is_weighed, x.plu, x.supplier_id, tiers, x.vat_exempt);
    audit(req, 'PRODUCT_CREATE', 'product', r.lastInsertRowid, { barcode, name, retail_price, stock_quantity });
    emit('catalog', { id: r.lastInsertRowid });
    res.status(201).json(db.prepare('SELECT * FROM products WHERE id=?').get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Barcode already exists' });
    res.status(500).json({ error: e.message });
  }
});

router.put('/:id', requireRole('supervisor'), (req, res) => {
  const { name, category, cost_price, retail_price, stock_quantity, low_stock_threshold, unit } = req.body;
  const before = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!before) return res.status(404).json({ error: 'Product not found' });
  const bad = badNumbers(req.body);
  if (bad) return res.status(400).json({ error: bad });
  const x = extraFields({ is_weighed: before.is_weighed, plu: before.plu, supplier_id: before.supplier_id, vat_exempt: before.vat_exempt, ...req.body });
  const tiers = 'price_tiers' in req.body ? tiersField(req.body, retail_price) : before.price_tiers;
  // A new price (or wholesale price) means the shelf label needs reprinting
  const priceChanged = Number(before.retail_price) !== Number(retail_price) || (before.price_tiers || null) !== tiers;
  try {
    db.prepare(`UPDATE products SET
      name=?,category=?,cost_price=?,retail_price=?,stock_quantity=?,
      low_stock_threshold=?,unit=?,is_weighed=?,plu=?,supplier_id=?,price_tiers=?,vat_exempt=?,
      price_changed_at=CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE price_changed_at END,
      updated_at=CURRENT_TIMESTAMP WHERE id=?`
    ).run(name, category, cost_price, retail_price, stock_quantity, low_stock_threshold, unit,
          x.is_weighed, x.plu, x.supplier_id, tiers, x.vat_exempt, priceChanged ? 1 : 0, req.params.id);
    const changes = {};
    for (const k of ['name', 'cost_price', 'retail_price', 'stock_quantity'])
      if (String(before[k]) !== String(req.body[k])) changes[k] = { from: before[k], to: req.body[k] };
    if ((before.price_tiers || null) !== tiers) changes.price_tiers = { from: before.price_tiers, to: tiers };
    if (Number(before.vat_exempt) !== x.vat_exempt) changes.vat_exempt = { from: before.vat_exempt, to: x.vat_exempt };
    if (Object.keys(changes).length) audit(req, 'PRODUCT_UPDATE', 'product', before.id, changes);
    emit('catalog', { id: before.id });
    res.json(db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/:id', requireRole('supervisor'), (req, res) => {
  db.prepare('UPDATE products SET is_active=0 WHERE id=?').run(req.params.id);
  audit(req, 'PRODUCT_DELETE', 'product', Number(req.params.id));
  emit('catalog', { id: Number(req.params.id) });
  res.json({ success: true });
});

module.exports = router;
