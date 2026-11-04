const express = require('express');
const net     = require('net');
const router  = express.Router();
const db      = require('../database/db');
const audit   = require('../lib/audit');
const { approve } = require('../lib/auth');

// Network receipt printers are set up by an admin in Settings → Printers.
// The server only ever sends to printers on that list.
function printers() {
  try {
    const v = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='printers'").get()?.value || '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function validPrinter(p) {
  return p && typeof p.id === 'string' && /^[a-z0-9-]{1,40}$/.test(p.id)
    && typeof p.host === 'string' && /^[a-zA-Z0-9.-]{1,253}$/.test(p.host)
    && Number.isInteger(Number(p.port)) && Number(p.port) > 0 && Number(p.port) < 65536;
}

// Raw TCP (port 9100) — the standard for Ethernet/Wi-Fi ESC/POS printers
function sendRaw(host, port, buf) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port: Number(port) });
    sock.setTimeout(5000);
    sock.on('connect', () => sock.end(buf));
    sock.on('timeout', () => { sock.destroy(); reject(new Error(`Printer ${host}:${port} did not respond`)); });
    sock.on('error', e => reject(new Error(`Printer ${host}:${port}: ${e.code || e.message}`)));
    sock.on('close', hadError => { if (!hadError) resolve(); });
  });
}

router.get('/printers', (req, res) => {
  res.json(printers().filter(validPrinter).map(p => ({ id: p.id, name: p.name, host: p.host, port: Number(p.port) })));
});

router.post('/', async (req, res) => {
  const p = printers().find(x => x.id === req.body.printer_id);
  if (!validPrinter(p)) return res.status(404).json({ error: 'Printer not found — check Settings → Printers' });
  const data = String(req.body.data || '');
  if (!data || data.length > 350000) return res.status(400).json({ error: 'Nothing to print' });
  try {
    await sendRaw(p.host, p.port, Buffer.from(data, 'base64'));
    res.json({ success: true });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// "No sale" drawer opening is recorded and needs a supervisor
router.post('/drawer', (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Enter a reason' });
  const approvedBy = approve(req);
  audit(req, 'DRAWER_OPEN', null, null, { reason, till: req.body.till || null, approved_by: approvedBy });
  res.json({ success: true });
});

module.exports = router;
module.exports.validPrinter = validPrinter;
