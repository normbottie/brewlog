/* Router + shell. */

import { esc, icon, toast, noteRoute } from './ui.js';
import {
  queueSync, onSyncChange, syncState, loadCachedProfiles, needsOnboarding, isApproved,
} from './store.js';
import { captureSession, isSignedIn, onAuthChange } from './auth.js';

import * as Beans from './views/beans.js';
import * as BeanDetail from './views/bean-detail.js';
import * as BeanEdit from './views/bean-edit.js';
import * as Cafes from './views/cafes.js';
import * as CafeDetail from './views/cafe-detail.js';
import * as BrewDetail from './views/brew-detail.js';
import * as Roaster from './views/roaster.js';
import * as Settings from './views/settings.js';
import * as Feed from './views/feed.js';
import * as Lock from './views/lock.js';
import * as Onboard from './views/onboard.js';

const app = document.getElementById('app');
const tabbar = document.getElementById('tabbar');

const TABS = [
  { id: 'feed', label: 'Drip', route: '#/feed', icon: 'drop' },
  { id: 'beans', label: 'Beans', route: '#/beans', icon: 'bean' },
  { id: 'cafes', label: 'Cafés', route: '#/cafes', icon: 'map' },
  { id: 'settings', label: 'Settings', route: '#/settings', icon: 'gear' },
];

function renderTabs(active) {
  tabbar.innerHTML = TABS.map(t => `
    <button data-route="${t.route}" class="${t.id === active ? 'active' : ''}"
            aria-current="${t.id === active ? 'page' : 'false'}">
      ${icon(t.icon)}<span>${t.label}</span>
    </button>`).join('');
}

/* Some foldable screens put the clock, battery and camera in a column down
   one side. When iPhone reports a column that wide, the tab bar moves into
   it, standing upright under the clock. Everywhere else it stays at the bottom. */
(function sideBar() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
    'padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px)';
  document.body.appendChild(probe);
  const check = () => {
    const cs = getComputedStyle(probe);
    const l = parseFloat(cs.paddingLeft) || 0, r = parseFloat(cs.paddingRight) || 0;
    const side = Math.max(l, r) >= 80 ? (r >= l ? 'right' : 'left') : '';
    document.body.classList.toggle('side-bar', !!side);
    document.body.classList.toggle('side-bar-left', side === 'left');
  };
  check();
  addEventListener('resize', () => setTimeout(check, 60));
  addEventListener('orientationchange', () => setTimeout(check, 200));
  document.addEventListener('visibilitychange', () => setTimeout(check, 100));
  window.__checkSideBar = check;
})();

tabbar.addEventListener('click', e => {
  const b = e.target.closest('[data-route]');
  if (b) location.hash = b.dataset.route;
});

/* ------------------------------------------------------------------ */

