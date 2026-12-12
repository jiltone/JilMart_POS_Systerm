const fs   = require('fs');
const path = require('path');
const db   = require('../db');

const { ROOT } = require('../paths');
const BACKUP_DIR  = path.resolve(process.env.BACKUP_DIR || path.join(ROOT, 'backups'));
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP) || 30;
const DAY_MS      = 24 * 60 * 60 * 1000;

function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter(f => /^jilmart-.*\.db$/.test(f))
    .map(f => {
      const st = fs.statSync(path.join(BACKUP_DIR, f));
      return { file: f, size: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// Online backup: safe to run while tills are selling.
async function runBackup(reason = 'auto') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = `jilmart-${stamp()}.db`;
  await db.backup(path.join(BACKUP_DIR, file));
  for (const old of listBackups().slice(BACKUP_KEEP)) {
    fs.unlinkSync(path.join(BACKUP_DIR, old.file));
  }
  console.log(`  💾 Backup (${reason}) saved: ${path.join(BACKUP_DIR, file)}`);
  return file;
}

// Backs up on start if the newest backup is a day old, then checks hourly.
function scheduleBackups() {
  const check = () => {
    const latest = listBackups()[0];
    if (!latest || Date.now() - new Date(latest.created_at).getTime() >= DAY_MS) {
      runBackup('daily').catch(e => console.error('  ❌ Backup failed:', e.message));
    }
  };
  check();
  setInterval(check, 60 * 60 * 1000).unref();
}

module.exports = { BACKUP_DIR, listBackups, runBackup, scheduleBackups };
