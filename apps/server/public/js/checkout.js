/* ── JilMart POS — Checkout Logic ───────────────────────────────────────────── */
'use strict';

// ── State ─────────────────────────────────────────────────────────────────────
const POS = {
  cart:      [],
  discount:  0,       // global discount %
  settings:  {},
  quickKeys: [],
  lastScanTime: 0,
  scanBuffer: '',
  scanTimer:  null,
  shift:      null,
  promos:     [],     // active promotions (cached for offline)
  customer:   null,   // { id, name, phone, points }
  usePoints:  false,
  clientRef:  null,   // one id per sale, so a double-click can't charge twice
};

function newClientRef() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
POS.clientRef = newClientRef();

// ── Init ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  App.initSidebarToggle();
  App.startClock('clock');
  initReceiptNumber();
  bindEvents();
  bindKeyboard();
  focusSearch();
  await App.authReady;
  applyRole();
  await loadSettings();
  await loadPromotions();
  await loadQuickKeys();
  await checkLowStock();
  await loadShift();
  initPhase2();
  initPhase3();
  initPhase4();
});

// Cashiers can sell; product and quick-key changes need a supervisor
function applyRole() {
  if (!App.can('supervisor')) {
    document.getElementById('btn-qk-edit').style.display = 'none';
  }
}

async function loadSettings() {
  try {
    POS.settings = await App.api.get('/api/inventory/settings');
    try { localStorage.setItem('jm_settings', JSON.stringify(POS.settings)); } catch {}
  } catch {
    try { POS.settings = JSON.parse(localStorage.getItem('jm_settings')) || {}; } catch {}
  }
  RW = Number(POS.settings.printer_width) || 48;
}

function initReceiptNumber() {
  const d = App.todayISO().replace(/-/g,'');
  document.getElementById('current-receipt-no').textContent = `RCP-${d}-????`;
}

async function checkLowStock() {
  try {
    const data = await App.api.get('/api/reports/dashboard');
    const banner = document.getElementById('low-stock-banner');
    document.getElementById('low-stock-count').textContent = data.lowStock;
    document.getElementById('expiring-note').textContent = data.expiring > 0
      ? ` · ${data.expiring} batch${data.expiring === 1 ? '' : 'es'} expire within 7 days` : '';
    banner.style.display = data.lowStock > 0 || data.expiring > 0 ? 'flex' : 'none';
  } catch {}
}

// ── Quick Keys ────────────────────────────────────────────────────────────────
async function loadQuickKeys() {
  try {
    POS.quickKeys = await App.api.get('/api/inventory/quick-keys');
    renderQuickKeys();
  } catch {}
}

function renderQuickKeys() {
  const grid = document.getElementById('quick-keys-grid');
  if (!POS.quickKeys.length) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-4);font-size:12px;padding:12px">No quick keys configured</div>';
    return;
  }
  grid.innerHTML = POS.quickKeys.map(qk => `
    <button class="qk-btn" style="background:${App.esc(qk.color)}"
            data-qk-id="${qk.id}" data-pid="${qk.product_id||''}" data-price="${qk.price}">
      <span class="qk-name">${App.esc(qk.name)}</span>
      <span class="qk-price">${qk.price > 0 ? 'LKR '+qk.price.toFixed(2) : 'custom'}</span>
    </button>`).join('');

  grid.querySelectorAll('.qk-btn').forEach(btn => {
    btn.addEventListener('click', () => handleQuickKey(btn));
  });
}

async function handleQuickKey(btn) {
  const pid   = btn.dataset.pid;
  const price = parseFloat(btn.dataset.price) || 0;
  const name  = btn.querySelector('.qk-name').textContent;

  if (pid) {
    try {
      const p = await App.api.get(`/api/products/${pid}`);
      addToCart(p, 1);
    } catch (e) {
      const lp = e.offline && Offline.findId(pid);
      if (lp) addToCart(lp, 1); else App.toast('Product not found', 'error');
    }
  } else {
    // Custom item — prompt for price
    const customPrice = price > 0 ? price : parseFloat(prompt(`Enter price for "${name}" (LKR):`) || '0');
    if (customPrice > 0) {
      addToCart({ id: null, barcode: 'CUSTOM', name, retail_price: customPrice, unit: 'pcs', stock_quantity: 9999 }, 1);
    }
  }
}

// ── Cart ──────────────────────────────────────────────────────────────────────
// A product can arrive as itself, as a pack (box/case barcode), or as a
// weighing-scale label (scale_qty = kg). Weighed products without a weight
// open the weigh dialog first.
function addToCart(product, qty = 1) {
  if (product.is_weighed && !product.pack) {
    if (product.scale_qty > 0) qty = product.scale_qty;
    else { openWeigh(product); return; }
  }
  const pack = product.pack || null;
  const units = qty * (pack ? pack.qty : 1);
  if (product.id && product.track_stock !== 0 && product.stock_quantity !== undefined
      && product.stock_quantity < units && POS.settings.allow_negative_stock !== '1') {
    App.toast(product.stock_quantity <= 0 ? `${product.name} is out of stock`
                                          : `Only ${fmtQty(product.stock_quantity, product.is_weighed)} ${product.unit} of ${product.name} in stock`, 'warning');
    return;
  }
  const weighed = !!product.is_weighed && !pack;
  const name = pack ? `${product.name} (${pack.name})` : product.name;
  // Same product (and pack) adds up — except weighed items, each weighing is its own line
  const existing = weighed ? -1 : POS.cart.findIndex(i =>
    product.id !== null && i.product_id === product.id && (i.pack_id || null) === (pack ? pack.id : null));
  if (existing >= 0) {
    POS.cart[existing].quantity += qty;
    App.toast(`${name} ×${POS.cart[existing].quantity}`, 'success', 1500);
  } else {
    POS.cart.push({
      product_id:    product.id,
      barcode:       product.barcode,
      name,
      unit:          pack ? pack.name : (product.unit || 'pcs'),
      category:      product.category || null,
      unit_price:    pack ? (pack.price != null ? pack.price : r2(product.retail_price * pack.qty)) : product.retail_price,
      quantity:      weighed ? Pricing.r3(qty) : qty,
      weighed,
      pack_id:       pack ? pack.id : null,
      units_per:     pack ? pack.qty : 1,
      item_discount: 0,
    });
    App.toast(`Added: ${name}${weighed ? ` ${fmtQty(qty, true)} kg` : ''}`, 'success', 1500);
  }
  renderCart();
  clearSearch();
  focusSearch();
}

const fmtQty = (q, weighed) => weighed ? Number(q).toFixed(3) : String(q);

function removeFromCart(idx) {
  POS.cart.splice(idx, 1);
  renderCart();
  focusSearch();
}

function updateQty(idx, newQty) {
  const item = POS.cart[idx];
  if (!item) return;
  newQty = item.weighed ? Pricing.r3(parseFloat(newQty) || 0) : (parseInt(newQty) || 0);
  if (newQty <= 0) { removeFromCart(idx); return; }
  item.quantity = newQty;
  renderCart();
}

function updateItemDiscount(idx, disc) {
  disc = parseFloat(disc) || 0;
  disc = Math.max(0, Math.min(100, disc));
  POS.cart[idx].item_discount = disc;
  renderCart();
}

function resetSale() {
  POS.cart = [];
  POS.discount = 0;
  POS.customer = null;
  POS.usePoints = false;
  POS.clientRef = newClientRef();
  document.getElementById('global-discount').value = 0;
  renderCustomer();
  renderCart();
}

function clearCart() {
  if (POS.cart.length === 0 && !POS.customer) return;
  if (!confirm('Clear all items from cart?')) return;
  resetSale();
  initReceiptNumber();
  focusSearch();
}

function renderCart() {
  const table    = document.getElementById('cart-table');
  const empty    = document.getElementById('empty-cart');
  const tbody    = document.getElementById('cart-body');
  const t        = getCartTotals();

  if (POS.cart.length === 0) {
    table.style.display = 'none';
    empty.style.display = '';
  } else {
    table.style.display = '';
    empty.style.display = 'none';
    tbody.innerHTML = POS.cart.map((item, i) => {
      const pl = t.lines[i];
      const qtyCell = item.weighed
        ? `<div class="qty-control">
             <input class="qty-input" type="number" value="${fmtQty(item.quantity, true)}" min="0.001" step="0.001" style="width:72px"
                    onchange="updateQty(${i}, this.value)">
             <span style="font-size:11px;color:var(--text-4);margin-left:4px">kg</span>
           </div>`
        : `<div class="qty-control">
             <button class="qty-btn" onclick="updateQty(${i}, ${item.quantity - 1})">−</button>
             <input class="qty-input" type="number" value="${item.quantity}" min="1"
                    onchange="updateQty(${i}, this.value)" onblur="updateQty(${i}, this.value)">
             <button class="qty-btn" onclick="updateQty(${i}, ${item.quantity + 1})">+</button>
           </div>`;
      return `
        <tr>
          <td class="col-num">${i + 1}</td>
          <td class="col-name">
            <div style="font-weight:500">${App.esc(item.name)}</div>
            <div style="font-size:10px;color:var(--text-4)">${App.esc(item.weighed ? 'per kg' : item.unit)}</div>
            ${pl.promo_discount > 0 ? `<div class="promo-tag">🏷 ${App.esc(pl.promo_name)} −${App.fmt(pl.promo_discount).replace('LKR ', '')}</div>` : ''}
          </td>
          <td class="col-sku">${App.esc(item.barcode)}</td>
          <td class="col-qty">${qtyCell}</td>
          <td class="col-price text-right">${App.fmt(item.unit_price)}</td>
          <td class="col-disc text-center">
            <input class="item-disc-input" type="number" value="${item.item_discount}" min="0" max="100"
                   onchange="updateItemDiscount(${i}, this.value)" title="Item discount %">
          </td>
          <td class="col-total text-right">${pl.discount > 0 ? `<div class="was-price">${App.fmt(pl.gross)}</div>` : ''}${App.fmt(pl.net)}</td>
          <td class="col-action text-center">
            <button class="remove-btn" onclick="removeFromCart(${i})" title="Remove">✕</button>
          </td>
        </tr>`;
    }).join('');
  }

  const totalUnits = POS.cart.reduce((s, i) => s + (i.weighed ? 1 : i.quantity * (i.units_per || 1)), 0);
  updateTotals(t);
  updateFooter(POS.cart.length, totalUnits, t.subtotal);
  renderCustomer();
  sendCartToDisplay();
}

