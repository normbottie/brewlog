/* Brewlog service worker — app shell cached. Google map tiles are never cached (Google's terms). */

const VERSION = 'brewlog-v20';
const SHELL = `${VERSION}-shell`;

const SHELL_FILES = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/idb.js',
  './js/search.js',
  './js/store.js',
  './js/supabase.js',
  './js/imaging.js',
  './js/radar.js',
  './js/ui.js',
  './js/seed.js',
  './js/places.js',
  './js/cluster.js',
  './js/gmap.js',
  './js/card.js',
  './js/auth.js',
  './js/config.js',
  './js/views/beans.js',
  './js/views/bean-detail.js',
  './js/views/bean-edit.js',
  './js/views/cafes.js',
  './js/views/cafe-detail.js',
  './js/views/brew-detail.js',
  './js/views/brew-sheet.js',
  './js/views/shot-chart.js',
  './js/views/roaster.js',
  './js/views/settings.js',
  './js/views/lock.js',
  './js/views/onboard.js',
  './assets/style-reference.jpg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-180.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL)
      // cache: 'reload' so the install doesn't copy stale files from the HTTP cache
      .then(c => c.addAll(SHELL_FILES.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // never cache API traffic
  if (/supabase\.co|googleapis\.com|gstatic\.com|google\.com|api\.openai\.com|nominatim|overpass/.test(url.hostname)) return;

  if (url.origin !== location.origin) return;

  // the Brewlog server's API and Cloudflare's login: never cache, never intercept
  if (/^\/(rest|storage|auth|functions)\/v1\/|^\/cdn-cgi\//.test(url.pathname)) return;

  // app shell: network-first so updates land, falling back to cache offline
  /* Straight to the server, past the browser's HTTP cache: iOS Safari kept
     serving a stale styles.css from it without revalidating. (Navigations
     can't take a RequestInit, and the server sends no-store for pages anyway.) */
  const fresh = request.mode === 'navigate' ? fetch(request) : fetch(request, { cache: 'no-store' });
  e.respondWith(
    fresh
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SHELL).then(c => c.put(request, copy));
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(request);
        if (hit) return hit;
        if (request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      })
  );
});

