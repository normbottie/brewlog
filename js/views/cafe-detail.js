/* One cafe — edit in place. */

import {
  getCafe, saveCafe, removeCafe, isForeign, membersById, canEdit, isWishlist,
  beansForCafe, beanImageURL, listVisits, visitPhotoURL, verdictOf,
} from '../store.js';
import { visitSheet, showVisitPhoto } from './visit-sheet.js';
import { h, esc, icon, toast, confirmSheet, fmtDate, ownerBadge, goReplace, goBack, verdictTag, thumbIcon } from '../ui.js';
import { loadGoogleMaps, createMap, htmlMarker, mapUnavailable } from '../gmap.js';

export async function render(root, id) {
  const cafe = await getCafe(id);
  if (!cafe || cafe.deleted) {
    root.innerHTML = `<div class="view"><div class="empty glass card-pad">
      <h3>Café not found</h3><p>It may have been deleted.</p></div></div>`;
    return;
  }

  const hasPin = Number.isFinite(cafe.lat) && Number.isFinite(cafe.lng);
  const foreign = isForeign(cafe);
  const owner = foreign ? membersById().get(cafe.user_id) : null;
  // an admin may correct anyone's entry; for everyone else shared is read-only
  const locked = foreign && !canEdit(cafe);
  const want = isWishlist(cafe);
  /* Shared scope: a friend's bag bought at your café is worth seeing here,
     and ids can't collide. */
  const beans = await beansForCafe(cafe.id, { shared: true });
  const visits = await listVisits(cafe.id);
  const visitCard = (v) => `<div class="glass visit-card" data-visit="${esc(v.id)}" ${locked ? '' : 'role="button" tabindex="0"'}>
      <div class="visit-head">
        <span class="visit-date">${fmtDate(v.visited_on)}</span>
        ${verdictTag(verdictOf(v)) || '<span class="hint" style="margin:0">No rating</span>'}
        ${locked ? '' : `<span class="chev">${icon('back')}</span>`}
      </div>
      ${v.notes ? `<div class="visit-notes">${esc(v.notes)}</div>` : ''}
      ${v.photos?.length ? `<div class="visit-photos">${v.photos.map(p =>
        `<button type="button" class="vp" data-photo="${esc(v.id)}:${esc(p.id)}" aria-label="Open photo"><img data-vimg="${esc(v.id)}:${esc(p.id)}" alt=""></button>`).join('')}</div>` : ''}
    </div>`;

  const view = h(`<div>
    <div class="topbar">
      <button class="icon-btn" data-back aria-label="Back">${icon('back')}</button>
      <div class="spacer"></div>
      ${locked ? '' : `<button class="icon-btn btn-danger" data-del aria-label="Delete">${icon('trash')}</button>`}
    </div>
    <div class="view">
      <div class="glass card-pad" style="text-align:center">
        <div class="avatar" style="width:62px;height:62px;border-radius:20px;margin:2px auto 12px;
             display:grid;place-items:center;font-weight:700;font-size:24px;color:#1B1410;
             background:linear-gradient(163deg,var(--tan-bright),#A98A62)">
          ${esc((cafe.name || '?').trim().charAt(0).toUpperCase())}
        </div>
        <h2 style="margin:0;font-size:23px;letter-spacing:-.02em">${esc(cafe.name || 'Untitled')}</h2>
        <div class="hint" style="margin-top:5px">${esc(cafe.address || 'No address')}</div>
        ${want ? `<div class="chip chip-want" style="margin-top:14px">Not visited yet</div>`
          : `<div class="cafe-verdict" style="margin-top:14px">${verdictTag(verdictOf(cafe), { size: 18 }) || '<span class="hint" style="margin:0">Not rated</span>'}
               ${visits.length > 1 ? `<span class="verdict-mix">${['up', 'neutral', 'down'].map(k => {
                 const n = visits.filter(v => verdictOf(v) === k).length;
                 return n ? `<span>${thumbIcon(k, 13, 'currentColor')} ${n}</span>` : ''; }).join('')}</span>` : ''}</div>
             <div class="hint" style="margin-top:6px">${[
               visits.length ? (visits.length === 1 ? '1 visit' : `${visits.length} visits`) : '',
               cafe.visited_on ? `last ${fmtDate(cafe.visited_on)}` : ''].filter(Boolean).join(' · ')}</div>`}
        ${locked ? '' : `<button class="btn-primary btn-block" data-log style="margin-top:14px">Log a visit</button>`}
        ${foreign ? `<div class="read-only-note" style="margin-top:14px;justify-content:center">
          ${ownerBadge(owner)} <span>${locked ? 'Shared entry — read only'
            : 'Shared entry — you are editing it as an admin'}</span></div>` : ''}
      </div>

      ${hasPin ? `<div id="map" style="margin-top:16px;height:240px"></div>
        <div style="display:flex;gap:9px;margin-top:10px">
          <a class="btn btn-sm" style="flex:1" target="_blank" rel="noopener"
             href="https://www.openstreetmap.org/?mlat=${cafe.lat}&mlon=${cafe.lng}#map=17/${cafe.lat}/${cafe.lng}">Open in OSM</a>
          <a class="btn btn-sm" style="flex:1" target="_blank" rel="noopener"
             href="https://maps.apple.com/?ll=${cafe.lat},${cafe.lng}&q=${encodeURIComponent(cafe.name || 'Cafe')}">Directions</a>
        </div>` : ''}

      ${visits.length ? `<h2 class="section">Visits</h2>
        <div data-visits>${visits.map(visitCard).join('')}</div>` : ''}

      ${beans.length ? `<h2 class="section">Beans from here</h2>
        <div data-beans>${beans.map(b => `
          <a class="glass cafe-row" href="#/bean/${esc(b.id)}">
            <div class="avatar shot">
              ${esc((b.name || b.roaster || '?').trim().charAt(0).toUpperCase())}
              <img data-beanimg="${esc(b.id)}" alt="" hidden>
            </div>
            <div class="body">
              <div class="nm">${esc(b.name || 'Untitled')}</div>
              <div class="addr">${esc(b.roaster || '—')}</div>
            </div>
            <span class="chev">${icon('back')}</span>
          </a>`).join('')}</div>` : ''}

      <h2 class="section">Notes</h2>
      <div class="glass card-pad">
        <textarea data-notes ${locked ? 'readonly' : ''} placeholder="What to order, seating, wifi…">${esc(cafe.notes)}</textarea>
      </div>

      <div style="height:18px"></div>
      ${locked ? '' : '<button class="btn-primary btn-block" data-save>Save notes</button>'}
      <div class="hint" style="text-align:center;margin-top:12px">Added ${fmtDate(cafe.created_at)}</div>
    </div>
  </div>`);

  view.querySelector('[data-back]').onclick = () =>
    goBack('#/cafes');

  view.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (await confirmSheet('Delete this café?', `“${cafe.name || 'Untitled'}” will be removed.`)) {
      await removeCafe(cafe.id);
      toast('Deleted');
      goReplace('#/cafes');
    }
  });

  const refresh = () => document.dispatchEvent(new CustomEvent('brewlog:data'));
  view.querySelector('[data-log]')?.addEventListener('click', () => visitSheet(cafe, null, refresh));
  view.querySelector('[data-visits]')?.addEventListener('click', (e) => {
    const ph = e.target.closest('[data-photo]');
    if (ph) {
      const [vid, pid] = ph.dataset.photo.split(':');
      const v = visits.find(x => x.id === vid);
      const p = v?.photos.find(x => x.id === pid);
      if (p) showVisitPhoto(v, p);
      return;
    }
    const card = e.target.closest('[data-visit]');
    if (!card || locked) return;
    visitSheet(cafe, visits.find(x => x.id === card.dataset.visit), refresh);
  });

  view.querySelector('[data-save]')?.addEventListener('click', async () => {
    cafe.notes = view.querySelector('[data-notes]').value;
    await saveCafe(cafe);
    toast('Saved');
    refresh();
  });

  root.appendChild(view);

  if (hasPin) {
    const el = view.querySelector('#map');
    loadGoogleMaps().then(() => {
      if (!el.isConnected) return;
      const map = createMap(el, { center: { lat: cafe.lat, lng: cafe.lng }, zoom: 16, controls: false });
      htmlMarker(map, { lat: cafe.lat, lng: cafe.lng }, '<div class="pin"></div>', { title: cafe.name || '' });
    }).catch(err => mapUnavailable(el, err.message));
  }

  beans.forEach(async (b) => {
    const url = await beanImageURL(b);
    const img = view.querySelector(`[data-beanimg="${b.id}"]`);
    if (url && img) { img.src = url; img.hidden = false; }
  });

  for (const v of visits) for (const p of v.photos || []) {
    visitPhotoURL(v, p, 'thumb').then(url => {
      const img = view.querySelector(`[data-vimg="${v.id}:${p.id}"]`);
      if (url && img) img.src = url;
    });
  }

  return { destroy() {} };
}