function updateTotals(t) {
  document.getElementById('disp-subtotal').textContent = App.fmt(t.subtotal);
  document.getElementById('total-due').textContent     = App.fmt(t.total);
  const show = (rowId, valId, amount) => {
    document.getElementById(rowId).style.display = amount > 0 ? '' : 'none';
    if (amount > 0) document.getElementById(valId).textContent = '- ' + App.fmt(amount);
  };
  show('disp-promo-row', 'disp-promo', t.promoSavings);
  show('disp-discount-row', 'disp-discount', t.discountAmt);
  show('disp-points-row', 'disp-points', t.pointsValue);
}

function updateFooter(itemCount, units, subtotal) {
  document.getElementById('footer-items').textContent    = itemCount;
  document.getElementById('footer-units').textContent    = units;
  document.getElementById('footer-subtotal').textContent = App.fmt(subtotal);
}

// Same engine and cent rounding as the server, so screen and receipt agree
const r2 = Pricing.r2;

function pricedCart(cart = POS.cart, discount = POS.discount) {
  return Pricing.price({
    lines: cart.map(i => ({ product_id: i.product_id, category: i.category, price: i.unit_price, qty: i.quantity,
                            weighed: i.weighed, pack: !!i.pack_id, discount_pct: i.item_discount })),
    promos: POS.promos, globalPct: discount,
  });
}

// Loyalty points the customer will spend on this sale (online only)
function pointsToUse(totalBefore) {
  const st = POS.settings, c = POS.customer;
  if (!c || !POS.usePoints || st.loyalty_enabled === '0' || !App.isOnline()) return { points: 0, value: 0 };
  const value = Number(st.loyalty_point_value) || 1;
  const points = Math.min(c.points, Math.floor(totalBefore / value));
  if (points < (Number(st.loyalty_min_redeem) || 0) || points <= 0) return { points: 0, value: 0 };
  return { points, value: r2(points * value) };
}

function getCartTotals() {
  const p = pricedCart();
  const pts = pointsToUse(p.total);
  return { lines: p.lines, subtotal: p.subtotal, discountAmt: p.globalDisc, promoSavings: p.promoSavings,
           points: pts.points, pointsValue: pts.value, total: r2(p.total - pts.value) };
}

// ── Barcode / Search ──────────────────────────────────────────────────────────
const searchInput = () => document.getElementById('search-input');
const resultsEl   = () => document.getElementById('search-results');

function focusSearch() {
  setTimeout(() => searchInput()?.focus(), 80);
}
function clearSearch() {
  const inp = searchInput();
  const res = resultsEl();
  if (inp) inp.value = '';
  if (res) { res.innerHTML = ''; res.classList.remove('show'); }
}

const doSearch = App.debounce(async (q) => {
  if (!q.trim()) { clearSearch(); return; }
  try {
    const products = await App.api.get(`/api/products/search?q=${encodeURIComponent(q)}`);
    showSearchResults(products);
  } catch (e) {
    if (e.offline) showSearchResults(Offline.search(q));
  }
}, 280);

function showSearchResults(products) {
  const res = resultsEl();
  if (!products.length) {
    res.innerHTML = '<div style="padding:12px;text-align:center;color:var(--text-4);font-size:12px">No products found</div>';
    res.classList.add('show');
    return;
  }
  res.innerHTML = products.map(p => {
    const stockClass = p.stock_quantity <= 0 ? 'out' : p.stock_quantity <= p.low_stock_threshold ? 'low' : '';
    const stockLabel = p.stock_quantity <= 0 ? 'OUT' : `${p.stock_quantity} ${p.unit}`;
    return `
      <div class="search-result-item" data-id="${p.id}" data-barcode="${App.esc(p.barcode)}">
        <div style="flex:1">
          <div class="sri-name">${App.esc(p.name)}</div>
          <div class="sri-barcode">${App.esc(p.barcode)}</div>
        </div>
        <div style="text-align:right">
          <div class="sri-price">${App.fmt(p.retail_price)}</div>
          <div class="sri-stock ${stockClass}">${stockLabel}</div>
        </div>
      </div>`;
  }).join('');
  res.classList.add('show');

  res.querySelectorAll('.search-result-item').forEach(item => {
    item.addEventListener('click', async () => {
      try {
        const p = await App.api.get(`/api/products/${item.dataset.id}`);
        addToCart(p, 1);
      } catch (e) {
        const lp = e.offline && Offline.findId(item.dataset.id);
        if (lp) addToCart(lp, 1); else App.toast('Failed to load product', 'error');
      }
    });
  });
}

// Barcode scanner detection: characters arriving < 50ms apart
function handleBarcodeInput(char) {
  const now = Date.now();
  if (now - POS.lastScanTime > 100) POS.scanBuffer = '';
  POS.lastScanTime = now;
  POS.scanBuffer += char;

  clearTimeout(POS.scanTimer);
  POS.scanTimer = setTimeout(() => {
    if (POS.scanBuffer.length >= 3) {
      processBarcodeOrSearch(POS.scanBuffer);
    }
    POS.scanBuffer = '';
  }, 80);
}

async function processBarcodeOrSearch(value) {
  const inp = searchInput();
  // Try exact barcode lookup first
  try {
    const p = await App.api.get(`/api/products/barcode/${encodeURIComponent(value)}`);
    addToCart(p, 1);
    if (inp) inp.value = '';
    return;
  } catch (e) {
    const lp = e.offline && Offline.lookup(value, POS.settings);
    if (lp) { addToCart(lp, 1); if (inp) inp.value = ''; return; }
  }
  // Fall back to search
  doSearch(value);
}

// ── Payment ───────────────────────────────────────────────────────────────────
function openPayment(method) {
  const cashier = App.getCashier();
  if (!cashier) { App.toast('Please log in first', 'error'); return; }
  if (POS.cart.length === 0) { App.toast('Cart is empty', 'warning'); return; }

  const { subtotal, discountAmt, total } = getCartTotals();
  const fmtTotal = App.fmt(total);

  if (method === 'CASH') {
    document.getElementById('cash-due').textContent = fmtTotal;
    document.getElementById('cash-tendered').value  = '';
    document.getElementById('change-amount').textContent = App.fmt(0);
    document.getElementById('change-display').classList.remove('change-insufficient');
    // Quick amount buttons
    const presets = [500, 1000, 2000, 5000];
    const nearest = Math.ceil(total / 100) * 100;
    if (!presets.includes(nearest)) presets.unshift(nearest);
    document.getElementById('cash-quick-amounts').innerHTML =
      presets.slice(0,5).map(v => `
        <button class="qty-preset-btn" data-val="${v}" onclick="setCashTendered(${v})">${App.fmt(v)}</button>
      `).join('');
    App.openModal('modal-cash');
    setTimeout(() => document.getElementById('cash-tendered')?.focus(), 200);

  } else if (method === 'CARD') {
    document.getElementById('card-due').textContent = fmtTotal;
    document.getElementById('card-ref').value = '';
    document.getElementById('card-last4').value = '';
    App.openModal('modal-card');

  } else if (method === 'MOBILE') {
    document.getElementById('mobile-due').textContent = fmtTotal;
    document.getElementById('mobile-ref').value = '';
    showLankaQR(total);
    App.openModal('modal-mobile');

  } else if (method === 'SPLIT') {
    document.getElementById('split-due').textContent = fmtTotal;
    ['split-cash','split-card','split-mobile'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    document.getElementById('split-remaining').textContent = fmtTotal;
    App.openModal('modal-split');
  }
}

function setCashTendered(amount) {
  document.getElementById('cash-tendered').value = amount;
  document.querySelectorAll('#cash-quick-amounts .qty-preset-btn').forEach(b => {
    b.classList.toggle('active', parseFloat(b.dataset.val) === amount);
  });
  calcChange();
}

function calcChange() {
  const { total } = getCartTotals();
  const tendered  = parseFloat(document.getElementById('cash-tendered').value) || 0;
  const change    = tendered - total;
  const disp      = document.getElementById('change-display');
  const amtEl     = document.getElementById('change-amount');
  if (change >= 0) {
    disp.classList.remove('change-insufficient');
    amtEl.textContent = App.fmt(change);
  } else {
    disp.classList.add('change-insufficient');
    amtEl.textContent = '- ' + App.fmt(Math.abs(change));
  }
}

function calcSplitRemaining() {
  const { total } = getCartTotals();
  const cash   = parseFloat(document.getElementById('split-cash').value)   || 0;
  const card   = parseFloat(document.getElementById('split-card').value)   || 0;
  const mobile = parseFloat(document.getElementById('split-mobile').value) || 0;
  const remaining = total - cash - card - mobile;
  document.getElementById('split-remaining').textContent = App.fmt(Math.max(0, remaining));
  document.getElementById('split-remaining').style.color =
    remaining > 0.005 ? 'var(--danger)' : 'var(--primary-dark)';
}

async function processPayment(method, extra = {}) {
  // Only WHAT is bought goes to the server — it works out all prices itself
  const payload = {
    items: POS.cart.map(item => item.product_id === null
      ? { product_id: null, custom_name: item.name, custom_price: item.unit_price, quantity: item.quantity, discount_pct: item.item_discount }
      : { product_id: item.product_id, pack_id: item.pack_id || null, quantity: item.quantity, discount_pct: item.item_discount }),
    payment_method: method,
    discount_pct:   POS.discount,
    client_ref:     POS.clientRef,
    customer_id:    POS.customer ? POS.customer.id : null,
    points_redeem:  getCartTotals().points,
    ...extra,
  };

  payload.till = Printer.config().name || null;

  const btn = document.getElementById('btn-process-' + method.toLowerCase());
  const label = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="loading-spinner"></span> Processing…'; }
  try {
    let txn;
    if (!App.isOnline()) {
      txn = offlineSale(method, extra);
    } else {
      try {
        txn = await App.withApproval('This discount is above the cashier limit.',
          approval => App.api.post('/api/transactions', { ...payload, ...approval }));
      } catch (e) {
        // Connection dropped mid-sale. Queue it with the same client_ref:
        // if the server did save it, the upload just returns that same sale.
        if (!e.offline) throw e;
        txn = offlineSale(method, extra);
      }
    }
    if (!txn) return;
    afterSale(txn);
  } catch (e) {
    if (e.data && e.data.needs_shift) { App.closeAllModals(); showOpenShift(); }
    App.toast('Payment failed: ' + e.message, 'error', 5000);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = label; }
  }
}

