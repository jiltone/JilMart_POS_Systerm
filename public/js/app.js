/* ── JilMart POS — Shared Utilities ────────────────────────────────────────── */
'use strict';

const App = (() => {
  // ── Currency formatter ────────────────────────────────────────────────────
  function fmt(amount) {
    const n = parseFloat(amount) || 0;
    return 'LKR ' + n.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // ── Date/time helpers ─────────────────────────────────────────────────────
  // The server stores UTC as "YYYY-MM-DD HH:MM:SS" (no zone) — mark it as UTC
  // so it shows in Sri Lanka time.
  function toDate(d) {
    if (!d) return new Date();
    if (typeof d === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(d)) return new Date(d.replace(' ', 'T') + 'Z');
    return new Date(d);
  }
  function fmtDate(d) {
    return toDate(d).toLocaleDateString('en-GB', { day:'2-digit', month:'2-digit', year:'numeric' });
  }
  function fmtTime(d) {
    return toDate(d).toLocaleTimeString('en-US', { hour:'2-digit', minute:'2-digit', hour12: true });
  }
  function fmtDateTime(d) { return fmtDate(d) + '  ' + fmtTime(d); }
  function isoDate(dt) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
  function todayISO() { return isoDate(new Date()); }

  // ── API wrapper ───────────────────────────────────────────────────────────
  // Requests wait until someone has logged in, then carry the session token.
  let _authResolve;
  const authReady = new Promise(r => { _authResolve = r; });
  const getToken  = () => sessionStorage.getItem('jm_token');
  if (getToken()) _authResolve();

  async function request(method, url, body) {
    if (!url.startsWith('/api/auth/')) await authReady;
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (getToken()) headers['Authorization'] = 'Bearer ' + getToken();
    let r;
    try {
      r = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
      setOnline(false);
      const err = new Error('Server not reachable — working offline');
      err.offline = true; err.status = 0; err.data = {};
      throw err;
    }
    setOnline(true);
    let data = null;
    try { data = await r.json(); } catch {}
    if (r.status === 401 && !url.startsWith('/api/auth/login')) {
      clearSession();
      window.location.reload();
      return new Promise(() => {});
    }
    if (!r.ok) {
      const err = new Error((data && data.error) || r.statusText);
      err.status = r.status;
      err.data   = data || {};
      throw err;
    }
    return data;
  }
  // ── Online / offline state ────────────────────────────────────────────────
  // `events` carries 'online-change' plus the server's live updates
  // ('stock', 'catalog', 'quickkeys', 'settings', 'sale').
  const events = new EventTarget();
  let online = true, probe = null;
  function setOnline(v) {
    if (v === online) return;
    online = v;
    events.dispatchEvent(new CustomEvent('online-change', { detail: v }));
    if (!v && !probe) {
      probe = setInterval(async () => {
        try {
          const r = await fetch('/api/health', { cache: 'no-store' });
          if (r.ok) { clearInterval(probe); probe = null; setOnline(true); }
        } catch {}
      }, 5000);
    }
  }
  const isOnline = () => online;
  function on(type, fn) { events.addEventListener(type, e => fn(e.detail)); }

  // ── Live updates from the server (Server-Sent Events) ─────────────────────
  let es = null;
  function connectEvents() {
    if (es || !getToken() || typeof EventSource === 'undefined') return;
    es = new EventSource('/api/events?token=' + encodeURIComponent(getToken()));
    es.onopen = () => setOnline(true);
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        // Refused (e.g. session expired): check the session, then try again
        es = null;
        api.get('/api/auth/me').catch(() => {}).finally(() => setTimeout(connectEvents, 5000));
      } else {
        setOnline(false);
      }
    };
    for (const t of ['stock', 'catalog', 'quickkeys', 'settings', 'sale', 'promotions']) {
      es.addEventListener(t, ev => {
        if (t === 'settings') _settings = null;
        let d = null; try { d = JSON.parse(ev.data); } catch {}
        events.dispatchEvent(new CustomEvent(t, { detail: d }));
      });
    }
  }
  authReady.then(connectEvents);

  // Cache the app so a till can reload its page even if the server is down.
  // Browsers only allow this on localhost/HTTPS, or via the till launcher.
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const api = {
    get:  url       => request('GET', url),
    post: (url, b)  => request('POST', url, b ?? {}),
    put:  (url, b)  => request('PUT', url, b ?? {}),
    del:  url       => request('DELETE', url),
  };

  // ── Toast notifications ───────────────────────────────────────────────────
  let toastContainer;
  function ensureToastContainer() {
    if (!toastContainer) {
      toastContainer = document.createElement('div');
      toastContainer.className = 'toast-container';
      document.body.appendChild(toastContainer);
    }
  }
  const ICONS = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  function toast(msg, type = 'success', duration = 3000) {
    ensureToastContainer();
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${ICONS[type]||'💬'}</span><span class="toast-msg">${msg}</span>`;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.animation = 'toast-out .3s ease forwards';
      setTimeout(() => el.remove(), 300);
    }, duration);
  }

  // ── Modal helpers ─────────────────────────────────────────────────────────
  function openModal(id) {
    const el = document.getElementById(id);
    if (el) { el.classList.add('show'); document.body.style.overflow = 'hidden'; }
  }
  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) { el.classList.remove('show'); document.body.style.overflow = ''; }
  }
  function closeAllModals() {
    document.querySelectorAll('.modal-backdrop.show').forEach(m => {
      m.classList.remove('show');
    });
    document.body.style.overflow = '';
  }

  // ── Auth ──────────────────────────────────────────────────────────────────
  let _cashier = null;
  function getCashier() {
    if (!_cashier) {
      try { _cashier = JSON.parse(sessionStorage.getItem('jm_cashier') || 'null'); } catch {}
    }
    return _cashier;
  }
  function setSession(token, c) {
    _cashier = c;
    sessionStorage.setItem('jm_token', token);
    sessionStorage.setItem('jm_cashier', JSON.stringify(c));
    _authResolve();
  }
  function clearSession() {
    _cashier = null;
    sessionStorage.removeItem('jm_token');
    sessionStorage.removeItem('jm_cashier');
  }
  async function logout() {
    try { await api.post('/api/auth/logout'); } catch {}
    clearSession();
    window.location.reload();
  }

  // ── Roles: admin > supervisor > cashier ──────────────────────────────────
  const RANK = { cashier: 1, supervisor: 2, admin: 3 };
  function can(minRole) {
    const c = getCashier();
    return !!c && (RANK[c.role] || 0) >= RANK[minRole];
  }

  // ── Supervisor approval (manager override) ────────────────────────────────
  // Shows a PIN prompt for a supervisor/admin. Resolves {approver_id, approver_pin}
  // or null if cancelled.
  async function askApproval(message, errorText = '') {
    let box = document.getElementById('modal-approval');
    if (!box) {
      box = document.createElement('div');
      box.className = 'modal-backdrop';
      box.id = 'modal-approval';
      box.style.zIndex = 2000;
      box.innerHTML = `
        <div class="modal modal-sm">
          <div class="modal-header"><div class="modal-title">🔐 Supervisor Approval</div></div>
          <div class="modal-body">
            <p id="approval-msg" style="font-size:13px;margin-bottom:12px"></p>
            <div class="form-group mb-12">
              <label class="form-label">Supervisor</label>
              <select class="form-select" id="approval-user"></select>
            </div>
            <div class="form-group">
              <label class="form-label">PIN</label>
              <input type="password" class="form-input" id="approval-pin" maxlength="4" inputmode="numeric" autocomplete="off">
            </div>
            <div class="pin-error" id="approval-error" style="margin-top:8px"></div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" id="approval-cancel">Cancel</button>
            <button class="btn btn-primary" id="approval-ok">Approve</button>
          </div>
        </div>`;
      document.body.appendChild(box);
    }
    const users = (await api.get('/api/auth/users')).filter(u => u.role !== 'cashier');
    box.querySelector('#approval-user').innerHTML =
      users.map(u => `<option value="${u.id}">${esc(u.name)} (${u.role})</option>`).join('');
    box.querySelector('#approval-msg').textContent = message;
    box.querySelector('#approval-error').textContent = errorText;
    const pin = box.querySelector('#approval-pin');
    pin.value = '';
    box.classList.add('show');
    setTimeout(() => pin.focus(), 100);

    return new Promise(resolve => {
      const done = val => {
        box.classList.remove('show');
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        pin.removeEventListener('keydown', onKey);
        resolve(val);
      };
      const ok = box.querySelector('#approval-ok'), cancel = box.querySelector('#approval-cancel');
      const onOk = () => done({ approver_id: Number(box.querySelector('#approval-user').value), approver_pin: pin.value });
      const onCancel = () => done(null);
      const onKey = e => { if (e.key === 'Enter') onOk(); if (e.key === 'Escape') onCancel(); e.stopPropagation(); };
      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      pin.addEventListener('keydown', onKey);
    });
  }

  // Runs fn(approval); if the server says a supervisor must approve, asks for
  // a supervisor PIN and retries. Returns fn's result, or null if cancelled.
  async function withApproval(message, fn) {
    let approval = {}, errorText = '';
    for (;;) {
      try { return await fn(approval); }
      catch (e) {
        if (!e.data || !e.data.needs_approval) throw e;
        if (approval.approver_id) errorText = e.message;
        approval = await askApproval(message, errorText);
        if (!approval) return null;
      }
    }
  }

  // ── Store settings cache ──────────────────────────────────────────────────
  let _settings = null;
  async function getSettings() {
    if (_settings) return _settings;
    _settings = await api.get('/api/inventory/settings');
    return _settings;
  }

  // ── Sidebar toggle ────────────────────────────────────────────────────────
  function initSidebarToggle() {
    const layout  = document.querySelector('.app-layout');
    const btn     = document.getElementById('sidebar-toggle');
    const stored  = localStorage.getItem('jm_sidebar');
    if (stored === 'collapsed' && layout) layout.classList.add('sidebar-collapsed');
    if (btn && layout) {
      btn.addEventListener('click', () => {
        layout.classList.toggle('sidebar-collapsed');
        localStorage.setItem('jm_sidebar', layout.classList.contains('sidebar-collapsed') ? 'collapsed' : 'open');
      });
    }
  }

  // ── Clock ─────────────────────────────────────────────────────────────────
  function startClock(elId) {
    const el = document.getElementById(elId);
    if (!el) return;
    const tick = () => { el.textContent = fmtTime(); };
    tick();
    setInterval(tick, 1000);
  }

  // ── Confirm dialog ────────────────────────────────────────────────────────
  function confirm(msg) { return window.confirm(msg); }

  // ── Escape HTML ───────────────────────────────────────────────────────────
  function esc(s) {
    return String(s||'')
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;');
  }

  // ── Debounce ──────────────────────────────────────────────────────────────
  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  return { fmt, toDate, fmtDate, fmtTime, fmtDateTime, isoDate, todayISO, api, toast, openModal, closeModal,
           closeAllModals, getCashier, setSession, logout, can, askApproval, withApproval,
           authReady, isOnline, on, getSettings, initSidebarToggle, startClock, confirm, esc, debounce };
})();

// ── Login overlay (shared by all pages) ──────────────────────────────────────
(function initLogin() {
  const overlay = document.getElementById('login-overlay');
  if (!overlay) return;

  const cashier = App.getCashier();
  if (cashier) {
    overlay.classList.add('hidden');
    updateCashierUI(cashier);
    return;
  }

  // Load cashiers list
  let selectedCashier = null;
  let pinBuffer = '';
  let loginStep = 'select'; // 'select' | 'pin'

  const listEl    = document.getElementById('cashier-list');
  const stepSelect= document.getElementById('login-step-select');
  const stepPin   = document.getElementById('login-step-pin');
  const pinDots   = document.querySelectorAll('.pin-dot');
  const pinError  = document.getElementById('pin-error');
  const selName   = document.getElementById('selected-cashier-name');

  App.api.get('/api/auth/users').then(cashiers => {
    listEl.innerHTML = cashiers.map(c => `
      <div class="cashier-select-item" data-id="${c.id}" data-name="${App.esc(c.name)}" data-role="${c.role}">
        <div class="csi-avatar">${c.name[0].toUpperCase()}</div>
        <div><div class="csi-name">${App.esc(c.name)}</div><div class="csi-role">${c.role}</div></div>
      </div>`).join('');

    listEl.querySelectorAll('.cashier-select-item').forEach(item => {
      item.addEventListener('click', () => {
        listEl.querySelectorAll('.cashier-select-item').forEach(i => i.classList.remove('selected'));
        item.classList.add('selected');
        selectedCashier = { id: parseInt(item.dataset.id), name: item.dataset.name, role: item.dataset.role };
        selName.textContent = selectedCashier.name;
        stepSelect.style.display = 'none';
        stepPin.style.display = 'block';
        pinBuffer = '';
        updateDots();
        pinError.textContent = '';
      });
    });
  }).catch(() => { App.toast('Could not load cashiers', 'error'); });

  function updateDots() {
    pinDots.forEach((d, i) => d.classList.toggle('filled', i < pinBuffer.length));
  }

  document.querySelectorAll('.pin-key[data-val]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (pinBuffer.length >= 6) return;
      pinBuffer += btn.dataset.val;
      updateDots();
      pinError.textContent = '';
      if (pinBuffer.length >= 4) attemptLogin();
    });
  });

  document.getElementById('pin-delete')?.addEventListener('click', () => {
    pinBuffer = pinBuffer.slice(0, -1);
    updateDots();
  });
  document.getElementById('pin-clear')?.addEventListener('click', () => {
    pinBuffer = '';
    updateDots();
  });
  document.getElementById('back-to-select')?.addEventListener('click', () => {
    stepSelect.style.display = 'block';
    stepPin.style.display = 'none';
    pinBuffer = '';
    updateDots();
  });

  let loggingIn = false;
  async function attemptLogin() {
    if (loggingIn || !selectedCashier) return;
    loggingIn = true;
    try {
      const { token, user } = await App.api.post('/api/auth/login', { cashier_id: selectedCashier.id, pin: pinBuffer });
      App.setSession(token, user);
      overlay.style.transition = 'opacity .4s';
      overlay.classList.add('hidden');
      updateCashierUI(user);
    } catch (e) {
      pinError.textContent = e.status === 429 ? e.message : 'Incorrect PIN. Try again.';
      pinBuffer = '';
      updateDots();
      const box = document.querySelector('.login-box');
      box.style.animation = 'none';
      box.offsetHeight;
      box.style.animation = 'shake .3s ease';
    } finally {
      loggingIn = false;
    }
  }

  // Keyboard support for PIN
  document.addEventListener('keydown', e => {
    if (overlay.classList.contains('hidden')) return;
    if (loginStep === 'pin' || stepPin.style.display !== 'none') {
      if (e.key >= '0' && e.key <= '9' && pinBuffer.length < 6) {
        pinBuffer += e.key;
        updateDots();
        if (pinBuffer.length >= 4) attemptLogin();
      } else if (e.key === 'Backspace') {
        pinBuffer = pinBuffer.slice(0, -1);
        updateDots();
      }
    }
  });
})();

function updateCashierUI(cashier) {
  // Hide pages this role can't use, and send them back to checkout if they open one
  const NEEDS = { '/reports': 'supervisor', '/settings': 'admin', '/promotions': 'supervisor',
                  '/purchasing': 'supervisor', '/customers': 'supervisor', '/insights': 'supervisor',
                  '/owner': 'supervisor' };
  for (const [href, role] of Object.entries(NEEDS)) {
    if (!App.can(role)) document.querySelectorAll(`.sidebar-nav a[href="${href}"]`).forEach(a => a.style.display = 'none');
  }
  if (NEEDS[location.pathname] && !App.can(NEEDS[location.pathname])) { location.href = '/'; return; }
  document.querySelectorAll('.cashier-name-display').forEach(el => el.textContent = cashier.name);
  document.querySelectorAll('.cashier-role-display').forEach(el => el.textContent = cashier.role);
  document.querySelectorAll('.cashier-avatar-display').forEach(el => el.textContent = cashier.name[0].toUpperCase());
  document.querySelectorAll('#logout-btn').forEach(btn => btn.addEventListener('click', App.logout));
}

// ── Shake keyframe ────────────────────────────────────────────────────────────
const shakeStyle = document.createElement('style');
shakeStyle.textContent = `@keyframes shake {
  0%,100%{transform:translateX(0)} 20%{transform:translateX(-8px)} 40%{transform:translateX(8px)}
  60%{transform:translateX(-5px)} 80%{transform:translateX(5px)} }`;
document.head.appendChild(shakeStyle);
