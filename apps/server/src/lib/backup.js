const fs   = require('fs');
const path = require('path');
const db   = require('../db');
const cloud = require('./cloudBackup');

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

// Sends the newest local backup to the cloud if it isn't there yet.
// Failed uploads are simply tried again at the next hourly check.
function syncCloud(force = false) {
  if (!cloud.enabled()) return Promise.resolve(null);
  const latest = listBackups()[0];
  if (!latest || (!force && cloud.cfg().cloud_last_file === latest.file)) return Promise.resolve(null);
  return cloud.uploadFile(path.join(BACKUP_DIR, latest.file));
}

// Backs up on start if the newest backup is a day old, then checks hourly.
function scheduleBackups() {
  const check = async () => {
    const latest = listBackups()[0];
    try {
      if (!latest || Date.now() - new Date(latest.created_at).getTime() >= DAY_MS) await runBackup('daily');
    } catch (e) { console.error('  ❌ Backup failed:', e.message); }
    await syncCloud().catch(() => { /* logged and saved as the cloud status */ });
  };
  check();
  setInterval(check, 60 * 60 * 1000).unref();
}

module.exports = { BACKUP_DIR, listBackups, runBackup, scheduleBackups, syncCloud };