// ── Receipt ───────────────────────────────────────────────────────────────────
let RW = 48; // receipt width in characters (Settings → Receipt → Printer width)
const padR = (v, n) => String(v).substring(0, n).padEnd(n);
const padL = (v, n) => String(v).substring(0, n).padStart(n);
const center = v => ' '.repeat(Math.max(0, Math.floor((RW - String(v).length) / 2))) + v;
const money = n => (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const row = (label, value) => padR(label, RW - 16) + padL(value, 16);

function receiptHeader() {
  const st = POS.settings;
  const lines = [center(st.store_name || 'JilMart Supermarket')];
  if (st.store_address) lines.push(center(st.store_address));
  if (st.store_phone)   lines.push(center(st.store_phone));
  if (st.vat_number)    lines.push(center('VAT Reg No: ' + st.vat_number));
  return lines.join('\n');
}

function receiptText(txn, copyLabel = '') {
  const line = '─'.repeat(RW), dline = '═'.repeat(RW);
  const nameW = RW - 24;
  const items = txn.items.map(i => {
    const gross = r2(i.price_at_sale * i.quantity);
    const weighed = i.is_weighed && !i.pack_id;
    let l;
    if (weighed) {
      l = `${padR(i.name, RW)}\n${padR(`  ${Number(i.quantity).toFixed(3)} kg x ${money(i.price_at_sale)}/kg`, RW - 11)}${padL(money(gross), 11)}`;
    } else if (RW >= 40) {
      l = `${padR(i.name, nameW)}${padL('×' + i.quantity, 4)}${padL(money(i.price_at_sale), 9)}${padL(money(gross), 11)}`;
    } else {
      l = `${i.name}\n${padL(`${i.quantity} × ${money(i.price_at_sale)}`, RW - 11)}${padL(money(gross), 11)}`;
    }
    const promo = i.promo_discount || 0, manual = r2((i.discount_amount || 0) - promo);
    if (promo > 0)  l += `\n${padR('  * ' + (i.promo_name || 'Promotion'), RW - 12)}${padL('-' + money(promo), 12)}`;
    if (manual > 0) l += `\n${padR('  discount', RW - 12)}${padL('-' + money(manual), 12)}`;
    return l;
  }).join('\n');
  const rate = Number(POS.settings.tax_rate) || 0;
  const out = [
    receiptHeader(),
    copyLabel ? center(copyLabel) : null,
    txn.offline ? center('** OFFLINE SALE **') : null,
    dline,
    `Receipt : ${txn.receipt_number}`,
    txn.till ? `Till    : ${txn.till}` : null,
    `Date    : ${App.fmtDate(txn.created_at)}   Time: ${App.fmtTime(txn.created_at)}`,
    `Cashier : ${txn.cashier_name || '—'}`,
    line,
    RW >= 40 ? `${padR('Product', nameW)}${padL('Qty', 4)}${padL('Price', 9)}${padL('Total', 11)}`
             : `${padR('Product', RW - 11)}${padL('Total', 11)}`,
    line,
    items,
    line,
    row('Sub Total:', money(txn.subtotal)),
    txn.discount_applied > 0 ? row('Discount:', '-' + money(txn.discount_applied)) : null,
    txn.points_value > 0 ? row(`Points used (${txn.points_redeemed}):`, '-' + money(txn.points_value)) : null,
    dline,
    row('TOTAL (LKR):', money(txn.total_amount)),
    txn.tax_amount > 0 ? row(`  incl. VAT ${rate}%:`, money(txn.tax_amount)) : null,
    dline,
    `Payment : ${txn.payment_method}`,
    txn.payment_method === 'SPLIT' && txn.card_amount > 0   ? row('Card:', money(txn.card_amount)) : null,
    txn.payment_method === 'SPLIT' && txn.mobile_amount > 0 ? row('Mobile:', money(txn.mobile_amount)) : null,
    txn.cash_given > 0 ? row('Cash:', money(txn.cash_given)) : null,
    txn.cash_given > 0 ? row('Change:', money(txn.change_given)) : null,
    txn.status === 'VOIDED' ? center('*** VOIDED ***') : null,
    txn.refunded_amount > 0 ? row('Refunded:', '-' + money(txn.refunded_amount)) : null,
    txn.promo_savings > 0 ? dline : null,
    txn.promo_savings > 0 ? center(`YOU SAVED LKR ${money(txn.promo_savings)}`) : null,
    ...customerLines(txn),
    dline,
    ...(POS.settings.receipt_footer || 'Thank you!').split('\n').map(center),
  ];
  return out.filter(l => l !== null).join('\n');
}

function preHtml(text) {
  return `<pre style="font-size:12px;line-height:1.6;font-family:'Courier New',monospace;background:#fff;padding:8px;white-space:pre">${App.esc(text)}</pre>`;
}

function showReceipt(txn) {
  POS.lastTxn = txn;
  const qrUrl = receiptQrUrl(txn);
  const qr = qrUrl ? `<div class="receipt-qr">Scan for your digital receipt${qrSvg(qrUrl, 3)}</div>` : '';
  const html = preHtml(receiptText(txn)) + qr;
  document.getElementById('receipt-content').innerHTML = html;
  document.getElementById('print-area').innerHTML = `<div class="receipt-print-area">${html}</div>`;
  document.getElementById('btn-send-receipt').style.display = txn.offline || !txn.id ? 'none' : '';
  App.openModal('modal-receipt');
}

// Shows any printable text (Z-report, refund slip, reprint) with Print/Done
let docOnDone = null;
function showDoc(title, text, onDone = null) {
  POS.docText = text;
  const html = preHtml(text);
  document.getElementById('doc-title').textContent = title;
  document.getElementById('doc-content').innerHTML = html;
  document.getElementById('print-area').innerHTML = `<div class="receipt-print-area">${html}</div>`;
  docOnDone = onDone;
  App.openModal('modal-doc');
}
function closeDoc() {
  App.closeModal('modal-doc');
  if (docOnDone) { const f = docOnDone; docOnDone = null; f(); }
  else focusSearch();
}

function startNewSale() {
  resetSale();
  App.closeModal('modal-receipt');
  initReceiptNumber();
  focusSearch();
}

// ── Add Product (F2) ──────────────────────────────────────────────────────────
function openAddProduct(prefillBarcode = '') {
  if (!App.can('supervisor')) { App.toast('Only a supervisor can add products', 'warning'); return; }
  document.getElementById('np-barcode').value  = prefillBarcode;
  document.getElementById('np-name').value     = '';
  document.getElementById('np-cost').value     = '';
  document.getElementById('np-retail').value   = '';
  document.getElementById('np-stock').value    = '0';
  document.getElementById('np-threshold').value= '10';
  App.openModal('modal-add-product');
  setTimeout(() => document.getElementById(prefillBarcode ? 'np-name' : 'np-barcode')?.focus(), 200);
}

async function saveNewProduct() {
  const barcode   = document.getElementById('np-barcode').value.trim();
  const name      = document.getElementById('np-name').value.trim();
  const category  = document.getElementById('np-category').value;
  const costPrice = parseFloat(document.getElementById('np-cost').value);
  const retailPrice= parseFloat(document.getElementById('np-retail').value);
  const stock     = parseInt(document.getElementById('np-stock').value) || 0;
  const unit      = document.getElementById('np-unit').value;
  const threshold = parseInt(document.getElementById('np-threshold').value) || 10;
  const addToCartNow = document.getElementById('np-add-to-cart').checked;

  if (!barcode || !name || isNaN(costPrice) || isNaN(retailPrice)) {
    App.toast('Please fill all required fields', 'warning');
    return;
  }
  if (retailPrice <= 0) { App.toast('Retail price must be > 0', 'warning'); return; }

  try {
    const btn = document.getElementById('btn-save-product');
    btn.disabled = true; btn.textContent = 'Saving…';
    const product = await App.api.post('/api/products', { barcode, name, category, cost_price: costPrice,
      retail_price: retailPrice, stock_quantity: stock, low_stock_threshold: threshold, unit });
    App.closeModal('modal-add-product');
    App.toast(`Product "${name}" added!`, 'success');
    if (addToCartNow) addToCart(product, 1);
    btn.disabled = false; btn.textContent = 'Save Product';
  } catch (e) {
    App.toast(e.message, 'error');
    const btn = document.getElementById('btn-save-product');
    btn.disabled = false; btn.textContent = 'Save Product';
  }
}

// ── Quick Key Editor ──────────────────────────────────────────────────────────
function openQkEditor() {
  const grid = document.getElementById('qk-editor-grid');
  grid.innerHTML = POS.quickKeys.map(qk => `
    <div style="border:1px solid var(--border);border-radius:8px;padding:12px;" data-qk-id="${qk.id}">
      <div style="display:flex;gap:8px;margin-bottom:8px;align-items:center">
        <input type="color" value="${qk.color}" class="qk-e-color" style="width:32px;height:32px;border:none;cursor:pointer;border-radius:4px;padding:0">
        <input type="text" class="form-input qk-e-name" value="${App.esc(qk.name)}" placeholder="Key name" style="flex:1">
      </div>
      <input type="number" class="form-input qk-e-price" value="${qk.price}" placeholder="Price" min="0" step="0.01" style="width:100%">
    </div>`).join('');
  App.openModal('modal-qk-edit');
}

async function saveQuickKeys() {
  const keys = [];
  document.querySelectorAll('#qk-editor-grid [data-qk-id]').forEach(el => {
    keys.push({
      id:    parseInt(el.dataset.qkId),
      name:  el.querySelector('.qk-e-name').value,
      price: parseFloat(el.querySelector('.qk-e-price').value) || 0,
      color: el.querySelector('.qk-e-color').value,
      position: keys.length + 1,
    });
  });
  try {
    await App.api.post('/api/inventory/quick-keys', { keys });
    await loadQuickKeys();
    App.closeModal('modal-qk-edit');
    App.toast('Quick keys saved', 'success');
  } catch (e) { App.toast(e.message, 'error'); }
}

// ── Events ────────────────────────────────────────────────────────────────────
function bindEvents() {
  // Global discount
  document.getElementById('global-discount').addEventListener('input', e => {
    POS.discount = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0));
    renderCart();
  });

  // Search input
  const inp = searchInput();
  inp.addEventListener('input', e => {
    const v = e.target.value;
    if (!v.trim()) { clearSearch(); return; }
    doSearch(v);
  });
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const v = inp.value.trim();
      if (v) processBarcodeOrSearch(v);
    }
    if (e.key === 'Escape') { clearSearch(); }
    if (e.key === 'ArrowDown') {
      const first = resultsEl()?.querySelector('.search-result-item');
      if (first) first.focus();
    }
  });

  // Close search when clicking outside
  document.addEventListener('click', e => {
    if (!e.target.closest('.search-section')) clearSearch();
  });

  // Payment buttons
  document.getElementById('btn-cash').addEventListener('click',   () => openPayment('CASH'));
  document.getElementById('btn-card').addEventListener('click',   () => openPayment('CARD'));
  document.getElementById('btn-mobile').addEventListener('click', () => openPayment('MOBILE'));
  document.getElementById('btn-split').addEventListener('click',  () => openPayment('SPLIT'));

  // Clear cart
  document.getElementById('btn-clear-cart').addEventListener('click', clearCart);

  // Process payment buttons
  document.getElementById('btn-process-cash').addEventListener('click', () => {
    const tendered = parseFloat(document.getElementById('cash-tendered').value) || 0;
    const { total } = getCartTotals();
    if (tendered < total) { App.toast('Cash tendered is less than total', 'warning'); return; }
    processPayment('CASH', { cash_given: tendered });
  });
  document.getElementById('btn-process-card').addEventListener('click', () => {
    const ref = document.getElementById('card-ref').value.trim();
    const last4 = document.getElementById('card-last4').value.trim();
    if (last4 && !/^\d{4}$/.test(last4)) { App.toast('Card last 4 must be 4 digits', 'warning'); return; }
    processPayment('CARD', { payment_ref: ref, card_last4: last4 });
  });
  document.getElementById('btn-process-mobile').addEventListener('click', () => {
    const ref = document.getElementById('mobile-ref').value.trim();
    processPayment('MOBILE', { payment_ref: ref });
  });
  document.getElementById('btn-process-split').addEventListener('click', () => {
    const cash   = parseFloat(document.getElementById('split-cash').value)   || 0;
    const card   = parseFloat(document.getElementById('split-card').value)   || 0;
    const mobile = parseFloat(document.getElementById('split-mobile').value) || 0;
    const { total } = getCartTotals();
    if (cash + card + mobile < total - 0.005) {
      App.toast('Total split amount is less than the total due', 'warning'); return;
    }
    processPayment('SPLIT', { cash_given: cash, card_amount: card, mobile_amount: mobile });
  });

  // Cash change calc
  document.getElementById('cash-tendered').addEventListener('input', calcChange);

  // Split remaining calc
  ['split-cash','split-card','split-mobile'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', calcSplitRemaining);
  });

  // Receipt modal close / new sale
  document.getElementById('btn-close-receipt').addEventListener('click',  () => App.closeModal('modal-receipt'));
  document.getElementById('btn-close-receipt2').addEventListener('click', () => App.closeModal('modal-receipt'));
  document.getElementById('btn-new-sale').addEventListener('click', startNewSale);

  // Add product
  document.getElementById('btn-save-product').addEventListener('click', saveNewProduct);
  document.getElementById('btn-gen-barcode').addEventListener('click', () => {
    document.getElementById('np-barcode').value = Date.now().toString().slice(-10);
  });

  // Shifts, returns and printable documents
  document.getElementById('btn-start-shift').addEventListener('click', startShift);
  document.getElementById('open-float').addEventListener('keydown', e => { if (e.key === 'Enter') startShift(); });
  document.getElementById('btn-close-shift').addEventListener('click', () => {
    document.getElementById('close-counted').value = '';
    document.getElementById('close-notes').value = '';
    App.openModal('modal-close-shift');
    setTimeout(() => document.getElementById('close-counted').focus(), 150);
  });
  document.getElementById('btn-confirm-close-shift').addEventListener('click', closeShift);
  document.getElementById('btn-doc-print').addEventListener('click', () => printText(POS.docText));
  document.getElementById('btn-doc-done').addEventListener('click', closeDoc);
  document.getElementById('btn-doc-close').addEventListener('click', closeDoc);
  document.getElementById('btn-returns').addEventListener('click', openReturns);
  document.getElementById('btn-ret-find').addEventListener('click', findReceipt);
  document.getElementById('ret-receipt').addEventListener('keydown', e => { if (e.key === 'Enter') findReceipt(); });
  document.getElementById('btn-ret-refund').addEventListener('click', refundSelected);
  document.getElementById('btn-ret-void').addEventListener('click', voidSale);
  document.getElementById('btn-ret-reprint').addEventListener('click', () => {
    if (RET.txn) showDoc('Receipt copy', receiptText(RET.txn, '** COPY **'));
  });

  // Quick keys
  document.getElementById('btn-qk-edit').addEventListener('click', openQkEditor);
  document.getElementById('btn-save-qk').addEventListener('click', saveQuickKeys);

  // Click on checkout area refocuses search
  document.querySelector('.main-content').addEventListener('click', e => {
    if (!e.target.closest('input,button,select,textarea,.modal-backdrop')) {
      focusSearch();
    }
  });
}

