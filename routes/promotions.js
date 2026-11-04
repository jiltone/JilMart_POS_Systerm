const express = require('express');
const router  = express.Router();
const db      = require('../database/db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const { emit } = require('../lib/events');

const TYPES  = ['percent', 'special_price', 'multibuy', 'bundle'];
const SCOPES = ['products', 'category', 'all'];

function clean(b) {
  const e = msg => { throw { status: 400, error: msg }; };
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) e('Give the promotion a name');
  if (!TYPES.includes(b.type)) e('Choose a promotion type');
  const scope = SCOPES.includes(b.scope) ? b.scope : 'products';
  let ids = Array.isArray(b.product_ids) ? b.product_ids : [];
  ids = [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (scope === 'products' && !ids.length) e('Choose at least one product');
  if (scope === 'category' && !String(b.category || '').trim()) e('Choose a category');
  if (scope === 'all' && (b.type === 'special_price')) e('A special price must be for chosen products');

  const num = v => (v === '' || v == null ? null : Number(v));
  const o = { name, type: b.type, scope, product_ids: JSON.stringify(ids), category: scope === 'category' ? String(b.category).trim() : null,
              percent: null, price: null, buy_qty: null, get_qty: null, bundle_qty: null };
  if (b.type === 'percent')       { o.percent = num(b.percent); if (!(o.percent > 0 && o.percent <= 100)) e('Percent must be 1–100'); }
  if (b.type === 'special_price') { o.price = num(b.price); if (!(o.price > 0)) e('Enter the special price'); }
  if (b.type === 'multibuy') {
    o.buy_qty = num(b.buy_qty); o.get_qty = num(b.get_qty);
    if (!(Number.isInteger(o.buy_qty) && o.buy_qty >= 1 && Number.isInteger(o.get_qty) && o.get_qty >= 1)) e('Enter how many to buy and how many free');
  }
  if (b.type === 'bundle') {
    o.bundle_qty = num(b.bundle_qty); o.price = num(b.price);
    if (!(Number.isInteger(o.bundle_qty) && o.bundle_qty >= 2)) e('A bundle needs 2 or more items');
    if (!(o.price > 0)) e('Enter the bundle price');
  }
  const date = v => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const time = v => (v && /^\d{2}:\d{2}$/.test(v) ? v : null);
  o.starts_on = date(b.starts_on); o.ends_on = date(b.ends_on);
  if (o.starts_on && o.ends_on && o.ends_on < o.starts_on) e('End date is before the start date');
  o.days = /^[0-6]{1,7}$/.test(String(b.days || '')) && String(b.days).length < 7 ? String(b.days) : null;
  o.time_from = time(b.time_from); o.time_to = time(b.time_to);
  if (!!o.time_from !== !!o.time_to) e('Give both a start and end time, or neither');
  o.priority  = Number.isInteger(Number(b.priority)) ? Number(b.priority) : 0;
  o.is_active = b.is_active == null ? 1 : (Number(b.is_active) ? 1 : 0);
  return o;
}

// Every till downloads the active ones; the pricing engine decides what applies when
router.get('/active', (req, res) => {
  res.json(db.prepare('SELECT * FROM promotions WHERE is_active=1').all());
});

router.get('/', requireRole('supervisor'), (req, res) => {
  res.json(db.prepare('SELECT * FROM promotions ORDER BY is_active DESC, priority DESC, id DESC').all());
});

const COLS = ['name', 'type', 'scope', 'product_ids', 'category', 'percent', 'price', 'buy_qty', 'get_qty',
              'bundle_qty', 'starts_on', 'ends_on', 'days', 'time_from', 'time_to', 'priority', 'is_active'];

router.post('/', requireRole('supervisor'), (req, res) => {
  const o = clean(req.body);
  const r = db.prepare(`INSERT INTO promotions (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})`)
    .run(...COLS.map(c => o[c]));
  audit(req, 'PROMO_CREATE', 'promotion', r.lastInsertRowid, o);
  emit('promotions');
  res.status(201).json(db.prepare('SELECT * FROM promotions WHERE id=?').get(r.lastInsertRowid));
});

router.put('/:id', requireRole('supervisor'), (req, res) => {
  const before = db.prepare('SELECT * FROM promotions WHERE id=?').get(req.params.id);
  if (!before) return res.status(404).json({ error: 'Promotion not found' });
  const o = clean({ ...before, product_ids: JSON.parse(before.product_ids || '[]'), ...req.body });
  db.prepare(`UPDATE promotions SET ${COLS.map(c => c + '=?').join(',')} WHERE id=?`).run(...COLS.map(c => o[c]), before.id);
  audit(req, 'PROMO_UPDATE', 'promotion', before.id, o);
  emit('promotions');
  res.json(db.prepare('SELECT * FROM promotions WHERE id=?').get(before.id));
});

router.delete('/:id', requireRole('supervisor'), (req, res) => {
  const p = db.prepare('SELECT * FROM promotions WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Promotion not found' });
  db.prepare('DELETE FROM promotions WHERE id=?').run(p.id);
  audit(req, 'PROMO_DELETE', 'promotion', p.id, { name: p.name });
  emit('promotions');
  res.json({ success: true });
});

module.exports = router;
