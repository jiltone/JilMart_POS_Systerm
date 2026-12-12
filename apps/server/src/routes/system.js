const express = require('express');
const router  = express.Router();
const { userFromToken } = require('../lib/auth');
const events  = require('../lib/events');
const db      = require('../db');

// Tills ping this to find out when the server is reachable again
// "app" and "store" let a new till find the shop server on the network;
// "instance" lets the desktop app check it is talking to the server it started.
router.get('/api/health', (req, res) => {
  res.set('Cache-Control', 'no-store');
  let store = 'JilMart';
  try { store = db.prepare("SELECT value FROM settings WHERE key='store_name'").get()?.value || store; } catch { /* db busy */ }
  res.json({ ok: true, app: 'jilmart-pos', store, instance: process.env.JILMART_INSTANCE || undefined, time: new Date().toISOString() });
});

// Live updates. EventSource can't send headers, so the token comes in the URL.
router.get('/api/events', (req, res) => {
  const user = userFromToken(String(req.query.token || ''));
  if (!user) return res.status(401).json({ error: 'Login required' });
  events.addClient(req, res, user);
});

// One-click till setup: opens the POS as a full-screen app with silent receipt
// printing, and lets offline mode / USB printers work on a LAN address.
router.get('/till-launcher.bat', (req, res) => {
  const host = req.get('host') || '';
  if (!/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(host)) return res.status(400).send('Bad host');
  const url = `http://${host}`;
  const kiosk = req.query.kiosk === '1' ? ' --kiosk' : '';
  const bat = [
    '@echo off',
    'rem JilMart POS till launcher - double-click to open the till.',
    `set "URL=${url}"`,
    'set "PROFILE=%LOCALAPPDATA%\\JilMartTill"',
    `set FLAGS=--app=%URL% --kiosk-printing${kiosk} --unsafely-treat-insecure-origin-as-secure=%URL% --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check --disable-features=Translate`,
    'set "B=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not exist "%B%" set "B=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not exist "%B%" set "B=%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not exist "%B%" set "B=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%B%" set "B=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%B%" (echo Chrome or Edge is not installed. & pause & exit /b 1)',
    'start "" "%B%" %FLAGS%',
    '',
  ].join('\r\n');
  res.set('Content-Type', 'application/octet-stream');
  res.set('Content-Disposition', `attachment; filename="JilMart Till${kiosk ? ' (kiosk)' : ''}.bat"`);
  res.send(bat);
});

