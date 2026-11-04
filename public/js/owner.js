/* ── JilMart POS — Owner dashboard (phone) ─────────────────────────────────── */
'use strict';

const $ = id => document.getElementById(id);
const money = n => 'LKR ' + (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = n => {   // compact axis / tile amounts
  const v = Number(n) || 0;
  return v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v));
};
let data = null;

document.addEventListener('DOMContentLoaded', async () => {
  document.body.classList.add('owner-page');
  $('o-refresh').addEventListener('click', load);
  $('o-ai-btn').addEventListener('click', explain);
  try { const s = await App.getSettings(); $('o-store').textContent = s.store_name || 'JilMart'; } catch {}
  await load();
  App.on('sale', App.debounce(load, 2000));
  App.on('online-change', up => { $('o-live').classList.toggle('on', up); });
  setInterval(load, 60000);
});

async function load() {
  try {
    data = await App.api.get('/api/owner/summary');
    render();
    $('o-live').classList.add('on');
    $('o-updated').textContent = 'Live · updated ' + App.fmtTime();
  } catch (e) {
    $('o-live').classList.remove('on');
    $('o-updated').textContent = e.offline ? 'Offline — showing last figures' : e.message;
  }
}

function pct(now, then) {
  if (!then) return null;
  return Math.round((now - then) / then * 100);
}
function cmp(label, now, then) {
  const p = pct(now, then);
  if (p == null) return `<span>${label}: <strong>${money(then)}</strong></span>`;
  return `<span>${label} <span class="${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '▲' : '▼'} ${Math.abs(p)}%</span></span>`;
}

function render() {
  const d = data, t = d.today;
  $('o-total').textContent = money(t.net);
  $('o-compare').innerHTML =
    cmp('vs yesterday', t.total, d.compare.yesterday_so_far.total) +
    cmp('vs last week', t.total, d.compare.last_week_so_far.total) +
    `<span>(same time of day)</span>`;
  $('o-bills').textContent = t.bills;
  $('o-avg').textContent = money(t.avg_bill);
  $('o-cash').textContent = money(t.cash);
  $('o-card').textContent = money(t.card);
  $('o-mobile').textContent = money(t.mobile);
  $('o-promo').textContent = money(t.promo_savings);
  renderChart(d.hourly.today, d.hourly.last_week);
  renderAlerts(d.alerts);
  $('o-ai-card').hidden = !(d.ai.enabled && d.ai.configured);

  $('o-shifts').innerHTML = d.open_shifts.length ? d.open_shifts.map(s => `
    <div class="o-row"><div><strong>${App.esc(s.cashier)}</strong><div class="m">since ${App.fmtTime(s.opened_at)} · ${s.sales_count} sales</div></div>
      <div style="text-align:right"><strong>${money(s.gross_sales)}</strong><div class="m">drawer should hold ${money(s.expected_cash)}</div></div></div>`).join('')
    : '<div class="o-empty">No tills open</div>';
  $('o-tills').innerHTML = d.by_till.length ? d.by_till.map(r => `
    <div class="o-row"><span>${App.esc(r.till === '—' ? 'Unnamed till' : r.till)} <span class="m">· ${r.bills} bills</span></span><strong>${money(r.total)}</strong></div>`).join('')
    : '<div class="o-empty">No sales yet today</div>';
  $('o-top').innerHTML = d.top_products.length ? d.top_products.map((p, i) => `
    <div class="o-row"><span>${i + 1}. ${App.esc(p.name)} <span class="m">· ${p.qty}</span></span><strong>${money(p.revenue)}</strong></div>`).join('')
    : '<div class="o-empty">No sales yet today</div>';
  $('o-recent').innerHTML = d.recent.length ? d.recent.map(r => `
    <div class="o-row"><div>${App.esc(r.receipt_number)} ${r.status === 'VOIDED' ? '<span class="void-tag">VOID</span>' : ''}
      <div class="m">${App.fmtTime(r.created_at)} · ${App.esc(r.cashier || '')}${r.till ? ' · ' + App.esc(r.till) : ''} · ${App.esc(r.payment_method)}</div></div>
      <strong>${money(r.total_amount)}</strong></div>`).join('')
    : '<div class="o-empty">No sales yet</div>';
}