// ── Keyboard shortcuts ────────────────────────────────────────────────────────
function bindKeyboard() {
  document.addEventListener('keydown', e => {
    // Don't fire shortcuts when typing in an input (except F-keys)
    const inInput = ['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName);

    switch (e.key) {
      case 'F1': e.preventDefault(); document.getElementById('sidebar-toggle')?.click(); break;
      case 'F2': e.preventDefault(); openAddProduct(); break;
      case 'F3': e.preventDefault(); focusSearch(); break;
      case 'F4': e.preventDefault(); openPayment('CASH');   break;
      case 'F5': e.preventDefault(); openPayment('CARD');   break;
      case 'F6': e.preventDefault(); openPayment('MOBILE'); break;
      case 'F7': e.preventDefault(); openPayment('SPLIT');  break;
      case 'F8': e.preventDefault(); openReturns();         break;
      case 'F9': e.preventDefault(); holdCart();            break;
      case 'F10': e.preventDefault(); openRecall();         break;
      case 'Delete': if (!inInput) { e.preventDefault(); clearCart(); } break;
      case 'Escape': App.closeAllModals(); clearSearch(); break;
    }
  });

  // Barcode scanner detection: rapid keystrokes to the document
  document.addEventListener('keypress', e => {
    const tag = e.target.tagName;
    // If focus is on search input, let it handle normally
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key.length === 1) handleBarcodeInput(e.key);
  });
}

// ── Shifts ────────────────────────────────────────────────────────────────────
async function loadShift() {
  try {
    POS.shift = await App.api.get('/api/shifts/current');
  } catch { POS.shift = null; }
  renderShift();
  if (!POS.shift && POS.settings.require_shift !== '0') showOpenShift();
}

