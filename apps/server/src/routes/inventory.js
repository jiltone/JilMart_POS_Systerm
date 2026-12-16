const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const { hashPin, validPinFormat } = require('../lib/pin');
const { emit, emitStock } = require('../lib/events');
const { validPrinter } = require('./print');
const { r3, addBatch, consumeBatches } = require('../lib/stock');

const ROLES = ['cashier', 'supervisor', 'admin'];

// ── Cashiers (admin only) ─────────────────────────────────────────────────────
router.get('/cashiers', requireRole('admin'), (req, res) => {
  res.json(db.prepare(
    'SELECT id,name,username,role,is_active,created_at FROM cashiers ORDER BY name'
  ).all());
});

router.post('/cashiers', requireRole('admin'), (req, res) => {
  const { name, username, pin, role } = req.body;
  if (!name || !username || !pin) return res.status(400).json({ error: 'name, username, pin required' });
  if (!validPinFormat(pin)) return res.status(400).json({ error: 'PIN must be exactly 4 digits' });
  if (role && !ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  try {
    const r = db.prepare('INSERT INTO cashiers (name,username,pin,role) VALUES (?,?,?,?)')
      .run(name, username, hashPin(pin), role || 'cashier');
    audit(req, 'CASHIER_CREATE', 'cashier', r.lastInsertRowid, { name, username, role: role || 'cashier' });
    res.status(201).json(db.prepare('SELECT id,name,username,role,is_active FROM cashiers WHERE id=?').get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Username already exists' });
    res.status(400).json({ error: e.message });
  }
});

router.put('/cashiers/:id', requireRole('admin'), (req, res) => {
  const { name, pin, role, is_active } = req.body;
  const c = db.prepare('SELECT * FROM cashiers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Cashier not found' });
  if (role && !ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (pin && !validPinFormat(pin)) return res.status(400).json({ error: 'PIN must be exactly 4 digits' });

  const newRole   = role || c.role;
  const newActive = is_active == null ? c.is_active : (Number(is_active) ? 1 : 0);
  // Never lock everyone out: keep at least one active admin
  if (c.role === 'admin' && (newRole !== 'admin' || !newActive)) {
    const admins = db.prepare("SELECT COUNT(*) as n FROM cashiers WHERE role='admin' AND is_active=1 AND id!=?").get(c.id).n;
    if (admins === 0) return res.status(400).json({ error: 'There must be at least one active admin' });
  }

  db.prepare('UPDATE cashiers SET name=?,pin=?,role=?,is_active=? WHERE id=?')
    .run(name || c.name, pin ? hashPin(pin) : c.pin, newRole, newActive, c.id);
  if (!newActive) db.prepare('DELETE FROM sessions WHERE cashier_id=?').run(c.id);
  audit(req, 'CASHIER_UPDATE', 'cashier', c.id, { name: name || c.name, role: newRole, is_active: newActive, pin_changed: !!pin });
  res.json(db.prepare('SELECT id,name,username,role,is_active FROM cashiers WHERE id=?').get(c.id));
});

// ── Stock adjustment (supervisor+) ────────────────────────────────────────────
router.post('/adjust-stock', requireRole('supervisor'), (req, res) => {
  const { product_id, adjustment, reason, batch_no, expiry_date } = req.body;
  const p = db.prepare('SELECT * FROM products WHERE id=?').get(product_id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  const adj = p.is_weighed ? r3(adjustment) : Number(adjustment);
  if (!adj || (!p.is_weighed && !Number.isInteger(adj)))
    return res.status(400).json({ error: p.is_weighed ? 'Enter the change in kg' : 'Adjustment must be a whole number' });
  if (expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(expiry_date)) return res.status(400).json({ error: 'Invalid expiry date' });

  db.transaction(() => {
    db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity+?,3),updated_at=CURRENT_TIMESTAMP WHERE id=?')
      .run(adj, product_id);
    // Goods in: remember the batch and its expiry. Goods out: from the oldest batch.
    if (adj > 0 && (batch_no || expiry_date)) addBatch({ product_id: p.id, qty: adj, batch_no, expiry_date, unit_cost: p.cost_price });
    if (adj < 0) consumeBatches(p.id, -adj);
  })();
  audit(req, 'STOCK_ADJUST', 'product', p.id,
    { name: p.name, from: p.stock_quantity, change: adj, reason: reason || '', ...(expiry_date ? { expiry_date, batch_no } : {}) });
  emitStock([p.id]);
  res.json(db.prepare('SELECT * FROM products WHERE id=?').get(product_id));
});

// ── Expiry ────────────────────────────────────────────────────────────────────
// Batches still on the shelf that are expired or expire within `days`
router.get('/expiry', (req, res) => {
  const cfgDays = Number(db.prepare("SELECT value FROM settings WHERE key='expiry_warning_days'").get()?.value) || 30;
  const days = Math.min(Math.max(Number(req.query.days) || cfgDays, 0), 3650);
  const rows = db.prepare(`SELECT b.*, p.name, p.barcode, p.unit, p.stock_quantity,
      CAST(julianday(b.expiry_date) - julianday(DATE('now','localtime')) AS INTEGER) as days_left
    FROM product_batches b JOIN products p ON p.id=b.product_id
    WHERE b.qty_remaining>0 AND b.expiry_date IS NOT NULL AND p.is_active=1
      AND b.expiry_date <= DATE('now','localtime', ?)
    ORDER BY b.expiry_date`).all(`+${days} days`);
  res.json({ days, batches: rows });
});

// Takes an expired/damaged batch off the shelf and out of stock
router.post('/batches/:id/write-off', requireRole('supervisor'), (req, res) => {
  const b = db.prepare('SELECT b.*, p.name FROM product_batches b JOIN products p ON p.id=b.product_id WHERE b.id=?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Batch not found' });
  if (!(b.qty_remaining > 0)) return res.status(400).json({ error: 'Nothing left in this batch' });
  const reason = String(req.body.reason || 'Expired').slice(0, 100);
  db.transaction(() => {
    db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity-?,3),updated_at=CURRENT_TIMESTAMP WHERE id=?')
      .run(b.qty_remaining, b.product_id);
    db.prepare('UPDATE product_batches SET qty_remaining=0 WHERE id=?').run(b.id);
  })();
  audit(req, 'BATCH_WRITE_OFF', 'product', b.product_id,
    { name: b.name, batch_no: b.batch_no, expiry_date: b.expiry_date, qty: b.qty_remaining, reason });
  emitStock([b.product_id]);
  res.json({ success: true, qty: b.qty_remaining });
});

