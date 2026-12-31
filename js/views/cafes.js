/* Cafes — map, list, star ratings. */

import { listCafes, saveCafe, blankCafe, membersById, sharingMembers, isForeign, isWishlist, saveVisit, blankVisit, verdictOf } from '../store.js';
import { h, esc, icon, empty, sheet, toast, ownerBadge, memberColor, verdictPicker, bindVerdict, verdictTag, VERDICT_WORDS } from '../ui.js';
import { nearbyCafes, searchPlacesByName, locate, formatDistance, distanceMeters, addressAt, googleDetails } from '../places.js';
import { clusterLayer } from '../cluster.js';
import { photoPicker, bindPhotoDate } from './visit-sheet.js';
import { localDay } from '../store.js';
import { matches } from '../search.js';
import {
  loadGoogleMaps, mapUnavailable, createMap, htmlMarker, markerPos, removeMarker,
  center, fitPoints, fitCircle, visibleRadius,
} from '../gmap.js';

let mapRef = null;
let clusters = null;

const scope = { shared: false };
const LS_SHARED = 'brewlog.scope.cafes';
const LS_SORT = 'brewlog.sort.cafes';
/* 'visited' = most recently visited first, 'name' = A-Z. */
let sortBy = 'visited';
try { if (localStorage.getItem(LS_SORT) === 'name') sortBy = 'name'; } catch {}
try { scope.shared = localStorage.getItem(LS_SHARED) === '1'; } catch {}

let lastQuery = '';

