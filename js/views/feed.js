/* Drip: the feed of what everyone logs — stacked brews, new bags, café
   visits and want-to-go cafés — built on this device (js/feed.js). */

import {
  listBeans, listCafes, allVisits, membersById, sharingMembers, beanImageURL, brewImageURL,
  visitPhotoURL, ratedOf, AXES, BREW_VERDICTS, heartsByCard, toggleHeart, verdictOf,
  commentsByCard, addComment, removeComment,
} from '../store.js';
import { idb } from '../idb.js';
import { userId } from '../auth.js';
import { h, esc, icon, ownerBadge, empty, goBack, toast, confirmSheet, verdictTag } from '../ui.js';
import { thumbIcon, brewSheet } from './brew-sheet.js';
import { radarMini } from '../radar.js';
import { shotSpark, shotChart } from './shot-chart.js';
import { showVisitPhoto, visitSheet } from './visit-sheet.js';
import { buildFeed, ago } from '../feed.js';
import { pushState, enablePush, standalone } from '../push.js';

const PAGE = 30;
const LS_ORDER = 'brewlog.feed.order';
const state = { shown: PAGE, open: new Set(), order: (() => {
  try { return localStorage.getItem(LS_ORDER) === 'happened' ? 'happened' : 'posted'; } catch { return 'posted'; }
})() };