// ── Quick keys ────────────────────────────────────────────────────────────────
router.get('/quick-keys', (req, res) => {
  res.json(db.prepare(`SELECT qk.*,p.retail_price as product_price,p.stock_quantity,p.name as product_name
    FROM quick_keys qk LEFT JOIN products p ON qk.product_id=p.id ORDER BY position`).all());
});

router.post('/quick-keys', requireRole('supervisor'), (req, res) => {
  const { keys } = req.body;
  if (!Array.isArray(keys)) return res.status(400).json({ error: 'keys must be a list' });
  const upsert = db.transaction(() => {
    for (const k of keys) {
      if (k.id) {
        db.prepare('UPDATE quick_keys SET name=?,price=?,color=?,position=?,product_id=? WHERE id=?')
          .run(k.name, k.price, k.color, k.position, k.product_id||null, k.id);
      } else {
        db.prepare('INSERT INTO quick_keys (product_id,name,price,color,position) VALUES (?,?,?,?,?)')
          .run(k.product_id||null, k.name, k.price, k.color, k.position);
      }
    }
  });
  upsert();
  audit(req, 'QUICK_KEYS_UPDATE');
  emit('quickkeys');
  res.json({ success: true });
});

router.delete('/quick-keys/:id', requireRole('supervisor'), (req, res) => {
  db.prepare('DELETE FROM quick_keys WHERE id=?').run(req.params.id);
  emit('quickkeys');
  res.json({ success: true });
});

// ── Settings ──────────────────────────────────────────────────────────────────
// Secrets never leave the server; the page only learns whether one is set
const SECRET_SETTINGS = ['notify_api_key', ...require('../lib/cloudBackup').SECRETS];
const STATUS_SETTINGS = /^cloud_last_/;      // written by the server only

router.get('/settings', (req, res) => {
  const rows = db.prepare('SELECT * FROM settings').all();
  const obj  = {};
  rows.forEach(r => {
    if (SECRET_SETTINGS.includes(r.key)) obj[r.key + '_set'] = r.value ? '1' : '0';
    else obj[r.key] = r.value;
  });
  res.json(obj);
});

router.put('/settings', requireRole('admin'), (req, res) => {
  const before = {};
  db.prepare('SELECT key,value FROM settings').all().forEach(r => before[r.key] = r.value);
  if ('printers' in req.body) {
    let list;
    try { list = JSON.parse(req.body.printers); } catch {}
    if (!Array.isArray(list) || !list.every(validPrinter))
      return res.status(400).json({ error: 'Each printer needs a name, an IP address and a port (usually 9100)' });
  }
  if ('tin' in req.body && req.body.tin !== '' && !/^\d{9}$/.test(String(req.body.tin).replace(/\s/g, '')))
    return res.status(400).json({ error: 'The TIN must be 9 digits' });
  if ('tin' in req.body) req.body.tin = String(req.body.tin).replace(/\s/g, '');
  if ('invoice_branch_code' in req.body && !/^[A-Za-z0-9]{1,15}$/.test(String(req.body.invoice_branch_code)))
    return res.status(400).json({ error: 'The tax invoice branch code must be 1–15 letters or numbers' });
  const changed = {};
  const upsert = db.transaction(() => {
    for (const [k, v] of Object.entries(req.body)) {
      if (!/^[a-z_0-9]{1,40}$/.test(k) || k.endsWith('_set') || STATUS_SETTINGS.test(k)) continue;
      if (SECRET_SETTINGS.includes(k) && !v) continue;          // blank = keep the saved secret
      if (before[k] !== String(v)) changed[k] = SECRET_SETTINGS.includes(k) ? { changed: true } : { from: before[k], to: String(v) };
      db.prepare('INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP)')
        .run(k, String(v ?? ''));
    }
  });
  upsert();
  if (Object.keys(changed).length) {
    audit(req, 'SETTINGS_UPDATE', null, null, changed);
    emit('settings');
    if (Object.keys(changed).some(k => k.startsWith('cloud_')))       // just switched on: send today's backup now
      require('../lib/backup').syncCloud(true).catch(() => {});
  }
  res.json({ success: true });
});

module.exports = router;
