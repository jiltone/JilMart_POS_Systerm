/* ── JilMart POS — Offline selling ─────────────────────────────────────────────
   Keeps a copy of the product list on this till so scanning still works when
   the server can't be reached, and queues sales made offline ("outbox").
   Queued sales are uploaded automatically when the server is back.
   ─────────────────────────────────────────────────────────────────────────── */
'use strict';

const Offline = (() => {
  const CAT = 'jm_catalog', OUT = 'jm_outbox', FAILED = 'jm_outbox_failed', SEQ = 'jm_offline_seq';

  const load  = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

  // ── Product catalogue copy ────────────────────────────────────────────────
  let catalog = load(CAT, { at: null, products: [] });

  async function refreshCatalog() {
    const [products, packs] = await Promise.all([
      App.api.get('/api/products'),
      App.api.get('/api/products/meta/packs').catch(() => catalog.packs || []),
    ]);
    catalog = { at: new Date().toISOString(), products, packs };
    store(CAT, catalog);
  }
  const findBarcode = code => catalog.products.find(p => p.barcode === code) || null;
  const findId      = id   => catalog.products.find(p => p.id === Number(id)) || null;

  // Same rules as the server's barcode lookup: product, pack, then scale label
  function lookup(code, cfg = {}) {
    const p = findBarcode(code);
    if (p) return p;
    const pk = (catalog.packs || []).find(x => x.barcode === code);
    if (pk) {
      const prod = findId(pk.product_id);
      return prod ? { ...prod, pack: { id: pk.id, name: pk.name, qty: pk.qty, price: pk.price } } : null;
    }
    const sc = Pricing.parseScale(code, cfg);
    if (sc) {
      const prod = catalog.products.find(x => x.plu && Pricing.samePlu(x.plu, sc.plu));
      if (prod) return { ...prod, scale_qty: Pricing.scaleQty(sc, prod.retail_price) };
    }
    return null;
  }
  function search(q) {
    const s = q.trim().toLowerCase();
    return catalog.products.filter(p => p.name.toLowerCase().includes(s) || p.barcode.includes(s)).slice(0, 12);
  }
  function applyStock(rows) {
    for (const r of rows || []) { const p = findId(r.id); if (p) p.stock_quantity = r.stock_quantity; }
    store(CAT, catalog);
  }
  function takeStock(items) {
    for (const i of items) { const p = i.product_id && findId(i.product_id); if (p) p.stock_quantity -= i.quantity; }
    store(CAT, catalog);
  }

  // ── Outbox ────────────────────────────────────────────────────────────────
  const pending = () => load(OUT, []).length;
  const failed  = () => load(FAILED, []);
  let syncing = false;

  function notify() {
    window.dispatchEvent(new CustomEvent('outbox-change', { detail: { pending: pending(), failed: failed().length, syncing } }));
  }

  function queue(sale) {
    const o = load(OUT, []);
    o.push(sale);
    if (!store(OUT, o)) throw new Error('Could not save the offline sale — browser storage is full');
    notify();
  }

  // OFF-<till>-<YYMMDD>-<seq>: printed on the receipt; the server keeps it so
  // the receipt can still be found for returns after upload.
  function nextReceiptNo(till) {
    const d = App.todayISO().slice(2).replace(/-/g, '');
    const s = load(SEQ, { d: '', n: 0 });
    const n = s.d === d ? s.n + 1 : 1;
    store(SEQ, { d, n });
    const t = String(till || 'T').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'T';
    return `OFF-${t}-${d}-${String(n).padStart(3, '0')}`;
  }

  async function sync() {
    if (syncing || !App.isOnline() || !pending()) return;
    syncing = true; notify();
    try {
      while (pending()) {
        const sale = load(OUT, [])[0];
        try {
          await App.api.post('/api/transactions', sale);
        } catch (e) {
          if (e.offline) break;   // lost the connection again — try later
          // The server refused it: set it aside so it doesn't block the rest
          const f = failed(); f.push({ sale, error: e.message, at: new Date().toISOString() }); store(FAILED, f);
        }
        const o = load(OUT, []); o.shift(); store(OUT, o);
        notify();
      }
    } finally { syncing = false; notify(); }
  }

  App.authReady.then(() => {
    App.on('online-change', up => { if (up) sync(); });
    setInterval(sync, 30000);
    sync();
  });

  return { refreshCatalog, findBarcode, findId, lookup, search, applyStock, takeStock,
           queue, pending, failed, nextReceiptNo, sync, isSyncing: () => syncing, notify };
})();
