// Staff attendance: clock in / out with a PIN, hours worked, missed clock-outs.
// The whole feature is an option (setting attendance_enabled), off by default.
const db = require('../db');

const setting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
const enabled = () => setting('attendance_enabled') === '1';
const maxHours = () => Math.min(48, Math.max(4, Number(setting('attendance_max_hours')) || 14));

const off = () => ({ status: 403, error: 'Staff attendance is turned off (Settings → Store)' });

// Minutes between two UTC timestamps (an open record counts up to now)
const MINUTES = "ROUND((julianday(COALESCE(a.clock_out, CURRENT_TIMESTAMP)) - julianday(a.clock_in)) * 1440)";

function openFor(cashierId) {
  return db.prepare(`SELECT a.*, ${MINUTES} as minutes FROM attendance a
      WHERE a.cashier_id=? AND a.clock_out IS NULL ORDER BY a.clock_in DESC LIMIT 1`).get(cashierId);
}

// Minutes worked today (local day), counting an open record up to now
function todayMinutes(cashierId) {
  return db.prepare(`SELECT COALESCE(SUM(${MINUTES}),0) as m FROM attendance a
      WHERE a.cashier_id=? AND DATE(a.clock_in,'localtime')=DATE('now','localtime')
        AND (a.clock_out IS NOT NULL OR ${MINUTES} <= ?)`).get(cashierId, maxHours() * 60).m;
}

// One punch: clock out if clocked in, otherwise clock in. A record left open
// longer than the limit is a forgotten clock-out: it stays open for a
// supervisor to fix, and this punch starts a new day.
function punch(cashierId) {
  const open = openFor(cashierId);
  if (open && open.minutes <= maxHours() * 60) {
    db.prepare('UPDATE attendance SET clock_out=CURRENT_TIMESTAMP WHERE id=?').run(open.id);
    const rec = db.prepare(`SELECT a.*, ${MINUTES} as minutes FROM attendance a WHERE id=?`).get(open.id);
    return { action: 'OUT', record: rec, today_minutes: todayMinutes(cashierId) };
  }
  const r = db.prepare("INSERT INTO attendance (cashier_id,clock_in,source) VALUES (?,CURRENT_TIMESTAMP,'PIN')").run(cashierId);
  const rec = db.prepare(`SELECT a.*, ${MINUTES} as minutes FROM attendance a WHERE id=?`).get(r.lastInsertRowid);
  return { action: 'IN', record: rec, forgot: open ? { id: open.id, clock_in: open.clock_in } : null, today_minutes: todayMinutes(cashierId) };
}

module.exports = { enabled, maxHours, off, openFor, punch, todayMinutes, MINUTES };
