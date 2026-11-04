/* ── JilMart POS — Settings Page ────────────────────────────────────────────── */
'use strict';

let cashierEditId = null;
let quickKeys     = [];

document.addEventListener('DOMContentLoaded', async () => {
  App.initSidebarToggle();
  await loadSettings();
  await loadCashiers();
  await loadQuickKeys();
  bindTabs();
  bindEvents();
  generateReceiptPreview();
});

// ── Settings ──────────────────────────────────────────────────────────────────
async function loadSettings() {
  try {
    const s = await App.api.get('/api/inventory/settings');
    document.getElementById('s-store-name').value    = s.store_name    || '';
    document.getElementById('s-store-address').value = s.store_address || '';
    document.getElementById('s-store-phone').value   = s.store_phone   || '';
    document.getElementById('s-store-email').value   = s.store_email   || '';
    document.getElementById('s-currency').value      = s.currency      || 'LKR';
    document.getElementById('s-tax-rate').value      = s.tax_rate      || '0';
    document.getElementById('s-receipt-footer').value= s.receipt_footer|| '';
    document.getElementById('s-printer-width').value = s.printer_width || '48';
    document.getElementById('s-low-stock-alert').value = s.low_stock_alert || '1';
    document.getElementById('s-vat-number').value     = s.vat_number || '';
    document.getElementById('s-max-discount').value   = s.max_cashier_discount ?? '10';
    document.getElementById('s-negative-stock').value = s.allow_negative_stock || '0';
    document.getElementById('s-require-shift').value  = s.require_shift ?? '1';
    document.getElementById('s-loyalty').value       = s.loyalty_enabled ?? '1';
    document.getElementById('s-pts-per-100').value   = s.loyalty_points_per_100 ?? '1';
    document.getElementById('s-pt-value').value      = s.loyalty_point_value ?? '1';
    document.getElementById('s-min-redeem').value    = s.loyalty_min_redeem ?? '100';
    document.getElementById('s-scale-prefix').value  = s.scale_prefix ?? '20';
    document.getElementById('s-scale-plu').value     = s.scale_plu_digits ?? '5';
    document.getElementById('s-scale-value').value   = s.scale_value ?? 'weight';
    document.getElementById('s-scale-dec').value     = s.scale_price_decimals ?? '0';
    document.getElementById('s-expiry-days').value   = s.expiry_warning_days ?? '30';
    loyaltyExample();
  } catch {}
}

async function saveStoreSettings() {
  const btn = document.getElementById('btn-save-store');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await App.api.put('/api/inventory/settings', {
      store_name:    document.getElementById('s-store-name').value,
      store_address: document.getElementById('s-store-address').value,
      store_phone:   document.getElementById('s-store-phone').value,
      store_email:   document.getElementById('s-store-email').value,
      currency:      document.getElementById('s-currency').value,
      tax_rate:      document.getElementById('s-tax-rate').value,
      vat_number:    document.getElementById('s-vat-number').value.trim(),
      max_cashier_discount: document.getElementById('s-max-discount').value || '0',
      allow_negative_stock: document.getElementById('s-negative-stock').value,
      require_shift:        document.getElementById('s-require-shift').value,
      loyalty_enabled:        document.getElementById('s-loyalty').value,
      loyalty_points_per_100: document.getElementById('s-pts-per-100').value || '0',
      loyalty_point_value:    document.getElementById('s-pt-value').value || '1',
      loyalty_min_redeem:     document.getElementById('s-min-redeem').value || '0',
      scale_prefix:           document.getElementById('s-scale-prefix').value.replace(/\D/g, '') || '20',
      scale_plu_digits:       document.getElementById('s-scale-plu').value,
      scale_value:            document.getElementById('s-scale-value').value,
      scale_price_decimals:   document.getElementById('s-scale-dec').value,
      expiry_warning_days:    document.getElementById('s-expiry-days').value || '30',
    });
    App.toast('Store settings saved', 'success');
  } catch (e) { App.toast(e.message, 'error'); }
  btn.disabled = false; btn.textContent = 'Save Store Settings';
}