function stackAverage(brews) {
  const out = {};
  for (const a of AXES) {
    const vals = brews.map(b => ratedOf(b.ratings)[a]).filter(Number.isFinite);
    if (vals.length) out[a] = vals.reduce((s, x) => s + x, 0) / vals.length;
  }
  return out;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const thumbLabel = { up: 'liked', neutral: 'fine', down: 'not great' };

function verdictMix(brews) {
  const n = { up: 0, neutral: 0, down: 0 };
  brews.forEach(b => { if (b.verdict in n) n[b.verdict]++; });
  const parts = ['up', 'neutral', 'down'].filter(k => n[k]).map(k =>
    `<span class="fc-verdict" aria-label="${n[k]} ${thumbLabel[k]}">${thumbIcon(k, 14)}<b>${n[k]}</b></span>`);
  return parts.join('');
}

/* The post's title. With a name it reads as a sentence ("Norm went to …");
   without one it's the title under the name line ("Went to …"). */
function headline(card, who) {
  const say = (verb) => who ? `<b>${esc(who)}</b> ${verb}` : verb.charAt(0).toUpperCase() + verb.slice(1);
  if (card.kind === 'brews') {
    const n = card.brews.length;
    const bag = `<a href="#/bean/${esc(card.bean.id)}">${esc(card.bean.name || 'a bag')}</a>`;
    if (card.espresso) return n === 1 ? `${say('pulled a shot of')} ${bag}` : `${say(`pulled ${n} shots of`)} ${bag}`;
    return n === 1 ? `${say('brewed')} ${bag}` : `${say(`brewed ${n} cups of`)} ${bag}`;
  }
  if (card.kind === 'bean') return `${say('opened a new bag of')} <a href="#/bean/${esc(card.bean.id)}">${esc(card.bean.name || 'beans')}</a>`;
  if (card.kind === 'visit') return `${say('went to')} <a href="#/cafe/${esc(card.cafe.id)}">${esc(card.cafe.name || 'a café')}</a>`;
  return `${say('wants to go to')} <a href="#/cafe/${esc(card.cafe.id)}">${esc(card.cafe.name || 'a café')}</a>`;
}

function brewRow(b) {
  const bits = [b.recipe, b.grind].filter(Boolean).join(' · ') || b.method || 'Brew';
  const t = new Date(b.created_at);
  return `<a class="fc-brew" href="#/brew/${esc(b.id)}">
    <span class="fc-thumb">${b.thumb_url || b._imgDirty ? `<img data-brewimg="${esc(b.id)}" alt="">` : icon('cup')}</span>
    <span class="fc-brew-body"><span class="fc-brew-t">${isNaN(t) ? '' : t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
      <span class="fc-brew-r">${esc(bits)}</span></span>
    ${b.verdict ? `<span class="fc-verdict" aria-label="${esc(BREW_VERDICTS[b.verdict] || '')}">${thumbIcon(b.verdict, 14)}</span>` : ''}
  </a>`;
}

/* When it happened: a visit's day, a brew's time, otherwise when it was posted. */
function whenOf(card) {
  if (card.kind === 'visit' && card.visit.visited_on) return new Date(`${card.visit.visited_on}T12:00:00`);
  return card.kind === 'brews' ? card.happened : card.at;
}
function dayLabel(d, now = new Date()) {
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear()
    ? { weekday: 'short', month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

/* A shot with no photo shows its graph from the machine: small in the list,
   the full graph on the post. */
const brewMs = (b) => Date.parse(b.created_at) || 0;
function gaugeFor(brews, forceOpen) {
  const b = [...brews].sort((x, y) => brewMs(y) - brewMs(x)).find(x => Array.isArray(x.shot?.t) && x.shot.t.length > 1);
  if (!b) return '';
  return forceOpen
    ? `<a href="#/brew/${esc(b.id)}" class="glass fc-shotchart">${shotChart(b.shot)}</a>`
    : `<a href="#/brew/${esc(b.id)}" class="fc-spark">${shotSpark(b.shot)}</a>`;
}

/* Photos: in the list, a small stack on the right of the card in each photo's
   own shape (the first on top, up to two more peeking out behind it); on the
   post itself, all of them in a row underneath. */
function photoStack(items, forceOpen) {
  if (!items.length) return '';
  if (forceOpen && items.length === 1) {
    const [it] = items;
    return `<div class="fc-photos n1"><${it.tag} class="fc-ph" ${it.attr}>${it.img}</${it.tag}></div>`;
  }
  // on the post: a deck to swipe through, like a photo stack in Messages
  if (forceOpen) return deckHTML(items, false);
  const [top] = items;
  if (items.length === 1) {
    return `<div class="fc-stack"><${top.tag} class="fc-ph fc-top" ${top.attr}>${top.img}</${top.tag}></div>`;
  }
  // several: a small deck you can swipe through right in the feed
  return deckHTML(items, true);
}

function deckHTML(items, mini) {
  return `<div class="fc-deck${mini ? ' mini' : ''}" data-deck>
    ${items.map((it, k) => `<div class="deck-card" data-k="${k}"><${it.tag} class="deck-hit" draggable="false" ${it.attr}>${it.img}</${it.tag}></div>`).join('')}
    <div class="deck-count" aria-live="polite">1 / ${items.length}</div>
  </div>`;
}

/* Returns the card's parts: text for the left column, the photo stack for the
   right, and anything that needs the full width below them. */
function body(card, forceOpen = false) {
  if (card.kind === 'brews') {
    const brews = card.brews;
    const withPhoto = brews.filter(b => b.thumb_url || b._imgDirty);
    const avg = stackAverage(brews);
    const rated = Object.keys(avg).length;
    const one = brews.length === 1 ? brews[0] : null;
    const open = forceOpen || state.open.has(card.key);
    const bag = [card.bean.roaster, one?.recipe].filter(Boolean).map(esc).join(' · ');
    return {
      rating: one ? verdictTag(one.verdict) : `<span class="fc-mix">${verdictMix(brews)}</span>`,
      text: `${one?.notes ? `<div class="fc-note">${esc(one.notes)}</div>` : ''}
      ${bag || rated ? `<div class="fc-meta">
        ${bag ? `<span class="fc-bag">${bag}</span>` : ''}
        ${rated ? `<span class="fc-radar" aria-label="Tasting compass">${radarMini(avg, 38)}</span>` : ''}
      </div>` : ''}
      ${one ? '' : `<button type="button" class="linky fc-toggle" data-toggle="${esc(card.key)}" aria-expanded="${open}">
          ${open ? 'Hide' : `Show ${count(brews.length, card.espresso ? 'shot' : 'cup', card.espresso ? 'shots' : 'cups')}`}</button>`}`,
      media: withPhoto.length ? photoStack(withPhoto.map(b => ({ tag: 'a', attr: `href="#/brew/${esc(b.id)}"`,
        img: `<img data-brewimg="${esc(b.id)}" data-size="full" alt="">` })), forceOpen) : gaugeFor(brews, forceOpen),
      below: one ? '' : `<div class="fc-brews" ${open ? '' : 'hidden'}>${brews.map(brewRow).join('')}</div>`,
    };
  }
  if (card.kind === 'bean') {
    const b = card.bean;
    const bits = [b.roaster, b.origin, b.process].filter(Boolean).map(esc).join(' · ');
    // the bag's photo on the right like any post, or its initial until it has one
    const pic = `<a href="#/bean/${esc(b.id)}" class="fc-ph fc-top fc-bagpic"><img data-beanimg="${esc(b.id)}" alt="" hidden>
      <span class="fc-initial">${esc(String(b.name || '?').charAt(0).toUpperCase())}</span></a>`;
    return {
      text: bits ? `<div class="fc-sub">${bits}</div>` : '',
      media: forceOpen ? `<div class="fc-photos n1">${pic.replace('fc-ph fc-top', 'fc-ph')}</div>` : `<div class="fc-stack">${pic}</div>`,
    };
  }
  if (card.kind === 'visit') {
    const v = card.visit;
    const photos = v.photos || [];
    return {
      rating: verdictTag(verdictOf(v)),
      text: v.notes ? `<div class="fc-note">${esc(v.notes)}</div>` : '',
      media: photoStack(photos.map(p => ({ tag: 'button', attr: `type="button" data-vphoto="${esc(v.id)}:${esc(p.id)}"`,
        img: `<img data-vimg="${esc(v.id)}:${esc(p.id)}" data-size="full" alt="">` })), forceOpen),
    };
  }
  return { rating: '<span class="fc-want">Want to go</span>', text: card.cafe.address ? `<div class="fc-sub">${esc(card.cafe.address)}</div>` : '' };
}

/* Swipe the top photo away and it goes to the back of the deck; swipe the
   other way to bring the last one back. A tap opens the photo as before. */
function bindDeck(deck) {
  if (deck.dataset.bound) return;
  deck.dataset.bound = '1';
  const mini = deck.classList.contains('mini');
  const cards = [...deck.querySelectorAll('.deck-card')];
  const n = cards.length;
  const count = deck.querySelector('.deck-count');
  let top = 0;
  const place = (animate = true) => {
    cards.forEach((c, k) => {
      const rel = (k - top + n) % n;
      c.style.transition = animate ? 'transform .28s var(--ease, ease), opacity .28s, scale .15s' : 'scale .15s';
      c.style.zIndex = String(n - rel);
      c.style.opacity = rel > 2 ? '0' : '1';
      const [dx1, dx2] = mini ? [6, 11] : [14, 26];
      c.style.transform = rel === 0 ? '' : `translateX(${rel === 1 ? dx1 : dx2}px) rotate(${rel === 1 ? 4 : 8}deg) scale(${rel === 1 ? 0.96 : 0.92})`;
      c.setAttribute('aria-hidden', String(rel !== 0));
    });
    count.textContent = `${top + 1} / ${n}`;
  };
  // the deck takes the first photo's shape
  const first = cards[0].querySelector('img');
  const [lo, hi] = mini ? [0.56, 1.9] : [0.75, 1.5];
  const key = `deck:${mini}:${first.dataset.vimg || first.dataset.brewimg}`;
  if (aspects.has(key)) deck.style.aspectRatio = aspects.get(key);   // no jump when you come back
  const shape = () => {
    if (!first.naturalWidth) return;
    deck.style.aspectRatio = String(Math.min(hi, Math.max(lo, first.naturalWidth / first.naturalHeight)));
    aspects.set(key, deck.style.aspectRatio);
  };
  first.addEventListener('load', shape); shape();
  place(false);

  let x0 = null, y0 = 0, dx = 0, dragging = false, swallow = false;
  deck.addEventListener('pointerdown', (e) => {
    x0 = e.clientX; y0 = e.clientY; dx = 0; dragging = false;
  });
  // a mouse drag would otherwise start dragging the link or image itself
  deck.addEventListener('dragstart', (e) => e.preventDefault());
  deck.addEventListener('pointermove', (e) => {
    if (x0 === null) return;
    dx = e.clientX - x0;
    if (!dragging && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - y0)) {
      dragging = true; deck.setPointerCapture?.(e.pointerId);
    }
    if (!dragging) return;
    const c = cards[top];
    c.style.transition = 'scale .15s';
    c.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`;
  });
  const end = () => {
    if (x0 === null) return;
    x0 = null;
    if (!dragging) return;
    swallow = true; setTimeout(() => { swallow = false; }, 0);
    if (Math.abs(dx) < 60) { place(); return; }
    if (dx < 0) {                        // away to the left: on to the next, this one to the back
      const c = cards[top];
      c.style.transition = 'transform .2s ease-in';
      c.style.transform = `translateX(${-deck.offsetWidth * 1.1}px) rotate(-14deg)`;
      setTimeout(() => { top = (top + 1) % n; place(); }, 190);
    } else {                             // to the right: the last one comes back on top
      top = (top - 1 + n) % n;
      const c = cards[top];
      c.style.transition = 'none';
      c.style.zIndex = String(n + 1);
      c.style.transform = `translateX(${deck.offsetWidth * 1.1}px) rotate(14deg)`;
      requestAnimationFrame(() => requestAnimationFrame(() => place()));
    }
  };
  deck.addEventListener('pointerup', end);
  deck.addEventListener('pointercancel', () => { x0 = null; dragging = false; place(); });
  // a swipe isn't a tap: don't open the photo at the end of one
  deck.addEventListener('click', (e) => { if (swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
}

/* Notifications are off until you turn them on in the Home Screen app, and
   that lives deep in Settings: offer it once, here, where hearts happen. */
const LS_PUSH_ASK = 'brewlog.pushAsk.dismissed';
/* iPhone and iPad send web notifications only to a site added to the Home
   Screen, so in Chrome or a Safari tab the card explains that instead. */
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const iosChrome = () => /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);

async function offerPush(slot) {
  if (!slot) return;
  try { if (localStorage.getItem(LS_PUSH_ASK)) return; } catch { return; }
  const done = () => { try { localStorage.setItem(LS_PUSH_ASK, '1'); } catch {} slot.innerHTML = ''; };

  if (isIOS() && !standalone()) {
    const other = iosChrome();
    const steps = other
      ? ['Copy the link and open it in <b>Safari</b>', 'Tap Share → <b>Add to Home Screen</b>', 'Open the new icon, sign in, turn them on']
      : ['Tap Share → <b>Add to Home Screen</b>', 'Open the new icon, sign in, turn them on'];
    slot.innerHTML = `<div class="glass push-ask">
      <div class="push-ask-t">${icon('heart')}<span><b>Get notifications</b><br>iPhone only sends them to Brewlog from your Home Screen.</span></div>
      <ol class="push-ask-steps">${steps.map(x => `<li>${x}</li>`).join('')}</ol>
      <div class="push-ask-note">${other ? 'Safari is only for setting it up. Keep using Chrome for everything else.' : 'You can still use Brewlog here in Safari too.'}</div>
      <div class="push-ask-b">${other ? '<button type="button" class="btn-primary btn-sm" data-copy>Copy link</button>' : ''}
        <button type="button" class="btn-sm" data-later>Not now</button></div></div>`;
    slot.querySelector('[data-later]').onclick = () => { done(); toast('The steps are in Settings → Notifications too'); };
    const copy = slot.querySelector('[data-copy]');
    if (copy) copy.onclick = async () => {
      try { await navigator.clipboard.writeText(location.origin + location.pathname); toast('Copied: paste it into Safari'); }
      catch { toast(location.origin); }
    };
    return;
  }

  if (await pushState().catch(() => 'unsupported') !== 'off') return;
  slot.innerHTML = `<div class="glass push-ask">
    <div class="push-ask-t">${icon('heart')}<span>Get a notification when someone hearts or comments on your posts.</span></div>
    <label class="share-row push-ask-posts"><span style="flex:1">Also when someone posts</span>
      <input type="checkbox" data-posts><span class="switch"></span></label>
    <div class="push-ask-b"><button type="button" class="btn-primary btn-sm" data-on>Turn on</button>
      <button type="button" class="btn-sm" data-later>Not now</button></div></div>`;
  slot.querySelector('[data-later]').onclick = () => { done(); toast('You can turn them on in Settings later'); };
  slot.querySelector('[data-on]').onclick = async () => {
    try {
      const st = await enablePush({ posts: slot.querySelector('[data-posts]').checked });
      done();
      toast(st === 'on' ? 'Notifications on' : st === 'denied' ? 'Notifications are blocked in this device’s settings' : 'Notifications not turned on');
    } catch (err) { toast(`Couldn’t turn them on: ${err.message}`); }
  };
}

let savedY = null;               // where the feed was scrolled when you left it
const aspects = new Map();       // photo -> its shape, so tiles don't jump as they load
function restoreScroll() {
  if (savedY == null) return;
  const y = savedY;
  let moved = false;
  const stop = () => { moved = true; };
  addEventListener('touchstart', stop, { once: true, passive: true });
  addEventListener('wheel', stop, { once: true, passive: true });
  requestAnimationFrame(() => window.scrollTo(0, y));
  // once photos have taken their size, settle there again (unless you've moved)
  setTimeout(() => { if (!moved) window.scrollTo(0, y); removeEventListener('touchstart', stop); removeEventListener('wheel', stop); }, 450);
}

const drafts = new Map();   // card key -> unsent comment, kept across redraws
export const postHash = (key) => `#/post/${encodeURIComponent(key)}`;

export async function render(root, postKey = null) {
  const [beans, cafes, brews, visits] = await Promise.all([
    listBeans({ shared: true }), listCafes({ shared: true }), idb.all('brews'), allVisits(),
  ]);
  const all = buildFeed({ beans, cafes, brews, visits, order: state.order });
  const me_ = userId();
  // rows logged here and not yet synced have no owner yet: they're yours
  all.forEach(c => { if (!c.user_id) c.user_id = me_; });
  const cards = postKey ? all.filter(c => c.key === postKey) : all;
  const hearts = await heartsByCard();
  let comments = await commentsByCard();
  const members = membersById();
  const me = userId();
  const who = (uid) => members.get(uid)?.display_name || (uid === me ? 'You' : 'Someone');
  const others = sharingMembers().length;

  const view = h(postKey ? `<div>
    <div class="topbar">
      <button class="icon-btn" data-back aria-label="Back">${icon('back')}</button>
      <div class="spacer"></div>
    </div>
    <div class="view post-view" data-list></div>
  </div>` : `<div>
    <div class="topbar"><div><h1>Drip</h1>
      <div class="sub">${others ? 'What everyone’s been drinking' : 'What you’ve been drinking'}</div></div></div>
    <div class="view">
      <div class="scope-toggle feed-order" data-order role="group" aria-label="Order">
        <button data-o="posted" aria-pressed="${state.order === 'posted'}">Newest posts</button>
        <button data-o="happened" aria-pressed="${state.order === 'happened'}">When it happened</button>
      </div>
      <div data-pushask></div>
      <div data-list></div>
    </div>
  </div>`);
  if (!postKey) offerPush(view.querySelector('[data-pushask]'));
  const list = view.querySelector('[data-list]');
  view.querySelector('[data-back]')?.addEventListener('click', () => goBack('#/feed'));
  view.querySelector('[data-order]')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-o]');
    if (!b || b.dataset.o === state.order) return;
    state.order = b.dataset.o;
    state.shown = PAGE;
    try { localStorage.setItem(LS_ORDER, state.order); } catch {}
    window.scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent('brewlog:data'));
  });

  if (postKey && !cards.length) {
    list.innerHTML = empty('drop', 'Post not found', 'It may have been deleted, or it’s no longer shared with you.');
    root.appendChild(view);
    return { destroy() {} };
  }
  if (!cards.length) {
    list.innerHTML = empty('cup', 'Nothing here yet', 'Brews, new bags and café visits show up here as they’re logged.');
    root.appendChild(view);
    return { destroy() {} };
  }

  const now = new Date();
  /* Your own post can be edited from the post itself. A stack of several
     brews is edited brew by brew (each one in its list opens it). */
  const canEdit = (c) => (c.user_id || me) === me && !(c.kind === 'brews' && c.brews.length > 1);
  function editPost(c, done) {
    if (c.kind === 'visit') visitSheet(c.cafe, c.visit, done);
    else if (c.kind === 'brews') brewSheet(c.bean, c.brews[0], done);
    else if (c.kind === 'bean') location.hash = `#/bean/${c.bean.id}/edit`;
    else location.hash = `#/cafe/${c.cafe.id}`;
  }

  /* Line one says who did what ("Norm went to …"), line two when and how it
     went; the note and the rest follow, with the photos on the right. */
  const cardHTML = (c) => {
    const part = body(c, !!postKey);
    const inline = postKey || !part.media;   // the post shows its photos underneath
    return `<article class="glass feed-card ${postKey ? 'is-post' : ''}" data-key="${esc(c.key)}">
      <div class="fc-row">
        <div class="fc-main">
          <header class="fc-head">${ownerBadge(members.get(c.user_id), { compact: true })}
            <span class="fc-line">${headline(c, who(c.user_id))}</span></header>
          <div class="fc-sub2"><time datetime="${whenOf(c).toISOString()}">${esc(dayLabel(whenOf(c), now))}</time>${
            part.rating ? `<span class="fc-dot" aria-hidden="true">·</span>${part.rating}` : ''}</div>
          ${part.text}
        </div>
        ${inline ? '' : `<div class="fc-media">${part.media}</div>`}
      </div>
      ${inline && part.media ? part.media : ''}
      ${part.below || ''}
      ${heartRow(c.key, postKey && canEdit(c))}
    </article>`;
  };
  /* One malformed post (say, from another member's bad data) must not take the
     rest of the feed down with it: it is left out and logged instead. */
  const safeCard = (c) => {
    try { return cardHTML(c); }
    catch (err) { console.error('[feed] left out a card that would not draw', c?.key, err); return ''; }
  };

  function heartRow(key, editable = false) {
    const who_ = hearts.get(key) || [];
    const on = who_.includes(me);
    const names = [...who_].sort((a, b) => (a === me) - (b === me)).map(u => (u === me ? 'You' : who(u)));
    return `<footer class="fc-foot">
      <button type="button" class="heart-btn" data-heart="${esc(key)}" aria-pressed="${on}"
        aria-label="${on ? 'Take back your heart' : 'Heart this'}">${icon(on ? 'heartFill' : 'heart')}
        ${who_.length ? `<span class="hc">${who_.length}</span>` : ''}</button>
      ${names.length ? `<span class="fc-names">${esc(names.join(', '))}</span>` : ''}
      <span class="spacer"></span>
      ${editable ? `<button type="button" class="btn-sm fc-edit" data-edit>${icon('edit')} Edit</button>` : ''}
      ${commentBtn(key)}
    </footer>`;
  }

  function commentBtn(key) {
    const n = (comments.get(key) || []).length;
    return `<a class="comment-btn" href="${postHash(key)}" data-comments="${esc(key)}"
      aria-label="${n ? `${n} comment${n === 1 ? '' : 's'}` : 'Comment'}">${icon('comment')}${n ? `<span class="hc">${n}</span>` : ''}</a>`;
  }

  if (postKey) return renderPost(root, view, list, cards[0]);

  let painted = 0;
  const sentinel = h('<div class="feed-more" aria-hidden="true"></div>');
  function more() {
    const next = cards.slice(painted, state.shown);
    if (!next.length) return;
    const frag = h(`<div>${next.map(safeCard).join('')}</div>`);
    const nodes = [...frag.children];
    nodes.forEach(n => list.insertBefore(n, sentinel));
    painted += next.length;
    nodes.forEach(n => loadImages(n, next.find(c => c.key === n.dataset.key)));
    if (painted >= cards.length) sentinel.remove();
  }
  list.appendChild(sentinel);
  more();

  const io = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) { state.shown += PAGE; more(); }
  }, { rootMargin: '600px' });
  io.observe(sentinel);

  list.addEventListener('click', onListClick);

  async function onListClick(e) {
    const hb = e.target.closest('[data-heart]');
    if (hb) {
      const key = hb.dataset.heart;
      const card = cards.find(c => c.key === key);
      hb.disabled = true;
      try {
        const on = await toggleHeart(key, card?.user_id);
        const set = new Set(hearts.get(key) || []);
        on ? set.add(me) : set.delete(me);
        hearts.set(key, [...set]);
        hb.closest('.fc-foot').outerHTML = heartRow(key);
        if (on) list.querySelector(`[data-heart="${CSS.escape(key)}"]`)?.classList.add('pop');
      } finally { hb.disabled = false; }
      return;
    }
    const t = e.target.closest('[data-toggle]');
    if (t) {
      const k = t.dataset.toggle;
      const open = !state.open.has(k);
      open ? state.open.add(k) : state.open.delete(k);
      const card = cards.find(c => c.key === k);
      t.setAttribute('aria-expanded', String(open));
      t.textContent = open ? 'Hide' : `Show ${count(card.brews.length, card.espresso ? 'shot' : 'cup', card.espresso ? 'shots' : 'cups')}`;
      t.closest('.feed-card').querySelector('.fc-brews').hidden = !open;
      return;
    }
    const ph = e.target.closest('[data-vphoto]');
    if (ph) {
      const [vid, pid] = ph.dataset.vphoto.split(':');
      const v = visits.find(x => x.id === vid);
      const p = v?.photos.find(x => x.id === pid);
      if (p) showVisitPhoto(v, p);
      return;
    }
    // anywhere else on a card that isn't a link or button opens the post and its comments
    const art = e.target.closest('.feed-card');
    if (!postKey && art && !e.target.closest('a, button, input, textarea')) location.hash = postHash(art.dataset.key);
  }

  function renderPost(root, view, list, card) {
    const commentHTML = (c) => {
      const mine = (c.user_id || me) === me;
      const at = new Date(c.created_at);
      return `<div class="comment" data-cid="${esc(c.id)}">
        ${ownerBadge(members.get(c.user_id || me), { compact: true })}
        <div class="comment-body">
          <div class="comment-meta"><b>${esc(mine ? 'You' : who(c.user_id))}</b>
            <time datetime="${esc(c.created_at)}">${isNaN(at) ? '' : esc(ago(at))}</time>
            ${mine ? `<button type="button" class="linky comment-del" data-del-comment="${esc(c.id)}">Delete</button>` : ''}</div>
          <div class="comment-text">${esc(c.text)}</div>
        </div></div>`;
    };
    const section = h(`<section class="comments">
      <h2 class="section">Comments</h2>
      <div data-thread></div>
      <form class="comment-form" data-form>
        <textarea data-text rows="1" maxlength="2000" placeholder="Add a comment…" aria-label="Add a comment"></textarea>
        <button class="btn-primary" data-send type="submit">Send</button>
      </form>
    </section>`);
    const thread = section.querySelector('[data-thread]');
    const text = section.querySelector('[data-text]');
    const sendBtn = section.querySelector('[data-send]');
    const paintThread = () => {
      const cs = comments.get(card.key) || [];
      thread.innerHTML = cs.length ? cs.map(commentHTML).join('')
        : '<div class="hint comment-empty">No comments yet.</div>';
      const btn = list.querySelector('.comment-btn');
      if (btn) btn.outerHTML = commentBtn(card.key);
    };
    const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 160)}px`; };
    text.value = drafts.get(card.key) || '';
    text.addEventListener('input', () => { drafts.set(card.key, text.value); sendBtn.disabled = !text.value.trim(); grow(); });
    sendBtn.disabled = !text.value.trim();

    section.querySelector('[data-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!text.value.trim()) return;
      sendBtn.disabled = true;
      try {
        const c = await addComment(card.key, card.user_id, text.value);
        comments.set(card.key, [...(comments.get(card.key) || []), c]);
        text.value = '';
        drafts.delete(card.key);
        grow();
        paintThread();
        thread.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch (err) { toast(err.message || 'Could not send that'); }
      sendBtn.disabled = !text.value.trim();
    });
    thread.addEventListener('click', async (e) => {
      const d = e.target.closest('[data-del-comment]');
      if (!d) return;
      if (!await confirmSheet('Delete this comment?', 'It will be removed for everyone.')) return;
      await removeComment(d.dataset.delComment);
      comments.set(card.key, (comments.get(card.key) || []).filter(c => c.id !== d.dataset.delComment));
      paintThread();
    });

    list.addEventListener('click', onListClick);
    list.innerHTML = safeCard(card) || '<div class="glass card-pad hint">This post couldn’t be shown.</div>';
    loadImages(list.firstElementChild, card);
    list.appendChild(section);
    paintThread();
    grow();

    /* New comments from a sync: redraw only the thread, so a half-typed
       comment and the keyboard stay put. */
    const onData = async () => { comments = await commentsByCard(); paintThread(); };
    document.addEventListener('brewlog:data', onData);
    let next = null;
    list.querySelector('[data-edit]')?.addEventListener('click', () => editPost(card, async () => {
      // saved (or deleted): draw the post again from fresh data
      document.removeEventListener('brewlog:data', onData);
      root.replaceChildren();
      next = await render(root, card.key);
    }));
    root.appendChild(view);
    return { destroy() { document.removeEventListener('brewlog:data', onData); next?.destroy?.(); } };
  }

  /* Each tile takes the shape of its photo (within limits), so a portrait
     shot isn't sliced to a strip and faces stay in frame. */
  function fitLead(img) {
    const tile = img.closest('.fc-ph');
    if (!tile) return;
    const key = img.dataset.vimg || img.dataset.brewimg;
    if (aspects.has(key)) tile.style.aspectRatio = aspects.get(key);
    const solo = tile.parentElement.classList.contains('n1');   // one photo, on its post: the whole photo
    const fit = () => {
      if (!img.naturalWidth || !img.naturalHeight) return;
      const r = img.naturalWidth / img.naturalHeight;
      // the stack shows each photo in its own shape, short of a panorama or a screenshot
      tile.style.aspectRatio = String(tile.classList.contains('fc-top') || solo
        ? Math.min(1.9, Math.max(0.56, r)) : Math.min(16 / 9, Math.max(0.75, r)));
      if (key && tile.classList.contains('fc-top')) aspects.set(key, tile.style.aspectRatio);
    };
    img.addEventListener('load', fit);
    if (img.complete) fit();
  }

  function loadImages(node, card) {
    if (!card) return;
    node.querySelectorAll('[data-deck]').forEach(bindDeck);
    node.querySelectorAll('.fc-photos img, .fc-stack .fc-top img').forEach(fitLead);
    if (card.kind === 'brews') {
      /* Photo tiles show the thumbnail at once and then the full photo:
         stretched over half a card, a 320 px thumbnail looks soft on a phone. */
      node.querySelectorAll('img[data-brewimg]').forEach(async (img) => {
        const b = card.brews.find(x => x.id === img.dataset.brewimg);
        if (!b) return;
        const t = await brewImageURL(b, 'thumb');
        if (t && !img.src) img.src = t;
        if (img.dataset.size === 'full') { const f = await brewImageURL(b, 'full'); if (f) img.src = f; }
      });
    } else if (card.kind === 'bean') {
      const img = node.querySelector('img[data-beanimg]');
      beanImageURL(card.bean).then(url => {
        if (!url || !img) return;
        img.onload = () => fitLead(img);
        img.src = url; img.hidden = false;
        img.nextElementSibling?.remove();   // the initial stood in until now
      });
    } else if (card.kind === 'visit') {
      node.querySelectorAll('img[data-vimg]').forEach(async (img) => {
        const pid = img.dataset.vimg.split(':')[1];
        const p = card.visit.photos.find(x => x.id === pid);
        if (!p) return;
        const t = await visitPhotoURL(card.visit, p, 'thumb');
        if (t && !img.src) img.src = t;
        if (img.dataset.size === 'full') { const f = await visitPhotoURL(card.visit, p, 'full'); if (f) img.src = f; }
      });
    }
  }

  root.appendChild(view);
  restoreScroll();
  return {
    destroy() {
      io.disconnect();
      /* Leaving for a post, a brew, a café, or a redraw after a sync: come
         back to the same place. Switching tabs starts again at the top. */
      savedY = /^#\/(beans|cafes|settings)\/?$/.test(location.hash) ? null : window.scrollY;
    },
  };
}
