/* Pin clustering for the café map.

   Google's MarkerClusterer would do this too, but it is another vendored
   dependency for what is sixty lines when all you need is pins that merge
   when they overlap and split as you zoom in.

   Grouping is greedy by screen distance rather than by grid cell: a grid
   leaves pairs that straddle a cell boundary stubbornly unmerged, which
   looks like a bug. Greedy is O(n²), which is nothing for a personal
   café log and stays comfortable into the thousands. */

import { htmlMarker, removeMarker, project, fitPoints } from './gmap.js';

const DEFAULT_RADIUS = 64;   // px between pin centres before they merge

/**
 * opts.marker(point) -> a marker already on the map (or null)
 * opts.clusterHtml(group) -> HTML for a merged pin
 */
export function clusterLayer(map, opts = {}) {
  const radius = opts.radius || DEFAULT_RADIUS;
  let points = [];
  let shown = [];
  let drawnZoom = null;

  function groupsAtZoom(zoom) {
    const rest = points.map(p => ({ p, pt: project(p, zoom) }));
    const out = [];
    while (rest.length) {
      const seed = rest.shift();
      const group = [seed];
      for (let i = rest.length - 1; i >= 0; i--) {
        if (Math.hypot(seed.pt.x - rest[i].pt.x, seed.pt.y - rest[i].pt.y) < radius) group.push(rest.splice(i, 1)[0]);
      }
      out.push(group.map(g => g.p));
    }
    return out;
  }

  function clear() { shown.forEach(removeMarker); shown = []; }

  function draw() {
    const zoom = map.getZoom();
    if (zoom == null) return;
    drawnZoom = zoom;
    clear();
    for (const group of groupsAtZoom(zoom)) {
      if (group.length === 1) {
        const m = opts.marker(group[0]);
        if (m) shown.push(m);
        continue;
      }
      const lat = group.reduce((s, p) => s + p.lat, 0) / group.length;
      const lng = group.reduce((s, p) => s + p.lng, 0) / group.length;
      // a cluster should sit above the loose pins
      const m = htmlMarker(map, { lat, lng }, opts.clusterHtml(group), { anchor: 'center', zIndex: 400 });
      m.addListener('click', () => {
        const same = group.every(p => p.lat === group[0].lat && p.lng === group[0].lng);
        /* Pins at the very same spot have zero-size bounds, and fitting to
           those moves nothing — step the zoom in instead so the cluster
           visibly responds to being tapped. */
        if (same) { map.setCenter(group[0]); map.setZoom(Math.min(zoom + 3, 20)); }
        else {
          fitPoints(map, group, 55);
          google.maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 17) map.setZoom(17); });
        }
      });
      shown.push(m);
    }
  }

  // redraw once a zoom has settled (idle also fires after pans; skip those)
  const idle = map.addListener('idle', () => { if (map.getZoom() !== drawnZoom) draw(); });

  return {
    set(next) { points = (next || []).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng)); draw(); },
    redraw: draw,
    remove() { idle.remove(); clear(); },
  };
}