async function saveReceiptSettings() {
  const btn = document.getElementById('btn-save-receipt');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await App.api.put('/api/inventory/settings', {
      receipt_footer:  document.getElementById('s-receipt-footer').value,
      printer_width:   document.getElementById('s-printer-width').value,
      low_stock_alert: document.getElementById('s-low-stock-alert').value,
    });
    App.toast('Receipt settings saved', 'success');
    generateReceiptPreview();
  } catch (e) { App.toast(e.message, 'error'); }
  btn.disabled = false; btn.textContent = 'Save Receipt Settings';
}

function generateReceiptPreview() {
  const name   = document.getElementById('s-store-name')?.value    || 'JilMart Supermarket';
  const addr   = document.getElementById('s-store-address')?.value || '123 Main Street, Colombo';
  const phone  = document.getElementById('s-store-phone')?.value   || '+94 11 234 5678';
  const footer = document.getElementById('s-receipt-footer')?.value|| 'Thank you for shopping at JilMart!';
  const width  = parseInt(document.getElementById('s-printer-width')?.value) || 48;
  const line   = '─'.repeat(width);
  const dline  = '═'.repeat(width);
  const center = s => ' '.repeat(Math.max(0, Math.floor((width - s.length) / 2))) + s;

  const preview = [
    center(name),
    center(addr),
    center(phone),
    dline,
    'Receipt : RCP-20240523-0001',
    'Date    : 23/05/2024   Time: 10:30 AM',
    'Cashier : John Silva',
    line,
    'Product               Qty   Price     Total',
    line,
    'Samba Rice 5kg          2  780.00  1,560.00',
    'White Bread             1   95.00     95.00',
    'Coca-Cola 330ml         3  110.00    330.00',
    line,
    'Sub Total:'.padEnd(width-12) + 'LKR 1,985.00',
    'Discount (5%):'.padEnd(width-11) + '- LKR 99.25',
    dline,
    'TOTAL DUE:'.padEnd(width-12) + 'LKR 1,885.75',
    dline,
    'Payment : CASH',
    'Cash:'.padEnd(width-12) + 'LKR 2,000.00',
    'Change:'.padEnd(width-11) + 'LKR   114.25',
    dline,
    center(footer),
    '',
  ].join('\n');

  const el = document.getElementById('receipt-preview');
  if (el) el.textContent = preview;
}

// ── Cashiers ──────────────────────────────────────────────────────────────────
async function loadCashiers() {
  try {
    const cashiers = await App.api.get('/api/inventory/cashiers');
    const tbody    = document.getElementById('cashier-tbody');
    tbody.innerHTML = cashiers.map(c => `
      <tr>
        <td style="font-weight:500">
          <div style="display:flex;align-items:center;gap:8px">
            <div style="width:28px;height:28px;border-radius:50%;background:var(--primary);color:#fff;
                        display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;flex-shrink:0">
              ${c.name[0].toUpperCase()}
            </div>
            ${App.esc(c.name)}
          </div>
        </td>
        <td style="color:var(--text-3);font-family:monospace">${App.esc(c.username)}</td>
        <td><span class="badge ${c.role==='admin'?'badge-danger':c.role==='supervisor'?'badge-warning':'badge-info'}">${c.role}</span></td>
        <td class="text-center">
          <span class="badge ${c.is_active ? 'badge-success' : 'badge-gray'}">${c.is_active ? 'Active' : 'Inactive'}</span>
        </td>
        <td class="text-center">
          <button class="btn btn-secondary btn-sm" onclick="openEditCashier(${c.id})">✏️ Edit</button>
        </td>
      </tr>`).join('');
  } catch {}
}

