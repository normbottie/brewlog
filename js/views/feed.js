/* Drip: the feed of what everyone logs — stacked brews, new bags, café
   visits and want-to-go cafés — built on this device (js/feed.js). */

import {
  listBeans, listCafes, allVisits, membersById, sharingMembers, beanImageURL, brewImageURL,
  visitPhotoURL, ratedOf, AXES, BREW_VERDICTS, heartsByCard, toggleHeart,
} from '../store.js';
import { idb } from '../idb.js';
import { userId } from '../auth.js';
import { h, esc, icon, stars, ownerBadge, empty } from '../ui.js';
import { thumbIcon } from './brew-sheet.js';
import { radarMini } from '../radar.js';
import { showVisitPhoto } from './visit-sheet.js';
import { buildFeed, ago } from '../feed.js';

const PAGE = 30;
const state = { shown: PAGE, open: new Set() };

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

function headline(card, who) {
  const name = `<b>${esc(who)}</b>`;
  if (card.kind === 'brews') {
    const n = card.brews.length;
    const bag = `<a href="#/bean/${esc(card.bean.id)}">${esc(card.bean.name || 'a bag')}</a>`;
    if (card.espresso) return n === 1 ? `${name} pulled a shot of ${bag}` : `${name} pulled ${n} shots of ${bag}`;
    return n === 1 ? `${name} brewed ${bag}` : `${name} brewed ${n} cups of ${bag}`;
  }
  if (card.kind === 'bean') return `${name} opened a new bag`;
  if (card.kind === 'visit') return `${name} went to <a href="#/cafe/${esc(card.cafe.id)}">${esc(card.cafe.name || 'a café')}</a>`;
  return `${name} wants to go to <a href="#/cafe/${esc(card.cafe.id)}">${esc(card.cafe.name || 'a café')}</a>`;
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

function body(card) {
  if (card.kind === 'brews') {
    const brews = card.brews;
    const withPhoto = brews.filter(b => b.thumb_url || b._imgDirty);
    const avg = stackAverage(brews);
    const rated = Object.keys(avg).length;
    const one = brews.length === 1 ? brews[0] : null;
    const open = state.open.has(card.key);
    return `
      ${withPhoto.length ? `<div class="fc-photos n${Math.min(withPhoto.length, 4)}">${withPhoto.slice(0, 4).map((b, i) =>
        `<a href="#/brew/${esc(b.id)}" class="fc-ph"><img data-brewimg="${esc(b.id)}" data-size="${i === 0 ? 'full' : 'thumb'}" alt="">
          ${i === 3 && withPhoto.length > 4 ? `<span class="fc-more">+${withPhoto.length - 4}</span>` : ''}</a>`).join('')}</div>` : ''}
      <div class="fc-meta">
        <span class="fc-bag">${esc(card.bean.roaster || '')}${one && one.recipe ? `${card.bean.roaster ? ' · ' : ''}${esc(one.recipe)}` : ''}</span>
        <span class="fc-mix">${verdictMix(brews)}</span>
        ${rated ? `<span class="fc-radar" aria-label="Tasting compass">${radarMini(avg, 38)}</span>` : ''}
      </div>
      ${one?.notes ? `<div class="fc-note">${esc(one.notes)}</div>` : ''}
      ${one ? '' : `<button type="button" class="linky fc-toggle" data-toggle="${esc(card.key)}" aria-expanded="${open}">
          ${open ? 'Hide' : `Show ${count(brews.length, card.espresso ? 'shot' : 'cup', card.espresso ? 'shots' : 'cups')}`}</button>
        <div class="fc-brews" ${open ? '' : 'hidden'}>${brews.map(brewRow).join('')}</div>`}`;
  }
  if (card.kind === 'bean') {
    const b = card.bean;
    return `<a class="fc-bean" href="#/bean/${esc(b.id)}">
      <span class="fc-bean-img"><img data-beanimg="${esc(b.id)}" alt="" hidden>${esc((b.name || '?').charAt(0).toUpperCase())}</span>
      <span><span class="fc-title">${esc(b.name || 'Untitled')}</span>
        <span class="fc-sub">${esc([b.roaster, b.origin, b.process].filter(Boolean).join(' · '))}</span></span></a>`;
  }
  if (card.kind === 'visit') {
    const v = card.visit;
    return `${Number(v.rating) ? `<div class="fc-stars">${stars(Number(v.rating))}</div>` : ''}
      ${v.notes ? `<div class="fc-note">${esc(v.notes)}</div>` : ''}
      ${v.photos?.length ? `<div class="fc-photos n${Math.min(v.photos.length, 4)}">${v.photos.slice(0, 4).map((p, i) =>
        `<button type="button" class="fc-ph" data-vphoto="${esc(v.id)}:${esc(p.id)}"><img data-vimg="${esc(v.id)}:${esc(p.id)}" data-size="${i === 0 ? 'full' : 'thumb'}" alt="">
          ${i === 3 && v.photos.length > 4 ? `<span class="fc-more">+${v.photos.length - 4}</span>` : ''}</button>`).join('')}</div>` : ''}
      ${!Number(v.rating) && !v.notes && !v.photos?.length ? `<div class="fc-sub">${esc(card.cafe.address || '')}</div>` : ''}`;
  }
  return `<div class="fc-sub">${esc(card.cafe.address || '')}</div>`;
}

export async function render(root) {
  const [beans, cafes, brews, visits] = await Promise.all([
    listBeans({ shared: true }), listCafes({ shared: true }), idb.all('brews'), allVisits(),
  ]);
  const cards = buildFeed({ beans, cafes, brews, visits });
  const hearts = await heartsByCard();
  const members = membersById();
  const me = userId();
  const who = (uid) => members.get(uid)?.display_name || (uid === me ? 'You' : 'Someone');
  const others = sharingMembers().length;

  const view = h(`<div>
    <div class="topbar"><div><h1>Drip</h1>
      <div class="sub">${others ? 'What everyone’s been drinking' : 'What you’ve been drinking'}</div></div></div>
    <div class="view" data-list></div>
  </div>`);
  const list = view.querySelector('[data-list]');

  if (!cards.length) {
    list.innerHTML = empty('cup', 'Nothing here yet', 'Brews, new bags and café visits show up here as they’re logged.');
    root.appendChild(view);
    return { destroy() {} };
  }

  const now = new Date();
  const cardHTML = (c) => `<article class="glass feed-card" data-key="${esc(c.key)}">
      <header class="fc-head">${ownerBadge(members.get(c.user_id), { compact: true })}
        <span class="fc-line">${headline(c, who(c.user_id))}</span>
        <time class="fc-ago" datetime="${c.at.toISOString()}">${esc(ago(c.at, now))}</time></header>
      ${body(c)}
      ${heartRow(c.key)}
    </article>`;

  function heartRow(key) {
    const who_ = hearts.get(key) || [];
    const on = who_.includes(me);
    const names = [...who_].sort((a, b) => (a === me) - (b === me)).map(u => (u === me ? 'You' : who(u)));
    return `<footer class="fc-foot">
      <button type="button" class="heart-btn" data-heart="${esc(key)}" aria-pressed="${on}"
        aria-label="${on ? 'Take back your heart' : 'Heart this'}">${icon(on ? 'heartFill' : 'heart')}
        ${who_.length ? `<span class="hc">${who_.length}</span>` : ''}</button>
      ${names.length ? `<span class="fc-names">${esc(names.join(', '))}</span>` : ''}
    </footer>`;
  }

  let painted = 0;
  const sentinel = h('<div class="feed-more" aria-hidden="true"></div>');
  function more() {
    const next = cards.slice(painted, state.shown);
    if (!next.length) return;
    const frag = h(`<div>${next.map(cardHTML).join('')}</div>`);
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

  list.addEventListener('click', async (e) => {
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
      t.nextElementSibling.hidden = !open;
      return;
    }
    const ph = e.target.closest('[data-vphoto]');
    if (ph) {
      const [vid, pid] = ph.dataset.vphoto.split(':');
      const v = visits.find(x => x.id === vid);
      const p = v?.photos.find(x => x.id === pid);
      if (p) showVisitPhoto(v, p);
    }
  });

  function loadImages(node, card) {
    if (!card) return;
    if (card.kind === 'brews') {
      node.querySelectorAll('img[data-brewimg]').forEach(async (img) => {
        const b = card.brews.find(x => x.id === img.dataset.brewimg);
        const url = b && await brewImageURL(b, img.dataset.size === 'full' ? 'full' : 'thumb');
        if (url) img.src = url;
      });
    } else if (card.kind === 'bean') {
      const img = node.querySelector('img[data-beanimg]');
      beanImageURL(card.bean).then(url => { if (url && img) { img.src = url; img.hidden = false; } });
    } else if (card.kind === 'visit') {
      node.querySelectorAll('img[data-vimg]').forEach(async (img) => {
        const pid = img.dataset.vimg.split(':')[1];
        const p = card.visit.photos.find(x => x.id === pid);
        const url = p && await visitPhotoURL(card.visit, p, img.dataset.size === 'full' ? 'full' : 'thumb');
        if (url) img.src = url;
      });
    }
  }

  root.appendChild(view);
  return { destroy() { io.disconnect(); } };
}
