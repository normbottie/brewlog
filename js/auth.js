/* Sign-in through Cloudflare Access.

   The whole site sits behind a Cloudflare Access application, so by the time
   this page loads online, Cloudflare has already checked who you are (it
   emails a one-time code). The API reads that identity from the request; this
   module only asks the server "who am I?" and remembers the answer so the app
   still knows offline.

   When the Access session runs out, API calls come back as a redirect to the
   Cloudflare login page instead of data. That flips the app to "signed out";
   signing back in is just reloading the page, which sends you through
   Cloudflare's login and straight back. */

const LS_SESSION = 'brewlog.auth.session';

let session = null;      // { user: { id, email } }
const listeners = new Set();

export function onAuthChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { listeners.forEach(fn => { try { fn(session); } catch {} }); }

function load() {
  try {
    const raw = localStorage.getItem(LS_SESSION);
    session = raw ? JSON.parse(raw) : null;
    if (!session?.user?.id) session = null;
  } catch { session = null; }
  return session;
}

function store(next) {
  const same = JSON.stringify(next) === JSON.stringify(session);
  session = next;
  try {
    if (next) localStorage.setItem(LS_SESSION, JSON.stringify(next));
    else localStorage.removeItem(LS_SESSION);
  } catch {}
  if (!same) emit();
}

load();

export function currentUser() { return session?.user || null; }
export function isSignedIn() { return !!session?.user?.id; }
export function userId() { return session?.user?.id || null; }

/** Kept for callers; there is no redirect allow-list to configure any more. */
export function redirectURL() { return location.origin + location.pathname; }

/** Mark the Access session as gone (called when the API answers with a login redirect). */
export function sessionExpired() { if (session) store(null); }

/** Ask the server who we are. Network trouble leaves the cached identity alone. */
export async function refreshUser() {
  let res;
  try {
    res = await fetch('/auth/v1/user', { redirect: 'manual', cache: 'no-store' });
  } catch { return session; }
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) {
    sessionExpired();
    return null;
  }
  if (!res.ok) return session;
  try {
    const u = await res.json();
    if (u?.id) store({ user: { id: u.id, email: u.email || '' } });
  } catch {}
  return session;
}

/** Signing in = loading the page again through Cloudflare's login. */
export async function signIn() {
  location.assign(location.pathname + '?signin=' + Date.now().toString(36) + '#/settings');
  return '';
}

export async function verifyCode() {
  throw new Error('Sign-in codes are handled by the Cloudflare login page now');
}

export async function signOut() {
  store(null);
  location.assign('/cdn-cgi/access/logout');
}

/** Old magic-link callbacks no longer exist; tidy the address bar if one lingers. */
export async function captureSession() {
  const q = new URLSearchParams(location.search);
  if (q.has('signin') || q.has('fresh')) {   // ?fresh= is the update pill's fresh load (app.js)
    history.replaceState(null, '', location.pathname + location.hash);
  }
  await refreshUser();
  return false;
}

/* Requests authenticate with Cloudflare's cookie, not a bearer token. */
export async function accessToken() { return null; }

async function refreshIfVisible() {
  if (document.visibilityState === 'visible') await refreshUser();
}
document.addEventListener('visibilitychange', refreshIfVisible);
window.addEventListener('online', refreshIfVisible);