// ── Digital receipt (link in SMS / QR on the paper receipt) ──────────────────
// Public, but only reachable with the receipt's random 24-character token.
router.get('/r/:token', (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[a-f0-9]{24}$/.test(token)) return res.status(404).send('Receipt not found');
  const db = require('../db');
  const t = db.prepare(`SELECT t.*, c.name as cashier_name, cu.name as customer_name, cu.points as customer_points
    FROM transactions t LEFT JOIN cashiers c ON c.id=t.cashier_id LEFT JOIN customers cu ON cu.id=t.customer_id
    WHERE t.receipt_token=?`).get(token);
  if (!t) return res.status(404).send('Receipt not found');
  const items = db.prepare(`SELECT ti.*, COALESCE(ti.description,p.name) as name, p.is_weighed FROM transaction_items ti
                            JOIN products p ON p.id=ti.product_id WHERE ti.transaction_id=? ORDER BY ti.id`).all(t.id);
  const st = {};
  db.prepare('SELECT key,value FROM settings').all().forEach(r => st[r.key] = r.value);
  const e = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const m = n => (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const when = new Date(t.created_at.replace(' ', 'T') + 'Z')
    .toLocaleString('en-GB', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' });
  const row = (l, v, cls = '') => `<div class="row ${cls}"><span>${l}</span><span>${v}</span></div>`;
  const itemHtml = i => {
    const gross = i.price_at_sale * i.quantity;
    const q = i.is_weighed && !i.pack_id ? `${Number(i.quantity).toFixed(3)} kg × ${m(i.price_at_sale)}/kg` : `${i.quantity} × ${m(i.price_at_sale)}`;
    const manual = i.discount_amount - i.promo_discount;
    return `<div class="item"><div class="top"><span>${e(i.name)}</span><span>${m(gross)}</span></div><div class="q">${q}</div>
      ${i.promo_discount > 0 ? `<div class="promo">${e(i.promo_name || 'Promotion')} −${m(i.promo_discount)}</div>` : ''}
      ${manual > 0.004 ? `<div class="q">Discount −${m(manual)}</div>` : ''}
      ${i.refunded_qty > 0 ? `<div class="q">Returned: ${i.refunded_qty}</div>` : ''}</div>`;
  };
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Robots-Tag', 'noindex');
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Receipt ${e(t.receipt_number)} — ${e(st.store_name || 'JilMart')}</title>
<style>
:root{--bg:#F3F4F6;--card:#fff;--text:#111827;--muted:#6B7280;--line:#E5E7EB;--accent:#059669}
@media (prefers-color-scheme:dark){:root{--bg:#0B1220;--card:#111A2E;--text:#F3F4F6;--muted:#94A3B8;--line:#1F2A44;--accent:#34D399}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,'Segoe UI',Roboto,'Noto Sans Sinhala','Noto Sans Tamil',sans-serif}
.card{max-width:480px;margin:16px auto;background:var(--card);border-radius:14px;padding:20px 16px;box-shadow:0 4px 18px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0;text-align:center}
.sub{color:var(--muted);font-size:13px;text-align:center;margin-top:4px}
.meta{display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;font-size:13px;color:var(--muted);margin:16px 0 8px;padding-top:12px;border-top:1px dashed var(--line)}
.item{padding:10px 0;border-bottom:1px solid var(--line)}
.item .top{display:flex;justify-content:space-between;gap:12px}
.q{font-size:12px;color:var(--muted)}
.promo{font-size:12px;color:var(--accent)}
.row{display:flex;justify-content:space-between;padding:4px 0;font-size:14px}
.total{font-size:20px;font-weight:800;padding-top:10px;border-top:2px solid var(--text);margin-top:6px}
.save{border:1.5px solid var(--accent);color:var(--accent);border-radius:10px;padding:10px;text-align:center;font-weight:700;margin-top:12px}
.void{color:#DC2626;text-align:center;font-weight:800;margin:8px 0}
.foot{color:var(--muted);text-align:center;font-size:13px;margin-top:16px;white-space:pre-line}
.pts{margin-top:12px;font-size:14px;text-align:center}
</style></head><body><main class="card">
<h1>${e(st.store_name || 'JilMart Supermarket')}</h1>
<div class="sub">${e(st.store_address || '')}${st.store_phone ? ' · ' + e(st.store_phone) : ''}${st.vat_number ? '<br>VAT Reg No: ' + e(st.vat_number) : ''}</div>
<div class="meta"><span>${e(t.receipt_number)}</span><span>${e(when)}</span><span>${e(t.cashier_name || '')}</span></div>
${t.status === 'VOIDED' ? '<div class="void">VOIDED</div>' : ''}
${items.map(itemHtml).join('')}
<div style="margin-top:10px">
${row('Subtotal', m(t.subtotal))}
${t.discount_applied > 0 ? row('Discount', '−' + m(t.discount_applied)) : ''}
${t.points_value > 0 ? row(`Points used (${t.points_redeemed})`, '−' + m(t.points_value)) : ''}
${row('TOTAL (LKR)', m(t.total_amount), 'total')}
${t.tax_amount > 0 ? row(`incl. VAT ${e(st.tax_rate)}%`, m(t.tax_amount)) : ''}
${row('Paid by', e(t.payment_method))}
${t.cash_given > 0 ? row('Cash', m(t.cash_given)) + row('Change', m(t.change_given)) : ''}
${t.refunded_amount > 0 ? row('Refunded', '−' + m(t.refunded_amount)) : ''}
</div>
${t.promo_savings > 0 ? `<div class="save">You saved LKR ${m(t.promo_savings)}</div>` : ''}
${t.customer_name && st.loyalty_enabled !== '0' ? `<div class="pts">⭐ ${e(t.customer_name)} — earned ${t.points_earned} points · balance ${t.customer_points}</div>` : ''}
<div class="foot">${e(st.receipt_footer || 'Thank you!')}</div>
</main></body></html>`);
});

module.exports = router;
