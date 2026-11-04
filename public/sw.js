/* ── JilMart POS — Service worker ──────────────────────────────────────────────
   Keeps a copy of the app's pages, styles and scripts so a till can still open
   (or reload) the POS when the server can't be reached. Always tries the
   network first, so updates show up as soon as the server is back.
   API calls are never cached — offline sales go through the outbox instead.
   ─────────────────────────────────────────────────────────────────────────── */
const CACHE = 'jilmart-v4';
const SHELL = [
  '/', '/inventory', '/reports', '/settings', '/display', '/customers', '/promotions', '/purchasing', '/insights', '/owner',
  '/css/main.css',
  '/js/app.js', '/js/pricing.js', '/js/printer.js', '/js/offline.js', '/js/checkout.js',
  '/js/customers.js', '/js/promotions.js', '/js/purchasing.js', '/js/insights.js', '/js/owner.js',
  '/js/lankaqr.js', '/vendor/qrcode.js',
  '/js/inventory.js', '/js/reports.js', '/js/settings.js', '/js/display.js',
  '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('.bat')) return;

  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true })
          .then(hit => hit || (req.mode === 'navigate' ? caches.match('/') : Response.error()))
      )
  );
});
