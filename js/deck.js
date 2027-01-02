/* Photo decks: a stack of photos you swipe through, like a photo stack in
   Messages. The feed shows a small one on a card, the post a bigger one, and
   tapping a photo opens the same deck full screen (photoViewer). */

import { h, holdPage } from './ui.js';

export const aspects = new Map();   // photo -> its shape, so decks don't jump as they load

export function deckHTML(items, mini) {
  return `<div class="fc-deck${mini ? ' mini' : ''}" data-deck>
    ${items.map((it, k) => `<div class="deck-card" data-k="${k}"><${it.tag} class="deck-hit" draggable="false" ${it.attr}>${it.img}</${it.tag}></div>`).join('')}
    <div class="deck-count" aria-live="polite">1 / ${items.length}</div>
  </div>`;
}

/* Swipe the top photo away and it goes to the back of the deck; swipe the
   other way to bring the last one back. A tap opens the photo as before.
   The viewer's deck starts on the photo you tapped and takes the shape of
   whichever photo is on top; the others take the first photo's shape. */
export function bindDeck(deck, { start = 0 } = {}) {
  if (deck.dataset.bound) return;
  deck.dataset.bound = '1';
  const mini = deck.classList.contains('mini');
  const viewer = deck.classList.contains('viewer');
  const cards = [...deck.querySelectorAll('.deck-card')];
  const n = cards.length;
  const count = deck.querySelector('.deck-count');
  let top = Math.min(Math.max(0, start), n - 1);

  const [lo, hi] = viewer ? [0.4, 2.4] : mini ? [0.56, 1.9] : [0.75, 1.5];
  const ratioOf = (img) => img?.naturalWidth ? Math.min(hi, Math.max(lo, img.naturalWidth / img.naturalHeight)) : null;
  const shapeViewer = () => {
    const r = ratioOf(cards[top].querySelector('img'));
    if (r) deck.style.setProperty('--ar', String(r));
  };

  // one card where it sits in the stack (transition left as it is)
  const one = (c) => {
    const rel = (cards.indexOf(c) - top + n) % n;
    c.style.zIndex = String(n - rel);
    c.style.opacity = rel > 2 ? '0' : '1';
    const [dx1, dx2] = mini ? [6, 11] : [14, 26];
    c.style.transform = rel === 0 ? '' : `translateX(${rel === 1 ? dx1 : dx2}px) rotate(${rel === 1 ? 4 : 8}deg) scale(${rel === 1 ? 0.96 : 0.92})`;
    c.setAttribute('aria-hidden', String(rel !== 0));
  };
  const place = (animate = true) => {
    cards.forEach((c) => {
      c.style.transition = animate ? 'transform .28s var(--ease, ease), opacity .28s, scale .15s' : 'scale .15s';
      one(c);
    });
    if (count) count.textContent = `${top + 1} / ${n}`;
    if (viewer) shapeViewer();
  };

  if (viewer) {
    // each photo re-shapes the deck when it arrives, if it's the one on top
    cards.forEach((c) => c.querySelector('img')?.addEventListener('load', shapeViewer));
  } else {
    // the deck takes the first photo's shape
    const first = cards[0].querySelector('img');
    const key = `deck:${mini}:${first.dataset.vimg || first.dataset.brewimg}`;
    if (aspects.has(key)) deck.style.aspectRatio = aspects.get(key);   // no jump when you come back
    const shape = () => {
      const r = ratioOf(first);
      if (!r) return;
      deck.style.aspectRatio = String(r);
      aspects.set(key, deck.style.aspectRatio);
    };
    first.addEventListener('load', shape); shape();
  }
  place(false);

  /* Swiping back pulls the photo at the back of the stack out from under it,
     like the bottom card of a deck: out to the left from behind the top photo
     (first half of the swipe), then over it into place (second half). It
     follows the finger exactly, with no easing to stutter, and never vanishes
     from where it sat. */
  const clear = () => ({ x: -deck.offsetWidth * 1.05, r: -10, s: 0.96 });
  let backTop = false;   // has it come over the top photo yet?
  const backPose = (c, p) => {
    const rel = (cards.indexOf(c) - top + n) % n;
    const [dx1, dx2] = mini ? [6, 11] : [14, 26];
    const rest = rel === 1 ? { x: dx1, r: 4, s: 0.96 } : { x: dx2, r: 8, s: 0.92 };
    const mid = clear();
    const lerp = (a, b, q) => a + (b - a) * q;
    const [from, to, q] = p < 0.5 ? [rest, mid, p / 0.5] : [mid, { x: 0, r: 0, s: 1 }, (p - 0.5) / 0.5];
    backTop = p >= 0.5;
    c.style.transition = 'none';
    c.style.zIndex = backTop ? String(n + 1) : String(n - rel);
    c.style.opacity = rel <= 2 ? '1' : String(Math.min(1, p * 4));   // one hidden at the back of a big stack fades in
    c.style.transform = `translateX(${lerp(from.x, to.x, q)}px) rotate(${lerp(from.r, to.r, q)}deg) scale(${lerp(from.s, to.s, q)})`;
  };
  // from behind the top photo to clear of it, then on (or back under) in one more move
  const viaClear = (c, then) => {
    const m = clear();
    c.style.transition = 'transform .14s ease-out, opacity .14s';
    c.style.opacity = '1';
    c.style.transform = `translateX(${m.x}px) rotate(${m.r}deg) scale(${m.s})`;
    setTimeout(then, 140);
  };

  let x0 = null, y0 = 0, dx = 0, dragging = false, swallow = false;
  deck.addEventListener('pointerdown', (e) => {
    x0 = e.clientX; y0 = e.clientY; dx = 0; dragging = false; backTop = false;
  });
  // a mouse drag would otherwise start dragging the link or image itself
  deck.addEventListener('dragstart', (e) => e.preventDefault());
  deck.addEventListener('pointermove', (e) => {
    if (x0 === null || n < 2) return;   // one photo: nothing to swipe to
    dx = e.clientX - x0;
    if (!dragging && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - y0)) {
      dragging = true; deck.setPointerCapture?.(e.pointerId);
    }
    if (!dragging) return;
    const c = cards[top];
    const prev = cards[(top - 1 + n) % n];
    if (dx < 0) {                        // the top photo follows the finger away to the left
      if (prev !== c) { prev.style.transition = 'none'; one(prev); }
      c.style.transition = 'scale .15s';
      c.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`;
    } else {                             // the photo at the back comes out from under the stack
      c.style.transition = 'scale .15s';
      c.style.transform = '';
      backPose(prev, Math.min(1, dx / (deck.offsetWidth * 0.9)));
    }
  });
  const end = () => {
    if (x0 === null) return;
    x0 = null;
    if (!dragging) return;
    swallow = true; setTimeout(() => { swallow = false; }, 0);
    if (dx > 0 && dx < 60) {             // not far enough: it goes back under the stack, the way it came
      const prev = cards[(top - 1 + n) % n];
      if (backTop) viaClear(prev, () => place()); else place();
      return;
    }
    if (Math.abs(dx) < 60) { place(); return; }
    if (dx < 0) {                        // away to the left: on to the next, this one to the back
      const c = cards[top];
      c.style.transition = 'transform .2s ease-in';
      c.style.transform = `translateX(${-deck.offsetWidth * 1.1}px) rotate(-14deg)`;
      setTimeout(() => { top = (top + 1) % n; place(); }, 190);
    } else {                             // to the right: it comes the rest of the way over the top
      const settle = () => {
        top = (top - 1 + n) % n;
        cards[top].style.zIndex = String(n + 1);
        place();
        setTimeout(() => { cards[top].style.zIndex = String(n); }, 300);
      };
      const prev = cards[(top - 1 + n) % n];
      if (backTop) settle(); else viaClear(prev, settle);   // still under the top photo: clear it first
    }
  };
  deck.addEventListener('pointerup', end);
  deck.addEventListener('pointercancel', () => { x0 = null; dragging = false; place(); });
  // a swipe isn't a tap: don't open the photo at the end of one
  deck.addEventListener('click', (e) => { if (swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
}

/**
 * Photos full screen, as the same deck: swipe sideways through them, swipe
 * down (or tap outside, or ×) to close. `photos` are { thumb, full }, each a
 * URL or a promise of one; the thumbnail shows at once and the full photo
 * replaces it when it arrives.
 */
export function photoViewer(photos, start = 0) {
  if (!photos.length) return;
  const n = photos.length;
  const node = h(`<div class="pv" role="dialog" aria-modal="true" aria-label="Photos">
    <button type="button" class="pv-close" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg></button>
    <div class="fc-deck viewer" data-deck>
      ${photos.map((_, k) => `<div class="deck-card" data-k="${k}"><div class="deck-hit"><img alt="" draggable="false"></div></div>`).join('')}
      ${n > 1 ? '<div class="deck-count" aria-live="polite"></div>' : ''}
    </div>
  </div>`);
  const deck = node.querySelector('.fc-deck');
  const imgs = [...node.querySelectorAll('.deck-card img')];
  photos.forEach(async (p, k) => {
    const img = imgs[k];
    const thumb = await p.thumb;
    if (thumb && !img.src) img.src = thumb;
    const full = await p.full;
    if (full) img.src = full;
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    release();
    document.removeEventListener('keydown', onKey);
    node.classList.add('closing');
    setTimeout(() => node.remove(), 220);
  };
  const release = holdPage(close);
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  node.querySelector('.pv-close').addEventListener('click', close);
  node.addEventListener('click', (e) => { if (e.target === node) close(); });

  /* Swipe down to put it away: the deck follows your finger and the
     backdrop fades; let go far enough (or flick) and it closes. */
  let y0 = null, x0 = 0, dy = 0, t0 = 0, pulling = false;
  node.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pv-close')) return;
    y0 = e.clientY; x0 = e.clientX; dy = 0; t0 = performance.now(); pulling = false;
  });
  node.addEventListener('pointermove', (e) => {
    if (y0 === null) return;
    dy = e.clientY - y0;
    if (!pulling && dy > 10 && dy > Math.abs(e.clientX - x0) * 1.2) pulling = true;
    if (!pulling) return;
    deck.style.transition = 'none';
    deck.style.transform = `translateY(${Math.max(0, dy)}px) scale(${1 - Math.min(0.15, Math.max(0, dy) / 1600)})`;
    node.style.setProperty('--pv-fade', String(Math.max(0.25, 1 - Math.max(0, dy) / 500)));
  });
  const letGo = () => {
    if (y0 === null) return;
    y0 = null;
    if (!pulling) return;
    const fast = dy / Math.max(1, performance.now() - t0) > 0.6;
    if (dy > 110 || (fast && dy > 40)) { close(); return; }
    deck.style.transition = 'transform .22s var(--ease, ease)';
    deck.style.transform = '';
    node.style.setProperty('--pv-fade', '1');
  };
  node.addEventListener('pointerup', letGo);
  node.addEventListener('pointercancel', letGo);

  document.body.appendChild(node);
  bindDeck(deck, { start });
  requestAnimationFrame(() => node.classList.add('open'));
  return { close };
}
