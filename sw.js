const CACHE = 'm4-alex-v3';
// index.html loads style.css and app.js with ?v=N: bump it there on every change,
// so a phone never mixes a new page with old files.
const SHELL = [
  './', './index.html', './style.css', './app.js', './manifest.webmanifest',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so the offline copy is the latest.
  const fresh = SHELL.map((url) => new Request(url, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // API calls: always network
  if (e.request.method !== 'GET') return;
  // Network first for the app shell, so updates show up; cache as offline fallback.
  // cache: 'no-cache' asks the server every time (GitHub Pages lets browsers keep
  // files for 10 min), so the page and app.js can't come from different versions.
  e.respondWith(
    fetch(url.href, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
