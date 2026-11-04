/* ── JilMart POS — Insights (forecast, slow stock, ABC) ────────────────────── */
'use strict';

let forecast = [], suppliers = [];
const $ = id => document.getElementById(id);
const STATUS = {
  urgent: ['Order now', 'red'], reorder: ['Reorder', 'amber'], low: ['Low stock', 'amber'],
  ok: ['OK', 'green'], no_sales: ['No sales', 'grey'],
};
const qty = (q, w) => q == null ? '—' : (w ? Number(q).toFixed(1) : Number(q).toLocaleString());

document.addEventListener('DOMContentLoaded', async () => {
  App.initSidebarToggle();
  document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(x => x.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    $('tab-' + b.dataset.tab).classList.add('active');
    if (b.dataset.tab === 'slow') loadSlow();
    if (b.dataset.tab === 'abc') loadAbc();
  }));
  $('f-status').addEventListener('change', renderForecast);
  $('f-supplier').addEventListener('change', renderForecast);
  $('s-days').addEventListener('change', loadSlow);
  $('a-days').addEventListener('change', loadAbc);
  $('btn-make-pos').addEventListener('click', makeOrders);
  try { suppliers = await App.api.get('/api/purchasing/suppliers'); } catch {}
  $('f-supplier').innerHTML = '<option value="">All suppliers</option><option value="none">No supplier set</option>' +
    suppliers.filter(s => s.is_active).map(s => `<option value="${s.id}">${App.esc(s.name)}</option>`).join('');
  await Promise.all([loadOverview(), loadForecast()]);
  App.on('sale', App.debounce(() => { loadOverview(); loadForecast(); }, 10000));
});

async function loadOverview() {
  try {
    const o = await App.api.get('/api/insights/overview');
    $('c-stock').textContent = App.fmt(o.stock_value);
    $('c-urgent').textContent = o.urgent;
    $('c-urgent-meta').textContent = o.stockouts_7d.length ? `${o.stockouts_7d.length} likely to run out within 7 days` : 'will run out before delivery';
    $('c-reorder').textContent = o.reorder;
    $('c-reorder-meta').textContent = `all suggested orders together ≈ ${App.fmt(o.reorder_value)}`;
    $('c-dead').textContent = App.fmt(o.dead_stock_value);
    $('c-dead-meta').textContent = `${o.dead_stock_count} products not selling`;
    $('ins-updated').textContent = 'Updated ' + App.fmtTime();
  } catch (e) { App.toast(e.message, 'error'); }
}

async function loadForecast() {
  try { forecast = await App.api.get('/api/insights/forecast'); renderForecast(); }
  catch (e) { App.toast(e.message, 'error'); }
}

function visibleForecast() {
  const st = $('f-status').value, sup = $('f-supplier').value;
  return forecast.filter(r =>
    (st === 'all' || r.suggested_qty > 0) &&
    (!sup || (sup === 'none' ? !r.supplier_id : String(r.supplier_id) === sup)));
}

function renderForecast() {
  const rows = visibleForecast();
  $('f-tbody').innerHTML = rows.length ? rows.map(r => {
    const [label, cls] = STATUS[r.status];
    const trend = r.trend_pct == null ? '' : r.trend_pct === 0 ? '<span style="color:var(--text-4)">→ 0%</span>'
      : `<span style="color:${r.trend_pct > 0 ? 'var(--primary-dark)' : 'var(--danger)'}" title="Last 14 days vs the 14 before">${r.trend_pct > 0 ? '▲' : '▼'} ${Math.abs(r.trend_pct)}%</span>`;
    const days = r.days_left == null ? '—' : `<span class="status-pill ${r.days_left < r.lead_time ? 'red' : r.days_left < r.lead_time + 7 ? 'amber' : 'grey'}"
      title="Runs out about ${App.esc(r.stockout_date || '')}">${r.days_left < 1 ? '< 1' : Math.round(r.days_left)} d</span>`;
    return `<tr>
      <td><div class="fw-600">${App.esc(r.name)}</div><div style="font-size:11px;color:var(--text-4)">${App.esc(r.category || '')}${r.confidence === 'low' ? ' · little history' : ''}</div></td>
      <td style="font-size:12px">${App.esc(r.supplier_name || '—')}<div style="font-size:11px;color:var(--text-4)">${r.lead_time} day delivery</div></td>
      <td class="text-right">${qty(r.stock, r.is_weighed)}</td>
      <td class="text-right">${r.on_order ? qty(r.on_order, r.is_weighed) : ''}</td>
      <td class="text-right">${r.avg_daily ? qty(r.avg_daily, true) : '—'}</td>
      <td class="text-right">${trend}</td>
      <td class="text-right">${days}</td>
      <td class="text-right fw-600">${r.suggested_qty ? qty(r.suggested_qty, r.is_weighed) + ' ' + App.esc(r.unit) : ''}</td>
      <td class="text-right">${r.order_value ? App.fmt(r.order_value) : ''}</td>
      <td class="text-center"><span class="status-pill ${cls}">${label}</span></td>
    </tr>`;
  }).join('') : '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text-4)">Nothing needs ordering right now 🎉</td></tr>';
}