function renderAlerts(a) {
  const items = [];
  a.cash_variances.forEach(v => items.push(['bad', '💵', `${App.esc(v.cashier)}'s drawer was ${v.variance < 0 ? 'SHORT' : 'over'} by ${money(Math.abs(v.variance))}`]));
  if (a.urgent_reorders) items.push(['bad', '📦', `${a.urgent_reorders} product(s) will run out before the supplier can deliver — <a href="/insights">order now</a>`]);
  a.stockouts_7d.forEach(s => items.push(['warn', '⏳', `${App.esc(s.name)} runs out in about ${s.days_left < 1 ? 'less than a day' : Math.round(s.days_left) + ' days'}`]));
  if (a.expiring_7d) items.push(['warn', '🗓', `${a.expiring_7d} batch(es) expire within 7 days`]);
  if (a.voids.n) items.push(['warn', '⛔', `${a.voids.n} sale(s) voided today (${money(a.voids.total)})`]);
  if (a.refunds.n) items.push(['warn', '↩', `${a.refunds.n} refund(s) today (${money(a.refunds.total)})`]);
  if (a.low_stock) items.push(['warn', '📉', `${a.low_stock} product(s) at or below their low-stock level`]);
  if (a.sms_failed) items.push(['warn', '✉️', `${a.sms_failed} SMS failed to send today`]);
  if (a.dead_stock_value > 0) items.push(['warn', '🐢', `${money(a.dead_stock_value)} of stock hasn't sold in 60 days`]);
  if (!items.length) items.push(['good', '✅', 'All good — nothing needs attention']);
  $('o-alerts').innerHTML = items.map(([cls, icon, text]) => `<li class="${cls}"><span>${icon}</span><span>${text}</span></li>`).join('');
}

// ── Hourly bars: today vs same day last week ─────────────────────────────────
function renderChart(today, last) {
  const svg = $('o-chart');
  const W = 340, H = 170, L = 34, R = 6, T = 8, B = 22;
  const used = [...today.keys()].filter(h => today[h] > 0 || last[h] > 0);
  let h0 = used.length ? Math.min(...used) : 7, h1 = used.length ? Math.max(...used) : 21;
  h0 = Math.min(h0, 7); h1 = Math.max(h1, Math.min(21, new Date().getHours()));
  const hours = []; for (let h = h0; h <= h1; h++) hours.push(h);
  const max = Math.max(1, ...hours.map(h => Math.max(today[h], last[h])));
  const step = niceStep(max / 3);
  const top = Math.ceil(max / step) * step;
  const y = v => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / hours.length;
  const bw = Math.max(3, Math.min(12, (slot - 6) / 2));
  const gap = 2;
  const bar = (x, v, cls) => {
    if (!(v > 0)) return '';
    const yy = y(v), h = (H - B) - yy, r = Math.min(4, bw / 2, h);
    // Rounded data-end on top, square on the baseline
    return `<path class="${cls}" d="M${x},${H - B} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${H - B} Z"/>`;
  };
  let out = '';
  for (let v = 0; v <= top + 1e-9; v += step) {
    out += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    out += `<text class="axis-text" x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${short(v)}</text>`;
  }
  hours.forEach((h, i) => {
    const cx = L + slot * i + slot / 2;
    out += bar(cx - bw - gap / 2, today[h], 'bar-1') + bar(cx + gap / 2, last[h], 'bar-2');
    if (hours.length <= 12 || i % 2 === 0)
      out += `<text class="axis-text" x="${cx}" y="${H - 6}" text-anchor="middle">${h}</text>`;
    out += `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}"/>`;
  });
  svg.innerHTML = out;

  const tip = $('o-tip');
  const show = el => {
    svg.querySelectorAll('.hit').forEach(r => r.classList.toggle('active', r === el));
    const h = hours[Number(el.dataset.i)];
    tip.innerHTML = `<strong>${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00</strong><br>
      <i style="background:var(--series-1)"></i>Today ${money(today[h])}<br>
      <i style="background:var(--series-2)"></i>Last week ${money(last[h])}`;
    tip.hidden = false;
    const box = svg.getBoundingClientRect();
    const x = (Number(el.getAttribute('x')) + slot / 2) / W * box.width;
    tip.style.left = Math.min(Math.max(x, 80), box.width - 80) + 'px';
  };
  svg.querySelectorAll('.hit').forEach(r => {
    r.addEventListener('mouseenter', () => show(r));
    r.addEventListener('click', () => show(r));
  });
  svg.addEventListener('mouseleave', () => { tip.hidden = true; svg.querySelectorAll('.hit').forEach(r => r.classList.remove('active')); });

  $('o-hour-table').innerHTML = hours.map(h =>
    `<tr><td>${String(h).padStart(2, '0')}:00</td><td>${money(today[h])}</td><td>${money(last[h])}</td></tr>`).join('');
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

// ── AI briefing ──────────────────────────────────────────────────────────────
async function explain() {
  const btn = $('o-ai-btn');
  btn.disabled = true; btn.textContent = 'Thinking…';
  try {
    const r = await App.api.post('/api/insights/ai-briefing');
    $('o-ai-text').textContent = r.text;
  } catch (e) { $('o-ai-text').textContent = '⚠ ' + e.message; }
  btn.disabled = false; btn.textContent = '✨ Explain my day';
}