const ROUTES = [
  [/^#\/beans\/?$/, () => ({ view: Beans, args: [], tab: 'beans' })],
  [/^#\/bean\/([^/]+)\/edit$/, m => ({ view: BeanEdit, args: [m[1]], tab: 'beans' })],
  [/^#\/bean\/([^/]+)$/, m => ({ view: BeanDetail, args: [m[1]], tab: 'beans' })],
  [/^#\/new\/?$/, () => ({ view: BeanEdit, args: [null], tab: 'beans' })],
  [/^#\/brew\/([^/]+)$/, m => ({ view: BrewDetail, args: [m[1]], tab: 'beans' })],
  [/^#\/roaster\/([^/]+)$/, m => ({ view: Roaster, args: [m[1]], tab: 'beans' })],
  [/^#\/cafes\/?$/, () => ({ view: Cafes, args: [], tab: 'cafes' })],
  [/^#\/cafe\/([^/]+)$/, m => ({ view: CafeDetail, args: [m[1]], tab: 'cafes' })],
  [/^#\/feed\/?$/, () => ({ view: Feed, args: [], tab: 'feed' })],
  [/^#\/post\/([^/]+)$/, m => ({ view: Feed, args: [decodeURIComponent(m[1])], tab: 'feed' })],
  [/^#\/settings\/?$/, () => ({ view: Settings, args: [], tab: 'settings' })],
];

let current = null;

function looksLikeAuthCallback() {
  const hash = location.hash.slice(1);
  return /(^|&)(access_token|error_description|error)=/.test(hash);
}

/* Renders are async, so two overlapping routes used to interleave: the
   newer one cleared #app while the older was still awaiting its view, and
   the older view then painted into nodes that were no longer on the page —
   a blank list. Run them strictly one at a time, and let a queued route
   drop out if a newer one has already been asked for. */
let routeChain = Promise.resolve();
let routeSeq = 0;

function route() {
  const seq = ++routeSeq;
  routeChain = routeChain
    .then(() => (seq === routeSeq ? doRoute() : null))
    .catch(err => { console.error(err); });
  return routeChain;
}

async function doRoute() {
  /* Also handle the callback here, not just on load: if the app is already
     open when the hash changes, the initial captureSession() has long since
     run and the tokens would otherwise be routed as an unknown page. */
  if (looksLikeAuthCallback()) {
    try {
      if (await captureSession()) toast('Signed in');
    } catch (err) {
      toast(err.message || 'Sign-in failed', 6000);
    }
  }

  /* The app requires an account: everything is gated behind sign-in. */
  if (!isSignedIn()) {
    if (current && current.destroy) { try { current.destroy(); } catch {} }
    current = null;
    tabbar.hidden = true;
    app.innerHTML = '';
    window.scrollTo(0, 0);
    Lock.render(app);
    window.__brewlogReady = true;
    return;
  }

  /* A brand-new account has no name and has never been asked about sharing.
     Ask once, before anything else — the answer decides how their entries
     appear to everyone else. */
  if (await needsOnboarding()) {
    if (current && current.destroy) { try { current.destroy(); } catch {} }
    current = null;
    tabbar.hidden = true;
    app.innerHTML = '';
    window.scrollTo(0, 0);
    Onboard.render(app);
    window.__brewlogReady = true;
    return;
  }

  /* Set up but not yet approved. The database already refuses them
     everyone else's data; this is so the app says why instead of just
     looking empty. */
  if (!isApproved()) {
    if (current && current.destroy) { try { current.destroy(); } catch {} }
    current = null;
    tabbar.hidden = true;
    app.innerHTML = '';
    window.scrollTo(0, 0);
    Onboard.renderPending(app);
    window.__brewlogReady = true;
    return;
  }

  tabbar.hidden = false;

  const hash = location.hash || '#/feed';
  let match = null;
  for (const [re, fn] of ROUTES) {
    const m = re.exec(hash);
    if (m) { match = fn(m); break; }
  }
  if (!match) { location.replace('#/feed'); return; }
  noteRoute(hash);

  if (current && current.destroy) { try { current.destroy(); } catch {} }
  current = null;

  renderTabs(match.tab);
  app.innerHTML = '';
  window.scrollTo(0, 0);

  try {
    const result = await match.view.render(app, ...match.args);
    current = result || null;
    window.__brewlogReady = true;   // the start-up watchdog in index.html stands down
  } catch (err) {
    console.error(err);
    window.__brewlogReady = true;
    app.innerHTML = `<div class="view"><div class="empty glass card-pad">
      <h3>Something went wrong</h3><p>${esc(err.message || err)}</p></div></div>`;
  }
}

window.addEventListener('hashchange', route);
// signing in or out swaps between the gate and the app
let authRouteTimer = null;
onAuthChange(() => {
  clearTimeout(authRouteTimer);
  authRouteTimer = setTimeout(() => { route(); queueSync(600); }, 60);
});
document.addEventListener('brewlog:navigate', e => { location.hash = e.detail; });
/* Re-render when a sync brings in new rows. Detail screens are included —
   otherwise an open bean kept showing whatever photo it had at first paint.
   Editors are deliberately excluded: a redraw would discard the edit. */
const REFRESHABLE = /^#\/(beans\/?|cafes\/?|feed\/?|bean\/[^/]+|cafe\/[^/]+|brew\/[^/]+|roaster\/[^/]+|post\/[^/]+)$/;
document.addEventListener('brewlog:data', () => {
  /* A post page only while it's waiting for a post this phone didn't have yet:
     otherwise a redraw would jump to the top and drop a comment being written. */
  if (location.hash.startsWith('#/post/') && !document.querySelector('#app [data-missing]')) return;
  if (REFRESHABLE.test(location.hash || '#/feed')) route();
});

/* Sync status, wherever a view draws one.

   This used to be a 7px dot that differed only in hue, with its explanation in
   a `title` tooltip. Colour alone is not a signal everyone can read, and iOS
   has no hover at all — so on a phone the one screen where you would notice
   trouble was the one screen that could not explain it. A failing sync now
   says so in words, states when it last tried, and says how many entries it is
   still holding. */
function relTime(ts) {
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.round(hrs / 24)} d ago`;
}

function paintSync() {
  const { status, message, at, pending } = syncState;
  const cls = status === 'on' ? 'on' : status === 'err' ? 'err' : status === 'busy' ? 'busy' : '';

  document.querySelectorAll('[data-sync-dot]').forEach(el => {
    el.className = `sync-dot ${cls}`;
    el.title = message;
  });
  document.querySelectorAll('[data-sync-label]').forEach(el => {
    el.textContent = status === 'err' ? 'Sync problem' : '';
    el.hidden = status !== 'err';
  });
  document.querySelectorAll('[data-sync-msg]').forEach(el => {
    el.textContent = message
      + (pending ? ` · ${pending} ${pending === 1 ? 'entry' : 'entries'} not uploaded` : '');
  });
  /* A status line with no timestamp, sitting above a fresher one that
     disagrees, is its own bug — say when this was from. */
  document.querySelectorAll('[data-sync-when]').forEach(el => {
    el.textContent = at ? `Last checked ${relTime(at)}` : '';
  });
}

onSyncChange(paintSync);
/* keep "2 min ago" honest without waiting for the next sync */
setInterval(paintSync, 30000);

/* ------------------------------------------------------------------ */

/* The service worker serves the app from its cache and fetches a fresh copy
   behind the scenes (see sw.js). When that copy differs, say so: the new
   version is ready and a reload (tap, or pull to refresh) picks it up. */
function showUpdated() {
  if (document.getElementById('update-pill')) return;
  const b = document.createElement('button');
  b.id = 'update-pill';
  b.type = 'button';
  b.textContent = 'Brewlog updated · Reload';
  b.addEventListener('click', reloadForUpdate);
  document.body.appendChild(b);
}

/* The page's files refresh first (sw.js swaps its cache), but a new sw.js is
   found separately; reloading before it has taken over meant it took over
   right after, and the pill came back. Fetch and wait for it first, then
   reload once. */
let updating = false;
async function reloadForUpdate() {
  if (updating) return;
  updating = true;
  const pill = document.getElementById('update-pill');
  if (pill) { pill.disabled = true; pill.textContent = 'Updating…'; }
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
    if (reg?.installing || reg?.waiting) {
      await new Promise(done => {
        navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
        setTimeout(done, 8000);
      });
    }
  } catch { /* offline or no service worker: a fresh load still helps */ }
  /* Load the page afresh from the server rather than reload(): in the
     installed iPhone app a reload while the new version takes over sometimes
     came back as a blank screen. The ?fresh= goes past the offline copy for
     the page itself and is tidied away once the app starts. */
  location.replace(`${location.pathname}?fresh=${Date.now().toString(36)}${location.hash}`);
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  /* Only when the version on screen is older than the one now saved: a
     launch that already opened on the new files (sw.js waits for them) and
     the new service worker taking over just after are not updates. */
  const mine = self.BREWLOG_VERSION;
  const workerVersion = () => new Promise((done) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => done(e.data);
    navigator.serviceWorker.controller?.postMessage({ type: 'brewlog:version' }, [ch.port2]);
    setTimeout(() => done(null), 3000);
  });
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'brewlog:updated' && (!mine || e.data.version !== mine)) showUpdated();
  });
  // a new sw.js took over a page the old one served: an update too, if its version differs
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    if (!hadController || updating) return;
    const v = await workerVersion();
    if (!mine || v !== mine) showUpdated();
  });
  /* The installed app usually resumes instead of relaunching, so also look
     for a new version whenever it comes back to the foreground. */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      navigator.serviceWorker.controller?.postMessage({ type: 'brewlog:check' });
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  });
}

/* ---- iOS first-paint viewport fix ---------------------------------
   In the installed app, iOS sometimes lays out position:fixed elements
   against a stale viewport on the first paint, leaving the tab bar
   floating above the bottom edge until something forces a relayout
   (navigating fixes it, which is the tell). Jiggle the scroll position
   and reflow the bar a few times after launch and on orientation changes,
   and reflow the bar (only) whenever the visual viewport changes.

   Installed app only, and never while a finger is down: in a Safari tab
   the toolbar shrinking and growing as you scroll resizes the visual
   viewport, and the scroll nudge yanked the page back to the top mid-scroll
   (the header "jumped"). */
(function () {
  const installed = navigator.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches;
  if (!installed) return;
  let touching = false;
  document.addEventListener('touchstart', () => { touching = true; }, { passive: true });
  document.addEventListener('touchend', () => { touching = false; }, { passive: true });
  document.addEventListener('touchcancel', () => { touching = false; }, { passive: true });

  const reflowBar = () => {
    const tb = document.getElementById('tabbar');
    if (tb) {
      const prev = tb.style.bottom;
      tb.style.bottom = '-1px';
      void tb.offsetHeight;          // force layout
      tb.style.bottom = prev;
    }
  };
  const settle = () => {
    reflowBar();
    // a scroll nudge is what actually makes iOS recompute the viewport
    if (!touching && window.scrollY === 0) {
      window.scrollTo(0, 1);
      window.scrollTo(0, 0);
    }
  };
  [150, 600, 1500].forEach(ms => setTimeout(settle, ms));
  window.addEventListener('pageshow', () => setTimeout(settle, 80));
  window.addEventListener('orientationchange', () => setTimeout(settle, 120));
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => setTimeout(reflowBar, 60));
  }

  /* It also sticks part-way up the screen after scrolling. Once things are
     still (scrolling stopped, finger up, a page drawn), check the bar sits on
     the bottom edge and put it back if it doesn't. */
  // how far the bar is from where it belongs, in px (0 when it's fine or not showing)
  const offBy = () => {
    const tb = document.getElementById('tabbar');
    if (!tb || tb.hidden || getComputedStyle(tb).visibility === 'hidden') return 0;
    if (document.body.classList.contains('side-bar')) return 0;   // standing in the side column
    const vh = window.visualViewport ? window.visualViewport.height + window.visualViewport.offsetTop : window.innerHeight;
    // where its own `bottom` puts it (on the bottom edge on phones, floating above it on wider screens)
    const want = vh - (parseFloat(getComputedStyle(tb).bottom) || 0);
    const d = want - tb.getBoundingClientRect().bottom;
    return Math.abs(d) > 6 ? d : 0;
  };
  const offBottom = () => offBy() !== 0;
  /* Each step is stronger than the last; stop as soon as the bar is back.
     None of them paint in between, so the bar never flickers. */
  const repair = () => {
    if (touching) return;
    const tb = document.getElementById('tabbar');
    if (!tb) return;
    tb.style.translate = '';         // a last-resort shift from before: check afresh without it
    if (!offBottom()) return;
    tb.style.display = 'none';
    void tb.offsetHeight;            // drop it from layout and bring it back
    tb.style.display = '';
    if (!offBottom()) return;
    tb.parentNode.insertBefore(tb, tb.nextSibling);   // re-attached: iOS builds its fixed layer anew
    void tb.offsetHeight;
    if (!offBottom()) return;
    window.scrollBy(0, 1); window.scrollBy(0, -1);
    const d = offBy();
    // iOS still has it in the wrong place: move it onto the bottom edge ourselves
    if (d) tb.style.translate = `0 ${d}px`;
  };
  let still = null;
  const soon = (ms = 160) => { clearTimeout(still); still = setTimeout(repair, ms); };
  window.addEventListener('scroll', () => soon(), { passive: true });
  document.addEventListener('touchend', () => soon(350), { passive: true });
  window.visualViewport?.addEventListener('scroll', () => soon());
  window.addEventListener('hashchange', () => soon(600));

  /* Folding or unfolding the phone changes the screen size under a running
     app, and iOS can leave the bar placed for the old screen. Re-settle it
     a few times as the new size takes hold. */
  let lastSize = `${innerWidth}x${innerHeight}`;
  const resized = () => {
    const now = `${innerWidth}x${innerHeight}`;
    if (now === lastSize) return;
    lastSize = now;
    [80, 400, 1200].forEach(ms => setTimeout(() => { settle(); repair(); }, ms));
  };
  window.addEventListener('resize', resized);
  window.visualViewport?.addEventListener('resize', resized);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') [120, 700].forEach(ms => setTimeout(() => { settle(); repair(); }, ms));
  });
})();

/* ---- pull to refresh ----------------------------------------------
   The installed app has no browser chrome, so there is no reload button.
   Pull down from the top of any page to refresh (which also syncs). */
(function () {
  const ptr = document.createElement('div');
  ptr.id = 'ptr';
  ptr.setAttribute('aria-hidden', 'true');
  ptr.innerHTML = '<div class="disc"><span class="spinner"></span></div>';
  document.body.appendChild(ptr);

  const ARM = 150;        // raw finger travel, px
  let y0 = -1;
  let dist = 0;

  document.addEventListener('touchstart', (e) => {
    dist = 0;
    const t = e.target;
    // never fight the map, sheets, sliders, or a scrolled page
    const excluded = typeof t.closest === 'function' &&
      t.closest('#map, .sheet-backdrop, input[type="range"], textarea');
    y0 = (window.scrollY <= 0 && !excluded) ? e.touches[0].clientY : -1;
  }, { passive: true });

  // Safari ignores touch-action for its own page zoom gesture; stop that too.
  for (const ev of ['gesturestart', 'gesturechange']) {
    document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  }

  document.addEventListener('touchmove', (e) => {
    if (y0 < 0) return;
    dist = e.touches[0].clientY - y0;
    if (dist <= 12 || window.scrollY > 0) {
      ptr.classList.remove('show', 'armed');
      return;
    }
    const d = Math.min(dist, ARM * 1.35);
    ptr.style.setProperty('--pull', (d * 0.5).toFixed(1) + 'px');
    ptr.classList.add('show');
    ptr.classList.toggle('armed', dist > ARM);
  }, { passive: true });

  document.addEventListener('touchend', () => {
    if (y0 >= 0 && dist > ARM) {
      ptr.classList.add('loading');
      setTimeout(() => document.getElementById('update-pill') ? reloadForUpdate() : location.reload(), 180);
    } else {
      ptr.classList.remove('show', 'armed');
    }
    y0 = -1;
    dist = 0;
  });
})();

/* A magic-link redirect lands with the session in the URL fragment, which is
   also where the router looks — so consume it before routing. */
/* The member list decides whether the Everyone toggle exists at all, so it
   has to be warm before the first render — otherwise the views conclude
   nobody is sharing and silently fall back to Mine. */
/* "Who am I?" is a network round trip. With an identity cached from last time,
   draw from it straight away and let the check finish in the background: if
   the answer differs (signed out, another account), onAuthChange re-routes.
   Only a device with no cached identity waits for the answer. */
/* Drip is the first screen now. A Home Screen app added earlier keeps the
   start page it was added with (#/beans), so on a fresh launch send that one
   on to Drip; navigating to Beans afterwards is untouched. */
try {
  const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (installed && !sessionStorage.getItem('brewlog:launched') && /^#\/beans\/?$/.test(location.hash)) {
    history.replaceState(history.state, '', '#/feed');
  }
  sessionStorage.setItem('brewlog:launched', '1');
} catch {}

const whoAmI = captureSession()
  .then(ok => { if (ok) toast('Signed in'); })
  .catch(err => { toast(err.message || 'Sign-in failed', 6000); });
Promise.all([
  loadCachedProfiles().catch(() => {}),
  isSignedIn() ? null : whoAmI,
]).finally(() => {
  route();
  queueSync(1200);
});
