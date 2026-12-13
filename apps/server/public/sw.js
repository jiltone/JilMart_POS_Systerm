/* ── JilMart POS — Service worker ──────────────────────────────────────────────
   Keeps a copy of the app's pages, styles and scripts so a till can still open
   (or reload) the POS when the server can't be reached. Always tries the
   network first, so updates show up as soon as the server is back.
   API calls are never cached — offline sales go through the outbox instead.
   ─────────────────────────────────────────────────────────────────────────── */
const CACHE = 'jilmart-v6';
// Every screen is the one React page at /app/ (it picks the screen from the
// address), so caching that page and its files covers them all.
const SHELL = ['/app/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

// The app's files have build-specific names: read them from its page
async function appAssets() {
  try {
    const html = await (await fetch('/app/', { cache: 'no-store' })).text();
    return [...html.matchAll(/(?:src|href)="(\/app\/assets\/[^"]+)"/g)].map(m => m[1]);
  } catch { return []; }
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const urls = [...SHELL, ...await appAssets()];
    // One missing page must not stop the rest being cached
    await Promise.all(urls.map(u => cache.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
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
        if (res.ok && !res.redirected) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true })
          // Offline and never seen this page: open the checkout
          .then(hit => hit || (req.mode === 'navigate' ? caches.match('/app/') : Response.error()))
      )
  );
});
