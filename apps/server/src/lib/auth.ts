import crypto from 'crypto';
import type { Request, RequestHandler } from 'express';
import db from '../db';
import { verifyPin } from './pin';
import type { CashierRow, HttpError, Role, SessionUser } from '../types';

const SESSION_HOURS = Number(process.env.SESSION_HOURS) || 12;

// Role hierarchy: admin > supervisor > cashier
export const RANK: Record<Role, number> = { cashier: 1, supervisor: 2, admin: 3 };
export const atLeast = (role: string | undefined, min: Role) => (RANK[role as Role] || 0) >= RANK[min];

// ── Brute-force protection: 5 wrong PINs locks that user for 2 minutes ──────
const MAX_ATTEMPTS = 5;
const LOCK_MS      = 2 * 60 * 1000;
const attempts     = new Map<number, { count: number; lockedUntil: number }>();

function lockedFor(id: number): number {
  const a = attempts.get(id);
  if (!a || !a.lockedUntil) return 0;
  const left = a.lockedUntil - Date.now();
  if (left <= 0) { attempts.delete(id); return 0; }
  return left;
}
function recordFailure(id: number) {
  const a = attempts.get(id) || { count: 0, lockedUntil: 0 };
  a.count += 1;
  if (a.count >= MAX_ATTEMPTS) { a.lockedUntil = Date.now() + LOCK_MS; a.count = 0; }
  attempts.set(id, a);
}

// Checks a PIN for one cashier. Returns the cashier row, or throws an HttpError.
export function checkPin(cashierId: unknown, pin: unknown): CashierRow {
  const id = Number(cashierId);
  const left = lockedFor(id);
  if (left) throw { status: 429, error: `Too many wrong PINs. Try again in ${Math.ceil(left / 1000)}s` } satisfies HttpError;
  const c = db.prepare('SELECT * FROM cashiers WHERE id=? AND is_active=1').get(id) as CashierRow | undefined;
  if (!c || !verifyPin(String(pin), c.pin)) {
    recordFailure(id);
    throw { status: 401, error: 'Incorrect PIN' } satisfies HttpError;
  }
  attempts.delete(id);
  return c;
}

export function createSession(cashierId: number): string {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare(`INSERT INTO sessions (token,cashier_id,expires_at)
              VALUES (?,?,datetime('now',?))`).run(token, cashierId, `+${SESSION_HOURS} hours`);
  return token;
}

export function destroySession(token: string) {
  db.prepare('DELETE FROM sessions WHERE token=?').run(token);
}

// ── Middleware ───────────────────────────────────────────────────────────────
export function userFromToken(token: string | null | undefined): SessionUser | null {
  if (!token) return null;
  return (db.prepare(`SELECT c.id,c.name,c.username,c.role FROM sessions s
    JOIN cashiers c ON c.id=s.cashier_id
    WHERE s.token=? AND s.expires_at > datetime('now') AND c.is_active=1`).get(token) as SessionUser | undefined) || null;
}

export const requireAuth: RequestHandler = (req, res, next) => {
  const h = req.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) { res.status(401).json({ error: 'Login required' }); return; }
  const user = userFromToken(token);
  if (!user) { res.status(401).json({ error: 'Session expired. Please log in again.' }); return; }
  req.user  = user;
  req.token = token;
  next();
};

export function requireRole(min: Role): RequestHandler {
  return (req, res, next) => {
    if (!req.user || !atLeast(req.user.role, min)) {
      res.status(403).json({ error: `Only a ${min} or higher can do this` });
      return;
    }
    next();
  };
}

// For sensitive actions at the till: the logged-in user must be a supervisor,
// or a supervisor/admin must approve with their PIN (manager override).
// Returns the approving user's id.
export function approve(req: Request, minRole: Role = 'supervisor'): number {
  const user = req.user!;
  if (atLeast(user.role, minRole)) return user.id;
  const { approver_id, approver_pin } = req.body || {};
  if (!approver_id || !approver_pin)
    throw { status: 403, error: 'Supervisor approval required', needs_approval: true } satisfies HttpError;
  let a: CashierRow;
  try { a = checkPin(approver_id, approver_pin); }
  catch (e) {
    const err = e as HttpError;
    throw { status: 403, error: err.status === 429 ? err.error : 'Supervisor PIN is incorrect', needs_approval: true } satisfies HttpError;
  }
  if (!atLeast(a.role, minRole))
    throw { status: 403, error: `${a.name} is not allowed to approve this`, needs_approval: true } satisfies HttpError;
  return a.id;
}
