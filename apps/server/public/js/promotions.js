/* ── JilMart POS — Promotions page ─────────────────────────────────────────── */
'use strict';

let promos = [], products = [], editId = null, chosen = [];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

document.addEventListener('DOMContentLoaded', async () => {
  App.initSidebarToggle();
  bind();
  await Promise.all([loadProducts(), loadCategories()]);
  await loadPromos();
  App.on('promotions', loadPromos);
});

async function loadProducts() {
  try { products = await App.api.get('/api/products'); } catch { products = []; }
}
async function loadCategories() {
  try {
    const cats = await App.api.get('/api/products/meta/categories');
    document.getElementById('pr-category').innerHTML = cats.map(c => `<option>${App.esc(c)}</option>`).join('');
  } catch {}
}

async function loadPromos() {
  try {
    promos = await App.api.get('/api/promotions');
    render();
  } catch (e) { App.toast(e.message, 'error'); }
}

function offerText(p) {
  switch (p.type) {
    case 'percent':       return `${p.percent}% off`;
    case 'special_price': return `${App.fmt(p.price)} each`;
    case 'multibuy':      return `Buy ${p.buy_qty} get ${p.get_qty} free`;
    case 'bundle':        return `${p.bundle_qty} for ${App.fmt(p.price)}`;
  }
  return p.type;
}