function openAddCashier() {
  cashierEditId = null;
  document.getElementById('cashier-modal-title').textContent = 'Add Cashier';
  document.getElementById('cashier-edit-id').value = '';
  ['c-name','c-username','c-pin'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('c-role').value   = 'cashier';
  document.getElementById('c-active').value = '1';
  App.openModal('modal-cashier');
  setTimeout(() => document.getElementById('c-name')?.focus(), 200);
}

async function openEditCashier(id) {
  try {
    const cashiers = await App.api.get('/api/inventory/cashiers');
    const c = cashiers.find(x => x.id === id);
    if (!c) return;
    cashierEditId = id;
    document.getElementById('cashier-modal-title').textContent = 'Edit Cashier';
    document.getElementById('cashier-edit-id').value = id;
    document.getElementById('c-name').value     = c.name;
    document.getElementById('c-username').value = c.username;
    document.getElementById('c-pin').value      = '';
    document.getElementById('c-role').value     = c.role;
    document.getElementById('c-active').value   = String(c.is_active);
    App.openModal('modal-cashier');
  } catch {}
}

async function saveCashier() {
  const name     = document.getElementById('c-name').value.trim();
  const username = document.getElementById('c-username').value.trim();
  const pin      = document.getElementById('c-pin').value.trim();
  const role     = document.getElementById('c-role').value;
  const isActive = parseInt(document.getElementById('c-active').value);

  if (!name || !username) { App.toast('Name and username are required', 'warning'); return; }
  if (!cashierEditId && !pin) { App.toast('PIN is required for new cashiers', 'warning'); return; }
  if (pin && !/^\d{4}$/.test(pin)) { App.toast('PIN must be exactly 4 digits', 'warning'); return; }

  const btn = document.getElementById('btn-save-cashier');
  btn.disabled = true; btn.textContent = 'Saving…';

  try {
    if (cashierEditId) {
      const body = { name, role, is_active: isActive };
      if (pin) body.pin = pin;   // blank PIN = keep the current one
      await App.api.put(`/api/inventory/cashiers/${cashierEditId}`, body);
      App.toast('Cashier updated', 'success');
    } else {
      await App.api.post('/api/inventory/cashiers', { name, username, pin, role });
      App.toast('Cashier added', 'success');
    }
    App.closeModal('modal-cashier');
    await loadCashiers();
  } catch (e) { App.toast(e.message, 'error'); }
  btn.disabled = false; btn.textContent = 'Save';
}

// ── Quick Keys ────────────────────────────────────────────────────────────────
async function loadQuickKeys() {
  try {
    quickKeys = await App.api.get('/api/inventory/quick-keys');
    renderQKList();
  } catch {}
}

function renderQKList() {
  const container = document.getElementById('qk-list');
  container.innerHTML = quickKeys.map((qk, i) => `
    <div style="border:1.5px solid var(--border);border-radius:10px;padding:14px;position:relative" data-qk-idx="${i}">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
        <input type="color" value="${qk.color}" class="qk-color-input" data-idx="${i}"
               style="width:36px;height:36px;border:none;cursor:pointer;border-radius:6px;padding:0;flex-shrink:0"
               title="Button color">
        <input type="text" class="form-input qk-name-input" value="${App.esc(qk.name)}" data-idx="${i}"
               placeholder="Key name" style="flex:1">
      </div>
      <input type="number" class="form-input qk-price-input" value="${qk.price}" data-idx="${i}"
             placeholder="Price (0 = custom)" min="0" step="0.01" style="width:100%;margin-bottom:6px">
      <div style="font-size:11px;color:var(--text-4)">
        ${qk.product_id ? `Linked to: <strong>${App.esc(qk.product_name||'Product')}</strong>` : 'Custom item'}
      </div>
      <button onclick="removeQK(${i})"
              style="position:absolute;top:8px;right:8px;width:22px;height:22px;border:none;
                     background:var(--danger-light);color:var(--danger);border-radius:50%;cursor:pointer;font-size:12px">✕</button>
    </div>`).join('');
}

function removeQK(idx) {
  quickKeys.splice(idx, 1);
  renderQKList();
}

function addQK() {
  quickKeys.push({ id: null, name: 'New Key', price: 0, color: '#10B981', position: quickKeys.length + 1, product_id: null });
  renderQKList();
}

async function saveQuickKeys() {
  // Collect current values from DOM
  const inputs = document.querySelectorAll('#qk-list [data-qk-idx]');
  const keys   = quickKeys.map((qk, i) => {
    const wrap = document.querySelector(`#qk-list [data-qk-idx="${i}"]`);
    if (wrap) {
      qk.name  = wrap.querySelector('.qk-name-input')?.value  || qk.name;
      qk.price = parseFloat(wrap.querySelector('.qk-price-input')?.value) || 0;
      qk.color = wrap.querySelector('.qk-color-input')?.value || qk.color;
    }
    qk.position = i + 1;
    return qk;
  });

  const btn = document.getElementById('btn-save-qk');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await App.api.post('/api/inventory/quick-keys', { keys });
    App.toast('Quick keys saved', 'success');
    await loadQuickKeys();
  } catch (e) { App.toast(e.message, 'error'); }
  btn.disabled = false; btn.textContent = 'Save';
}

