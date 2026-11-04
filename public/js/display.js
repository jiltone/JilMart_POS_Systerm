/* ── JilMart POS — Customer display ────────────────────────────────────────────
   Opened from Till Setup on the same computer as the till and dragged to the
   customer-facing screen. The checkout page sends it the cart over a
   BroadcastChannel; it makes no server calls of its own.
   ─────────────────────────────────────────────────────────────────────────── */
'use strict';

const $ = id => document.getElementById(id);
const money = n => 'LKR ' + (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let paidUntil = 0;   // keep "Thank you" up for a moment after payment

function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('show', s.id === id));
}

function renderCart(m) {
  if (!m.items || !m.items.length) {
    if (Date.now() < paidUntil) return;
    show('welcome');
    return;
  }
  paidUntil = 0;
  $('c-store').textContent = m.store || '';
  // Newest item at the bottom; show the last ones that fit
  $('list').innerHTML = m.items.slice(-12).map((i, n, arr) => `
    <div class="row${n === arr.length - 1 ? ' latest' : ''}">
      <span class="name">${esc(i.name)}${i.promo ? `<small class="promo">🏷 ${esc(i.promo)}</small>` : ''}</span>
      <span class="qty">${i.qty} × ${money(i.price).replace('LKR ', '')}</span>
      <span class="amt">${money(i.total)}</span>
    </div>`).join('');
  $('c-sub').textContent = money(m.subtotal);
  $('c-disc').textContent = '- ' + money(m.discount);
  $('c-disc-row').style.display = m.discount > 0 ? '' : 'none';
  $('c-total').textContent = money(m.total);
  $('c-save').textContent = m.savings > 0 ? `You save ${money(m.savings)} today 🎉` : '';
  $('c-cust').textContent = m.customer ? `Welcome back, ${m.customer}!` : '';
  const n = m.items.length;
  $('c-count').textContent = `${n} item${n === 1 ? '' : 's'}`;
  show('cart');
}

function renderPaid(m) {
  $('p-total').textContent = money(m.total);
  $('p-cash').textContent = money(m.cash);
  $('p-change').textContent = money(m.change);
  $('p-cash-row').style.display = m.cash > 0 ? '' : 'none';
  $('p-change-row').style.display = m.cash > 0 ? '' : 'none';
  paidUntil = Date.now() + 8000;
  show('paid');
  setTimeout(() => { if (Date.now() >= paidUntil) show('welcome'); }, 8100);
}

function renderQr(m) {
  if (typeof qrcode !== 'function') return;
  const q = qrcode(0, 'M');
  q.addData(m.payload);
  q.make();
  $('qr-code').innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  $('qr-amount').textContent = money(m.amount);
  show('qr');
}

function renderStore(m) {
  if (m.store) $('w-store').textContent = m.store;
  if (m.welcome) $('w-msg').textContent = m.welcome;
}

if ('BroadcastChannel' in window) {
  const ch = new BroadcastChannel('jilmart-display');
  ch.onmessage = e => {
    const m = e.data || {};
    renderStore(m);
    if (m.type === 'cart') renderCart(m);
    if (m.type === 'paid') renderPaid(m);
    if (m.type === 'qr') renderQr(m);
  };
  ch.postMessage({ type: 'hello' });   // ask the till for the current cart
}

const tick = () => { $('clock').textContent = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }); };
tick();
setInterval(tick, 10000);
