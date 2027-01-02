/* Brewlog service worker — app shell cached. Google map tiles are never cached (Google's terms).

   The app files are served from the cache, so a launch doesn't wait on the
   network at all. Each launch (and each return to the foreground) then fetches
   the whole shell again in the background; only when every file has arrived is
   the cache swapped over, so a page never loads half old, half new modules.
   If anything changed, open pages are told and offer a reload.

   A launch, though, should open on the newest version, not on the old one
   with an "updated" pill: it first asks the server which version is current
   (about a second at most), and if that's newer, waits for the new files
   before showing the page. Offline or slow, it opens the saved copy as before. */

const VERSION = 'brewlog-v78';   // js/version.js says the same: a test holds them together
const SHELL = `${VERSION}-shell`;

const SHELL_FILES = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/version.js',
  './js/boot.js',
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
  './js/views/visit-sheet.js',
  './js/views/feed.js',
  './js/feed.js',
  './js/push.js',
  './js/views/shot-chart.js',
  './js/views/roaster.js',
  './js/views/settings.js',
  './js/views/lock.js',
  './js/views/onboard.js',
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

const SHELL_PATHS = new Set(SHELL_FILES.map(u => new URL(u, self.registration.scope).pathname));

/* Cloudflare rewrites HTML on the way out (Rocket Loader stamps a fresh random
   token into every response, and may add its own <script> tags), so the page
   never comes back byte-identical. Compare it with those parts taken out, or
   every launch looks like an update. */
const HTML_RE = /(\/|\.html)$/;
function comparable(u, buf) {
  if (!HTML_RE.test(u)) return buf;
  const text = new TextDecoder().decode(buf)
    .replace(/<script\b[^>]*\/cdn-cgi\/[^>]*>\s*<\/script>/gi, '')
    .replace(/<script\b[^>]*>[^<]*__CF\$cv\$params[^<]*<\/script>/g, '')
    .replace(/((?:type|data-cf-settings)=["'])[0-9a-f]{16,}-/gi, '$1');
  return new TextEncoder().encode(text).buffer;
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/* Fetch every shell file fresh; swap the cache only if all of them came back
   from our own server (an expired Access session answers with a redirect to
   Cloudflare's login, which must not end up in the cache). */
let refreshing = null;
let lastRefresh = 0;
function refreshShell({ force = false } = {}) {
  if (refreshing) return refreshing;
  if (!force && Date.now() - lastRefresh < 20000) return Promise.resolve();
  lastRefresh = Date.now();
  refreshing = (async () => {
    const fresh = await Promise.all(SHELL_FILES.map(async (u) => {
      const res = await fetch(u, { cache: 'no-store', redirect: 'manual' });
      if (!res.ok || res.type !== 'basic' || res.redirected) throw new Error(`refresh ${u}: ${res.status}`);
      return [u, res, await res.clone().arrayBuffer()];
    }));
    const cache = await caches.open(SHELL);
    let changed = false;
    for (const [u, , buf] of fresh) {
      const old = await cache.match(u);
      if (!old || !sameBytes(comparable(u, buf), comparable(u, await old.arrayBuffer()))) { changed = true; break; }
    }
    if (!changed) return;
    await Promise.all(fresh.map(([u, res]) => cache.put(u, res)));
    const vBuf = fresh.find(([u]) => u === './js/version.js')?.[2];
    const version = vBuf ? versionIn(new TextDecoder().decode(vBuf)) : null;
    // look for a new sw.js now too, so both changes land before the reload
    self.registration.update().catch(() => {});
    const pages = await self.clients.matchAll({ type: 'window' });
    pages.forEach(c => c.postMessage({ type: 'brewlog:updated', version }));
  })().catch(() => {}).finally(() => { refreshing = null; });
  return refreshing;
}

self.addEventListener('message', (e) => {
  if (e.data?.type === 'brewlog:check') e.waitUntil(refreshShell());
  if (e.data?.type === 'brewlog:version') e.ports[0]?.postMessage(VERSION);
});

const versionIn = (text) => /BREWLOG_VERSION\s*=\s*'([^']+)'/.exec(text)?.[1] || null;
const wait = (ms) => new Promise(r => setTimeout(r, ms));
/** Does the saved copy already hold that version (a refresh brought it in)? */
async function cachedIs(v) {
  const hit = await caches.match('./js/version.js');
  return !!hit && versionIn(await hit.text()) === v;
}
/** The version the server has now, or null when it can't say quickly. */
async function serverVersion() {
  try {
    const res = await fetch('./js/version.js', { cache: 'no-store', redirect: 'manual' });
    if (!res.ok || res.type !== 'basic' || res.redirected) return null;
    return versionIn(await res.text());
  } catch { return null; }
}

/* Network-first, for anything outside the shell list. */
function networkFirst(request) {
  /* Straight to the server, past the browser's HTTP cache: iOS Safari kept
     serving a stale styles.css from it without revalidating. (Navigations
     can't take a RequestInit, and the server sends no-store for pages anyway.) */
  const fresh = request.mode === 'navigate' ? fetch(request) : fetch(request, { cache: 'no-store' });
  return fresh
    .then((res) => {
      if (res.ok && !res.redirected) {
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
    });
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // never cache API traffic
  if (/supabase\.co|googleapis\.com|gstatic\.com|google\.com|api\.openai\.com|nominatim|overpass/.test(url.hostname)) return;

  if (url.origin !== location.origin) return;

  // the Brewlog server's API and Cloudflare's login: never cache, never intercept
  if (/^\/(rest|storage|auth|functions)\/v1\/|^\/cdn-cgi\//.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    /* Signing in is "load the page through Cloudflare's login" (?signin=…):
       that one must really reach the network. */
    if (url.search || !SHELL_PATHS.has(url.pathname)) { e.respondWith(networkFirst(request)); return; }
    e.waitUntil(refreshShell());
    e.respondWith((async () => {
      const now = await Promise.race([serverVersion(), wait(1200).then(() => null)]);
      if (now && now !== VERSION && !(await cachedIs(now))) {
        // a new version: fetch it (even if a refresh just ran) and open on it
        const got = refreshShell({ force: true });
        e.waitUntil(got);
        await Promise.race([got, wait(4000)]);
      }
      return (await caches.match(request)) || networkFirst(request);
    })());
    return;
  }

  if (SHELL_PATHS.has(url.pathname) && !url.search) {
    e.respondWith(caches.match(request).then(hit => hit || networkFirst(request)));
    return;
  }

  e.respondWith(networkFirst(request));
});

/* Someone hearted what you logged (server/push.mjs). */
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Brewlog', {
    body: d.body || '', tag: d.tag || undefined, icon: './icons/icon-192.png', badge: './icons/icon-192.png',
    data: { url: d.url || '#/feed' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.url) || '#/feed';
  const target = new URL(self.registration.scope);
  target.hash = hash;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) {
      if ('navigate' in c && c.url.startsWith(self.registration.scope)) {
        return c.focus().then(() => c.navigate(target.href)).catch(() => c.focus());
      }
    }
    return self.clients.openWindow(target.href);
  }));
});
