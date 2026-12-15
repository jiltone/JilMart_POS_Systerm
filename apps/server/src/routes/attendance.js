// Staff attendance for supervisors: who is in now, hours per person, every
// clock-in / out, and corrections (all logged). 403 while the option is off.
const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const att     = require('../lib/attendance');
const { MINUTES } = att;
const { emit } = require('../lib/events');

const fail = (status, error) => ({ status, error });
const isDay = d => /^\d{4}-\d\d-\d\d$/.test(String(d || ''));
// Times come from the browser already in UTC: "YYYY-MM-DD HH:MM:SS"
function utc(v, label) {
  const s = String(v || '').trim().replace('T', ' ').replace(/\.\d+Z?$|Z$/, '');
  const full = /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(s) ? s + ':00' : s;
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(full) || !db.prepare('SELECT datetime(?) as d').get(full).d) throw fail(400, `Enter the ${label}`);
  return full;
}

router.use((req, res, next) => (att.enabled() ? next() : next(att.off())));

// Everyone logged in: am I clocked in?
router.get('/me', (req, res) => {
  const open = att.openFor(req.user.id);
  res.json({ open: open && open.minutes <= att.maxHours() * 60 ? open : null, today_minutes: att.todayMinutes(req.user.id) });
});

router.use(requireRole('supervisor'));

// ?from=YYYY-MM-DD&to=YYYY-MM-DD (local days) &cashier_id=
router.get('/', (req, res) => {
  const today = db.prepare("SELECT DATE('now','localtime') as d").get().d;
  const from = isDay(req.query.from) ? req.query.from : today;
  const to = isDay(req.query.to) ? req.query.to : from;
  if (from > to) throw fail(400, 'The start date is after the end date');
  const who = Number(req.query.cashier_id) || null;
  const max = att.maxHours() * 60;

  const rows = db.prepare(`SELECT a.*, c.name, e.name as edited_by_name, ${MINUTES} as minutes,
        DATE(a.clock_in,'localtime') as day,
        CASE WHEN a.clock_out IS NULL AND ${MINUTES} > ? THEN 1 ELSE 0 END as forgot
      FROM attendance a JOIN cashiers c ON c.id=a.cashier_id LEFT JOIN cashiers e ON e.id=a.edited_by
      WHERE DATE(a.clock_in,'localtime') BETWEEN ? AND ? ${who ? 'AND a.cashier_id=?' : ''}
      ORDER BY a.clock_in DESC LIMIT 2000`).all(max, from, to, ...(who ? [who] : []));

  // Hours per person; a forgotten clock-out counts 0 until it is fixed
  const people = new Map();
  for (const r of rows) {
    const p = people.get(r.cashier_id) || { cashier_id: r.cashier_id, name: r.name, days: new Set(), minutes: 0, open: 0, forgot: 0 };
    p.days.add(r.day);
    if (r.forgot) p.forgot++;
    else { p.minutes += r.minutes; if (!r.clock_out) p.open++; }
    people.set(r.cashier_id, p);
  }
  // Till shifts in the same days, to compare with time clocked in
  const shiftMin = db.prepare(`SELECT cashier_id, ROUND(SUM((julianday(COALESCE(closed_at, CURRENT_TIMESTAMP)) - julianday(opened_at)) * 1440)) as m
      FROM shifts WHERE DATE(opened_at,'localtime') BETWEEN ? AND ? GROUP BY cashier_id`).all(from, to);
  const shiftOf = new Map(shiftMin.map(r => [r.cashier_id, r.m]));
  const summary = [...people.values()].map(p => ({ cashier_id: p.cashier_id, name: p.name, days: p.days.size, minutes: p.minutes,
    open: p.open, forgot: p.forgot, shift_minutes: shiftOf.get(p.cashier_id) || 0 })).sort((a, b) => a.name.localeCompare(b.name));

  const inNow = db.prepare(`SELECT a.id, a.cashier_id, c.name, a.clock_in, ${MINUTES} as minutes FROM attendance a
      JOIN cashiers c ON c.id=a.cashier_id WHERE a.clock_out IS NULL AND ${MINUTES} <= ? ORDER BY a.clock_in`).all(max);
  const forgotten = db.prepare(`SELECT COUNT(*) as n FROM attendance a WHERE a.clock_out IS NULL AND ${MINUTES} > ?`).get(max).n;

  res.json({ from, to, max_hours: att.maxHours(), rows, summary, in_now: inNow, forgotten });
});