export async function render(root) {
  const others = sharingMembers();
  if (!others.length) scope.shared = false;
  const cafes = await listCafes({ shared: scope.shared });
  const members = membersById();

  const view = h(`<div>
    <div class="topbar">
      <div>
        <h1>Cafés</h1>
        <div class="sub">${(() => {
          const w = cafes.filter(isWishlist).length;
          const v = cafes.length - w;
          return [v ? `${v} visited` : '', w ? `${w} want to go` : ''].filter(Boolean).join(' · ') || 'Nothing yet';
        })()}</div>
      </div>
    </div>
    <div class="view">
      <!-- not in the top-right corner: a phone's camera cut-out sits right over it (Norm, 2026-12-30) -->
      <button class="btn-primary btn-block add-cafe-btn" data-add>${icon('plus')} Add a café</button>
      <div id="map"></div>
      <div style="display:flex;gap:9px;margin-top:12px">
        <button class="btn-primary" style="flex:1;white-space:nowrap" data-near>
          ${icon('locate')} Walking distance
        </button>
        <button data-here style="flex:1;white-space:nowrap">This map area</button>
      </div>
      <div class="area-bar" data-areabar hidden>
        <button class="btn-primary" style="flex:1" data-runsearch>Search this area</button>
        <button style="flex:0 0 auto" data-cancelarea>Cancel</button>
      </div>
      <div class="hint" data-nearstatus style="margin-top:8px">Or tap anywhere on the map to drop a pin — you can drag it to fine-tune, and close the sheet to cancel.</div>
      <div class="search-bar" style="margin-top:16px">
        ${icon('search')}
        <input type="search" enterkeyhint="search" placeholder="Search your cafés, or find a new one" data-q>
      </div>
      <div data-findweb></div>
      <div class="scope-toggle" data-sort style="margin-top:12px">
        <button data-sb="visited" aria-pressed="${sortBy === 'visited'}">Last visited</button>
        <button data-sb="name" aria-pressed="${sortBy === 'name'}">A–Z</button>
      </div>
      ${others.length ? `<div class="scope-toggle" data-scope>
        <button data-sc="mine" aria-pressed="${!scope.shared}">Mine</button>
        <button data-sc="all" aria-pressed="${scope.shared}">Everyone</button>
      </div>` : ''}
      <div data-list></div>
    </div>
  </div>`);

  const listEl = view.querySelector('[data-list]');
  const qEl = view.querySelector('[data-q]');
  qEl.value = lastQuery;   // a sync redraws this screen; keep what was typed
  const findWeb = view.querySelector('[data-findweb]');

  /* The search box only knows about places you've already logged, so give
     the same query somewhere to go when you're looking for one you haven't. */
  function paintFindWeb() {
    const q = qEl.value.trim();
    // with nothing of yours matching, finding it is the obvious next step
    const none = q && !cafes.some(c => matches([c.name, c.address, c.notes], q));
    findWeb.innerHTML = q
      ? `<button class="${none ? 'btn-primary' : 'btn-sm'} btn-block" data-osm style="margin-top:12px">
           ${icon('search')} Find “${esc(q)}” on Google
         </button>`
      : '';
  }

  /* A-Z is a plain name sort. "Last visited" reads visited_on, which is a
     date-only string, so same-day visits would otherwise come back in
     whatever order IndexedDB handed them over — updated_at breaks the tie. */
  function sorted(rows) {
    const copy = rows.slice();
    if (sortBy === 'name') {
      copy.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined,
        { sensitivity: 'base', numeric: true }));
    } else {
      copy.sort((a, b) =>
        (b.visited_on || '').localeCompare(a.visited_on || '') ||
        (b.updated_at || '').localeCompare(a.updated_at || ''));
    }
    return copy;
  }

  function paint() {
    paintFindWeb();
    /* Folded on both sides. The apostrophe iOS substitutes as you type (’)
       and the one on the keyboard (') are the same character as far as
       finding "Sweet Caroline's" goes, and so is leaving it out. */
    const rows = cafes.filter(c => matches([c.name, c.address, c.notes], qEl.value));
    if (!cafes.length) {
      listEl.innerHTML = empty('map', 'No cafés yet',
        'Add the places you drink at, rate them, and keep notes on what to order.');
      return;
    }
    if (!rows.length) {
      listEl.innerHTML = empty('search', 'None of yours match',
        'Tap Find above (or Search on the keyboard) to look it up and save it to Want to go.');
      return;
    }
    /* Places you mean to try are a different kind of thing from places you
       have an opinion about, so they get their own section rather than
       sitting in the list behind an empty row of stars. */
    const want = sorted(rows.filter(isWishlist));
    const been = sorted(rows.filter(c => !isWishlist(c)));
    listEl.innerHTML =
      `<h2 class="section">Want to go · ${want.length}</h2>` +
      (want.length ? cards(want)
        : `<div class="hint" style="margin:-4px 0 14px">Nothing here yet. Search the map and tap
           <strong>Want to go</strong> on a café, or switch on Want to go when adding one.</div>`) +
      (been.length ? `<h2 class="section">Visited · ${been.length}</h2>${cards(been)}` : '');
  }

  function cards(rows) {
    return rows.map(c => {
      const foreign = isForeign(c);
      const owner = foreign ? members.get(c.user_id) : null;
      return `
      <button class="glass cafe-row ${foreign ? 'shared' : ''}"
        ${foreign ? `style="--owner:${memberColor(owner?._slot ?? -1)}"` : ''}
        data-go="#/cafe/${esc(c.id)}">
        <div class="avatar">${esc((c.name || '?').trim().charAt(0).toUpperCase())}</div>
        <div class="body">
          <div class="nm">${esc(c.name || 'Untitled')}</div>
          <div class="addr">${esc(c.address || 'No address')}</div>
          <div style="margin-top:5px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            ${isWishlist(c) ? '<span class="chip chip-want">Not visited yet</span>' : verdictTag(verdictOf(c))}
            ${foreign ? ownerBadge(owner) : ''}
          </div>
        </div>
      </button>`;
    }).join('');
  }

  qEl.addEventListener('input', () => { lastQuery = qEl.value; paint(); });
  // the keyboard's Search key looks it up when none of yours match
  qEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const btn = findWeb.querySelector('[data-osm]');
    if (btn && !cafes.some(c => matches([c.name, c.address, c.notes], qEl.value))) { qEl.blur(); btn.click(); }
  });

  /* Sort is a view preference, not a data change: repaint the list rather
     than dispatching brewlog:data, which would re-route and rebuild the map. */
  view.querySelector('[data-sort]')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sb]');
    if (!b || b.dataset.sb === sortBy) return;
    sortBy = b.dataset.sb;
    try { localStorage.setItem(LS_SORT, sortBy); } catch {}
    view.querySelectorAll('[data-sb]').forEach(el => {
      el.setAttribute('aria-pressed', String(el.dataset.sb === sortBy));
    });
    paint();
  });

  view.querySelector('[data-scope]')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sc]');
    if (!b) return;
    scope.shared = b.dataset.sc === 'all';
    try { localStorage.setItem(LS_SHARED, scope.shared ? '1' : '0'); } catch {}
    document.dispatchEvent(new CustomEvent('brewlog:data'));
  });
  listEl.addEventListener('click', e => {
    const b = e.target.closest('[data-go]');
    if (b) location.hash = b.dataset.go;
  });

  view.querySelector('[data-add]').onclick = () =>
    addCafeSheet(null, cafes, paint, { near: mapRef ? center(mapRef) : null });

  const nearStatus = view.querySelector('[data-nearstatus]');

  /* ---- the search area -------------------------------------------------
     The circle used to appear *after* a search, to explain where the results
     had come from — and the radius was chosen for you, escalating from 2.4km
     to 8km until something turned up. So "Near me" could quietly search five
     miles. Now the circle comes first and is yours: drag the middle to move
     it, drag the grip on its edge to resize, and nothing is queried until you
     say so. What you see is exactly what gets searched. */
  const areaBar = view.querySelector('[data-areabar]');
  const MIN_R = 150, MAX_R = 10000;
  const WALKING = 800;                       // ~half a mile
  let area = null;                           // { center: {lat, lng}, radius: m }
  let areaCircle = null, centerGrip = null, edgeGrip = null;

  const clampR = (r) => Math.min(MAX_R, Math.max(MIN_R, r));

  /* A point `meters` due east of centre — where the resize grip parks. */
  function eastOf(center, meters) {
    const perDeg = 111320 * Math.cos(center.lat * Math.PI / 180);
    return { lat: center.lat, lng: center.lng + meters / (perDeg || 1) };
  }

  function areaLabel() {
    const btn = view.querySelector('[data-runsearch]');
    if (btn && area && !btn.disabled) {
      btn.textContent = `Search this area · ${formatDistance(area.radius)}`;
    }
  }

  function clearArea() {
    if (areaCircle) areaCircle.setMap(null);
    removeMarker(centerGrip);
    removeMarker(edgeGrip);
    areaCircle = centerGrip = edgeGrip = null;
    area = null;
    areaBar.hidden = true;
  }

  function setArea(c, radius) {
    if (!mapRef) return;
    clearArea();
    area = { center: { lat: c.lat, lng: c.lng }, radius: clampR(radius) };

    areaCircle = new google.maps.Circle({
      map: mapRef, center: area.center, radius: area.radius,
      strokeColor: '#E4C79A', strokeWeight: 1.5, strokeOpacity: .8,
      fillColor: '#E4C79A', fillOpacity: .09,
      clickable: false,
    });
    centerGrip = htmlMarker(mapRef, area.center, '<div class="area-dot"></div>',
      { draggable: true, anchor: 'center', zIndex: 900, title: 'Drag to move the search area' });
    edgeGrip = htmlMarker(mapRef, eastOf(area.center, area.radius), '<div class="area-grip"></div>',
      { draggable: true, anchor: 'center', zIndex: 900, title: 'Drag to resize the search area' });

    [centerGrip, edgeGrip].forEach(m => m.classList?.add('area-marker'));
    /* An AdvancedMarkerElement only updates .position when the drag ends; while
       it moves, the drag event carries where it is. Reading .position mid-drag
       left the circle where it was and the grip wandering off on its own. */
    const at = (e, m) => (e?.latLng ? { lat: e.latLng.lat(), lng: e.latLng.lng() } : markerPos(m));
    const moveTo = (p) => {
      area.center = p;
      areaCircle.setCenter(area.center);
      edgeGrip.position = eastOf(area.center, area.radius);
    };
    const resizeTo = (p) => {
      area.radius = clampR(distanceMeters(area.center, p));
      areaCircle.setRadius(area.radius);
      areaLabel();
    };
    centerGrip.addListener('drag', (e) => moveTo(at(e, centerGrip)));
    centerGrip.addListener('dragend', (e) => moveTo(at(e, centerGrip)));
    edgeGrip.addListener('drag', (e) => resizeTo(at(e, edgeGrip)));
    /* Snap the grip back to due east on release (and onto the edge, if it was
       dragged past the largest circle), so it doesn't drift round the circle
       and become hard to find next time. */
    edgeGrip.addListener('dragend', (e) => {
      resizeTo(at(e, edgeGrip));
      edgeGrip.position = eastOf(area.center, area.radius);
    });

    areaBar.hidden = false;
    areaLabel();
    nearStatus.textContent =
      'Drag the middle to move the circle, or the grip on its edge to resize. Nothing is searched until you tap Search.';
    fitCircle(mapRef, area.center, area.radius);
  }

  async function runSearch(btn) {
    if (!area) return;
    const point = { lat: area.center.lat, lng: area.center.lng };
    const radius = area.radius;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Searching…`;
    nearStatus.innerHTML = `<span class="busy"><span class="spinner"></span>Searching for cafés…</span>`;
    try {
      const results = await nearbyCafes(point, radius);
      if (!results.length) {
        nearStatus.innerHTML =
          `No cafés found inside that circle — widen it and search again, ` +
          `or tap the map to add one yourself.`;
        return;
      }
      nearStatus.textContent =
        `${results.length} found within ${formatDistance(radius)} of the circle's centre.`;
      showNearbySheet(results, cafes, paint);
    } catch (err) {
      nearStatus.textContent = err.message || 'Could not search for cafés';
    } finally {
      btn.disabled = false;
      areaLabel();
    }
  }

  /* Look a place up by name, whether or not it's near the map. */
  findWeb.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-osm]');
    if (!btn) return;
    const q = qEl.value.trim();
    if (!q) return;
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Looking up “${esc(q)}”…`;
    nearStatus.innerHTML = `<span class="busy"><span class="spinner"></span>Looking it up…</span>`;
    try {
      const near = mapRef ? center(mapRef) : null;
      const found = await searchPlacesByName(q, near);
      if (!found.length) {
        nearStatus.textContent =
          `Nothing within reach of the map matches “${q}”. Pan the map to the right ` +
          `area and try again, or tap the map to place it yourself.`;
        return;
      }
      nearStatus.textContent = `${found.length} place${found.length === 1 ? '' : 's'} match “${q}”.`;
      if (mapRef) {
        clearArea(); // a name lookup replaces any area circle
        mapRef.setCenter({ lat: found[0].lat, lng: found[0].lng });
        mapRef.setZoom(Math.max(mapRef.getZoom(), 14));
      }
      showNearbySheet(found, cafes, paint, {
        title: `Matches for “${q}”`,
        hint: 'Tap Want to go to save one, or tap it to rate a visit.',
      });
    } catch (err) {
      nearStatus.textContent = err.message || 'Could not search for places';
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  });

  /* Walking distance places the circle round you and searches it straight away
     (Norm, 2026-12-28: the extra tap was just another step). This map area only
     places a circle, sized to the screen, to adjust before searching. Either
     circle can be dragged and searched again with the Search button. */
  view.querySelector('[data-near]').onclick = async (e) => {
    const btn = e.currentTarget;
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Finding you…`;
    let placed = false;
    try {
      setArea(await locate(), WALKING);
      placed = !!area;
    } catch (err) {
      nearStatus.textContent = err.message || 'Could not find you';
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
    }
    if (placed) runSearch(view.querySelector('[data-runsearch]'));
  };

  view.querySelector('[data-here]').onclick = () => {
    if (!mapRef) { nearStatus.textContent = 'Map is still loading'; return; }
    /* the largest circle that still fits on screen */
    setArea(center(mapRef), visibleRadius(mapRef));
  };

  view.querySelector('[data-cancelarea]').onclick = () => {
    clearArea();
    nearStatus.textContent = '';
  };

  view.querySelector('[data-runsearch]').onclick = (e) => runSearch(e.currentTarget);

  root.appendChild(view);
  paint();

  /* ---- map ---- */
  /* Google's terms let us keep its coordinates for 30 days: refresh any
     café saved from a Google result before then (see refreshGoogleCafes). */
  refreshGoogleCafes(cafes).then((changed) => {
    if (changed && clusters) clusters.set(cafes.filter(c => Number.isFinite(c.lat) && Number.isFinite(c.lng)));
  });

  const pinned = cafes.filter(c => Number.isFinite(c.lat) && Number.isFinite(c.lng));
  const mapEl = view.querySelector('#map');
  try {
    await loadGoogleMaps();
  } catch (err) {
    mapUnavailable(mapEl, err.message);
    return { destroy() {} };
  }
  if (!mapEl.isConnected) return { destroy() {} };   // navigated away while loading

  const map = createMap(mapEl, {
    center: pinned.length ? { lat: pinned[0].lat, lng: pinned[0].lng } : { lat: 40.7128, lng: -74.006 },
    zoom: pinned.length ? 13 : 11,
  });
  mapRef = map;
  /* A seam for the tests: clustering is a function of zoom, and driving
     that through the zoom control one click at a time makes for a test
     that checks the control more than the clustering. Reading only. */
  window.__brewlogMap = map;

  /* A hollow pin reads as "not been there yet" without needing a legend. */
  const pinHtml = (c) => {
    const want = isWishlist(c);
    if (!isForeign(c)) return `<div class="pin${want ? ' want' : ''}"></div>`;
    const color = memberColor(members.get(c.user_id)?._slot ?? -1);
    return `<div class="pin${want ? ' want' : ''}" style="${
      want ? `border-color:${color};color:${color}` : `background:${color}`}"></div>`;
  };

  const popup = new google.maps.InfoWindow();
  const pinFor = (c) => {
    const m = htmlMarker(map, { lat: c.lat, lng: c.lng }, pinHtml(c), { title: c.name || 'Untitled' });
    const who = isForeign(c) ? members.get(c.user_id)?.display_name || 'Member' : null;
    m.addListener('click', () => {
      /* The name goes in Google's header row, beside its close button, which
         was otherwise an empty band above the name. */
      const head = document.createElement('strong');
      head.className = 'map-popup-name';
      head.textContent = c.name || 'Untitled';
      popup.setHeaderContent(head);
      popup.setContent(`<div class="map-popup">
        ${isWishlist(c) ? '<span class="who">Want to go</span><br>'
          : verdictOf(c) ? `${verdictTag(verdictOf(c))}<br>` : ''}
        ${who ? `<span class="who">rated by ${esc(who)}</span><br>` : ''}
        <a href="#/cafe/${esc(c.id)}">Open</a></div>`);
      popup.open({ map, anchor: m });
    });
    return m;
  };

  /* Pins that overlap are merged into a count, splitting apart as you zoom
     in — a dozen cafés in one neighbourhood were otherwise a single
     unreadable pile. */
  const clusterHtml = (group) => {
    const size = group.length > 24 ? 46 : group.length > 8 ? 41 : 36;
    return `<div class="pin-cluster" style="width:${size}px;height:${size}px">${group.length}</div>`;
  };

  google.maps.event.addListenerOnce(map, 'idle', () => {
    clusters = clusterLayer(map, { marker: pinFor, clusterHtml });
    clusters.set(pinned);
    if (pinned.length > 1) fitPoints(map, pinned, 40);
  });

  /* Tapping the map drops a draggable pin you can nudge into place; the
     details sheet opens alongside it, and the pin clears if you cancel.

     Held back a beat, because a double tap is two clicks: without the delay
     the first one opened the add-a-café sheet over the top of the zoom you
     were actually asking for. */
  let draft = null;
  let dropTimer = null;

  map.addListener('dblclick', () => { clearTimeout(dropTimer); dropTimer = null; });
  map.addListener('click', (e) => {
    if (!e.latLng) return;
    const at = { lat: e.latLng.lat(), lng: e.latLng.lng() };
    clearTimeout(dropTimer);
    dropTimer = setTimeout(() => dropPin(at), 260);
  });

  function dropPin(at) {
    dropTimer = null;
    popup.close();
    removeMarker(draft);
    draft = htmlMarker(map, at,
      '<div class="pin-drop"><div class="pin-tip">Drag me to adjust</div><div class="pin"></div></div>',
      { draggable: true, zIndex: 1000 });

    let openSheetHandle = null;
    const openSheet = () => {
      openSheetHandle?.close();
      openSheetHandle = addCafeSheet(markerPos(draft), cafes, () => {
        removeMarker(draft); draft = null;
        paint();
      });
    };

    // moving the pin reopens the sheet with the new coordinates
    draft.addListener('dragstart', () => openSheetHandle?.close());
    draft.addListener('dragend', openSheet);
    openSheet();
  }

  /* try to centre on the user, without nagging if denied */
  if (!pinned.length && navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      p => { map.setCenter({ lat: p.coords.latitude, lng: p.coords.longitude }); map.setZoom(14); },
      () => {},
      { timeout: 6000 }
    );
  }

  return {
    destroy() {
      clusters?.remove();
      clusters = null;
      mapRef = null;   // the map goes with its element
    },
  };
}

