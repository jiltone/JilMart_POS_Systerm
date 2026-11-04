// Once-a-day jobs. Checked every minute; each runs at most once per day.
const db = require('../database/db');
const notify = require('./notify');

const pad = n => String(n).padStart(2, '0');

function tick() {
  const c = notify.cfg();
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  // Owner's end-of-day SMS summary
  if (/^\d{2}:\d{2}$/.test(c.daily_summary_time || '') && c.owner_phone && c.sms_provider !== 'none'
      && hhmm >= c.daily_summary_time && c.daily_summary_last !== today) {
    db.prepare("INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES ('daily_summary_last',?,CURRENT_TIMESTAMP)").run(today);
    notify.sendSms(c.owner_phone, notify.dailySummaryText(today), { kind: 'summary' })
      .then(() => console.log(`  📨 Daily summary sent to ${c.owner_phone}`))
      .catch(e => console.error('  ❌ Daily summary failed:', e.error || e.message));
  }
}

function start() {
  setInterval(() => { try { tick(); } catch (e) { console.error('scheduler:', e.message); } }, 60 * 1000).unref();
}

module.exports = { start, tick };
