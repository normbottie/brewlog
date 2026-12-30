/* Google Maps for Brewlog: loading, and the few map operations the views use.

   Why Google: café search uses Google Places, and Google's terms want Places
   results shown on a Google map. The browser key and Map ID come from the
   Brewlog server (/functions/v1/maps-config), so neither lives in this repo.
   The key is restricted to this site and the Maps JavaScript API in the Google
   Cloud console, which is what makes it safe to hand to the browser. */

import { distanceMeters } from './places.js';

let loading = null;
let mapId = 'DEMO_MAP_ID';

/** Resolves to google.maps once the Maps JavaScript API is ready. */
export function loadGoogleMaps() {
  if (window.google?.maps?.Map && window.google?.maps?.marker) return Promise.resolve(window.google.maps);
  if (loading) return loading;
  loading = (async () => {
    const res = await fetch(new URL('./functions/v1/maps-config', location.href), { redirect: 'manual' });
    if (res.status === 503) throw new Error('The map isn’t set up yet (no Google Maps key on the server)');
    if (!res.ok) throw new Error('Could not load the map — check your connection');
    const cfg = await res.json();
    /* The server's custom map style hides place labels; Google's standard
       dark map (generic map ID) keeps street and place names for bearings. */
    await new Promise((resolve, reject) => {
      window.__brewlogMapsReady = resolve;
      // Google calls this when the key is wrong or not allowed on this site.
      window.gm_authFailure = () => reject(new Error('Google rejected the map key — check its website restriction'));
      const s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
        key: cfg.key, v: 'weekly', loading: 'async', libraries: 'marker', callback: '__brewlogMapsReady',
      });
      s.async = true;
      s.onerror = () => reject(new Error('Could not load Google Maps — check your connection'));
      document.head.appendChild(s);
    });
    return window.google.maps;
  })();
  loading.catch(() => { loading = null; });   // let a later visit retry
  return loading;
}

/** Show why the map is missing, in the map's own box. */
export function mapUnavailable(el, message) {
  el.innerHTML = `<div class="map-unavailable">${String(message).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</div>`;
}

/**
 * A dark Google map. On touch screens one finger scrolls the page and two move
 * the map ("cooperative"), with Google's own hint.
 */
export function createMap(el, { center, zoom = 13, controls = true } = {}) {
  const touchFirst = window.matchMedia?.('(pointer: coarse)').matches;
  return new google.maps.Map(el, {
    center, zoom, mapId,
    colorScheme: google.maps.ColorScheme?.DARK || 'DARK',
    gestureHandling: touchFirst ? 'cooperative' : 'greedy',
    disableDefaultUI: true,
    zoomControl: controls,
    clickableIcons: false,
    keyboardShortcuts: false,
  });
}

/**
 * A marker drawn from HTML. `anchor: 'bottom'` puts the bottom-centre of the
 * element on the point (pins); 'center' centres it (clusters, grips).
 */
export function htmlMarker(map, position, html, { draggable = false, zIndex, anchor = 'bottom', title } = {}) {
  const box = document.createElement('div');
  box.innerHTML = html;
  if (anchor === 'center') box.style.transform = 'translateY(50%)';
  return new google.maps.marker.AdvancedMarkerElement({
    map, position, content: box, gmpDraggable: draggable, zIndex, title,
  });
}

export const markerPos = (m) => {
  const p = m.position;
  return typeof p?.lat === 'function' ? { lat: p.lat(), lng: p.lng() } : { lat: p.lat, lng: p.lng };
};

export function removeMarker(m) { if (m) m.map = null; }

export function center(map) { const c = map.getCenter(); return { lat: c.lat(), lng: c.lng() }; }

export function fitPoints(map, points, padding = 40) {
  if (!points.length) return;
  const b = new google.maps.LatLngBounds();
  points.forEach(p => b.extend(p));
  map.fitBounds(b, padding);
}

/** Bounds of a circle, for fitting the map to it. */
export function fitCircle(map, c, radius, padding = 30) {
  const dLat = radius / 111320;
  const dLng = dLat / Math.max(0.2, Math.cos(c.lat * Math.PI / 180));
  fitPoints(map, [{ lat: c.lat - dLat, lng: c.lng - dLng }, { lat: c.lat + dLat, lng: c.lng + dLng }], padding);
}

/** Radius of the largest circle around the map centre that fits on screen. */
export function visibleRadius(map) {
  const b = map.getBounds();
  if (!b) return 1000;
  const c = center(map), ne = b.getNorthEast();
  return Math.min(
    distanceMeters(c, { lat: ne.lat(), lng: c.lng }),
    distanceMeters(c, { lat: c.lat, lng: ne.lng() }),
  );
}

/** Pixel position of a point at a zoom level (Web Mercator, 256px tiles). */
export function project({ lat, lng }, zoom) {
  const scale = 256 * 2 ** zoom;
  const s = Math.min(Math.max(Math.sin(lat * Math.PI / 180), -0.9999), 0.9999);
  return {
    x: (lng + 180) / 360 * scale,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale,
  };
}
