/* ── JilMart POS — Purchasing (suppliers & purchase orders) ────────────────── */
'use strict';

let suppliers = [], products = [], orders = [];
let poEditId = null, poLines = [], supEditId = null, viewing = null;
const $ = id => document.getElementById(id);
const STATUS = {
  DRAFT: ['Draft', 'grey'], ORDERED: ['Ordered', 'blue'], PARTIAL: ['Part received', 'amber'],
  RECEIVED: ['Received', 'green'], CANCELLED: ['Cancelled', 'red'],
};
const pill = s => `<span class="status-pill ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const qtyStr = (q, weighed) => weighed ? Number(q).toFixed(3) : String(q);

document.addEventListener('DOMContentLoaded', async () => {
  App.initSidebarToggle();
  bind();
  await Promise.all([loadSuppliers(), loadProducts()]);
  await loadOrders();
});

async function loadSuppliers() {
  try { suppliers = await App.api.get('/api/purchasing/suppliers'); renderSuppliers(); } catch (e) { App.toast(e.message, 'error'); }
}
async function loadProducts() {
  try { products = await App.api.get('/api/products'); } catch { products = []; }
}
async function loadOrders() {
  try {
    const st = $('po-filter').value;
    orders = await App.api.get('/api/purchasing/orders' + (st ? '?status=' + st : ''));
    renderOrders();
  } catch (e) { App.toast(e.message, 'error'); }
}

function renderOrders() {
  $('po-tbody').innerHTML = orders.length ? orders.map(o => `
    <tr>
      <td class="mono fw-600">${App.esc(o.po_number)}</td>
      <td>${App.esc(o.supplier_name)}</td>
      <td style="color:var(--text-3)">${App.fmtDate(o.created_at)}</td>
      <td class="text-right">${o.item_count}</td>
      <td class="text-right fw-600">${App.fmt(o.total)}</td>
      <td class="text-center">${pill(o.status)}</td>
      <td class="text-center"><button class="btn btn-secondary btn-sm" onclick="viewPo(${o.id})">Open</button></td>
    </tr>`).join('')
    : '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-4)">No purchase orders yet. Click "+ New Order".</td></tr>';
}

function renderSuppliers() {
  $('sup-tbody').innerHTML = suppliers.length ? suppliers.map(s => `
    <tr${s.is_active ? '' : ' style="opacity:.5"'}>
      <td class="fw-600">${App.esc(s.name)}</td><td>${App.esc(s.contact)}</td><td>${App.esc(s.phone)}</td>
      <td>${App.esc(s.email)}</td><td class="text-right">${s.product_count} <span style="font-size:11px;color:var(--text-4)">· ${s.lead_time_days ?? 3}d delivery</span></td>
      <td class="text-center">${s.is_active ? '<span class="status-pill green">Active</span>' : '<span class="status-pill grey">Inactive</span>'}</td>
      <td class="text-center"><button class="btn btn-secondary btn-sm" onclick="openSupplier(${s.id})">✏️</button></td>
    </tr>`).join('')
    : '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-4)">No suppliers yet. Click "+ Add Supplier".</td></tr>';
}

// ── New / edit order ─────────────────────────────────────────────────────────
function openPoForm(po = null) {
  const active = suppliers.filter(s => s.is_active);
  if (!active.length) { App.toast('Add a supplier first (Suppliers tab)', 'warning'); return; }
  poEditId = po ? po.id : null;
  $('po-modal-title').textContent = po ? `Edit ${po.po_number}` : 'New Purchase Order';
  $('po-supplier').innerHTML = active.map(s => `<option value="${s.id}">${App.esc(s.name)}</option>`).join('');
  $('po-supplier').disabled = !!po;
  if (po) $('po-supplier').value = po.supplier_id;
  $('po-notes').value = po ? po.notes : '';
  poLines = po ? po.items.map(i => ({ product_id: i.product_id, name: i.name, unit: i.unit, weighed: i.is_weighed,
                                       stock: i.stock_quantity, qty: i.qty_ordered, cost: i.unit_cost })) : [];
  $('po-product-search').value = '';
  $('po-product-results').innerHTML = '';
  renderPoLines();
  App.openModal('modal-po');
}

function addPoLine(p, qty = 1) {
  const ex = poLines.find(l => l.product_id === p.id);
  if (ex) ex.qty = Number(ex.qty) + qty;
  else poLines.push({ product_id: p.id, name: p.name, unit: p.unit, weighed: p.is_weighed, stock: p.stock_quantity, qty, cost: p.cost_price });
  renderPoLines();
}

function renderPoLines() {
  $('po-lines').innerHTML = poLines.length ? poLines.map((l, i) => `
    <tr>
      <td>${App.esc(l.name)}</td>
      <td class="text-right" style="color:var(--text-3)">${qtyStr(l.stock, l.weighed)} ${App.esc(l.unit || '')}</td>
      <td><input type="number" class="form-input" value="${l.qty}" min="0" step="${l.weighed ? '0.001' : '1'}"
                 onchange="poLines[${i}].qty=Number(this.value); renderPoTotal()"></td>
      <td><input type="number" class="form-input" value="${l.cost}" min="0" step="0.01"
                 onchange="poLines[${i}].cost=Number(this.value); renderPoTotal()"></td>
      <td class="text-right" id="po-lt-${i}">${App.fmt(l.qty * l.cost)}</td>
      <td class="text-center"><button class="remove-btn" onclick="poLines.splice(${i},1); renderPoLines()">✕</button></td>
    </tr>`).join('')
    : '<tr><td colspan="6" style="text-align:center;padding:16px;color:var(--text-4)">Search above to add products</td></tr>';
  renderPoTotal();
}
function renderPoTotal() {
  poLines.forEach((l, i) => { const el = $('po-lt-' + i); if (el) el.textContent = App.fmt(l.qty * l.cost); });
  $('po-total').textContent = App.fmt(poLines.reduce((s, l) => s + l.qty * l.cost, 0));
}

function searchPoProducts(q) {
  const s = q.trim().toLowerCase();
  const box = $('po-product-results');
  if (!s) { box.innerHTML = ''; return; }
  const hits = products.filter(p => p.name.toLowerCase().includes(s) || p.barcode.includes(s)).slice(0, 10);
  box.innerHTML = hits.length ? `<div class="pick-list">${hits.map(p => `
    <div class="pick-item" onclick="pickPoProduct(${p.id})"><span>${App.esc(p.name)}</span>
      <span style="color:var(--text-4)">stock ${qtyStr(p.stock_quantity, p.is_weighed)} · cost ${App.fmt(p.cost_price)}</span></div>`).join('')}</div>` : '';
}
function pickPoProduct(id) {
  addPoLine(products.find(p => p.id === id));
  $('po-product-search').value = '';
  $('po-product-results').innerHTML = '';
  $('po-product-search').focus();
}

async function addSuggested() {
  try {
    const list = await App.api.get('/api/purchasing/suggest?supplier_id=' + $('po-supplier').value);
    if (!list.length) { App.toast("None of this supplier's products are low on stock", 'info'); return; }
    list.forEach(p => { if (!poLines.find(l => l.product_id === p.id)) addPoLine(p, p.suggested_qty); });
    App.toast(`Added ${list.length} low-stock item(s)`, 'success');
  } catch (e) { App.toast(e.message, 'error'); }
}

async function savePo() {
  const items = poLines.filter(l => l.qty > 0).map(l => ({ product_id: l.product_id, qty_ordered: l.qty, unit_cost: l.cost }));
  if (!items.length) { App.toast('Add at least one product', 'warning'); return; }
  const body = { supplier_id: Number($('po-supplier').value), notes: $('po-notes').value.trim(), items };
  try {
    const po = poEditId ? await App.api.put(`/api/purchasing/orders/${poEditId}`, body)
                        : await App.api.post('/api/purchasing/orders', body);
    App.closeModal('modal-po');
    App.toast(`${po.po_number} saved as draft`, 'success');
    await loadOrders();
    viewPo(po.id);
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

// ── View / send / receive ────────────────────────────────────────────────────
async function viewPo(id) {
  try { viewing = await App.api.get(`/api/purchasing/orders/${id}`); }
  catch (e) { App.toast(e.message, 'error'); return; }
  const po = viewing;
  const receiving = ['ORDERED', 'PARTIAL', 'DRAFT'].includes(po.status);
  $('pov-title').innerHTML = `${App.esc(po.po_number)} &nbsp;${pill(po.status)}`;
  $('pov-body').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 16px;font-size:13px;margin-bottom:14px">
      <div><strong>Supplier:</strong> ${App.esc(po.supplier_name)}</div>
      <div><strong>Created:</strong> ${App.fmtDateTime(po.created_at)} by ${App.esc(po.created_by_name || '')}</div>
      ${po.supplier_phone ? `<div><strong>Phone:</strong> ${App.esc(po.supplier_phone)}</div>` : ''}
      ${po.ordered_at ? `<div><strong>Ordered:</strong> ${App.fmtDateTime(po.ordered_at)}</div>` : ''}
      ${po.notes ? `<div style="grid-column:1/-1"><strong>Notes:</strong> ${App.esc(po.notes)}</div>` : ''}
    </div>
    <div style="overflow-x:auto"><table class="data-table">
      <thead><tr><th>Product</th><th class="text-right">Ordered</th><th class="text-right">Received</th><th class="text-right">Cost</th>
        ${receiving && po.status !== 'DRAFT' ? '<th style="width:100px">Receive now</th><th style="width:110px">Batch no.</th><th style="width:150px">Expiry</th><th style="width:110px">Cost each</th>' : ''}
      </tr></thead>
      <tbody>${po.items.map((i, k) => {
        const left = Math.max(0, i.qty_ordered - i.qty_received);
        return `<tr>
          <td>${App.esc(i.name)}</td>
          <td class="text-right">${qtyStr(i.qty_ordered, i.is_weighed)}</td>
          <td class="text-right">${qtyStr(i.qty_received, i.is_weighed)}</td>
          <td class="text-right">${App.fmt(i.unit_cost)}</td>
          ${receiving && po.status !== 'DRAFT' ? `
          <td><input type="number" class="form-input rcv-qty" data-k="${k}" value="${left ? qtyStr(left, i.is_weighed) : 0}" min="0" step="${i.is_weighed ? '0.001' : '1'}"></td>
          <td><input type="text" class="form-input rcv-batch" data-k="${k}" maxlength="40"></td>
          <td><input type="date" class="form-input rcv-exp" data-k="${k}"></td>
          <td><input type="number" class="form-input rcv-cost" data-k="${k}" value="${i.unit_cost}" min="0" step="0.01"></td>` : ''}
        </tr>`;
      }).join('')}</tbody>
      <tfoot><tr><td colspan="3" class="text-right fw-600">Order total</td><td class="text-right fw-600">${App.fmt(po.total)}</td></tr></tfoot>
    </table></div>
    ${receiving && po.status !== 'DRAFT' ? '<p class="form-hint" style="margin-top:8px">Enter what actually arrived. Stock goes up, the cost price is updated, and the expiry date is tracked.</p>' : ''}`;

  const btn = (label, cls, fn) => `<button class="btn ${cls}" onclick="${fn}">${label}</button>`;
  const actions = [btn('🖨️ Print', 'btn-secondary', 'printPo()')];
  if (po.status === 'DRAFT') actions.push(btn('✏️ Edit', 'btn-secondary', 'editViewing()'), btn('Cancel order', 'btn-secondary', 'cancelPo()'),
                                           btn('📨 Mark as ordered', 'btn-primary', 'sendPo()'));
  if (po.status === 'ORDERED') actions.push(btn('Cancel order', 'btn-secondary', 'cancelPo()'));
  if (['ORDERED', 'PARTIAL'].includes(po.status)) actions.push(btn('📦 Receive goods', 'btn-primary', 'receivePo()'));
  $('pov-actions').innerHTML = actions.join('');
  App.openModal('modal-po-view');
}

