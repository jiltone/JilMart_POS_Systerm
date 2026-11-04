const express = require('express');
const router  = express.Router();
const db      = require('../database/db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');

// Sri Lankan mobile numbers: keep digits, store as 0XXXXXXXXX
function normPhone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('94') && d.length === 11) d = '0' + d.slice(2);
  if (d.length === 9) d = '0' + d;
  return d;
}

// Search by phone (any part) or name — used at the till
router.get('/', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    return res.json(db.prepare(`SELECT * FROM customers WHERE is_active=1
                                ORDER BY last_visit IS NULL, last_visit DESC LIMIT ?`).all(Math.min(+req.query.limit || 50, 500)));
  }
  const digits = q.replace(/\D/g, '');
  res.json(db.prepare(`SELECT * FROM customers WHERE is_active=1 AND (name LIKE ? ${digits.length >= 3 ? 'OR phone LIKE ?' : ''})
                       ORDER BY name LIMIT 20`).all(...[`%${q}%`, ...(digits.length >= 3 ? [`%${digits.replace(/^94/, '')}%`] : [])]));
});

router.get('/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  c.recent = db.prepare(`SELECT id,receipt_number,total_amount,points_earned,points_redeemed,status,created_at
                         FROM transactions WHERE customer_id=? ORDER BY id DESC LIMIT 20`).all(c.id);
  res.json(c);
});

// Cashiers can sign customers up at the till
router.post('/', (req, res) => {
  const name  = String(req.body.name || '').trim();
  const phone = normPhone(req.body.phone);
  if (!name) return res.status(400).json({ error: 'Enter the customer name' });
  if (!/^0\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a 10-digit phone number, e.g. 0771234567' });
  try {
    const r = db.prepare('INSERT INTO customers (name,phone,email,notes) VALUES (?,?,?,?)')
      .run(name.slice(0, 80), phone, String(req.body.email || '').slice(0, 120), String(req.body.notes || '').slice(0, 200));
    audit(req, 'CUSTOMER_CREATE', 'customer', r.lastInsertRowid, { name, phone });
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
  const phone = req.body.phone != null ? normPhone(req.body.phone) : c.phone;
  if (!/^0\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a 10-digit phone number' });
  try {
    db.prepare('UPDATE customers SET name=?,phone=?,email=?,notes=?,is_active=? WHERE id=?').run(
      String(req.body.name ?? c.name).trim().slice(0, 80) || c.name, phone,
      String(req.body.email ?? c.email).slice(0, 120), String(req.body.notes ?? c.notes).slice(0, 200),
      req.body.is_active == null ? c.is_active : (Number(req.body.is_active) ? 1 : 0), c.id);
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Another customer has that phone number' });
    throw e;
  }
  audit(req, 'CUSTOMER_UPDATE', 'customer', c.id, { name: req.body.name, phone });
  res.json(db.prepare('SELECT * FROM customers WHERE id=?').get(c.id));
});

// Manual points correction (e.g. goodwill, fixing a mistake) — always logged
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
