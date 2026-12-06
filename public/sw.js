// Service worker: app-shell caching so the station console loads with no connection. API calls are NEVER cached or answered offline:
// authoritative data (balances, permits, approvals) must come from the server, and offline operations are queued by the app in IndexedDB.
const V = 'mrs-shell-v14';
// Every front-end module is precached so no screen (including offline work) depends on having been visited online. tests/static.test.ts keeps this list complete.
const SHELL = ['/', '/driver/', '/assets/brand/logo.png', '/assets/brand/favicon-64.png', '/assets/brand/icon-192.png', '/assets/brand/icon-512.png', '/assets/brand/apple-touch-icon.png', '/assets/brand/icon-maskable-512.png', '/css/app.css', '/driver/manifest.webmanifest', '/js/driver.js', '/js/lang/driver.js', '/js/lang/staff.js', '/js/lib/api.js', '/js/lib/i18n.js', '/js/lib/idb.js', '/js/lib/offline.js', '/js/lib/scan.js', '/js/lib/sig.js', '/js/lib/ui.js', '/js/lib/vault.js', '/js/vendor/jsQR.js', '/js/staff.js', '/js/views/admin.js', '/js/views/control.js', '/js/views/dashboard.js', '/js/views/finance.js', '/js/views/master.js', '/js/views/offlineui.js', '/js/views/reports.js', '/js/views/station.js', '/js/views/transactions.js', '/manifest.webmanifest'];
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