function renderShift() {
  const badge = document.getElementById('shift-badge');
  const btn   = document.getElementById('btn-close-shift');
  if (POS.shift) {
    badge.textContent = `Shift #${POS.shift.id} · since ${App.fmtTime(POS.shift.opened_at)}`;
    badge.style.display = '';
    btn.style.display = '';
  } else {
    badge.style.display = 'none';
    btn.style.display = 'none';
  }
}

function showOpenShift() {
  document.getElementById('open-float').value = '';
  App.openModal('modal-open-shift');
  setTimeout(() => document.getElementById('open-float').focus(), 150);
}

async function startShift() {
  const v = document.getElementById('open-float').value;
  if (v === '' || Number(v) < 0) { App.toast('Enter the opening cash (0 if none)', 'warning'); return; }
  try {
    POS.shift = await App.api.post('/api/shifts/open', { opening_float: Number(v) });
    App.closeModal('modal-open-shift');
    renderShift();
    App.toast('Shift started — good luck!', 'success');
    focusSearch();
  } catch (e) {
    if (e.status === 409) { await loadShift(); App.closeModal('modal-open-shift'); }
    else App.toast(e.message, 'error');
  }
}

async function closeShift() {
  const v = document.getElementById('close-counted').value;
  if (v === '' || Number(v) < 0) { App.toast('Enter the cash you counted', 'warning'); return; }
  if (Offline.pending()) {
    App.toast(`${Offline.pending()} offline sale(s) are still waiting to upload. Reconnect to the server first.`, 'warning', 6000);
    return;
  }
  if (POS.cart.length && !confirm('There are items in the cart. Close the shift anyway?')) return;
  try {
    const shift = await App.api.post(`/api/shifts/${POS.shift.id}/close`, {
      counted_cash: Number(v), notes: document.getElementById('close-notes').value,
    });
    App.closeModal('modal-close-shift');
    POS.shift = null;
    renderShift();
    showDoc('Z-Report', zReportText(shift), () => App.logout());
  } catch (e) { App.toast(e.message, 'error'); }
}

function zReportText(shift) {
  const s = shift.summary, line = '─'.repeat(RW), dline = '═'.repeat(RW);
  const v = s.variance;
  return [
    receiptHeader(),
    dline,
    center('Z-REPORT  (END OF SHIFT)'),
    dline,
    `Shift   : #${shift.id}`,
    `Cashier : ${shift.cashier_name}`,
    `Opened  : ${App.fmtDateTime(shift.opened_at)}`,
    `Closed  : ${App.fmtDateTime(shift.closed_at)}`,
    line,
    row('Sales count:', String(s.sales_count)),
    row('Gross sales:', money(s.gross_sales)),
    row('Discounts given:', money(s.discounts)),
    s.tax > 0 ? row('VAT included:', money(s.tax)) : null,
    row(`Refunds (${s.refunds.reduce((n, r) => n + r.count, 0)}):`, '-' + money(s.refund_total)),
    row('NET SALES:', money(s.net_sales)),
    row(`Voided sales (${s.voids.count}):`, money(s.voids.total)),
    line,
    'BY PAYMENT',
    row('  Cash:', money(s.cash_sales)),
    row('  Card:', money(s.card_sales)),
    row('  Mobile:', money(s.mobile_sales)),
    line,
    'CASH DRAWER',
    row('  Opening float:', money(s.opening_float)),
    row('  + Cash sales:', money(s.cash_sales)),
    row('  - Cash refunds:', money(s.cash_refunds)),
    row('  Expected cash:', money(s.expected_cash)),
    row('  Counted cash:', money(s.counted_cash)),
    dline,
    row(v === 0 ? 'BALANCED' : v > 0 ? 'OVER by:' : 'SHORT by:', money(Math.abs(v))),
    dline,
    shift.notes ? 'Notes: ' + shift.notes : null,
    '',
    'Cashier sign: ____________________',
    '',
    'Supervisor sign: _________________',
  ].filter(l => l !== null).join('\n');
}

// ── Returns / void / reprint ──────────────────────────────────────────────────
const RET = { txn: null };

function openReturns() {
  RET.txn = null;
  document.getElementById('ret-receipt').value = '';
  document.getElementById('ret-result').innerHTML =
    '<div style="text-align:center;color:var(--text-4);font-size:13px;padding:24px">Scan the barcode on the receipt, or type its number.</div>';
  document.getElementById('ret-actions').style.display = 'none';
  App.openModal('modal-returns');
  setTimeout(() => document.getElementById('ret-receipt').focus(), 150);
}

async function findReceipt() {
  const no = document.getElementById('ret-receipt').value.trim();
  if (!no) return;
  try {
    RET.txn = await App.api.get('/api/transactions/receipt/' + encodeURIComponent(no));
    renderReturn();
  } catch (e) {
    RET.txn = null;
    document.getElementById('ret-actions').style.display = 'none';
    document.getElementById('ret-result').innerHTML =
      `<div style="text-align:center;color:var(--danger);padding:24px">${App.esc(e.message)}</div>`;
  }
}

