/* Offline Reviewer — service worker.
   Only runs when the folder is served over http(s) (or localhost); never on file://.
   Bump VERSION whenever any file in ASSETS changes, so installed copies update. */
const VERSION = 'v3';
const CACHE = 'reviewer-' + VERSION;
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './styles.css',
  './manifest.webmanifest',
  './fonts/plus-jakarta-sans-latin.woff2',
  './fonts/space-grotesk-latin.woff2',
  './fonts/geist-mono-latin.woff2',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

// Install: download a complete, fresh copy of the app shell.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

// Activate: drop caches from older versions, then take over open pages.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('reviewer-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Fetch: cache-first for the app's own files. Opening the app (/, /index.html)
// always gets the cached shell, so it starts instantly with no connection.
// Anything else (other origins, files not in the shell) goes to the network.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const scopePath = new URL(self.registration.scope).pathname;
  const isShellNav = req.mode === 'navigate' && (url.pathname === scopePath || url.pathname === scopePath + 'index.html');
  if (isShellNav) {
    event.respondWith(caches.match('./index.html', { cacheName: CACHE }).then((hit) => hit || fetch(req)));
    return;
  }
  event.respondWith(
    // caches.match never creates a cache (caches.open would re-create an old one mid-update).
    caches.match(req, { cacheName: CACHE, ignoreSearch: true }).then((hit) => hit || fetch(req))
  );
});
