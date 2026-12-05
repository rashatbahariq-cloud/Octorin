// Service worker: app-shell caching so the station console loads with no connection. API calls are NEVER cached or answered offline:
// authoritative data (balances, permits, approvals) must come from the server, and offline operations are queued by the app in IndexedDB.
const V = 'mrs-shell-v1';
const SHELL = ['/', '/driver/', '/css/app.css', '/js/staff.js', '/js/driver.js', '/assets/brand/logo-placeholder.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith((async () => {
    const c = await caches.open(V);
    try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }
    catch { return (await c.match(e.request, { ignoreSearch: true })) || (await c.match(u.pathname.startsWith('/driver') ? '/driver/' : '/')) || Response.error(); }
  })());
});
