const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const path    = require('path');
const { BACKUP_DIR, listBackups, runBackup } = require('../lib/backup');
const cloud   = require('../lib/cloudBackup');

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
    let cloudResult = null;
    if (cloud.enabled()) {
      cloudResult = await cloud.uploadFile(path.join(BACKUP_DIR, file))
        .then(r => ({ ok: true, file: r.file }), e => ({ ok: false, error: e.message }));
    }
    res.status(201).json({ file, cloud: cloudResult });
  } catch (e) { res.status(500).json({ error: 'Backup failed: ' + e.message }); }
});

// ── Cloud backup ─────────────────────────────────────────────────────────────
router.get('/cloud', async (req, res) => {
  const st = cloud.status();
  let files = [], list_error = null;
  if (st.configured) {
    try { files = await cloud.listCloud(); } catch (e) { list_error = e.message; }
  }
  res.json({ ...st, files, list_error });
});

router.post('/cloud/test', async (req, res) => {
  try { res.json(await cloud.test()); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// Downloads one cloud backup, unlocked, as a normal .db file for restoring
router.get('/cloud/download', async (req, res) => {
  const file = String(req.query.file || '');
  try {
    const data = await cloud.download(file);
    audit(req, 'CLOUD_DOWNLOAD', null, null, { file });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${file.replace(/\.jmb$/, '')}"`);
    res.end(data);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

module.exports = router;