/* ------------------------------------------------------------------ */

/* Google lets us keep its coordinates (and the address it gave) for 30 days,
   and its place IDs indefinitely. So a café saved from a Google result keeps
   its place_id, and its location is re-fetched once it's 25 days old. An
   address you've edited is yours and is left alone. If Google no longer
   knows the place and the coordinates are past 30 days, they're dropped
   (the café stays, without a pin). Only your own cafés; at most 25 a visit. */
const GEO_REFRESH_DAYS = 25, GEO_MAX_DAYS = 30;
let refreshing = false;

async function refreshGoogleCafes(cafes) {
  if (refreshing) return false;
  const age = (c) => (Date.now() - Date.parse(c.geo_at || 0)) / 864e5;
  const stale = cafes.filter(c => c.place_id && !isForeign(c) && !(age(c) < GEO_REFRESH_DAYS)).slice(0, 25);
  if (!stale.length) return false;
  refreshing = true;
  try {
    const found = await googleDetails(stale.map(c => c.place_id));
    if (!found) return false;   // Google unavailable: try again next visit
    let changed = false;
    for (const c of stale) {
      const g = found[c.place_id];
      if (g && g.missing) {
        if (age(c) > GEO_MAX_DAYS) {
          c.lat = null; c.lng = null; delete c.place_id; delete c.geo_at;
          await saveCafe(c); changed = true;
        }
        continue;
      }
      if (!g) continue;
      const addressWasGoogles = c.google_address && c.address === c.google_address;
      c.lat = g.lat; c.lng = g.lng;
      c.place_id = g.id || c.place_id;
      c.geo_at = new Date().toISOString();
      if (addressWasGoogles && g.address) { c.address = g.address; c.google_address = g.address; }
      await saveCafe(c);
      changed = true;
    }
    return changed;
  } catch {
    return false;
  } finally {
    refreshing = false;
  }
}