function editViewing() { App.closeModal('modal-po-view'); openPoForm(viewing); }

async function sendPo() {
  try { await App.api.post(`/api/purchasing/orders/${viewing.id}/send`); App.toast('Marked as ordered', 'success'); await loadOrders(); viewPo(viewing.id); }
  catch (e) { App.toast(e.message, 'error'); }
}

async function cancelPo() {
  if (!confirm(`Cancel ${viewing.po_number}?`)) return;
  try { await App.api.post(`/api/purchasing/orders/${viewing.id}/cancel`); App.closeModal('modal-po-view'); loadOrders(); }
  catch (e) { App.toast(e.message, 'error'); }
}

async function receivePo() {
  const val = (cls, k) => document.querySelector(`.${cls}[data-k="${k}"]`).value;
  const items = viewing.items.map((i, k) => ({
    po_item_id: i.id, qty: Number(val('rcv-qty', k)) || 0,
    batch_no: val('rcv-batch', k).trim(), expiry_date: val('rcv-exp', k), unit_cost: val('rcv-cost', k),
  })).filter(i => i.qty > 0);
  if (!items.length) { App.toast('Enter the quantity that arrived', 'warning'); return; }
  try {
    const po = await App.api.post(`/api/purchasing/orders/${viewing.id}/receive`, { items });
    App.toast(po.status === 'RECEIVED' ? 'All goods received — stock updated' : 'Part received — stock updated', 'success');
    await loadOrders();
    viewPo(po.id);
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

// A clean printable order to hand or send to the supplier
async function printPo() {
  const po = viewing;
  let store = {};
  try { store = await App.getSettings(); } catch {}
  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w) { App.toast('Allow pop-ups to print', 'warning'); return; }
  const e = App.esc;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${e(po.po_number)}</title>
    <style>body{font-family:Arial,sans-serif;margin:32px;color:#111}h1{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:18px}
    th,td{border-bottom:1px solid #ddd;padding:8px;text-align:left;font-size:13px}.r{text-align:right}.muted{color:#666;font-size:13px}
    .grid{display:flex;justify-content:space-between;margin-top:18px;font-size:13px}</style></head><body>
    <h1>Purchase Order</h1><div class="muted">${e(po.po_number)} · ${e(App.fmtDate(po.created_at))}</div>
    <div class="grid"><div><strong>From</strong><br>${e(store.store_name || 'JilMart Supermarket')}<br>${e(store.store_address || '')}<br>${e(store.store_phone || '')}</div>
      <div><strong>To</strong><br>${e(po.supplier_name)}<br>${e(po.supplier_address || '')}<br>${e(po.supplier_phone || '')}</div></div>
    <table><thead><tr><th>#</th><th>Product</th><th>Barcode</th><th class="r">Qty</th><th class="r">Unit cost</th><th class="r">Total</th></tr></thead><tbody>
    ${po.items.map((i, k) => `<tr><td>${k + 1}</td><td>${e(i.name)}</td><td>${e(i.barcode)}</td><td class="r">${qtyStr(i.qty_ordered, i.is_weighed)} ${e(i.unit || '')}</td>
      <td class="r">${i.unit_cost.toFixed(2)}</td><td class="r">${(i.qty_ordered * i.unit_cost).toFixed(2)}</td></tr>`).join('')}
    </tbody><tfoot><tr><th colspan="5" class="r">Total (LKR)</th><th class="r">${po.total.toLocaleString('en-LK', { minimumFractionDigits: 2 })}</th></tr></tfoot></table>
    ${po.notes ? `<p><strong>Notes:</strong> ${e(po.notes)}</p>` : ''}
    <p style="margin-top:48px">Authorised by: ______________________</p>
    <script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}

// ── Suppliers ────────────────────────────────────────────────────────────────
function openSupplier(id = null) {
  supEditId = id;
  const s = id ? suppliers.find(x => x.id === id) : { is_active: 1 };
  $('sup-modal-title').textContent = id ? 'Edit Supplier' : 'Add Supplier';
  for (const k of ['name', 'contact', 'phone', 'email', 'address', 'notes']) $('s-' + k).value = s[k] || '';
  $('s-lead_time_days').value = s.lead_time_days ?? 3;
  $('s-active').value = String(s.is_active);
  App.openModal('modal-sup');
  setTimeout(() => $('s-name').focus(), 150);
}

async function saveSupplier() {
  const body = { is_active: Number($('s-active').value) };
  for (const k of ['name', 'contact', 'phone', 'email', 'address', 'notes']) body[k] = $('s-' + k).value.trim();
  body.lead_time_days = Number($('s-lead_time_days').value) || 0;
  try {
    if (supEditId) await App.api.put(`/api/purchasing/suppliers/${supEditId}`, body);
    else await App.api.post('/api/purchasing/suppliers', body);
    App.closeModal('modal-sup');
    App.toast('Supplier saved', 'success');
    loadSuppliers();
  } catch (e) { App.toast(e.message, 'error'); }
}

function bind() {
  document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    $('tab-' + b.dataset.tab).classList.add('active');
  }));
  $('po-filter').addEventListener('change', loadOrders);
  $('btn-new-po').addEventListener('click', () => openPoForm());
  $('btn-save-po').addEventListener('click', savePo);
  $('btn-po-suggest').addEventListener('click', addSuggested);
  $('po-product-search').addEventListener('input', e => searchPoProducts(e.target.value));
  $('btn-add-sup').addEventListener('click', () => openSupplier());
  $('btn-save-sup').addEventListener('click', saveSupplier);
}
