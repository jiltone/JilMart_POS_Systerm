/* ── JilMart POS — Customers page ──────────────────────────────────────────── */
'use strict';

let customers = [], editId = null;
const $ = id => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => {
  App.initSidebarToggle();
  $('cust-q').addEventListener('input', App.debounce(load, 250));
  $('btn-add-cust').addEventListener('click', () => openCust(null));
  $('btn-save-cust').addEventListener('click', saveCust);
  $('btn-pts-adjust').addEventListener('click', adjustPoints);
  $('btn-export-cust').addEventListener('click', exportCsv);
  load();
  App.on('sale', App.debounce(load, 3000));
});

async function load() {
  try {
    const q = $('cust-q').value.trim();
    customers = await App.api.get('/api/customers' + (q ? '?q=' + encodeURIComponent(q) : '?limit=500'));
    render();
  } catch (e) { App.toast(e.message, 'error'); }
}

function render() {
  const pts = customers.reduce((s, c) => s + c.points, 0);
  $('cust-summary').textContent = `${customers.length} customers shown · ${pts.toLocaleString()} points outstanding`;
  $('cust-tbody').innerHTML = customers.length ? customers.map(c => `
    <tr${c.is_active ? '' : ' style="opacity:.5"'}>
      <td class="fw-600">${App.esc(c.name)}</td>
      <td class="mono">${App.esc(c.phone)}</td>
      <td class="text-right">⭐ ${c.points.toLocaleString()}</td>
      <td class="text-right">${c.visits}</td>
      <td class="text-right">${App.fmt(c.total_spent)}</td>
      <td style="color:var(--text-3)">${c.last_visit ? App.fmtDate(c.last_visit) : '—'}</td>
      <td class="text-center"><button class="btn btn-secondary btn-sm" onclick="openCust(${c.id})">✏️ Open</button></td>
    </tr>`).join('')
    : '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-4)">No customers found</td></tr>';
}

async function openCust(id) {
  editId = id;
  $('cust-modal-title').textContent = id ? 'Customer' : 'Add Customer';
  $('cust-extra').style.display = id ? '' : 'none';
  let c = { name: '', phone: '', email: '', notes: '', is_active: 1 };
  if (id) {
    try { c = await App.api.get(`/api/customers/${id}`); } catch (e) { App.toast(e.message, 'error'); return; }
    $('c-points').textContent = c.points.toLocaleString();
    $('c-recent').innerHTML = c.recent.length ? c.recent.map(t => `
      <tr><td class="mono" style="font-size:11px">${App.esc(t.receipt_number)}</td><td>${App.fmtDateTime(t.created_at)}</td>
        <td class="text-right">${App.fmt(t.total_amount)}</td>
        <td class="text-right">${t.points_earned ? '+' + t.points_earned : ''}${t.points_redeemed ? ' −' + t.points_redeemed : ''}</td>
        <td>${t.status === 'COMPLETED' ? '' : App.esc(t.status.replace('_', ' '))}</td></tr>`).join('')
      : '<tr><td colspan="5" style="text-align:center;padding:14px;color:var(--text-4)">No purchases yet</td></tr>';
  }
  $('c-name').value = c.name; $('c-phone').value = c.phone; $('c-email').value = c.email || '';
  $('c-notes').value = c.notes || ''; $('c-active').value = String(c.is_active);
  $('c-pts-change').value = ''; $('c-pts-reason').value = '';
  App.openModal('modal-cust');
}

async function saveCust() {
  const body = { name: $('c-name').value.trim(), phone: $('c-phone').value.trim(), email: $('c-email').value.trim(),
                 notes: $('c-notes').value.trim(), is_active: Number($('c-active').value) };
  try {
    if (editId) await App.api.put(`/api/customers/${editId}`, body);
    else await App.api.post('/api/customers', body);
    App.closeModal('modal-cust');
    App.toast('Customer saved', 'success');
    load();
  } catch (e) { App.toast(e.message, 'error', 5000); }
}

async function adjustPoints() {
  const change = Number($('c-pts-change').value);
  const reason = $('c-pts-reason').value.trim();
  if (!change || !reason) { App.toast('Enter the points and a reason', 'warning'); return; }
  try {
    const c = await App.api.post(`/api/customers/${editId}/points`, { change, reason });
    $('c-points').textContent = c.points.toLocaleString();
    $('c-pts-change').value = ''; $('c-pts-reason').value = '';
    App.toast('Points updated', 'success');
    load();
  } catch (e) { App.toast(e.message, 'error'); }
}

function exportCsv() {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Name', 'Phone', 'Email', 'Points', 'Visits', 'Total spent', 'Last visit', 'Joined'],
    ...customers.map(c => [c.name, c.phone, c.email, c.points, c.visits, c.total_spent, c.last_visit || '', c.created_at])];
  const blob = new Blob([rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `jilmart-customers-${App.todayISO()}.csv`;
  a.click();
}