/* Google's rating and a link to the place on Google Maps, under a result's address. */
function googleLine(c) {
  const bits = [];
  if (Number.isFinite(c.google_rating)) {
    const n = c.google_rating_count;
    bits.push(`<span class="g-rating"><span aria-hidden="true">★</span> ${c.google_rating.toFixed(1)}`
      + (Number.isFinite(n) ? ` <span class="g-count">(${n.toLocaleString()})</span>` : '') + '</span>');
  }
  if (c.maps_url) {
    bits.push(`<a class="g-maps" href="${esc(c.maps_url)}" target="_blank" rel="noopener">Google Maps ↗</a>`);
  }
  return bits.length ? `<div class="g-line">${bits.join('')}</div>` : '';
}

/** Place search results, with the ones you've already rated marked. */
function showNearbySheet(found, cafes, onDone, opts = {}) {
  if (!found.length) return;
  const title = opts.title || `${found.length} café${found.length === 1 ? '' : 's'} nearby`;
  const hint = opts.hint ||
    'Tap one to rate it. Missing somewhere? Close this and tap the map.';

  sheet(title, (close) => {
    const already = (c) =>
      cafes.find(x => Number.isFinite(x.lat) &&
        distanceMeters({ lat: x.lat, lng: x.lng }, { lat: c.lat, lng: c.lng }) < 60);

    const node = h(`<div>
      <div class="hint" style="margin:-2px 0 14px;padding-top:2px">${esc(hint)}</div>
      <div data-rows></div>
      ${found.some(c => c.source === 'google')
        ? '<div class="hint" style="margin-top:12px;text-align:center">Results from Google</div>'
        : '<div class="hint" style="margin-top:12px;text-align:center">© OpenStreetMap contributors</div>'}
    </div>`);

    node.querySelector('[data-rows]').innerHTML = found.map((c, i) => {
      const mine = already(c);
      return `<div class="glass cafe-row" role="button" tabindex="0" data-i="${i}">
        <div class="avatar">${esc(c.name.trim().charAt(0).toUpperCase())}</div>
        <div class="body">
          <div class="nm">${esc(c.name)}</div>
          <div class="addr">${esc(c.address || c.tags?.['addr:street'] || 'No address on file')}</div>
          ${googleLine(c)}
          ${mine && verdictOf(mine) ? `<div style="margin-top:5px">${verdictTag(verdictOf(mine))}</div>` : ''}
        </div>
        <div style="flex:0 0 auto;text-align:right">
          ${Number.isFinite(c.distance) ? `<div class="chip chip-muted">${esc(formatDistance(c.distance))}</div>` : ''}
          ${mine ? `<div class="hint" style="margin-top:5px">${isWishlist(mine) ? 'want to go' : 'rated'}</div>`
            : `<button class="btn-sm want-btn" data-want="${i}">${icon('plus')} Want to go</button>`}
        </div>
      </div>`;
    }).join('');

    const seedOf = (c) => ({
      name: c.name, address: c.address, lat: c.lat, lng: c.lng,
      ...(c.source === 'google' && c.place_id ? { place_id: c.place_id } : {}),
    });

    node.addEventListener('click', async (e) => {
      if (e.target.closest('a[href]')) return;   // the Google Maps link opens on its own
      /* One tap saves it to Want to go, without the add sheet. */
      const wantBtn = e.target.closest('[data-want]');
      if (wantBtn) {
        e.stopPropagation();
        const c = found[Number(wantBtn.dataset.want)];
        if (already(c)) return;
        wantBtn.disabled = true;
        const cafe = { ...blankCafe(), ...seedOf(c), rating: 0, visited_on: '' };
        if (cafe.place_id) { cafe.geo_at = new Date().toISOString(); cafe.google_address = cafe.address || ''; }
        await saveCafe(cafe);
        cafes.unshift(cafe);
        wantBtn.outerHTML = '<div class="hint" style="margin-top:5px">want to go</div>';
        toast(`${c.name} added to Want to go`);
        onDone && onDone();
        return;
      }
      const btn = e.target.closest('[data-i]');
      if (!btn) return;
      const c = found[Number(btn.dataset.i)];
      const mine = already(c);
      close();
      if (mine) { location.hash = `#/cafe/${mine.id}`; return; }
      // the add sheet can step back to this list, rather than losing it
      addCafeSheet(seedOf(c), cafes, onDone, { back: () => showNearbySheet(found, cafes, onDone, opts) });
    });
    node.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-i]')) { e.preventDefault(); e.target.click(); }
    });

    return node;
  });
}