// ── Tabs ──────────────────────────────────────────────────────────────────────
function bindTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
      if (btn.dataset.tab === 'audit')   loadAudit();
      if (btn.dataset.tab === 'printers') loadPrinters();
      if (btn.dataset.tab === 'messages') loadMessages();
      if (btn.dataset.tab === 'backups') loadBackups();
    });
  });
}

// ── Events ────────────────────────────────────────────────────────────────────
function bindEvents() {
  document.getElementById('btn-save-store').addEventListener('click', saveStoreSettings);
  document.getElementById('btn-save-receipt').addEventListener('click', saveReceiptSettings);
  document.getElementById('btn-add-cashier').addEventListener('click', openAddCashier);
  document.getElementById('btn-save-cashier').addEventListener('click', saveCashier);
  document.getElementById('btn-add-qk').addEventListener('click', addQK);
  document.getElementById('btn-save-qk').addEventListener('click', saveQuickKeys);
  document.getElementById('btn-load-audit').addEventListener('click', loadAudit);
  document.getElementById('btn-backup-now').addEventListener('click', backupNow);
  document.getElementById('btn-add-printer').addEventListener('click', () => { readPrinterRows(); printers.push({ name: '', host: '', port: 9100 }); renderPrinters(); });
  document.getElementById('btn-save-printers').addEventListener('click', savePrinters);
  document.getElementById('btn-save-display').addEventListener('click', saveDisplay);
  document.getElementById('audit-date').value = App.todayISO();

  // Live preview for receipt settings
  ['s-store-name','s-store-address','s-store-phone','s-receipt-footer','s-printer-width'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', generateReceiptPreview);
  });
}

// ── Audit log ─────────────────────────────────────────────────────────────────
const AUDIT_LABELS = {
  LOGIN: '🔓 Login', LOGIN_FAILED: '⚠️ Wrong PIN', LOGOUT: '🔒 Logout',
  SHIFT_OPEN: '🟢 Shift opened', SHIFT_CLOSE: '🔴 Shift closed',
  SALE_VOIDED: '⛔ Sale voided', REFUND: '↩ Refund', DISCOUNT_APPROVED: '🏷️ Discount approved',
  PRODUCT_CREATE: '📦 Product added', PRODUCT_UPDATE: '✏️ Product changed', PRODUCT_DELETE: '🗑️ Product removed',
  STOCK_ADJUST: '📊 Stock adjusted', CASHIER_CREATE: '👤 User added', CASHIER_UPDATE: '👤 User changed',
  SETTINGS_UPDATE: '⚙️ Settings changed', QUICK_KEYS_UPDATE: '⚡ Quick keys changed', BACKUP: '💾 Backup',
};

