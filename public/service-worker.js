/* EBCC Field Assistant — service worker
 * Offline-first app shell. Never caches /api/ or /.auth/ (identity + data must be live).
 * Bump CACHE_VERSION on any shell change to force clients to refresh.
 */
const CACHE_VERSION = 'ebcc-shell-v181';
const LINK_CACHE = 'ebcc-link';   // the job a tapped notification is about, until the page opens it
const SHELL = [
  '/',
  '/index.html',
  '/login.html',
  '/app-sync.js',
  '/job-map.js',
  '/manifest.webmanifest',
  '/assets/inter/InterVariable.woff2',
  '/icons/logo.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION && k !== LINK_CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never intercept auth or API — always go to network.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.auth/')) return;

  // Navigations: network-first, fall back to cached shell (offline).
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Static assets: stale-while-revalidate — serve from cache instantly for speed,
  // but always refresh the cached copy in the background so the next load is
  // current. Cached-forever assets never go permanently stale this way.
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req).then((res) => {
        if (url.origin === self.location.origin && res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});

// Phone notifications (api/shared/push.js sends them): { title, body, job?, tag? }.
self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data.json(); } catch (e) {}
  event.waitUntil(self.registration.showNotification(m.title || 'EBCC Field Assistant', {
    body: m.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: m.tag || undefined, data: { job: m.job || '' },
  }));
});

// A tap opens the job. An app that is already open is brought forward and told, rather
// than reloaded, so a half-filled form is not lost. The job is also left in a cache: on an
// iPhone a message to a page that was asleep can go missing.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const job = (event.notification.data && event.notification.data.job) || '';
  event.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (!open) return self.clients.openWindow(job ? '/?job=' + encodeURIComponent(job) : '/');
    if (job) await (await caches.open(LINK_CACHE)).put('/open-job', new Response(JSON.stringify({ code: job, at: Date.now() })));
    try { await open.focus(); } catch (e) {}
    open.postMessage({ type: 'open-job' });
  })());
});