// A supervisor adds a record someone forgot to punch
router.post('/', (req, res) => {
  const b = req.body || {};
  const c = db.prepare('SELECT id,name FROM cashiers WHERE id=?').get(b.cashier_id);
  if (!c) throw fail(400, 'Choose the person');
  const inAt = utc(b.clock_in, 'clock-in time');
  const outAt = b.clock_out ? utc(b.clock_out, 'clock-out time') : null;
  check(inAt, outAt);
  const note = String(b.note || '').trim().slice(0, 200);
  if (!note) throw fail(400, 'Say why it is added by hand');
  const r = db.prepare(`INSERT INTO attendance (cashier_id,clock_in,clock_out,source,note,edited_by,edited_at)
      VALUES (?,?,?,'MANUAL',?,?,CURRENT_TIMESTAMP)`).run(c.id, inAt, outAt, note, req.user.id);
  emit('attendance');
  audit(req, 'ATTENDANCE_ADD', 'cashier', c.id, { name: c.name, clock_in: inAt, clock_out: outAt, note });
  res.status(201).json(db.prepare('SELECT * FROM attendance WHERE id=?').get(r.lastInsertRowid));
});

// Fix the times (e.g. a forgotten clock-out); the reason is kept
router.put('/:id', (req, res) => {
  const a = db.prepare('SELECT a.*, c.name FROM attendance a JOIN cashiers c ON c.id=a.cashier_id WHERE a.id=?').get(req.params.id);
  if (!a) throw fail(404, 'Record not found');
  const b = req.body || {};
  const inAt = b.clock_in ? utc(b.clock_in, 'clock-in time') : a.clock_in;
  const outAt = b.clock_out === null || b.clock_out === '' ? null : b.clock_out ? utc(b.clock_out, 'clock-out time') : a.clock_out;
  check(inAt, outAt);
  const note = String(b.note || '').trim().slice(0, 200);
  if (!note) throw fail(400, 'Say why the times are changed');
  db.prepare('UPDATE attendance SET clock_in=?,clock_out=?,note=?,edited_by=?,edited_at=CURRENT_TIMESTAMP WHERE id=?')
    .run(inAt, outAt, note, req.user.id, a.id);
  emit('attendance');
  audit(req, 'ATTENDANCE_EDIT', 'cashier', a.cashier_id, { name: a.name,
    from: { in: a.clock_in, out: a.clock_out }, to: { in: inAt, out: outAt }, note });
  res.json(db.prepare('SELECT * FROM attendance WHERE id=?').get(a.id));
});

router.delete('/:id', requireRole('admin'), (req, res) => {
  const a = db.prepare('SELECT a.*, c.name FROM attendance a JOIN cashiers c ON c.id=a.cashier_id WHERE a.id=?').get(req.params.id);
  if (!a) throw fail(404, 'Record not found');
  const reason = String(req.body?.reason || req.query.reason || '').trim();
  if (!reason) throw fail(400, 'Enter a reason');
  db.prepare('DELETE FROM attendance WHERE id=?').run(a.id);
  emit('attendance');
  audit(req, 'ATTENDANCE_DELETE', 'cashier', a.cashier_id, { name: a.name, clock_in: a.clock_in, clock_out: a.clock_out, reason });
  res.json({ success: true });
});

function check(inAt, outAt) {
  const now = db.prepare('SELECT CURRENT_TIMESTAMP as n').get().n;
  if (inAt > now) throw fail(400, 'The clock-in time is in the future');
  if (outAt && outAt > now) throw fail(400, 'The clock-out time is in the future');
  if (outAt && outAt <= inAt) throw fail(400, 'Clock-out must be after clock-in');
  if (outAt && (Date.parse(outAt.replace(' ', 'T') + 'Z') - Date.parse(inAt.replace(' ', 'T') + 'Z')) > 24 * 3600e3)
    throw fail(400, 'One record cannot be longer than 24 hours');
}

module.exports = router;