async function loadAudit() {
  const tbody = document.getElementById('audit-tbody');
  try {
    const rows = await App.api.get('/api/admin/audit?date=' + document.getElementById('audit-date').value);
    tbody.innerHTML = rows.length ? rows.map(r => `
      <tr>
        <td style="white-space:nowrap;color:var(--text-3)">${App.fmtTime(r.created_at)}</td>
        <td>${App.esc(r.cashier_name || '—')}</td>
        <td style="white-space:nowrap">${AUDIT_LABELS[r.action] || App.esc(r.action)}</td>
        <td style="font-size:11px;font-family:monospace;color:var(--text-3);max-width:380px;word-break:break-word">${App.esc(r.details || '')}</td>
      </tr>`).join('')
      : '<tr><td colspan="4" style="text-align:center;padding:20px;color:var(--text-4)">Nothing recorded on this day</td></tr>';
  } catch (e) { tbody.innerHTML = `<tr><td colspan="4" style="padding:20px;color:var(--danger)">${App.esc(e.message)}</td></tr>`; }
}

// ── Backups ───────────────────────────────────────────────────────────────────
async function loadBackups() {
  const tbody = document.getElementById('backup-tbody');
  try {
    const { dir, backups } = await App.api.get('/api/admin/backups');
    document.getElementById('backup-dir').textContent = dir;
    tbody.innerHTML = backups.length ? backups.map(b => `
      <tr>
        <td class="mono" style="font-size:12px">${App.esc(b.file)}</td>
        <td>${App.fmtDateTime(b.created_at)}</td>
        <td class="text-right">${(b.size / 1024).toFixed(0)} KB</td>
      </tr>`).join('')
      : '<tr><td colspan="3" style="text-align:center;padding:20px;color:var(--text-4)">No backups yet</td></tr>';
  } catch (e) { tbody.innerHTML = `<tr><td colspan="3" style="padding:20px;color:var(--danger)">${App.esc(e.message)}</td></tr>`; }
}

async function backupNow() {
  const btn = document.getElementById('btn-backup-now');
  btn.disabled = true;
  try {
    const { file } = await App.api.post('/api/admin/backups');
    App.toast('Backup saved: ' + file, 'success');
    loadBackups();
  } catch (e) { App.toast(e.message, 'error'); }
  btn.disabled = false;
}

// ── Network printers & customer display ──────────────────────────────────────
let printers = [];

async function loadPrinters() {
  try {
    const s = await App.api.get('/api/inventory/settings');
    try { printers = JSON.parse(s.printers || '[]'); } catch { printers = []; }
    document.getElementById('s-display-message').value = s.display_message || '';
  } catch {}
  renderPrinters();
}

function renderPrinters() {
  const tbody = document.getElementById('printer-tbody');
  tbody.innerHTML = printers.length ? printers.map((p, i) => `
    <tr data-idx="${i}">
      <td><input class="form-input pr-name" value="${App.esc(p.name)}" placeholder="e.g. Till 1 printer"></td>
      <td><input class="form-input pr-host" value="${App.esc(p.host)}" placeholder="192.168.1.50"></td>
      <td><input class="form-input pr-port" type="number" value="${Number(p.port) || 9100}" min="1" max="65535"></td>
      <td class="text-center"><button class="btn btn-secondary btn-sm" onclick="readPrinterRows(); printers.splice(${i},1); renderPrinters()">🗑</button></td>
    </tr>`).join('')
    : '<tr><td colspan="4" style="text-align:center;padding:20px;color:var(--text-4)">No network printers. Click "+ Add Printer".</td></tr>';
}