export function addCafeSheet(seed, cafes, onDone, { back, near = null } = {}) {
  const cafe = { ...blankCafe(), ...(seed || {}) };
  /* From a Google result: remember what Google said, so a later refresh can
     tell whether the address is still Google's or one you typed. */
  const googleAddress = cafe.place_id ? (cafe.address || '') : null;
  let verdict = null;

  return sheet('Add a café', (close) => {
    const node = h(`<div>
      ${back ? `<button type="button" class="linky back-results" data-back-results>‹ Back to results</button>` : ''}
      ${seed ? '' : `<div class="from-photo">
        <button type="button" class="btn-primary btn-block" data-fromphoto>${icon('camera')} Start from a photo</button>
        <div class="hint" style="margin-top:7px">Pick a photo from the visit and Brewlog suggests the cafés closest to where it was taken.</div>
        <div data-suggest></div>
      </div>`}
      <div class="field">
        <label for="c-name">Name</label>
        <div style="display:flex;gap:9px">
          <input id="c-name" data-n enterkeyhint="search" placeholder="e.g. Sey Coffee" value="${esc(cafe.name || '')}">
          ${seed ? '' : '<button type="button" class="btn-sm" data-findname style="flex:0 0 auto">Find</button>'}
        </div>
        ${seed ? '' : '<div class="hint" data-namehint>Type a name and tap Find to look it up on Google, or fill it in yourself.</div>'}
      </div>
      <div class="field">
        <label for="c-addr">Address</label>
        <div style="display:flex;gap:9px">
          <input id="c-addr" data-a placeholder="Street, city" value="${esc(cafe.address || '')}">
          <button type="button" class="btn-sm" data-find style="flex:0 0 auto">Find</button>
        </div>
        <div class="hint" data-geo>${seed && Number.isFinite(seed.lat)
          ? `Pin set: ${seed.lat.toFixed(4)}, ${seed.lng.toFixed(4)}`
          : 'Search an address, or tap the map to drop a pin.'}</div>
      </div>
      <label class="share-row" style="margin-bottom:4px">
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;font-size:15px">Want to go</div>
          <div class="hint" style="margin:2px 0 0">
            Somewhere to try. It moves to your visited list once you log a visit.
          </div>
        </div>
        <input type="checkbox" data-want>
        <span class="switch"></span>
      </label>

      <div data-visitfields>
        <h2 class="section" style="margin-top:14px">Your visit</h2>
        <div class="field">
          <label for="c-date">Date</label>
          <input id="c-date" type="date" data-date value="${esc(localDay())}">
          <div class="hint" data-datehint>Add photos and the date fills in from when they were taken.</div>
        </div>
        <div class="field">
          <label>How was it?</label>
          ${verdictPicker(null)}
        </div>
        <div class="field">
          <label>Photos</label>
          <div class="visit-photos edit" data-photos></div>
          <input type="file" accept="image/*" multiple hidden data-file>
          <div class="hint" data-imgstatus></div>
        </div>
      </div>
      <div class="field">
        <label for="c-notes" data-noteslabel>Note</label>
        <textarea id="c-notes" data-notes placeholder="What you had, who you went with…"></textarea>
      </div>
      <button class="btn-primary btn-block" data-save>Save cafe</button>
    </div>`);

    bindVerdict(node.querySelector('[data-verdict]'), () => verdict, v => { verdict = v; });

    /* Rating something you have not been to makes no sense, so the toggle
       hides the rating rather than leaving them there to be misread. */
    /* The first visit is logged right here, like "Log a visit": date, a thumb,
       photos and a note. Want to go has no visit, so those go away and the
       note becomes the café's own (why you want to go). */
    const wantEl = node.querySelector('[data-want]');
    const visitFields = node.querySelector('[data-visitfields]');
    const notesEl = node.querySelector('[data-notes]');
    const visitDraft = { id: 'new', photos: [] };
    const addedPhotos = [];
    /* Starting from a photo: its GPS (or, without one, where you are now)
       finds the cafés closest to it. Picking one fills the form; picking one
       that's already yours logs the visit there instead of adding it twice. */
    let existingTarget = null;
    const suggestEl = node.querySelector('[data-suggest]');
    const looked = new Set();
    const already = (c) => cafes.find(x => !x.deleted && Number.isFinite(x.lat) &&
      distanceMeters({ lat: x.lat, lng: x.lng }, { lat: c.lat, lng: c.lng }) < 60);
    async function suggestNear(point, from) {
      const key = `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`;
      if (looked.has(key)) return;
      looked.add(key);
      suggestEl.innerHTML = `<div class="hint suggest-status"><span class="busy"><span class="spinner"></span>Finding cafés near ${from}…</span></div>`;
      let found = [];
      try {
        found = await nearbyCafes(point, 150, { chains: true });
        if (!found.length) found = await nearbyCafes(point, 600, { chains: true });
      } catch (err) {
        suggestEl.innerHTML = `<div class="hint suggest-status">${esc(err.message || 'Could not look for cafés')}</div>`;
        return;
      }
      if (!node.isConnected) return;
      if (!found.length) {
        suggestEl.innerHTML = `<div class="hint suggest-status">No cafés found near ${from}. Type the name and tap Find, or fill it in yourself.</div>`;
        return;
      }
      const list = found.slice(0, 6);
      suggestEl.innerHTML = `<div class="hint suggest-status">Closest to ${from}:</div>
        ${list.map((c, i) => {
          const mine = already(c);
          return `<button type="button" class="glass cafe-row suggest-row" data-pick="${i}">
            <div class="body"><div class="nm">${esc(c.name)}</div>
              <div class="addr">${esc(c.address || '')}</div>
              ${mine ? `<div class="hint" style="margin:3px 0 0">Already in your cafés</div>` : googleLine(c)}</div>
            ${Number.isFinite(c.distance) ? `<div class="chip chip-muted">${esc(formatDistance(c.distance))}</div>` : ''}
          </button>`;
        }).join('')}`;
      suggestEl.onclick = (e) => {
        if (e.target.closest('a[href]')) return;
        const b = e.target.closest('[data-pick]');
        if (!b) return;
        const c = list[Number(b.dataset.pick)];
        const mine = already(c);
        existingTarget = mine || null;
        nameEl.value = mine ? mine.name : c.name;
        addrEl.value = mine ? (mine.address || '') : (c.address || '');
        if (!mine) {
          Object.assign(cafe, { lat: c.lat, lng: c.lng });
          if (c.source === 'google' && c.place_id) cafe.place_id = c.place_id; else delete cafe.place_id;
          geoHint.textContent = `Pin set: ${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`;
        }
        suggestEl.innerHTML = `<div class="suggest-picked">✓ ${esc(nameEl.value)}${mine
          ? ' · already in your cafés, so this logs a visit there' : ''}
          <button type="button" class="linky" data-unpick>Change</button></div>`;
        suggestEl.querySelector('[data-unpick]').onclick = () => { existingTarget = null; looked.delete(key); suggestNear(point, from); };
      };
    }
    function onPhotos(photos) {
      if (!suggestEl || existingTarget || nameEl.value.trim()) return;
      const withLoc = photos.find(p => p.loc);
      if (withLoc) { suggestNear(withLoc.loc, 'where your photo was taken'); return; }
      if (!photos.length || suggestEl.querySelector('[data-here]')) return;
      /* Say what did come with the photo: its date without a location means
         only the location was taken out (shared without it, or Location off
         under Options in the iPhone photo picker); neither means the whole
         photo was re-saved somewhere along the way. */
      const dated = photos.some(p => p.taken);
      suggestEl.innerHTML = `<div class="hint suggest-status">${dated
        ? 'This photo has its date but no location. On iPhone that happens when it was shared with location left out, or Location is off under Options at the top of the photo picker.'
        : 'This photo came without a location or date in it, so it was likely re-saved before it got here (a screenshot, a download, or an app that strips photo details).'}
        <button type="button" class="linky" data-here>Use where I am now</button></div>`;
      suggestEl.querySelector('[data-here]').onclick = async () => {
        try { suggestNear(await locate(), 'you'); }
        catch (err) { suggestEl.innerHTML = `<div class="hint suggest-status">${esc(err.message)}</div>`; }
      };
    }
    node.querySelector('[data-fromphoto]')?.addEventListener('click', () => node.querySelector('[data-file]').click());
    bindPhotoDate(node, photoPicker, visitDraft, addedPhotos, [], true, { onPhotos });
    wantEl.addEventListener('change', () => {
      visitFields.hidden = wantEl.checked;
      node.querySelector('[data-noteslabel]').textContent = wantEl.checked ? 'Notes' : 'Note';
      notesEl.placeholder = wantEl.checked ? 'Why you want to go, what to order…' : 'What you had, who you went with…';
    });

    const geoHint = node.querySelector('[data-geo]');

    /* A dropped pin comes with coordinates but no address: look up the
       nearest one and fill it in, unless something's been typed meanwhile. */
    const addrEl = node.querySelector('[data-a]');
    if (Number.isFinite(cafe.lat) && Number.isFinite(cafe.lng) && !cafe.address) {
      const pinText = `Pin set: ${cafe.lat.toFixed(4)}, ${cafe.lng.toFixed(4)}`;
      geoHint.innerHTML = `${pinText} · <span class="busy"><span class="spinner"></span>finding the address…</span>`;
      addressAt({ lat: cafe.lat, lng: cafe.lng })
        .then((addr) => {
          if (!node.isConnected) return;
          if (addr && !addrEl.value.trim()) {
            addrEl.value = addr;
            geoHint.textContent = `${pinText} · address is approximate, edit it if needed`;
          } else {
            geoHint.textContent = pinText;
          }
        })
        .catch(() => { if (node.isConnected) geoHint.textContent = pinText; });
    }

    node.querySelector('[data-find]').onclick = async (e) => {
      const q = node.querySelector('[data-a]').value.trim();
      if (!q) { toast('Type an address first'); return; }
      e.currentTarget.disabled = true;
      geoHint.innerHTML = '<span class="busy"><span class="spinner"></span>Looking it up…</span>';
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`
        );
        const [hit] = await res.json();
        if (!hit) { geoHint.textContent = 'No match — try a fuller address, or tap the map instead.'; return; }
        cafe.lat = parseFloat(hit.lat);
        cafe.lng = parseFloat(hit.lon);
        cafe.address = hit.display_name;
        delete cafe.place_id;   // located from OpenStreetMap now, not Google
        node.querySelector('[data-a]').value = hit.display_name;
        geoHint.textContent = `Found: ${cafe.lat.toFixed(4)}, ${cafe.lng.toFixed(4)}`;
        if (mapRef) { mapRef.setCenter({ lat: cafe.lat, lng: cafe.lng }); mapRef.setZoom(16); }
      } catch {
        geoHint.textContent = 'Lookup failed — check your connection, or tap the map.';
      } finally {
        e.currentTarget.disabled = false;
      }
    };

    node.querySelector('[data-save]').onclick = async () => {
      cafe.name = node.querySelector('[data-n]').value.trim();
      cafe.address = node.querySelector('[data-a]').value.trim();
      const note = notesEl.value;
      const visitedOn = node.querySelector('[data-date]').value || localDay();
      cafe.notes = wantEl.checked ? note : (cafe.notes || '');
      cafe.rating = 0;   // thumbs replace stars
      cafe.verdict = wantEl.checked ? null : verdict;
      if (cafe.place_id) {
        cafe.geo_at = new Date().toISOString();          // when Google's coordinates were fetched
        cafe.google_address = cafe.address === googleAddress ? googleAddress : '';
      }
      // no visit date is what marks it as somewhere you still mean to go
      cafe.visited_on = wantEl.checked ? '' : visitedOn;
      if (!cafe.name) { toast('Give the café a name'); return; }
      if (existingTarget && !wantEl.checked) {
        await saveVisit({ ...blankVisit(existingTarget.id), visited_on: visitedOn, verdict: cafe.verdict, notes: note }, addedPhotos);
        close();
        toast(`Visit logged at ${existingTarget.name}`);
        onDone && onDone();
        location.hash = `#/cafe/${existingTarget.id}`;
        return;
      }
      await saveCafe(cafe);
      // rating it here is its first visit
      if (!wantEl.checked) {
        await saveVisit({ ...blankVisit(cafe.id), visited_on: visitedOn, verdict: cafe.verdict, notes: note }, addedPhotos);
      }
      cafes.unshift(cafe);
      close();
      toast(wantEl.checked ? 'Added to Want to go' : 'Café saved');
      onDone && onDone();
      if (location.hash.startsWith('#/cafes')) {
        document.dispatchEvent(new CustomEvent('brewlog:data'));
      } else {
        location.hash = '#/cafes';
      }
    };

    node.querySelector('[data-back-results]')?.addEventListener('click', () => { close(); back(); });

    /* Looking a café up by name from here: the results sheet replaces this
       one, and tapping a result comes back to it filled in. */
    const nameEl = node.querySelector('[data-n]');
    const findName = node.querySelector('[data-findname]');
    const runFindName = async () => {
      const q = nameEl.value.trim();
      const hintEl = node.querySelector('[data-namehint]');
      if (!q) { toast('Type a name first'); return; }
      findName.disabled = true;
      hintEl.innerHTML = '<span class="busy"><span class="spinner"></span>Looking it up…</span>';
      try {
        const found = await searchPlacesByName(q, near);
        if (!found.length) { hintEl.textContent = `Nothing matches “${q}”. Fill it in yourself below.`; return; }
        close();
        showNearbySheet(found, cafes, onDone, {
          title: `Matches for “${q}”`,
          hint: 'Tap Want to go to save one, or tap it to rate a visit.',
        });
      } catch (err) {
        hintEl.textContent = err.message || 'Could not look that up';
      } finally { findName.disabled = false; }
    };
    findName?.addEventListener('click', runFindName);
    if (findName) nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runFindName(); } });

    return node;
  });
}
