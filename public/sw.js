// Service worker: caches the app shell so it opens instantly and works on flaky connections.
// API calls always go to the network (data must be fresh).
const CACHE = 'pgm-v10';
const SHELL = ['/', '/index.html', '/styles.css', '/js/core.js', '/js/owner.js', '/js/owner2.js', '/js/guest.js', '/js/listing.js', '/manifest.json', '/icons/icon-192.png', '/fonts/jakarta-400.woff2', '/fonts/jakarta-500.woff2', '/fonts/jakarta-600.woff2', '/fonts/jakarta-700.woff2', '/fonts/jakarta-ext-500.woff2'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // network first, fall back to cache when offline
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/index.html'))));
});