// One draft purchase order per supplier, from the suggestions on screen
async function makeOrders() {
  const rows = visibleForecast().filter(r => r.suggested_qty > 0);
  const bySup = new Map();
  rows.forEach(r => { if (r.supplier_id) { if (!bySup.has(r.supplier_id)) bySup.set(r.supplier_id, []); bySup.get(r.supplier_id).push(r); } });
  const noSup = rows.filter(r => !r.supplier_id).length;
  if (!bySup.size) {
    App.toast(noSup ? 'Set a supplier on these products first (Inventory → edit product)' : 'Nothing to order', 'warning', 5000);
    return;
  }
  if (!confirm(`Create ${bySup.size} draft purchase order(s) for ${rows.length - noSup} products?` +
               (noSup ? `\n${noSup} product(s) have no supplier and will be skipped.` : ''))) return;
  let made = 0;
  for (const [sid, items] of bySup) {
    try {
      await App.api.post('/api/purchasing/orders', {
        supplier_id: sid, notes: 'Created from the reorder forecast',
        items: items.map(r => ({ product_id: r.id, qty_ordered: r.suggested_qty, unit_cost: r.cost_price })),
      });
      made++;
    } catch (e) { App.toast(e.message, 'error', 5000); }
  }
  App.toast(`${made} draft order(s) created — review and send them in Purchasing`, 'success', 6000);
}

async function loadSlow() {
  try {
    const rows = await App.api.get('/api/insights/slow?days=' + $('s-days').value);
    const total = rows.reduce((s, r) => s + r.stock_value, 0);
    $('s-total').textContent = `${rows.length} products · ${App.fmt(total)} tied up`;
    $('s-tbody').innerHTML = rows.length ? rows.map(r => `<tr>
      <td class="fw-600">${App.esc(r.name)}</td><td>${App.esc(r.category)}</td>
      <td class="text-right">${r.stock_quantity} ${App.esc(r.unit)}</td><td class="text-right fw-600">${App.fmt(r.stock_value)}</td>
      <td>${r.last_sold ? `${App.fmtDate(r.last_sold)} <span style="color:var(--text-4)">(${r.days_since_sale} days)</span>` : '<span style="color:var(--text-4)">never</span>'}</td>
    </tr>`).join('') : '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-4)">Everything is selling 🎉</td></tr>';
  } catch (e) { App.toast(e.message, 'error'); }
}

async function loadAbc() {
  try {
    const r = await App.api.get('/api/insights/abc?days=' + $('a-days').value);
    $('a-total').textContent = `Total sales ${App.fmt(r.total_revenue)}`;
    const cls = { A: 'green', B: 'blue', C: 'grey' };
    $('a-tbody').innerHTML = r.products.length ? r.products.map(p => `<tr>
      <td class="text-center"><span class="status-pill ${cls[p.class]}">${p.class}</span></td>
      <td class="fw-600">${App.esc(p.name)}</td><td class="text-right">${p.qty}</td>
      <td class="text-right">${App.fmt(p.revenue)}</td><td class="text-right">${p.share_pct}%</td>
      <td class="text-right" style="color:${p.profit < 0 ? 'var(--danger)' : 'inherit'}">${App.fmt(p.profit)}</td>
      <td class="text-right">${p.margin_pct}%</td>
    </tr>`).join('') : '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-4)">No sales in this period</td></tr>';
  } catch (e) { App.toast(e.message, 'error'); }
}
