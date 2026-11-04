/* ── JilMart POS — Inventory Page ───────────────────────────────────────────── */
'use strict';

let allProducts = [];
let editingId   = null;

document.addEventListener('DOMContentLoaded', async () => {
  App.initSidebarToggle();
  await App.authReady;
  if (!App.can('supervisor')) document.getElementById('btn-add-product').style.display = 'none';
  await loadProducts();
  await loadCategories();
  bindEvents();
  bindPhase3();
  checkLowStockBadge();

  // Stock and product changes from the tills show up here straight away
  const live = App.debounce(() => {
    if (document.querySelector('.modal-backdrop.show')) return;   // don't disturb an open form
    loadProducts().then(filterProducts);
    checkLowStockBadge();
  }, 1500);
  App.on('stock', live);
  App.on('catalog', live);

  // URL param filter
  const params = new URLSearchParams(location.search);
  if (params.get('filter') === 'lowstock') {
    document.getElementById('inv-stock-filter').value = 'low';
    filterProducts();
  }
});

// ── Load ──────────────────────────────────────────────────────────────────────
async function loadProducts() {
  try {
    allProducts = await App.api.get('/api/products');
    renderProducts(allProducts);
    document.getElementById('product-count-label').textContent =
      `${allProducts.length} products total`;
  } catch (e) {
    App.toast('Failed to load products', 'error');
  }
}

async function loadCategories() {
  try {
    const cats = await App.api.get('/api/products/meta/categories');
    const sel  = document.getElementById('inv-category');
    cats.forEach(c => {
      const o = document.createElement('option');
      o.value = c; o.textContent = c;
      sel.appendChild(o);
    });
  } catch {}
}

async function checkLowStockBadge() {
  try {
    const data = await App.api.get('/api/reports/dashboard');
    const ex = document.getElementById('expiry-count');
    ex.textContent = data.expiring; ex.style.display = data.expiring > 0 ? '' : 'none';
    if (data.lowStock > 0) {
      const badge = document.getElementById('low-stock-badge');
      badge.textContent = `⚠ ${data.lowStock} Low Stock`;
      badge.style.display = '';
      document.getElementById('inv-low-count').textContent = data.lowStock;
      document.getElementById('inv-low-stock-alert').style.display = '';
    }
  } catch {}
}

// ── Render ────────────────────────────────────────────────────────────────────
function renderProducts(products) {
  const tbody = document.getElementById('inv-tbody');
  if (!products.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--text-4)">No products found</td></tr>';
    return;
  }
  tbody.innerHTML = products.map(p => {
    let stockClass = 'stock-ok', stockLabel = p.is_weighed ? Number(p.stock_quantity).toFixed(3) : p.stock_quantity;
    if (p.stock_quantity <= 0)                      { stockClass = 'stock-out'; stockLabel = 'Out'; }
    else if (p.stock_quantity <= p.low_stock_threshold) { stockClass = 'stock-low'; }

    const margin = p.retail_price > 0
      ? (((p.retail_price - p.cost_price) / p.retail_price) * 100).toFixed(1) + '%'
      : '—';

    return `<tr>
      <td><span class="mono" style="font-size:11px;color:var(--text-3)">${App.esc(p.barcode)}</span></td>
      <td style="font-weight:500">${App.esc(p.name)}${p.is_weighed ? ' <span class="badge badge-info" style="font-size:10px">⚖ kg</span>' : ''}${p.plu ? ` <span style="font-size:10px;color:var(--text-4)">PLU ${App.esc(p.plu)}</span>` : ''}</td>
      <td><span class="badge badge-gray">${App.esc(p.category)}</span></td>
      <td class="text-right">${App.fmt(p.cost_price)}</td>
      <td class="text-right fw-600">${App.fmt(p.retail_price)}</td>
      <td style="color:var(--text-3);font-size:12px">${App.esc(p.unit)}</td>
      <td class="text-center">
        <span class="stock-badge ${stockClass}">${stockLabel}</span>
        ${App.can('supervisor') ? `<button class="btn btn-secondary btn-sm btn-icon ml-4" title="Adjust stock"
                onclick="openStockAdjust(${p.id})"
                style="margin-left:4px;font-size:11px">±</button>` : ''}
      </td>
      <td class="text-center"><span class="badge badge-info" style="font-size:10px">${margin}</span></td>
      <td class="text-center">
        ${App.can('supervisor') ? `<div style="display:flex;gap:4px;justify-content:center">
          <button class="btn btn-secondary btn-sm" onclick="openEditProduct(${p.id})">✏️</button>
          <button class="btn btn-secondary btn-sm" onclick="openPacks(${p.id})" title="Pack sizes (box / case barcodes)">📦</button>
          <button class="btn btn-secondary btn-sm" onclick="openBatches(${p.id})" title="Batches &amp; expiry">🗓</button>
          <button class="btn btn-sm" style="background:var(--danger-light);color:var(--danger);border:none"
                  onclick="deleteProduct(${p.id})">🗑</button>
        </div>` : ''}
      </td>
    </tr>`;
  }).join('');
}

