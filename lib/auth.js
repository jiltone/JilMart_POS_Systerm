const crypto = require('crypto');
const db     = require('../database/db');
const { verifyPin } = require('./pin');

const SESSION_HOURS = Number(process.env.SESSION_HOURS) || 12;

// Role hierarchy: admin > supervisor > cashier
const RANK = { cashier: 1, supervisor: 2, admin: 3 };
const atLeast = (role, min) => (RANK[role] || 0) >= RANK[min];

// ── Brute-force protection: 5 wrong PINs locks that user for 2 minutes ──────
const MAX_ATTEMPTS = 5;
const LOCK_MS      = 2 * 60 * 1000;
const attempts     = new Map(); // cashier_id -> { count, lockedUntil }

function lockedFor(id) {
  const a = attempts.get(id);
  if (!a || !a.lockedUntil) return 0;
  const left = a.lockedUntil - Date.now();
  if (left <= 0) { attempts.delete(id); return 0; }
  return left;
}
function recordFailure(id) {
  const a = attempts.get(id) || { count: 0, lockedUntil: 0 };
  a.count += 1;
  if (a.count >= MAX_ATTEMPTS) { a.lockedUntil = Date.now() + LOCK_MS; a.count = 0; }
  attempts.set(id, a);
}

// Checks a PIN for one cashier. Returns the cashier row, or throws {status,error}.
function checkPin(cashierId, pin) {
  const id = Number(cashierId);
  const left = lockedFor(id);
  if (left) throw { status: 429, error: `Too many wrong PINs. Try again in ${Math.ceil(left / 1000)}s` };
  const c = db.prepare('SELECT * FROM cashiers WHERE id=? AND is_active=1').get(id);
  if (!c || !verifyPin(pin, c.pin)) {
    recordFailure(id);
    throw { status: 401, error: 'Incorrect PIN' };
  }
  attempts.delete(id);
  return c;
}

function createSession(cashierId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare(`INSERT INTO sessions (token,cashier_id,expires_at)
              VALUES (?,?,datetime('now',?))`).run(token, cashierId, `+${SESSION_HOURS} hours`);
  return token;
}

function destroySession(token) {
  db.prepare('DELETE FROM sessions WHERE token=?').run(token);
}

// ── Middleware ───────────────────────────────────────────────────────────────
function userFromToken(token) {
  if (!token) return null;
  return db.prepare(`SELECT c.id,c.name,c.username,c.role FROM sessions s
    JOIN cashiers c ON c.id=s.cashier_id
    WHERE s.token=? AND s.expires_at > datetime('now') AND c.is_active=1`).get(token) || null;
}

function requireAuth(req, res, next) {
  const h = req.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Login required' });
  const user = userFromToken(token);
  if (!user) return res.status(401).json({ error: 'Session expired. Please log in again.' });
  req.user  = user;
  req.token = token;
  next();
}

function requireRole(min) {
  return (req, res, next) => {
    if (!req.user || !atLeast(req.user.role, min))
      return res.status(403).json({ error: `Only a ${min} or higher can do this` });
    next();
  };
}

// For sensitive actions at the till: the logged-in user must be a supervisor,
// or a supervisor/admin must approve with their PIN (manager override).
// Returns the approving user's id.
function approve(req, minRole = 'supervisor') {
  if (atLeast(req.user.role, minRole)) return req.user.id;
  const { approver_id, approver_pin } = req.body || {};
  if (!approver_id || !approver_pin)
    throw { status: 403, error: 'Supervisor approval required', needs_approval: true };
  let a;
  try { a = checkPin(approver_id, approver_pin); }
  catch (e) { throw { status: 403, error: e.status === 429 ? e.error : 'Supervisor PIN is incorrect', needs_approval: true }; }
  if (!atLeast(a.role, minRole))
    throw { status: 403, error: `${a.name} is not allowed to approve this`, needs_approval: true };
  return a.id;
}

module.exports = { RANK, atLeast, checkPin, createSession, destroySession,
                   userFromToken, requireAuth, requireRole, approve };
