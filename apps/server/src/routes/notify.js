const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const notify  = require('../lib/notify');
const { requireRole } = require('../lib/auth');

// Send a receipt by SMS, or get a WhatsApp link the cashier opens
router.post('/receipt/:id', async (req, res, next) => {
  try {
    const t = db.prepare(`SELECT t.id, t.receipt_number, cu.phone FROM transactions t
                          LEFT JOIN customers cu ON cu.id=t.customer_id WHERE t.id=?`).get(req.params.id);
    if (!t) return res.status(404).json({ error: 'Sale not found' });
    const phone = req.body.phone || t.phone;
    if (!phone) return res.status(400).json({ error: 'Enter the customer’s mobile number' });
    if (req.body.channel === 'whatsapp') {
      const url = notify.whatsappLink(phone, notify.receiptMessage(t.id));
      audit(req, 'RECEIPT_WHATSAPP', 'transaction', t.id, { to: notify.toIntl(phone) });
      return res.json({ url });
    }
    await notify.sendSms(phone, notify.receiptMessage(t.id, { maxLen: notify.SMS_MAX }), { kind: 'receipt', transaction_id: t.id, cashier_id: req.user.id });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// Link + QR for a receipt (when the POS has a public address)
router.get('/receipt-link/:id', (req, res) => {
  if (!db.prepare('SELECT 1 FROM transactions WHERE id=?').get(req.params.id)) return res.status(404).json({ error: 'Sale not found' });
  res.json({ url: notify.receiptUrl(Number(req.params.id)) });
});

router.post('/test', requireRole('admin'), async (req, res, next) => {
  try {
    const c = notify.cfg();
    await notify.sendSms(req.body.phone, `${c.store_name || 'JilMart'}: test message from your POS. SMS is working.`,
      { kind: 'test', cashier_id: req.user.id });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.post('/summary-now', requireRole('admin'), async (req, res, next) => {
  try {
    const c = notify.cfg();
    if (!c.owner_phone) return res.status(400).json({ error: 'Set the owner’s phone number first' });
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const text = notify.dailySummaryText(day);
    await notify.sendSms(c.owner_phone, text, { kind: 'summary', cashier_id: req.user.id });
    res.json({ ok: true, text });
  } catch (e) { next(e); }
});

// Notify.lk account balance
router.get('/status', requireRole('admin'), async (req, res) => {
  const c = notify.cfg();
  if (c.sms_provider !== 'notifylk') return res.json({ provider: c.sms_provider });
  try {
    const q = new URLSearchParams({ user_id: c.notify_user_id, api_key: c.notify_api_key });
    const r = await fetch('https://app.notify.lk/api/v1/status?' + q, { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    if (j.status !== 'success') return res.status(502).json({ error: 'Notify.lk did not accept the user ID / API key' });
    res.json({ provider: 'notifylk', active: j.data.active, balance: j.data.acc_balance });
  } catch (e) { res.status(502).json({ error: 'Cannot reach Notify.lk: ' + e.message }); }
});

router.get('/log', requireRole('admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM message_log ORDER BY id DESC LIMIT 200').all());
});

module.exports = router;