// ── Filter ────────────────────────────────────────────────────────────────────
function filterProducts() {
  const search   = document.getElementById('inv-search').value.toLowerCase();
  const category = document.getElementById('inv-category').value;
  const stock    = document.getElementById('inv-stock-filter').value;

  let filtered = allProducts;
  if (search)   filtered = filtered.filter(p =>
    p.name.toLowerCase().includes(search) || p.barcode.includes(search));
  if (category) filtered = filtered.filter(p => p.category === category);
  if (stock === 'low') filtered = filtered.filter(p => p.stock_quantity > 0 && p.stock_quantity <= p.low_stock_threshold);
  if (stock === 'out') filtered = filtered.filter(p => p.stock_quantity <= 0);

  renderProducts(filtered);
}

// ── Add / Edit Product ────────────────────────────────────────────────────────
function openAddProduct() {
  editingId = null;
  document.getElementById('product-modal-title').textContent = 'Add Product';
  document.getElementById('edit-product-id').value = '';
  ['p-barcode','p-name','p-cost','p-retail'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('p-stock').value     = '0';
  document.getElementById('p-threshold').value = '10';
  document.getElementById('p-category').value  = 'General';
  document.getElementById('p-unit').value       = 'pcs';
  document.getElementById('p-weighed').checked  = false;
  document.getElementById('p-plu').value        = '';
  document.getElementById('p-supplier').value   = '';
  document.getElementById('p-margin-display').textContent = '—';
  App.openModal('modal-product');
  setTimeout(() => document.getElementById('p-barcode')?.focus(), 200);
}

async function openEditProduct(id) {
  try {
    const p = await App.api.get(`/api/products/${id}`);
    editingId = id;
    document.getElementById('product-modal-title').textContent = 'Edit Product';
    document.getElementById('edit-product-id').value = id;
    document.getElementById('p-barcode').value    = p.barcode;
    document.getElementById('p-name').value       = p.name;
    document.getElementById('p-category').value   = p.category;
    document.getElementById('p-cost').value       = p.cost_price;
    document.getElementById('p-retail').value     = p.retail_price;
    document.getElementById('p-stock').value      = p.stock_quantity;
    document.getElementById('p-unit').value       = p.unit;
    document.getElementById('p-threshold').value  = p.low_stock_threshold;
    document.getElementById('p-weighed').checked  = !!p.is_weighed;
    document.getElementById('p-plu').value        = p.plu || '';
    document.getElementById('p-supplier').value   = p.supplier_id || '';
    updateMarginDisplay();
    App.openModal('modal-product');
  } catch (e) { App.toast('Failed to load product', 'error'); }
}

function updateMarginDisplay() {
  const cost   = parseFloat(document.getElementById('p-cost').value)   || 0;
  const retail = parseFloat(document.getElementById('p-retail').value) || 0;
  const el     = document.getElementById('p-margin-display');
  if (retail > 0 && cost > 0) {
    const margin = ((retail - cost) / retail * 100).toFixed(1);
    el.textContent = margin + '% margin';
    el.style.color = parseFloat(margin) > 0 ? 'var(--primary-dark)' : 'var(--danger)';
  } else {
    el.textContent = '—';
  }
}

async function saveProduct() {
  const barcode   = document.getElementById('p-barcode').value.trim();
  const name      = document.getElementById('p-name').value.trim();
  const category  = document.getElementById('p-category').value;
  const cost      = parseFloat(document.getElementById('p-cost').value);
  const retail    = parseFloat(document.getElementById('p-retail').value);
  const stock     = parseFloat(document.getElementById('p-stock').value) || 0;
  const extra     = { is_weighed: document.getElementById('p-weighed').checked ? 1 : 0,
                      plu: document.getElementById('p-plu').value.trim(),
                      supplier_id: document.getElementById('p-supplier').value || null };
  const unit      = document.getElementById('p-unit').value;
  const threshold = parseInt(document.getElementById('p-threshold').value) || 10;

  if (!barcode || !name || isNaN(cost) || isNaN(retail)) {
    App.toast('Barcode, name, cost price and retail price are required', 'warning');
    return;
  }

  const btn = document.getElementById('btn-save-product');
  btn.disabled = true; btn.textContent = 'Saving…';

  try {
    if (editingId) {
      await App.api.put(`/api/products/${editingId}`,
        { name, category, cost_price: cost, retail_price: retail, stock_quantity: stock, low_stock_threshold: threshold, unit, ...extra });
      App.toast('Product updated', 'success');
    } else {
      await App.api.post('/api/products',
        { barcode, name, category, cost_price: cost, retail_price: retail, stock_quantity: stock, low_stock_threshold: threshold, unit, ...extra });
      App.toast('Product added', 'success');
    }
    App.closeModal('modal-product');
    await loadProducts();
  } catch (e) {
    App.toast(e.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Save';
  }
}

async function deleteProduct(id) {
  const name = (allProducts.find(x => x.id === id) || {}).name || 'this product';
  if (!confirm(`Delete "${name}"? This will hide it from inventory.`)) return;
  try {
    await App.api.del(`/api/products/${id}`);
    App.toast(`"${name}" deleted`, 'success');
    await loadProducts();
  } catch (e) { App.toast(e.message, 'error'); }
}

// ── Stock Adjustment ──────────────────────────────────────────────────────────
function openStockAdjust(id) {
  const p = allProducts.find(x => x.id === id);
  if (!p) return;
  document.getElementById('stock-product-id').value = id;
  document.getElementById('stock-product-name').textContent = p.name;
  document.getElementById('stock-current').textContent = p.stock_quantity + ' units';
  document.getElementById('stock-adj').value = '';
  document.getElementById('stock-adj').step = p.is_weighed ? '0.001' : '1';
  document.getElementById('stock-reason').value = '';
  document.getElementById('stock-batch').value = '';
  document.getElementById('stock-expiry').value = '';
  document.getElementById('stock-batch-row').style.display = 'none';
  App.openModal('modal-stock');
  setTimeout(() => document.getElementById('stock-adj')?.focus(), 200);
}

async function saveStockAdjust() {
  const id  = parseInt(document.getElementById('stock-product-id').value);
  const adj = parseFloat(document.getElementById('stock-adj').value);
  const reason = document.getElementById('stock-reason').value;
  if (isNaN(adj) || adj === 0) { App.toast('Enter a valid adjustment', 'warning'); return; }
  if (!reason) { App.toast('Choose a reason', 'warning'); return; }
  try {
    await App.api.post('/api/inventory/adjust-stock', { product_id: id, adjustment: adj, reason,
      batch_no: adj > 0 ? document.getElementById('stock-batch').value.trim() : '',
      expiry_date: adj > 0 ? document.getElementById('stock-expiry').value : '' });
    App.toast(`Stock updated by ${adj > 0 ? '+' : ''}${adj}`, 'success');
    App.closeModal('modal-stock');
    await loadProducts();
  } catch (e) { App.toast(e.message, 'error'); }
}

// ── CSV Export ────────────────────────────────────────────────────────────────
function exportCSV() {
  const headers = ['Barcode','Name','Category','Cost Price','Retail Price','Stock','Unit','Low Stock Threshold'];
  const rows = allProducts.map(p =>
    [p.barcode, p.name, p.category, p.cost_price, p.retail_price, p.stock_quantity, p.unit, p.low_stock_threshold]
      .map(v => `"${String(v).replace(/"/g,'""')}"`).join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = `jilmart-inventory-${App.todayISO()}.csv`;
  a.click(); URL.revokeObjectURL(url);
}

// ── Events ────────────────────────────────────────────────────────────────────
function bindEvents() {
  document.getElementById('btn-add-product').addEventListener('click', openAddProduct);
  document.getElementById('btn-save-product').addEventListener('click', saveProduct);
  document.getElementById('btn-refresh-inv').addEventListener('click', loadProducts);
  document.getElementById('btn-export-csv').addEventListener('click', exportCSV);
  document.getElementById('btn-save-stock').addEventListener('click', saveStockAdjust);

  document.getElementById('p-gen-barcode').addEventListener('click', () => {
    document.getElementById('p-barcode').value = Date.now().toString().slice(-10);
  });

  ['p-cost','p-retail'].forEach(id =>
    document.getElementById(id)?.addEventListener('input', updateMarginDisplay));

  const debouncedFilter = App.debounce(filterProducts, 250);
  document.getElementById('inv-search').addEventListener('input', debouncedFilter);
  document.getElementById('inv-category').addEventListener('change', filterProducts);
  document.getElementById('inv-stock-filter').addEventListener('change', filterProducts);
}

// ══ Phase 3: suppliers on products, packs, batches & expiry ══════════════════
let packsFor = null;

async function bindPhase3() {
  const adj = document.getElementById('stock-adj');
  adj.addEventListener('input', () => {
    document.getElementById('stock-batch-row').style.display = parseFloat(adj.value) > 0 ? '' : 'none';
  });
  document.getElementById('btn-add-pack').addEventListener('click', addPack);
  document.getElementById('btn-expiry').addEventListener('click', openExpiry);
  document.getElementById('expiry-days').addEventListener('change', loadExpiry);
  if (!App.can('supervisor')) { document.getElementById('btn-expiry').style.display = 'none'; return; }
  try {
    const sups = await App.api.get('/api/purchasing/suppliers');
    document.getElementById('p-supplier').innerHTML = '<option value="">—</option>' +
      sups.filter(s => s.is_active).map(s => `<option value="${s.id}">${App.esc(s.name)}</option>`).join('');
  } catch {}
}

// ── Packs ──
async function openPacks(id) {
  packsFor = allProducts.find(p => p.id === id);
  document.getElementById('packs-product').textContent = packsFor.name;
  ['pk-barcode', 'pk-name', 'pk-price'].forEach(k => document.getElementById(k).value = '');
  document.getElementById('pk-qty').value = 12;
  await loadPacks();
  App.openModal('modal-packs');
}

async function loadPacks() {
  const packs = await App.api.get(`/api/products/${packsFor.id}/packs`);
  document.getElementById('packs-tbody').innerHTML = packs.length ? packs.map(pk => `
    <tr><td class="mono">${App.esc(pk.barcode)}</td><td>${App.esc(pk.name)}</td><td class="text-right">${pk.qty}</td>
      <td class="text-right">${App.fmt(pk.price != null ? pk.price : pk.qty * packsFor.retail_price)}${pk.price == null ? ' <span style="font-size:10px;color:var(--text-4)">auto</span>' : ''}</td>
      <td class="text-center"><button class="remove-btn" onclick="deletePack(${pk.id})">✕</button></td></tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;padding:14px;color:var(--text-4)">No pack sizes yet</td></tr>';
}

async function addPack() {
  const body = { barcode: document.getElementById('pk-barcode').value.trim(), name: document.getElementById('pk-name').value.trim(),
                 qty: Number(document.getElementById('pk-qty').value), price: document.getElementById('pk-price').value };
  try {
    await App.api.post(`/api/products/${packsFor.id}/packs`, body);
    ['pk-barcode', 'pk-name', 'pk-price'].forEach(k => document.getElementById(k).value = '');
    App.toast('Pack size added', 'success');
    loadPacks();
  } catch (e) { App.toast(e.message, 'error'); }
}

async function deletePack(id) {
  if (!confirm('Remove this pack barcode?')) return;
  try { await App.api.del(`/api/products/packs/${id}`); loadPacks(); } catch (e) { App.toast(e.message, 'error'); }
}

// ── Batches ──
const expiryCell = (date, days) => {
  if (!date) return '<span style="color:var(--text-4)">—</span>';
  const cls = days == null ? '' : days < 0 ? 'red' : days <= 7 ? 'amber' : 'grey';
  return `${App.esc(date)}${cls ? ` <span class="status-pill ${cls}">${days < 0 ? 'expired' : days + 'd'}</span>` : ''}`;
};
const daysUntil = d => d ? Math.round((new Date(d + 'T00:00:00') - new Date(App.todayISO() + 'T00:00:00')) / 86400000) : null;

async function openBatches(id) {
  const p = allProducts.find(x => x.id === id);
  document.getElementById('batches-product').textContent = p.name;
  try {
    const rows = await App.api.get(`/api/products/${id}/batches`);
    document.getElementById('batches-tbody').innerHTML = rows.length ? rows.map(b => `
      <tr${b.qty_remaining > 0 ? '' : ' style="opacity:.5"'}>
        <td>${App.esc(b.batch_no || '—')}</td>
        <td>${expiryCell(b.expiry_date, b.qty_remaining > 0 ? daysUntil(b.expiry_date) : null)}</td>
        <td class="text-right">${b.qty_received}</td><td class="text-right fw-600">${b.qty_remaining}</td>
        <td style="font-size:12px;color:var(--text-3)">${b.po_number ? App.esc(b.po_number) : App.fmtDate(b.received_at)}</td>
        <td class="text-center">${b.qty_remaining > 0 ? `<button class="btn btn-secondary btn-sm" onclick="writeOff(${b.id}, () => openBatches(${id}))">Write off</button>` : ''}</td>
      </tr>`).join('')
      : '<tr><td colspan="6" style="text-align:center;padding:14px;color:var(--text-4)">No batches recorded. Batches are created when goods are received with an expiry date.</td></tr>';
    App.openModal('modal-batches');
  } catch (e) { App.toast(e.message, 'error'); }
}

async function writeOff(batchId, after) {
  const reason = prompt('Reason for removing this batch from stock:', 'Expired');
  if (reason === null) return;
  try {
    const r = await App.api.post(`/api/inventory/batches/${batchId}/write-off`, { reason });
    App.toast(`Removed ${r.qty} from stock`, 'success');
    await loadProducts(); filterProducts(); checkLowStockBadge();
    if (after) after();
  } catch (e) { App.toast(e.message, 'error'); }
}

// ── Expiry report ──
function openExpiry() { App.openModal('modal-expiry'); loadExpiry(); }

async function loadExpiry() {
  try {
    const { batches } = await App.api.get('/api/inventory/expiry?days=' + document.getElementById('expiry-days').value);
    document.getElementById('expiry-tbody').innerHTML = batches.length ? batches.map(b => `
      <tr>
        <td class="fw-600">${App.esc(b.name)}</td><td>${App.esc(b.batch_no || '—')}</td>
        <td>${expiryCell(b.expiry_date, b.days_left)}</td>
        <td class="text-right">${b.days_left}</td>
        <td class="text-right">${b.qty_remaining} ${App.esc(b.unit)}</td>
        <td class="text-center"><button class="btn btn-secondary btn-sm" onclick="writeOff(${b.id}, loadExpiry)">Write off</button></td>
      </tr>`).join('')
      : '<tr><td colspan="6" style="text-align:center;padding:18px;color:var(--text-4)">Nothing expiring in this period 🎉</td></tr>';
  } catch (e) { App.toast(e.message, 'error'); }
}
