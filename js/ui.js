/* Small DOM/UI helpers shared by the views. */

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/* Icons are inlined rather than referenced from a <use> sprite: iOS Safari
   intermittently fails to paint <use href="#id"> pointing into a zero-sized
   inline SVG, which showed up as empty circles in the top bar. */
const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';

const ICONS = {
  bean: `<g ${STROKE}><ellipse cx="12" cy="12" rx="9" ry="6.4" transform="rotate(-40 12 12)"/>
         <path d="M7.6 16.4c1-3.2 4.6-6.8 7.8-8.8"/></g>`,
  plus: `<g ${STROKE} stroke-width="1.9"><path d="M12 5v14M5 12h14"/></g>`,
  map: `<g ${STROKE}><path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"/>
        <circle cx="12" cy="10" r="2.6"/></g>`,
  gear: `<g ${STROKE}><circle cx="12" cy="12" r="3.1"/>
         <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5v.2a2 2 0 0 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1h.2a2 2 0 0 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z"/></g>`,
  search: `<g ${STROKE} stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></g>`,
  back: `<g ${STROKE} stroke-width="1.9"><path d="M15 19 8 12l7-7"/></g>`,
  camera: `<g ${STROKE} stroke-width="1.6"><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.7a2 2 0 0 0 1.7-1l.5-.8A2 2 0 0 1 11 3h2a2 2 0 0 1 1.7 1l.4.9a2 2 0 0 0 1.7 1h1.7A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z"/>
           <circle cx="12" cy="13" r="3.7"/></g>`,
  trash: `<g ${STROKE}><path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 12.2A2 2 0 0 0 8.5 21h7a2 2 0 0 0 2-1.8L18.5 7M9 7V4.6A1.6 1.6 0 0 1 10.6 3h2.8A1.6 1.6 0 0 1 15 4.6V7"/></g>`,
  edit: `<g ${STROKE}><path d="M16.6 3.9a2.1 2.1 0 0 1 3 3L8 18.5l-4 1 1-4Z"/></g>`,
  sparkle: `<g ${STROKE}><path d="M12 3.2 13.7 9l5.8 1.7-5.8 1.7L12 18.2l-1.7-5.8L4.5 10.7 10.3 9Z"/>
            <path d="M18.6 3v3.2M17 4.6h3.2"/></g>`,
  card: `<g ${STROKE}><rect x="3.6" y="3.4" width="16.8" height="17.2" rx="2.8"/>
         <path d="M7.6 14.6l3-3.4 2.6 2.6 2-2.2 2.2 3"/><circle cx="9.4" cy="8.4" r="1.3"/></g>`,
  locate: `<g ${STROKE}><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.3"/>
           <path d="M12 2v2.4M12 19.6V22M22 12h-2.4M4.4 12H2"/></g>`,
  drop: `<g ${STROKE}><path d="M12 3.2c3.2 4 5.8 7.4 5.8 10.6a5.8 5.8 0 0 1-11.6 0C6.2 10.6 8.8 7.2 12 3.2Z"/>
         <path d="M9.4 14.6a2.7 2.7 0 0 0 2.4 2.3"/></g>`,
  calendar: `<g ${STROKE}><rect x="3.8" y="5.2" width="16.4" height="15" rx="2.6"/><path d="M3.8 9.8h16.4M8.2 3.4v3.4M15.8 3.4v3.4"/></g>`,
  comment: `<g ${STROKE}><path d="M4.5 6.8A2.8 2.8 0 0 1 7.3 4h9.4a2.8 2.8 0 0 1 2.8 2.8v6.4a2.8 2.8 0 0 1-2.8 2.8H11l-4.2 3.6V16A2.8 2.8 0 0 1 4.5 13.2Z"/></g>`,
  heart: `<g ${STROKE}><path d="M12 20s-7.5-4.4-7.5-10.1A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.5C19.5 15.6 12 20 12 20Z"/></g>`,
  heartFill: `<path fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M12 20s-7.5-4.4-7.5-10.1A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.5C19.5 15.6 12 20 12 20Z"/>`,
  cup: `<g ${STROKE}><path d="M4.5 9.5h12v4.2a5.3 5.3 0 0 1-5.3 5.3H9.8a5.3 5.3 0 0 1-5.3-5.3Z"/>
        <path d="M16.5 10.8h1.3a2.3 2.3 0 0 1 0 4.6h-1.9M3 21h15"/>
        <path d="M8.6 3.4c-.7.9-.7 1.8 0 2.7M12.2 3.4c-.7.9-.7 1.8 0 2.7"/></g>`,
};

