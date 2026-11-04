const express = require('express');
const router  = express.Router();
const db      = require('../database/db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const { BACKUP_DIR, listBackups, runBackup } = require('../lib/backup');

router.use(requireRole('admin'));

router.get('/audit', (req, res) => {
  const { date, action, limit = 200 } = req.query;
  let sql = `SELECT a.*, c.name as cashier_name FROM audit_log a
             LEFT JOIN cashiers c ON c.id=a.cashier_id WHERE 1=1`;
  const p = [];
  if (date)   { sql += " AND DATE(a.created_at,'localtime')=?"; p.push(date); }
  if (action) { sql += ' AND a.action=?'; p.push(action); }
  sql += ' ORDER BY a.id DESC LIMIT ?';
  p.push(Math.min(+limit || 200, 1000));
  res.json(db.prepare(sql).all(...p));
});

router.get('/backups', (req, res) => {
  res.json({ dir: BACKUP_DIR, backups: listBackups() });
});

router.post('/backups', async (req, res) => {
  try {
    const file = await runBackup('manual');
    audit(req, 'BACKUP', null, null, { file });
    res.status(201).json({ file });
  } catch (e) { res.status(500).json({ error: 'Backup failed: ' + e.message }); }
});

module.exports = router;
