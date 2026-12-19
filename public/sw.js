/*
 * Story Architect Studio | service worker
 *
 * Keeps the app itself (HTML, scripts, styles, images) available offline.
 * It never stores studio data: /api and sign-in (/cdn-cgi) requests always go to
 * the network, and the device's saved copies live in IndexedDB under the app's
 * own rules (personal devices only).
 *
 * Updates never touch IndexedDB or localStorage, so unsent drafts and queued
 * changes survive a new version (UPGRADE_POLICY.md).
 */
const SHELL = 'sas-shell-v3';
// Change this file (or the version) and browsers install the new worker; the
// old shell cache is removed on activation.

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // The page and every asset it references, so the next start works offline.
    const res = await fetch('/', { cache: 'no-store' });
    if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
      const html = await res.clone().text();
      await cache.put('/', res);
      const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
      await Promise.all(assets.map((a) => cache.add(a).catch(() => undefined)));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== SHELL) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/api' || url.pathname.startsWith('/cdn-cgi/')) return;

  // Hashed build files never change: cache first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith((async () => {
      // ignoreVary: module scripts are requested with an Origin header, the
      // precached copies without one; the hashed file is the same either way.
      const cached = await caches.match(req, { ignoreVary: true });
      if (cached) return cached;
      const res = await fetch(req);
      if (res.ok) (await caches.open(SHELL)).put(req, res.clone());
      return res;
    })());
    return;
  }

  // Pages: always try the network (fresh app, and sign-in redirects pass
  // through untouched); fall back to the saved app shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok && res.type === 'basic' && (res.headers.get('content-type') || '').includes('text/html')) {
          (await caches.open(SHELL)).put('/', res.clone());
        }
        return res;
      } catch {
        const cached = await caches.match('/', { ignoreVary: true });
        return cached || new Response('The studio is offline and this device has no saved copy of the app yet.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    })());
  }
});