function renderReturn() {
  const t = RET.txn;
  const open = t.status === 'COMPLETED' || t.status === 'PARTIAL_REFUND';
  const rows = t.items.map(i => {
    const left = i.quantity - i.refunded_qty;
    const net = i.price_at_sale * i.quantity - (i.discount_amount || 0);
    return `<tr>
      <td>${App.esc(i.name)}</td>
      <td class="text-center">${i.quantity}</td>
      <td class="text-center">${i.refunded_qty || 0}</td>
      <td class="text-right">${App.fmt(net)}</td>
      <td class="text-center">${open && left > 0
        ? `<input type="number" class="form-input ret-qty" data-item="${i.id}" min="0" max="${left}" value="0"
              step="${i.is_weighed && !i.pack_id ? '0.001' : '1'}">`
        : '—'}</td>
    </tr>`;
  }).join('');
  const refunds = (t.refunds || []).map(r =>
    `<div style="font-size:12px;color:var(--text-3)">${App.esc(r.refund_number)} · ${App.fmtDateTime(r.created_at)} · ${App.fmt(r.amount)} ${r.method} · ${App.esc(r.reason)}</div>`).join('');

  document.getElementById('ret-result').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:13px">
      <div><strong>${App.esc(t.receipt_number)}</strong> · ${App.fmtDateTime(t.created_at)} · ${App.esc(t.cashier_name || '')}</div>
      <span class="ret-status ${t.status}">${t.status.replace('_', ' ')}</span>
    </div>
    <table class="data-table mb-12">
      <thead><tr><th>Product</th><th class="text-center">Sold</th><th class="text-center">Returned</th>
        <th class="text-right">Paid</th><th class="text-center">Return qty</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:12px">
      <span>Total paid: <strong>${App.fmt(t.total_amount)}</strong> (${t.payment_method})</span>
      ${t.refunded_amount > 0 ? `<span>Already refunded: <strong>${App.fmt(t.refunded_amount)}</strong></span>` : ''}
    </div>
    ${refunds ? `<div class="mb-12">${refunds}</div>` : ''}
    ${t.status === 'VOIDED' ? `<div style="color:var(--danger);font-size:13px">Voided: ${App.esc(t.void_reason || '')}</div>` : ''}
    ${open ? `
    <div style="display:grid;grid-template-columns:2fr 1fr auto;gap:10px;align-items:end">
      <div class="form-group"><label class="form-label">Reason <span class="required">*</span></label>
        <input type="text" class="form-input" id="ret-reason" maxlength="200" placeholder="e.g. damaged, expired, wrong item"></div>
      <div class="form-group"><label class="form-label">Refund as</label>
        <select class="form-select" id="ret-method">
          <option value="CASH">Cash</option><option value="CARD">Card</option><option value="MOBILE">Mobile</option>
        </select></div>
      <label style="font-size:12px;display:flex;gap:6px;align-items:center;height:36px">
        <input type="checkbox" id="ret-restock" checked> Put back in stock</label>
    </div>` : ''}`;

  document.getElementById('ret-actions').style.display = '';
  document.getElementById('btn-ret-refund').style.display = open ? '' : 'none';
  document.getElementById('btn-ret-void').style.display = t.status === 'COMPLETED' ? '' : 'none';
}

async function refundSelected() {
  const t = RET.txn;
  const restock = document.getElementById('ret-restock').checked;
  const items = [...document.querySelectorAll('#ret-result .ret-qty')]
    .map(el => ({ transaction_item_id: Number(el.dataset.item), quantity: parseFloat(el.value) || 0, restock }))
    .filter(i => i.quantity > 0);
  const reason = document.getElementById('ret-reason').value.trim();
  if (!items.length) { App.toast('Enter a return quantity for at least one item', 'warning'); return; }
  if (!reason) { App.toast('Enter a reason', 'warning'); return; }
  try {
    const refund = await App.withApproval('A supervisor must approve this refund.',
      approval => App.api.post(`/api/transactions/${t.id}/refund`,
        { items, reason, method: document.getElementById('ret-method').value, ...approval }));
    if (!refund) return;
    App.closeModal('modal-returns');
    App.toast(`Refunded ${App.fmt(refund.amount)}`, 'success');
    showDoc('Refund Slip', refundText(refund));
  } catch (e) {
    if (e.data && e.data.needs_shift) { App.closeAllModals(); showOpenShift(); }
    App.toast(e.message, 'error', 5000);
  }
}

async function voidSale() {
  const t = RET.txn;
  const reason = (document.getElementById('ret-reason')?.value || '').trim();
  if (!reason) { App.toast('Enter a reason', 'warning'); return; }
  if (!confirm(`Void the whole sale ${t.receipt_number} (${App.fmt(t.total_amount)})? Give the customer their money back.`)) return;
  try {
    const voided = await App.withApproval('A supervisor must approve voiding this sale.',
      approval => App.api.post(`/api/transactions/${t.id}/void`, { reason, ...approval }));
    if (!voided) return;
    App.closeModal('modal-returns');
    App.toast('Sale voided', 'success');
    showDoc('Voided Sale', receiptText(voided, '*** VOID ***'));
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

function refundText(r) {
  const line = '─'.repeat(RW), dline = '═'.repeat(RW);
  return [
    receiptHeader(),
    dline,
    center('REFUND / RETURN'),
    dline,
    `Refund  : ${r.refund_number}`,
    `Receipt : ${r.receipt_number}`,
    `Date    : ${App.fmtDateTime(r.created_at)}`,
    `Cashier : ${r.cashier_name}`,
    line,
    ...r.items.map(i => `${padR(i.name, RW - 20)}${padL('×' + i.quantity, 5)}${padL(money(i.amount), 15)}`),
    line,
    row('REFUNDED (' + r.method + '):', money(r.amount)),
    `Reason  : ${r.reason}`,
    dline,
    '',
    'Customer sign: ____________________',
  ].join('\n');
}

// ══ Phase 2: offline sales, printing, drawer, customer display, hold/recall ══

function initPhase2() {
  // Live updates from other tills and the back office
  const refreshLowStock = App.debounce(checkLowStock, 1500);
  const refreshCatalog  = App.debounce(() => Offline.refreshCatalog().catch(() => {}), 2000);
  App.on('stock', rows => { Offline.applyStock(rows); refreshLowStock(); });
  App.on('catalog', refreshCatalog);
  App.on('quickkeys', loadQuickKeys);
  App.on('settings', loadSettings);
  App.on('online-change', up => {
    renderNetStatus();
    App.toast(up ? 'Back online — uploading any offline sales' : 'Server not reachable — you can keep selling offline',
              up ? 'success' : 'warning', 4000);
  });
  window.addEventListener('outbox-change', renderNetStatus);
  document.getElementById('net-status').addEventListener('click', () => Offline.sync());

  Offline.refreshCatalog().catch(() => {});
  renderNetStatus();
  renderHeldCount();

  // Till setup is for supervisors; tills keep their own settings
  const tillBtn = document.getElementById('btn-till-setup');
  if (!App.can('supervisor')) tillBtn.style.display = 'none';
  tillBtn.addEventListener('click', openTillSetup);
  document.getElementById('till-mode').addEventListener('change', renderTillRows);
  document.getElementById('btn-till-connect').addEventListener('click', connectUsbPrinter);
  document.getElementById('btn-till-save').addEventListener('click', saveTillSetup);
  document.getElementById('btn-till-test').addEventListener('click', testPrint);
  document.getElementById('btn-till-drawer').addEventListener('click', noSaleDrawer);
  document.getElementById('btn-till-display').addEventListener('click', openCustomerDisplay);

  document.getElementById('btn-hold').addEventListener('click', holdCart);
  document.getElementById('btn-recall').addEventListener('click', openRecall);
}

// ── Connection status pill ────────────────────────────────────────────────────
function renderNetStatus() {
  const el = document.getElementById('net-status');
  const waiting = Offline.pending(), failed = Offline.failed().length;
  let cls, text;
  if (!App.isOnline())          { cls = 'offline'; text = `● Offline${waiting ? ` · ${waiting} waiting` : ''}`; }
  else if (Offline.isSyncing()) { cls = 'syncing'; text = `↻ Uploading ${waiting}`; }
  else if (waiting)             { cls = 'syncing'; text = `● ${waiting} waiting`; }
  else                          { cls = 'online';  text = '● Online'; }
  if (failed) text += ` · ⚠ ${failed} rejected`;
  el.className = 'net-status ' + cls;
  el.textContent = text;
  el.title = failed
    ? `${failed} offline sale(s) were refused by the server — see Settings → Audit Log / ask an admin`
    : 'Connection to the server (click to upload waiting sales now)';
}

// ── Offline sale: same maths as the server, queued for upload ────────────────
function offlineSale(method, extra = {}) {
  const st = POS.settings;
  if (st.require_shift !== '0' && !POS.shift) throw new Error('Open your shift before selling');
  const { subtotal, discountAmt, total, lines, promoSavings } = getCartTotals();
  const maxPct = Math.max(POS.discount, ...POS.cart.map(i => i.item_discount));
  if (maxPct > (Number(st.max_cashier_discount) || 0) && !App.can('supervisor'))
    throw new Error(`Discounts above ${st.max_cashier_discount}% need a supervisor — not possible while offline`);

  let cash_given = 0, change_given = 0, card_amount = 0, mobile_amount = 0;
  if (method === 'CASH') {
    cash_given = extra.cash_given == null ? total : r2(extra.cash_given);
    change_given = r2(cash_given - total);
  } else if (method === 'CARD') card_amount = total;
  else if (method === 'MOBILE') mobile_amount = total;
  else {
    card_amount = r2(extra.card_amount); mobile_amount = r2(extra.mobile_amount); cash_given = r2(extra.cash_given);
    change_given = r2(cash_given - r2(total - card_amount - mobile_amount));
  }
  const rate = Number(st.tax_rate) || 0;
  const cashier = App.getCashier();
  const till = Printer.config().name || '';
  const no = Offline.nextReceiptNo(till);
  const created_at = new Date().toISOString();

  Offline.queue({
    offline: true, offline_receipt: no, created_at, till, client_ref: POS.clientRef,
    cashier_id: cashier.id, shift_id: POS.shift ? POS.shift.id : null,
    payment_method: method, discount_pct: POS.discount, notes: extra.notes || '',
    cash_given, card_amount, mobile_amount, customer_id: POS.customer ? POS.customer.id : null,
    items: POS.cart.map(i => i.product_id === null
      ? { product_id: null, custom_name: i.name, custom_price: i.unit_price, quantity: i.quantity, discount_pct: i.item_discount }
      : { product_id: i.product_id, pack_id: i.pack_id || null, name: i.name, unit_price: i.unit_price, quantity: i.quantity, discount_pct: i.item_discount }),
  });
  Offline.takeStock(POS.cart.map(i => ({ product_id: i.product_id, quantity: i.quantity * (i.units_per || 1) })));

  return {
    offline: true, receipt_number: no, created_at, till, cashier_name: cashier.name,
    items: POS.cart.map((i, k) => ({
      name: i.name, quantity: i.quantity, price_at_sale: i.unit_price, discount_amount: lines[k].discount,
      promo_discount: lines[k].promo_discount, promo_name: lines[k].promo_name,
      is_weighed: i.weighed ? 1 : 0, pack_id: i.pack_id || null,
    })),
    customer: POS.customer, promo_savings: promoSavings,
    subtotal, discount_applied: discountAmt, total_amount: total,
    tax_amount: rate > 0 ? r2(total * rate / (100 + rate)) : 0,
    payment_method: method, cash_given, change_given, card_amount, mobile_amount,
  };
}

// ── After every sale: receipt, printer, drawer, customer display ─────────────
function afterSale(txn) {
  App.closeAllModals();
  showReceipt(txn);
  displaySend({ type: 'paid', total: txn.total_amount, cash: txn.cash_given, change: txn.change_given, method: txn.payment_method });
  App.toast(txn.offline ? `Saved offline as ${txn.receipt_number} — will upload when the server is back` : 'Payment processed successfully!',
            txn.offline ? 'warning' : 'success', txn.offline ? 5000 : 3000);

  const cfg = Printer.config();
  const kick = cfg.drawerOnCash && txn.cash_given > 0;
  if (Printer.direct()) {
    const job = cfg.autoPrint
      ? Printer.print(receiptText(txn), { barcode: txn.receipt_number, qr: receiptQrUrl(txn), drawer: kick })
      : kick ? Printer.openDrawer() : null;
    if (job) job.catch(e => {
      // Network printers are reached through the server, so they fail when it's
      // down. The customer still needs a receipt: use the Windows print path.
      App.toast('Printer: ' + e.message + (cfg.autoPrint ? ' — using the Windows printer instead' : ''), 'error', 6000);
      if (cfg.autoPrint) setTimeout(() => window.print(), 300);
    });
  } else if (cfg.autoPrint) {
    setTimeout(() => window.print(), 300);
  }
}

// Print buttons: direct printer if this till has one, else the print dialog
function printText(text, barcode = '') {
  if (!Printer.direct()) { window.print(); return; }
  Printer.print(text, { barcode })
    .then(() => App.toast('Printed', 'success', 1500))
    .catch(e => App.toast('Printer: ' + e.message, 'error', 6000));
}
function printReceipt() {
  if (!POS.lastTxn) return;
  if (!Printer.direct()) { window.print(); return; }
  Printer.print(receiptText(POS.lastTxn), { barcode: POS.lastTxn.receipt_number, qr: receiptQrUrl(POS.lastTxn) })
    .then(() => App.toast('Printed', 'success', 1500))
    .catch(e => App.toast('Printer: ' + e.message, 'error', 6000));
}

// ── Customer display (second screen) ─────────────────────────────────────────
const displayChannel = 'BroadcastChannel' in window ? new BroadcastChannel('jilmart-display') : null;
function displaySend(msg) {
  if (!displayChannel) return;
  displayChannel.postMessage({ ...msg, store: POS.settings.store_name || 'JilMart', welcome: POS.settings.display_message || '' });
}
function sendCartToDisplay() {
  const t = getCartTotals();
  displaySend({
    type: 'cart', subtotal: t.subtotal, discount: r2(t.discountAmt + t.pointsValue), total: t.total, savings: t.promoSavings,
    customer: POS.customer ? POS.customer.name : null,
    items: POS.cart.map((i, k) => ({ name: i.name, qty: i.weighed ? `${fmtQty(i.quantity, true)} kg` : i.quantity,
                                     price: i.unit_price, total: t.lines[k].net, promo: t.lines[k].promo_name })),
  });
}
if (displayChannel) displayChannel.onmessage = e => { if (e.data && e.data.type === 'hello') sendCartToDisplay(); };

function openCustomerDisplay() {
  const w = window.open('/display', 'jm-customer-display', 'popup,width=1024,height=768');
  if (!w) App.toast('Allow pop-ups for the POS to open the customer display', 'warning');
  else App.toast('Drag the new window to the customer screen and press F11 for full screen', 'info', 5000);
}

// ── Hold / Recall (parked carts, saved on this till) ─────────────────────────
const HELD = 'jm_held';
const heldCarts = () => { try { return JSON.parse(localStorage.getItem(HELD)) || []; } catch { return []; } };
const saveHeld  = list => { try { localStorage.setItem(HELD, JSON.stringify(list)); } catch {} renderHeldCount(); };

function renderHeldCount() {
  const n = heldCarts().length;
  document.getElementById('held-count').textContent = n ? `(${n})` : '';
}

function holdCart() {
  if (!POS.cart.length) { App.toast('Cart is empty', 'warning'); return; }
  const label = prompt('Name for this cart (optional), e.g. "lady in blue":') ;
  if (label === null) return;
  const list = heldCarts();
  list.push({ id: Date.now(), at: new Date().toISOString(), label: label.trim(),
              cashier: (App.getCashier() || {}).name || '', cart: POS.cart, discount: POS.discount,
              customer: POS.customer });
  saveHeld(list);
  resetSale(); focusSearch();
  App.toast('Cart parked — press F10 to bring it back', 'success');
}

function openRecall() {
  const list = heldCarts();
  const el = document.getElementById('recall-list');
  el.innerHTML = list.length ? list.map(h => {
    const total = pricedCart(h.cart, h.discount || 0).total;
    return `<div style="display:flex;align-items:center;gap:10px;border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:8px">
      <div style="flex:1">
        <div style="font-weight:600">${App.esc(h.label || 'Parked cart')} · ${App.fmt(total)}</div>
        <div style="font-size:12px;color:var(--text-3)">${h.cart.length} items · ${App.fmtTime(h.at)} · ${App.esc(h.cashier)}</div>
      </div>
      <button class="btn btn-primary btn-sm" onclick="recallCart(${h.id})">Recall</button>
      <button class="btn btn-secondary btn-sm" onclick="dropHeld(${h.id})" title="Delete">🗑</button>
    </div>`;
  }).join('') : '<div style="text-align:center;color:var(--text-4);padding:24px">No parked carts</div>';
  App.openModal('modal-recall');
}

function recallCart(id) {
  const list = heldCarts();
  const h = list.find(x => x.id === id);
  if (!h) return;
  if (POS.cart.length && !confirm('Replace the items in the current cart?')) return;
  POS.cart = h.cart; POS.discount = h.discount || 0; POS.clientRef = newClientRef();
  POS.customer = h.customer || null; POS.usePoints = false;
  document.getElementById('global-discount').value = POS.discount;
  saveHeld(list.filter(x => x.id !== id));
  App.closeModal('modal-recall');
  renderCart(); focusSearch();
}

function dropHeld(id) {
  if (!confirm('Delete this parked cart?')) return;
  saveHeld(heldCarts().filter(x => x.id !== id));
  openRecall();
}

// ── Till setup ───────────────────────────────────────────────────────────────
async function openTillSetup() {
  const cfg = Printer.config();
  document.getElementById('till-name').value = cfg.name;
  document.getElementById('till-mode').value = cfg.mode;
  document.getElementById('till-baud').value = String(cfg.baud);
  document.getElementById('till-autoprint').checked = cfg.autoPrint;
  document.getElementById('till-drawer').checked = cfg.drawerOnCash;
  document.getElementById('till-scale-baud').value = String(cfg.scaleBaud || 9600);
  document.getElementById('till-scale-cmd').value = cfg.scaleCmd || '';
  document.getElementById('till-scale-state').textContent = Scale.configured() ? '✅ Set up' : '';
  const sel = document.getElementById('till-printer');
  try {
    const list = await App.api.get('/api/print/printers');
    sel.innerHTML = list.length
      ? list.map(p => `<option value="${App.esc(p.id)}">${App.esc(p.name)} (${App.esc(p.host)}:${p.port})</option>`).join('')
      : '<option value="">No network printers yet — add them in Settings → Printers</option>';
    if (cfg.printerId) sel.value = cfg.printerId;
  } catch { sel.innerHTML = '<option value="">Could not load printers</option>'; }
  document.getElementById('till-serial-state').textContent = !Printer.serialSupported()
    ? 'Not available here — open this till with the JilMart Till launcher'
    : '';
  renderTillRows();
  App.openModal('modal-till');
}

function renderTillRows() {
  const mode = document.getElementById('till-mode').value;
  document.getElementById('till-network-row').style.display = mode === 'network' ? '' : 'none';
  document.getElementById('till-serial-row').style.display  = mode === 'serial'  ? '' : 'none';
  document.getElementById('till-browser-hint').style.display = mode === 'browser' ? '' : 'none';
}

function readTillForm() {
  return {
    name:         document.getElementById('till-name').value.trim().toUpperCase(),
    mode:         document.getElementById('till-mode').value,
    printerId:    document.getElementById('till-printer').value,
    baud:         Number(document.getElementById('till-baud').value),
    autoPrint:    document.getElementById('till-autoprint').checked,
    drawerOnCash: document.getElementById('till-drawer').checked,
    scaleBaud:    Number(document.getElementById('till-scale-baud').value),
    scaleCmd:     document.getElementById('till-scale-cmd').value,
  };
}

function saveTillSetup() {
  Printer.save(readTillForm());
  App.closeModal('modal-till');
  App.toast('Till setup saved on this computer', 'success');
}

async function connectUsbPrinter() {
  Printer.save({ baud: Number(document.getElementById('till-baud').value) });
  try {
    await Printer.connectSerial();
    document.getElementById('till-serial-state').textContent = '✅ Connected';
  } catch (e) {
    if (e.name !== 'NotFoundError') App.toast(e.message, 'error', 6000); // NotFoundError = user cancelled
  }
}

async function testPrint() {
  Printer.save(readTillForm());
  const cfg = Printer.config();
  const text = [
    receiptHeader(), '═'.repeat(RW), center('PRINTER TEST'), '═'.repeat(RW),
    `Till    : ${cfg.name || '—'}`, `Mode    : ${cfg.mode}`, `Width   : ${RW} characters`,
    `Time    : ${App.fmtDateTime()}`, '─'.repeat(RW), '1234567890'.repeat(Math.ceil(RW / 10)).slice(0, RW),
  ].join('\n');
  if (!Printer.direct()) { showDoc('Printer test', text); setTimeout(() => window.print(), 300); return; }
  try { await Printer.print(text, { barcode: 'TEST-123' }); App.toast('Test page sent', 'success'); }
  catch (e) { App.toast('Printer: ' + e.message, 'error', 6000); }
}

async function noSaleDrawer() {
  Printer.save(readTillForm());
  const reason = prompt('Reason for opening the drawer (e.g. give change):');
  if (!reason || !reason.trim()) return;
  try {
    const ok = await App.withApproval('A supervisor must approve opening the drawer without a sale.',
      approval => App.api.post('/api/print/drawer', { reason, till: Printer.config().name, ...approval }));
    if (!ok) return;
    await Printer.openDrawer();
    App.toast('Drawer opened', 'success');
  } catch (e) { App.toast(e.message, 'error', 6000); }
}

// ══ Phase 3: promotions, customers & loyalty, weighed items ══════════════════

function initPhase3() {
  App.on('promotions', () => loadPromotions().then(renderCart));
  // Happy-hour style promotions start and stop on the clock
  setInterval(() => { if (POS.cart.length) renderCart(); }, 60000);

  document.getElementById('cust-search').addEventListener('input', App.debounce(e => searchCustomers(e.target.value), 250));
  document.getElementById('cust-search').addEventListener('keydown', e => {
    if (e.key === 'Enter') { const first = document.querySelector('#cust-results .cust-row'); if (first) first.click(); }
  });
  document.getElementById('btn-cust-create').addEventListener('click', createCustomer);
  document.getElementById('weigh-kg').addEventListener('input', renderWeighTotal);
  document.getElementById('weigh-kg').addEventListener('keydown', e => { if (e.key === 'Enter') weighAdd(); });
  document.getElementById('btn-weigh-add').addEventListener('click', weighAdd);
  document.getElementById('btn-weigh-scale').addEventListener('click', readScaleInto);
  document.getElementById('btn-till-scale').addEventListener('click', connectScale);
  renderCustomer();
}

// ── Promotions (cached so they still apply offline) ──────────────────────────
async function loadPromotions() {
  try {
    POS.promos = await App.api.get('/api/promotions/active');
    try { localStorage.setItem('jm_promos', JSON.stringify(POS.promos)); } catch {}
  } catch {
    try { POS.promos = JSON.parse(localStorage.getItem('jm_promos')) || []; } catch { POS.promos = []; }
  }
}

// ── Customer & loyalty ───────────────────────────────────────────────────────
function renderCustomer() {
  const bar = document.getElementById('customer-bar');
  if (!bar) return;
  const st = POS.settings, c = POS.customer;
  if (!c) {
    bar.innerHTML = `<button class="cust-add" onclick="openCustomer()">👤 Add customer <span>loyalty points</span></button>`;
    return;
  }
  const loyalty = st.loyalty_enabled !== '0';
  const min = Number(st.loyalty_min_redeem) || 0;
  const canUse = loyalty && c.points >= min && App.isOnline();
  if (!canUse && POS.usePoints) POS.usePoints = false;
  bar.innerHTML = `
    <div class="cust-on">
      <div class="cust-who">
        <strong>👤 ${App.esc(c.name)}</strong>
        <span>${App.esc(c.phone)}${loyalty ? ` · ⭐ ${c.points} pts` : ''}</span>
      </div>
      ${loyalty ? `<label class="cust-pts" title="${canUse ? '' : (App.isOnline() ? `Needs at least ${min} points` : 'Needs the server')}">
        <input type="checkbox" ${POS.usePoints ? 'checked' : ''} ${canUse ? '' : 'disabled'}
               onchange="POS.usePoints=this.checked; renderCart()"> Use points</label>` : ''}
      <button class="cust-x" onclick="detachCustomer()" title="Remove customer">✕</button>
    </div>`;
}

function openCustomer() {
  if (!App.isOnline()) { App.toast('Finding customers needs the server', 'warning'); return; }
  document.getElementById('cust-search').value = '';
  document.getElementById('cust-results').innerHTML =
    '<div class="cust-empty">Type a phone number or name</div>';
  document.getElementById('cust-new-name').value = '';
  document.getElementById('cust-new-phone').value = '';
  App.openModal('modal-customer');
  setTimeout(() => document.getElementById('cust-search').focus(), 150);
}

async function searchCustomers(q) {
  const el = document.getElementById('cust-results');
  if (!q.trim()) { el.innerHTML = '<div class="cust-empty">Type a phone number or name</div>'; return; }
  try {
    const list = await App.api.get('/api/customers?q=' + encodeURIComponent(q));
    window._custResults = list;
    el.innerHTML = list.length ? list.map((c, i) => `
      <div class="cust-row" onclick="attachCustomer(window._custResults[${i}])">
        <div><strong>${App.esc(c.name)}</strong><div class="cust-sub">${App.esc(c.phone)}</div></div>
        <div class="cust-sub">⭐ ${c.points} pts · ${c.visits} visits</div>
      </div>`).join('')
      : `<div class="cust-empty">No match. Add them below${/^\d{9,}$/.test(q.replace(/\D/g, '')) ? ' — phone filled in' : ''}.</div>`;
    if (!list.length && /^\+?\d[\d\s-]{8,}$/.test(q.trim())) document.getElementById('cust-new-phone').value = q.trim();
  } catch (e) { el.innerHTML = `<div class="cust-empty" style="color:var(--danger)">${App.esc(e.message)}</div>`; }
}

async function createCustomer() {
  const name = document.getElementById('cust-new-name').value.trim();
  const phone = document.getElementById('cust-new-phone').value.trim();
  if (!name || !phone) { App.toast('Enter a name and phone number', 'warning'); return; }
  try {
    attachCustomer(await App.api.post('/api/customers', { name, phone }));
    App.toast(`Welcome, ${name}!`, 'success');
  } catch (e) {
    if (e.status === 409 && e.data.customer) { attachCustomer(e.data.customer); App.toast(e.message, 'info'); }
    else App.toast(e.message, 'error');
  }
}

function attachCustomer(c) {
  POS.customer = { id: c.id, name: c.name, phone: c.phone, points: c.points };
  POS.usePoints = false;
  App.closeModal('modal-customer');
  renderCart();
  focusSearch();
}

function detachCustomer() {
  POS.customer = null;
  POS.usePoints = false;
  renderCart();
}

function customerLines(txn) {
  const c = txn.customer;
  if (!c) return [];
  const phone = String(c.phone || '');
  const masked = phone.length >= 7 ? phone.slice(0, 3) + '****' + phone.slice(-3) : phone;
  const out = ['─'.repeat(RW), `Customer: ${c.name} (${masked})`];
  if (POS.settings.loyalty_enabled === '0') return out;
  if (txn.offline) out.push('Points are added when the till reconnects');
  else {
    if (txn.points_earned > 0) out.push(row('Points earned:', String(txn.points_earned)));
    out.push(row('Points balance:', String(c.points)));
  }
  return out;
}

// ── Weighed items ────────────────────────────────────────────────────────────
let weighProduct = null;

function openWeigh(product) {
  weighProduct = product;
  document.getElementById('weigh-name').textContent = product.name;
  document.getElementById('weigh-price').textContent = `${App.fmt(product.retail_price)} per kg`;
  document.getElementById('weigh-kg').value = '';
  document.getElementById('btn-weigh-scale').style.display = Scale.configured() ? '' : 'none';
  renderWeighTotal();
  App.openModal('modal-weigh');
  setTimeout(() => document.getElementById('weigh-kg').focus(), 150);
  if (Scale.configured()) readScaleInto();
}

function renderWeighTotal() {
  const kg = parseFloat(document.getElementById('weigh-kg').value) || 0;
  document.getElementById('weigh-total').textContent = App.fmt(r2(kg * (weighProduct ? weighProduct.retail_price : 0)));
}

function weighAdd() {
  const kg = Pricing.r3(parseFloat(document.getElementById('weigh-kg').value) || 0);
  if (!(kg > 0)) { App.toast('Enter the weight in kg', 'warning'); return; }
  App.closeModal('modal-weigh');
  addToCart({ ...weighProduct, scale_qty: kg });
}

async function readScaleInto() {
  const btn = document.getElementById('btn-weigh-scale');
  btn.disabled = true; btn.textContent = '⚖ Reading…';
  try {
    const kg = await Scale.read();
    document.getElementById('weigh-kg').value = kg.toFixed(3);
    renderWeighTotal();
  } catch (e) { App.toast('Scale: ' + e.message, 'error', 5000); }
  btn.disabled = false; btn.textContent = '⚖ Read scale';
}

async function connectScale() {
  Printer.save({ scaleBaud: Number(document.getElementById('till-scale-baud').value),
                 scaleCmd: document.getElementById('till-scale-cmd').value });
  try {
    await Scale.connect();
    document.getElementById('till-scale-state').textContent = '✅ Connected';
  } catch (e) {
    if (e.name !== 'NotFoundError') App.toast(e.message, 'error', 6000);
  }
}

// ══ Phase 4: e-receipts, LankaQR ═════════════════════════════════════════════

function initPhase4() {
  document.getElementById('btn-send-sms').addEventListener('click', () => sendReceipt('sms'));
  document.getElementById('btn-send-wa').addEventListener('click', () => sendReceipt('whatsapp'));
  document.getElementById('send-phone').addEventListener('keydown', e => { if (e.key === 'Enter') sendReceipt('sms'); });
}

// SVG QR code (qrcode-generator, served from /vendor so it works offline)
function qrSvg(text, cell = 4) {
  if (typeof qrcode !== 'function') return '';
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

// Link printed as a QR on the receipt — only when the POS has a public address
function receiptQrUrl(txn) {
  const base = String(POS.settings.public_url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base) || !txn || txn.offline || !txn.receipt_token) return '';
  return `${base}/r/${txn.receipt_token}`;
}

// ── Send the receipt by SMS / WhatsApp ───────────────────────────────────────
function openSendReceipt() {
  const t = POS.lastTxn;
  if (!t || !t.id) return;
  document.getElementById('send-phone').value = (t.customer && t.customer.phone) || '';
  const sms = POS.settings.sms_provider && POS.settings.sms_provider !== 'none';
  document.getElementById('btn-send-sms').style.display = sms ? '' : 'none';
  document.getElementById('send-hint').textContent = sms
    ? 'SMS is sent by the shop. WhatsApp opens on this computer for you to press Send.'
    : 'SMS is not set up (Settings → Messages & Payments). WhatsApp opens on this computer.';
  App.openModal('modal-send');
  setTimeout(() => document.getElementById('send-phone').focus(), 150);
}

async function sendReceipt(channel) {
  const phone = document.getElementById('send-phone').value.trim();
  if (!phone) { App.toast('Enter the mobile number', 'warning'); return; }
  try {
    const r = await App.api.post(`/api/notify/receipt/${POS.lastTxn.id}`, { phone, channel });
    App.closeModal('modal-send');
    if (channel === 'whatsapp') window.open(r.url, '_blank');
    else App.toast('Receipt sent by SMS', 'success');
  } catch (e) { App.toast(e.message, 'error', 6000); }
}

// ── LankaQR: dynamic QR with the bill amount ─────────────────────────────────
function showLankaQR(total) {
  const box = document.getElementById('lankaqr-box');
  const payload = POS.settings.lankaqr_payload;
  let qr = '';
  if (payload && total > 0) {
    try { qr = LankaQR.withAmount(payload, total); } catch (e) { App.toast('LankaQR: ' + e.message, 'warning'); }
  }
  box.style.display = qr ? '' : 'none';
  document.getElementById('mobile-plain-note').style.display = qr ? 'none' : '';
  if (!qr) return;
  document.getElementById('lankaqr-code').innerHTML = qrSvg(qr, 5);
  displaySend({ type: 'qr', payload: qr, amount: total });
}