export const icon = (name, cls = '') =>
  `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;

const STAR_PATH =
  'M12 2.6l2.85 5.94 6.4.9-4.64 4.6 1.11 6.5L12 17.48 6.28 20.54l1.1-6.5-4.63-4.6 6.4-.9z';

export function stars(value, { size = '', interactive = false } = {}) {
  let out = `<span class="stars ${size} ${interactive ? 'input' : ''}" ${interactive ? 'role="radiogroup" aria-label="Rating"' : ''}>`;
  for (let i = 1; i <= 5; i++) {
    out += `<svg viewBox="0 0 24 24" data-star="${i}" ${interactive ? `role="radio" aria-checked="${i === value}" tabindex="0"` : ''}>
      <path class="${i <= value ? 'star-full' : 'star-empty'}" d="${STAR_PATH}"/></svg>`;
  }
  return out + '</span>';
}

/* The rotation goes on an inner <g>, not on the <svg> itself: a transform on
   the root element moves the whole box in its parent's coordinates, which
   just carried the thumbs-down out of view. */
export function thumbIcon(dirn, size = 11, color = '#E4C79A') {
  // "Fine" is a half-filled ring: literally halfway, and heavy enough to sit
  // beside the thumbs. (A tilde said nothing; a dash read as a minus.)
  if (dirn === 'neutral') {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
      stroke="${color}" stroke-width="1.8" stroke-linejoin="round">
      <circle cx="12" cy="12" r="9"/><path d="M3 12a9 9 0 0 0 18 0Z" fill="${color}"/></svg>`;
  }
  // down: the up thumb flipped top to bottom, so the wrist stays on the left
  const rot = dirn === 'down' ? ' transform="matrix(1 0 0 -1 0 24)"' : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <g${rot}>
      <path d="M6.8 10.6h-2A1.8 1.8 0 0 0 3 12.4v6a1.8 1.8 0 0 0 1.8 1.8h2Z"/>
      <path d="M6.8 10.6 11 3.4a1.8 1.8 0 0 1 3.3 1v4h4.3a2.2 2.2 0 0 1 2.15 2.65l-1.25 5.9
               a2.2 2.2 0 0 1-2.15 1.75H6.8Z"/>
    </g></svg>`;
}

/* Thumbs, the one rating scale across the app: brews, café visits, cafés. */
export const VERDICT_WORDS = { up: 'Good one', neutral: 'Fine', down: 'Not great' };

/** The three-button picker; tapping the chosen one again clears it. */
export function verdictPicker(value) {
  return `<div class="verdict" data-verdict>${['up', 'neutral', 'down'].map(v =>
    `<button type="button" data-v="${v}" aria-pressed="${value === v}">
      ${thumbIcon(v, 21, 'currentColor')} ${VERDICT_WORDS[v]}</button>`).join('')}</div>`;
}
export function bindVerdict(el, get, set) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    set(get() === b.dataset.v ? null : b.dataset.v);
    el.querySelectorAll('[data-v]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.v === get())));
  });
}
/** A small read-only thumb with its word ("Good one"), or '' for none. */
export function verdictTag(v, { words = true, size = 14 } = {}) {
  if (!VERDICT_WORDS[v]) return '';
  return `<span class="verdict-tag ${v}" aria-label="${VERDICT_WORDS[v]}">${thumbIcon(v, size, 'currentColor')}${words ? ` ${VERDICT_WORDS[v]}` : ''}</span>`;
}

/** Wire a star group rendered with interactive:true. */
export function bindStars(el, onChange) {
  el.addEventListener('click', (e) => {
    const svg = e.target.closest('[data-star]');
    if (!svg) return;
    const v = Number(svg.dataset.star);
    onChange(v);
  });
}

/* Per-member colours. Four slots, validated all-pairs against the dark
   surface (worst CVD ΔE 6.9) — which is only legal because every badge also
   carries the member's initial, so identity is never colour alone. A fifth
   sharer folds to neutral rather than inventing a hue. */
export const MEMBER_COLORS = ['#3987e5', '#c98500', '#d55181', '#008300'];
export const MEMBER_NEUTRAL = '#8B8178';

export function memberColor(index) {
  return index >= 0 && index < MEMBER_COLORS.length ? MEMBER_COLORS[index] : MEMBER_NEUTRAL;
}

/** Colour dot + initial + name. Identity reads without colour. */
export function ownerBadge(profile, { compact = false } = {}) {
  if (!profile) return '';
  const name = profile.display_name || 'Member';
  const color = memberColor(profile._slot ?? -1);
  const initial = name.trim().charAt(0).toUpperCase() || '?';
  return `<span class="owner-badge" title="${esc(name)}">
    <span class="owner-dot" style="background:${color}">${esc(initial)}</span>
    ${compact ? '' : `<span class="owner-name">${esc(name)}</span>`}
  </span>`;
}

/* ---- where Back goes ------------------------------------------------
   history.length can't answer "is there an earlier Brewlog screen?": it also
   counts Cloudflare's sign-in page, other sites and forward entries, so the
   Back arrow sometimes left the app or landed on the same screen again.
   Instead each history entry Brewlog shows gets its position (history.state.
   idx) and the trail of screens is kept for the tab's session; Back steps
   to the previous screen when there is one, else to the screen's parent. */
const TRAIL_KEY = 'brewlog:trail';
let trail = (() => { try { return JSON.parse(sessionStorage.getItem(TRAIL_KEY)) || []; } catch { return []; } })();
let cur = -1;            // position of the entry on screen
let replacing = false;   // the next new entry replaces the current one

/** Called by the router for every screen it shows. */
export function noteRoute(hash) {
  let idx = history.state?.idx;
  if (!Number.isInteger(idx)) {
    // a new entry (link, tab, location.hash =) or a replace
    idx = replacing ? Math.max(cur, 0) : cur + 1;
    try { history.replaceState({ ...(history.state || {}), idx }, ''); } catch {}
    trail.length = idx;  // whatever was ahead of it is gone
  }
  replacing = false;
  trail[idx] = hash;
  cur = idx;
  try { sessionStorage.setItem(TRAIL_KEY, JSON.stringify(trail.slice(0, idx + 1))); } catch {}
}

/** The Back arrow: the previous Brewlog screen, or `fallback` if this is the first. */
export function goBack(fallback) {
  if (cur > 0 && trail[cur - 1]) history.back();
  else goReplace(fallback);
}

/* Navigate without leaving the current screen in the back stack.
   Use after a mutation — saving or deleting — so Back never returns to the
   editor you just left or an entry that no longer exists. When the target
   is the screen just before this one (save an edit, back on the bag), step
   back to it instead, so it isn't in the stack twice. */
export function goReplace(hash) {
  if (cur > 0 && trail[cur - 1] === hash) { history.back(); return; }
  if (location.hash === hash) { location.reload(); return; }
  replacing = true;
  location.replace(hash);
}

export function toast(msg, ms = 2400) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const el = h(`<div class="toast">${esc(msg)}</div>`);
  document.body.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
  }, ms);
}

/** Bottom sheet. `render(close)` returns markup or a node. */
/* While a sheet is open the page behind it mustn't scroll. iOS ignores
   overflow:hidden on body, so pin the body in place at its current offset and
   put the scroll position back when the last sheet closes. */
let lockedY = null;
let openSheets = 0;
/* In the installed app (iOS home screen) pinning the body backfires: a page
   that can't scroll makes iOS fall back to its small viewport, and the sheet
   ended ~90px above the screen's bottom edge. There, leave the page
   scrollable and swallow scroll gestures that don't start in the sheet's
   list instead (the list itself won't chain: overscroll-behavior: contain). */
const installed = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
/* A gesture inside the sheet's list is allowed only while the list can
   actually move that way. A list that fits (a photo, a short form), or one
   already at its top or bottom, hands the gesture to the page behind on iOS
   whatever overscroll-behavior says, so swallow it. */
let touchY = 0, touchX = 0;
const canScroll = (el, dy) => {
  if (!el || el.scrollHeight <= el.clientHeight + 1) return false;
  if (dy < 0) return el.scrollTop > 0;                                   // finger down / wheel up
  if (dy > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  return true;
};
const blockPageScroll = (e) => {
  if (!document.body.classList.contains('sheet-open')) return;
  const list = e.target.closest?.('.sheet-body');
  let dy;
  if (e.type === 'wheel') dy = e.deltaY;
  else {
    const t = e.touches[0];
    const mx = touchX - t.clientX;
    dy = touchY - t.clientY;
    touchX = t.clientX; touchY = t.clientY;
    if (Math.abs(mx) > Math.abs(dy)) return;          // sideways: photo rows, sliders
  }
  if (e.target.closest?.('textarea') && canScroll(e.target.closest('textarea'), dy)) return;
  if (!canScroll(list, dy)) e.preventDefault();
};
if (installed) {
  document.addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; touchX = e.touches[0].clientX; }, { passive: true });
  document.addEventListener('touchmove', blockPageScroll, { passive: false });
  document.addEventListener('wheel', blockPageScroll, { passive: false });   // iPad trackpad / mouse
}
function lockPage() {
  if (installed) return;
  if (lockedY !== null) return;
  lockedY = window.scrollY;
  Object.assign(document.body.style, { position: 'fixed', top: `-${lockedY}px`, left: '0', right: '0', width: '100%' });
}
function unlockPage() {
  if (lockedY === null) return;
  const y = lockedY;
  lockedY = null;
  Object.assign(document.body.style, { position: '', top: '', left: '', right: '', width: '' });
  window.scrollTo(0, y);
}

/* A sheet belongs to the page it was opened on: leaving the page (Back, a
   link, a tab) closes it rather than leaving it over the next one. */
const openCloses = new Set();
addEventListener('hashchange', () => { [...openCloses].forEach(c => c()); });

/* Hold the page still under a full-screen layer that isn't a sheet (the
   photo viewer): the same pinning, and it closes when you leave the page.
   Returns the release, to call once the layer closes. */
export function holdPage(close) {
  openCloses.add(close);
  lockPage();
  openSheets++;
  document.body.classList.add('sheet-open');
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    openCloses.delete(close);
    if (--openSheets === 0) { document.body.classList.remove('sheet-open'); unlockPage(); }
  };
}

export function sheet(title, render) {
  const backdrop = h(`<div class="sheet-backdrop"><div class="sheet">
    <div class="grabber" role="button" tabindex="0" aria-label="Close"></div>
    <div class="sheet-head">
      ${title ? `<h3>${esc(title)}</h3>` : '<span></span>'}
      <button class="icon-btn sheet-close" data-close aria-label="Close">&times;</button>
    </div>
    <div class="sheet-body"></div></div></div>`);
  const sheetEl = backdrop.querySelector('.sheet');
  let closed = false;
  let ro = null;
  const close = () => {
    if (closed) return;
    closed = true;
    openCloses.delete(close);
    ro?.disconnect();
    // unpin right away (not after the fade), so a sheet that closes and then
    // navigates doesn't have the old scroll position applied to the new page
    if (--openSheets === 0) { document.body.classList.remove('sheet-open'); unlockPage(); }
    backdrop.style.transition = 'opacity .2s';
    backdrop.style.opacity = '0';
    sheetEl.style.transition = 'transform .2s';
    sheetEl.style.transform = `translateY(${Math.max(sheetEl.offsetHeight * 0.4, 80)}px)`;
    setTimeout(() => {
      backdrop.remove();
    }, 200);
  };

  /* Drag the handle (or the title row) down to dismiss; tap the handle to close.
     Pointer events cover touch and mouse alike. */
  const grab = backdrop.querySelector('.grabber');
  const dragZones = [grab, backdrop.querySelector('.sheet-head')];
  let startY = null, startT = 0, dy = 0;
  const onDown = (e) => {
    if (e.target.closest('button:not(.grabber), a, input, select, textarea')) return;
    startY = e.clientY; startT = performance.now(); dy = 0;
    sheetEl.style.transition = 'none';
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.clientY - startY);
    sheetEl.style.transform = dy ? `translateY(${dy}px)` : '';
  };
  const onUp = (e) => {
    if (startY === null) return;
    const fast = dy / Math.max(1, performance.now() - startT) > 0.6;   // px per ms: a flick
    const tappedHandle = dy < 6 && e.currentTarget === grab;
    startY = null;
    if (tappedHandle || dy > 90 || (fast && dy > 30)) { close(); return; }
    sheetEl.style.transition = 'transform .22s var(--ease)';
    sheetEl.style.transform = '';
  };
  for (const z of dragZones) {
    z.addEventListener('pointerdown', onDown);
    z.addEventListener('pointermove', onMove);
    z.addEventListener('pointerup', onUp);
    z.addEventListener('pointercancel', onUp);
  }
  grab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); close(); } });
  const body = backdrop.querySelector('.sheet-body');
  const content = render(close);
  if (typeof content === 'string') body.innerHTML = content;
  else if (content) body.appendChild(content);
  /* A sheet whose contents fit (a photo, a short form) has nothing to scroll,
     so tell iOS up front that it doesn't pan vertically at all. Blocking the
     gesture from script comes too late once iOS has started scrolling the
     page behind. */
  const fit = () => body.classList.toggle('fits', body.scrollHeight <= body.clientHeight + 1);
  ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
  if (ro) { ro.observe(body); for (const el of body.children) ro.observe(el); }
  body.addEventListener('load', fit, true);   // images change the height as they arrive
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
  backdrop.querySelector('[data-close]').addEventListener('click', close);
  const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
  document.addEventListener('keydown', onKey);
  openCloses.add(close);
  lockPage();
  openSheets++;
  document.body.appendChild(backdrop);
  document.body.classList.add('sheet-open');
  return { el: backdrop, close };
}

export function confirmSheet(title, message, confirmLabel = 'Delete') {
  return new Promise(resolve => {
    const s = sheet(title, (close) => {
      const node = h(`<div>
        <p style="color:var(--text-muted);margin:0 0 20px;line-height:1.55">${esc(message)}</p>
        <div class="stack">
          <button class="btn-danger btn-block" data-yes>${esc(confirmLabel)}</button>
          <button class="btn-block" data-no>Cancel</button>
        </div></div>`);
      node.querySelector('[data-yes]').onclick = () => { close(); resolve(true); };
      node.querySelector('[data-no]').onclick = () => { close(); resolve(false); };
      return node;
    });
    s.el.addEventListener('click', e => { if (e.target === s.el) resolve(false); });
  });
}

export function empty(iconName, title, body) {
  return `<div class="empty glass card-pad">
    ${icon(iconName)}<h3>${esc(title)}</h3><p>${esc(body)}</p></div>`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso.length <= 10 ? iso + 'T12:00:00' : iso);
  if (isNaN(d)) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Keep range inputs' filled-track CSS variable in sync. */
export function bindRange(input) {
  const sync = () => {
    const min = Number(input.min || 0), max = Number(input.max || 100);
    input.style.setProperty('--pct', `${((input.value - min) / (max - min)) * 100}%`);
  };
  input.addEventListener('input', sync);
  sync();
}