function readPrinterRows() {
  document.querySelectorAll('#printer-tbody tr[data-idx]').forEach(tr => {
    const p = printers[Number(tr.dataset.idx)];
    p.name = tr.querySelector('.pr-name').value.trim();
    p.host = tr.querySelector('.pr-host').value.trim();
    p.port = Number(tr.querySelector('.pr-port').value) || 9100;
  });
}

async function savePrinters() {
  readPrinterRows();
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'printer';
  const used = new Set();
  const list = printers.filter(p => p.host).map(p => {
    let id = p.id || slug(p.name || p.host);
    while (used.has(id)) id += '-2';
    used.add(id);
    return { id, name: p.name || p.host, host: p.host, port: Number(p.port) || 9100 };
  });
  try {
    await App.api.put('/api/inventory/settings', { printers: JSON.stringify(list) });
    printers = list;
    renderPrinters();
    App.toast('Printers saved', 'success');
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

async function saveDisplay() {
  try {
    await App.api.put('/api/inventory/settings', { display_message: document.getElementById('s-display-message').value.trim() });
    App.toast('Customer display message saved', 'success');
  } catch (e) { App.toast(e.message, 'error'); }
}

// Plain-language example of the loyalty settings
function loyaltyExample() {
  const per = Number(document.getElementById('s-pts-per-100').value) || 0;
  const val = Number(document.getElementById('s-pt-value').value) || 0;
  const min = Number(document.getElementById('s-min-redeem').value) || 0;
  const pts = Math.floor(5000 * per / 100);
  document.getElementById('loyalty-example').textContent =
    `Example: a LKR 5,000 bill earns ${pts} points (worth LKR ${(pts * val).toFixed(2)}, ` +
    `${(per * val).toFixed(2)}% back). Customers can spend points once they have ${min}.`;
}
['s-pts-per-100', 's-pt-value', 's-min-redeem'].forEach(id =>
  document.getElementById(id)?.addEventListener('input', loyaltyExample));

// ── Messages & payments ──────────────────────────────────────────────────────
const $m = id => document.getElementById(id);

async function loadMessages() {
  try {
    const s = await App.api.get('/api/inventory/settings');
    $m('m-provider').value = s.sms_provider || 'none';
    $m('m-sender').value = s.notify_sender_id || '';
    $m('m-user').value = s.notify_user_id || '';
    $m('m-key').value = '';
    $m('m-key').placeholder = s.notify_api_key_set === '1' ? '•••••••• saved (leave blank to keep)' : '';
    $m('m-url').value = s.sms_http_url || '';
    $m('m-auto').value = s.sms_auto_receipt || '0';
    $m('m-owner').value = s.owner_phone || '';
    $m('m-summary-time').value = s.daily_summary_time || '';
    $m('m-public').value = s.public_url || '';
    $m('m-lankaqr').value = s.lankaqr_payload || '';
    $m('m-ai').value = s.ai_enabled || '0';
    renderProvider(); checkLankaQR();
    const ai = await App.api.get('/api/insights/ai-status');
    $m('m-ai-status').textContent = ai.configured ? '✅ API key found on the server' : '⚠ No ANTHROPIC_API_KEY on the server yet';
  } catch (e) { App.toast(e.message, 'error'); }
  loadMessageLog();
}

function renderProvider() {
  const p = $m('m-provider').value;
  document.querySelectorAll('#tab-messages [data-prov]').forEach(el => { el.style.display = el.dataset.prov === p ? '' : 'none'; });
}

function checkLankaQR() {
  const v = $m('m-lankaqr').value.trim();
  const out = $m('m-lankaqr-check');
  if (!v) { out.innerHTML = '<span style="color:var(--text-4)">Not set — Mobile payments show no QR.</span>'; return null; }
  try {
    const i = LankaQR.inspect(v);
    out.innerHTML = (i.ok ? '✅ ' : '⚠ ') + `Merchant: <strong>${App.esc(i.merchant || '?')}</strong>${i.city ? ', ' + App.esc(i.city) : ''}` +
      (i.problems.length ? `<div style="color:var(--danger)">${i.problems.map(App.esc).join('<br>')}</div>` : '');
    return i;
  } catch (e) {
    out.innerHTML = `<span style="color:var(--danger)">⚠ ${App.esc(e.message)}</span>`;
    return { ok: false };
  }
}

async function saveMessages() {
  const qr = $m('m-lankaqr').value.trim();
  if (qr) { const i = checkLankaQR(); if (!i || !i.ok) { App.toast('Fix the LankaQR text first (or clear it)', 'warning'); return; } }
  const url = $m('m-public').value.trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\//.test(url)) { App.toast('Public address must start with https://', 'warning'); return; }
  try {
    await App.api.put('/api/inventory/settings', {
      sms_provider: $m('m-provider').value, notify_sender_id: $m('m-sender').value.trim(),
      notify_user_id: $m('m-user').value.trim(), notify_api_key: $m('m-key').value.trim(),
      sms_http_url: $m('m-url').value.trim(), sms_auto_receipt: $m('m-auto').value,
      owner_phone: $m('m-owner').value.trim(), daily_summary_time: $m('m-summary-time').value,
      public_url: url, lankaqr_payload: qr, ai_enabled: $m('m-ai').value,
    });
    App.toast('Saved', 'success');
    loadMessages();
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

async function testSms() {
  const phone = $m('m-test-phone').value.trim();
  if (!phone) { App.toast('Enter a number to send the test to', 'warning'); return; }
  $m('m-status').textContent = 'Sending…';
  try { await App.api.post('/api/notify/test', { phone }); $m('m-status').textContent = '✅ Test SMS sent'; }
  catch (e) { $m('m-status').textContent = '❌ ' + e.message; }
  loadMessageLog();
}

async function smsBalance() {
  $m('m-status').textContent = 'Checking…';
  try {
    const r = await App.api.get('/api/notify/status');
    $m('m-status').textContent = r.provider === 'notifylk'
      ? `Notify.lk: ${r.active ? 'active' : 'NOT active'} · balance LKR ${Number(r.balance).toFixed(2)}`
      : 'Balance check is only available for Notify.lk';
  } catch (e) { $m('m-status').textContent = '❌ ' + e.message; }
}

async function summaryNow() {
  $m('m-status').textContent = 'Sending…';
  try { await App.api.post('/api/notify/summary-now'); $m('m-status').textContent = '✅ Summary sent to the owner'; }
  catch (e) { $m('m-status').textContent = '❌ ' + e.message; }
  loadMessageLog();
}

async function loadMessageLog() {
  try {
    const rows = await App.api.get('/api/notify/log');
    $m('m-log').innerHTML = rows.length ? rows.slice(0, 30).map(r => `
      <tr><td style="white-space:nowrap">${App.fmtDateTime(r.created_at)}</td><td>${App.esc(r.kind)}</td><td class="mono">${App.esc(r.to_number)}</td>
        <td>${r.status === 'sent' ? '<span class="status-pill green">sent</span>' : `<span class="status-pill red" title="${App.esc(r.response || '')}">failed</span>`}</td>
        <td style="font-size:12px;max-width:360px;white-space:pre-wrap">${App.esc(r.message)}</td></tr>`).join('')
      : '<tr><td colspan="5" style="text-align:center;padding:16px;color:var(--text-4)">No messages yet</td></tr>';
  } catch {}
}

document.addEventListener('DOMContentLoaded', () => {
  $m('m-provider')?.addEventListener('change', renderProvider);
  $m('m-lankaqr')?.addEventListener('input', checkLankaQR);
  $m('btn-save-messages')?.addEventListener('click', saveMessages);
  $m('btn-test-sms')?.addEventListener('click', testSms);
  $m('btn-sms-balance')?.addEventListener('click', smsBalance);
  $m('btn-summary-now')?.addEventListener('click', summaryNow);
});