function appliesText(p) {
  if (p.scope === 'all') return 'Everything';
  if (p.scope === 'category') return `Category: ${App.esc(p.category)}`;
  const ids = JSON.parse(p.product_ids || '[]');
  const names = ids.map(id => (products.find(x => x.id === id) || {}).name || `#${id}`);
  return App.esc(names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3} more` : ''));
}

function whenText(p) {
  const parts = [];
  if (p.starts_on || p.ends_on) parts.push(`${p.starts_on || '…'} → ${p.ends_on || '…'}`);
  if (p.days) parts.push([...p.days].map(d => DAY[d]).join(' '));
  if (p.time_from) parts.push(`${p.time_from}–${p.time_to}`);
  return parts.length ? parts.join(' · ') : 'Always';
}

function statusOf(p) {
  if (!p.is_active) return ['Off', 'grey'];
  if (Pricing.isActive(p, new Date())) return ['Running now', 'green'];
  const today = App.todayISO();
  if (p.ends_on && p.ends_on < today) return ['Ended', 'red'];
  return ['Scheduled', 'blue'];
}

function render() {
  const tbody = document.getElementById('promo-tbody');
  if (!promos.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-4)">No promotions yet. Click "+ New Promotion".</td></tr>';
    return;
  }
  tbody.innerHTML = promos.map(p => {
    const [label, cls] = statusOf(p);
    return `<tr>
      <td class="fw-600">${App.esc(p.name)}${p.priority ? ` <span style="font-size:11px;color:var(--text-4)">priority ${p.priority}</span>` : ''}</td>
      <td>${offerText(p)}</td>
      <td style="max-width:260px">${appliesText(p)}</td>
      <td style="font-size:12px;color:var(--text-3)">${whenText(p)}</td>
      <td class="text-center"><span class="status-pill ${cls}">${label}</span></td>
      <td class="text-center" style="white-space:nowrap">
        <button class="btn btn-secondary btn-sm" onclick="toggle(${p.id})">${p.is_active ? 'Turn off' : 'Turn on'}</button>
        <button class="btn btn-secondary btn-sm" onclick="openForm(${p.id})">✏️</button>
        <button class="btn btn-sm" style="background:var(--danger-light);color:var(--danger);border:none" onclick="removePromo(${p.id})">🗑</button>
      </td>
    </tr>`;
  }).join('');
}

// ── Form ────────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

function openForm(id = null) {
  editId = id;
  const p = id ? promos.find(x => x.id === id) : { type: 'percent', scope: 'products', is_active: 1, priority: 0 };
  $('promo-modal-title').textContent = id ? 'Edit Promotion' : 'New Promotion';
  $('pr-name').value = p.name || '';
  $('pr-type').value = p.type;
  $('pr-percent').value = p.percent ?? '';
  $('pr-special').value = p.type === 'special_price' ? p.price ?? '' : '';
  $('pr-buy').value = p.buy_qty ?? 2;
  $('pr-get').value = p.get_qty ?? 1;
  $('pr-bundle-qty').value = p.bundle_qty ?? 3;
  $('pr-bundle-price').value = p.type === 'bundle' ? p.price ?? '' : '';
  $('pr-scope').value = p.scope;
  if (p.category) $('pr-category').value = p.category;
  chosen = JSON.parse(p.product_ids || '[]');
  $('pr-starts').value = p.starts_on || '';
  $('pr-ends').value = p.ends_on || '';
  document.querySelectorAll('#pr-days input').forEach(cb => { cb.checked = !p.days || p.days.includes(cb.value); });
  $('pr-time-from').value = p.time_from || '';
  $('pr-time-to').value = p.time_to || '';
  $('pr-priority').value = p.priority || 0;
  $('pr-active').value = String(p.is_active ?? 1);
  $('pr-product-search').value = '';
  $('pr-product-results').innerHTML = '';
  renderType(); renderScope(); renderChips();
  App.openModal('modal-promo');
  setTimeout(() => $('pr-name').focus(), 150);
}

function renderType() {
  const t = $('pr-type').value;
  document.querySelectorAll('#modal-promo [data-for]').forEach(el => { el.style.display = el.dataset.for === t ? '' : 'none'; });
}
function renderScope() {
  const s = $('pr-scope').value;
  $('pr-products-row').style.display = s === 'products' ? '' : 'none';
  $('pr-category-row').style.display = s === 'category' ? '' : 'none';
}
function renderChips() {
  $('pr-chips').innerHTML = chosen.map(id => {
    const p = products.find(x => x.id === id);
    return `<span class="chip">${App.esc(p ? p.name : '#' + id)}<button onclick="unchoose(${id})" title="Remove">✕</button></span>`;
  }).join('') || '<span style="font-size:12px;color:var(--text-4)">No products chosen yet</span>';
}
function choose(id) {
  if (!chosen.includes(id)) chosen.push(id);
  $('pr-product-search').value = '';
  $('pr-product-results').innerHTML = '';
  renderChips();
  $('pr-product-search').focus();
}
function unchoose(id) { chosen = chosen.filter(x => x !== id); renderChips(); }

function searchProducts(q) {
  const box = $('pr-product-results');
  const s = q.trim().toLowerCase();
  if (!s) { box.innerHTML = ''; return; }
  const hits = products.filter(p => !chosen.includes(p.id) && (p.name.toLowerCase().includes(s) || p.barcode.includes(s))).slice(0, 10);
  box.innerHTML = hits.length ? `<div class="pick-list">${hits.map(p => `
    <div class="pick-item" onclick="choose(${p.id})"><span>${App.esc(p.name)}</span><span style="color:var(--text-4)">${App.fmt(p.retail_price)}</span></div>`).join('')}</div>` : '';
}

async function save() {
  const type = $('pr-type').value;
  const days = [...document.querySelectorAll('#pr-days input:checked')].map(cb => cb.value).join('');
  const body = {
    name: $('pr-name').value.trim(), type, scope: $('pr-scope').value,
    product_ids: chosen, category: $('pr-category').value,
    percent: $('pr-percent').value,
    price: type === 'special_price' ? $('pr-special').value : type === 'bundle' ? $('pr-bundle-price').value : '',
    buy_qty: Number($('pr-buy').value), get_qty: Number($('pr-get').value), bundle_qty: Number($('pr-bundle-qty').value),
    starts_on: $('pr-starts').value, ends_on: $('pr-ends').value,
    days: days.length === 7 || !days.length ? '' : days,
    time_from: $('pr-time-from').value, time_to: $('pr-time-to').value,
    priority: Number($('pr-priority').value) || 0, is_active: Number($('pr-active').value),
  };
  try {
    if (editId) await App.api.put(`/api/promotions/${editId}`, body);
    else await App.api.post('/api/promotions', body);
    App.closeModal('modal-promo');
    App.toast('Promotion saved — the tills update straight away', 'success');
    loadPromos();
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

async function toggle(id) {
  const p = promos.find(x => x.id === id);
  try { await App.api.put(`/api/promotions/${id}`, { is_active: p.is_active ? 0 : 1 }); loadPromos(); }
  catch (e) { App.toast(e.message, 'error'); }
}

async function removePromo(id) {
  const p = promos.find(x => x.id === id);
  if (!confirm(`Delete "${p.name}"? (Turning it off keeps it for later.)`)) return;
  try { await App.api.del(`/api/promotions/${id}`); loadPromos(); }
  catch (e) { App.toast(e.message, 'error'); }
}

function bind() {
  $('btn-add-promo').addEventListener('click', () => openForm());
  $('btn-save-promo').addEventListener('click', save);
  $('pr-type').addEventListener('change', renderType);
  $('pr-scope').addEventListener('change', renderScope);
  $('pr-product-search').addEventListener('input', e => searchProducts(e.target.value));
}
