const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { checkPin, createSession, destroySession, requireAuth } = require('../lib/auth');

// Public: names for the login screen (no usernames, no PINs)
router.get('/users', (req, res) => {
  res.json(db.prepare(
    'SELECT id,name,role FROM cashiers WHERE is_active=1 ORDER BY name'
  ).all());
});

router.post('/login', (req, res) => {
  const { cashier_id, pin } = req.body || {};
  if (!cashier_id || !pin) return res.status(400).json({ error: 'cashier_id and pin required' });
  try {
    const c = checkPin(cashier_id, pin);
    const token = createSession(c.id);
    req.user = c;
    audit(req, 'LOGIN', 'cashier', c.id);
    res.json({ token, user: { id: c.id, name: c.name, username: c.username, role: c.role } });
  } catch (e) {
    audit(req, 'LOGIN_FAILED', 'cashier', Number(cashier_id) || null);
    res.status(e.status || 500).json({ error: e.error || e.message });
  }
});

// Public: what the login screen should offer
router.get('/options', (req, res) => {
  res.json({ attendance: require('../lib/attendance').enabled() });
});

// Public: clock in / out with name + PIN (no login session is made)
router.post('/clock', (req, res) => {
  const att = require('../lib/attendance');
  if (!att.enabled()) return res.status(403).json({ error: 'Staff attendance is turned off' });
  const { cashier_id, pin } = req.body || {};
  if (!cashier_id || !pin) return res.status(400).json({ error: 'cashier_id and pin required' });
  let c;
  try { c = checkPin(cashier_id, pin); }
  catch (e) {
    audit(req, 'CLOCK_FAILED', 'cashier', Number(cashier_id) || null);
    return res.status(e.status || 500).json({ error: e.error || e.message });
  }
  const r = att.punch(c.id);
  require('../lib/events').emit('attendance');
  res.json({ ...r, name: c.name });
});

router.post('/logout', requireAuth, (req, res) => {
  destroySession(req.token);
  audit(req, 'LOGOUT', 'cashier', req.user.id);
  res.json({ success: true });
});

router.get('/me', requireAuth, (req, res) => res.json(req.user));

module.exports = router;
