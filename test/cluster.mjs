/* Pin clustering on the café map. The map is Google's now, which the test
   stack can't load, so this drives js/cluster.js against a stand-in map:
   the clustering is ours, and it is only a function of zoom. */
import test from 'node:test';
import assert from 'node:assert/strict';

const listeners = [];
class Marker {
  constructor({ map, position, content, zIndex }) { Object.assign(this, { map, position, content, zIndex, on: {} }); }
  addListener(ev, fn) { this.on[ev] = fn; }
}
globalThis.google = { maps: {
  marker: { AdvancedMarkerElement: Marker },
  LatLngBounds: class { constructor() { this.pts = []; } extend(p) { this.pts.push(p); } },
  event: { addListenerOnce: (m, ev, fn) => fn() },
} };
// htmlMarker wraps the HTML in a div; a bare object is all it touches
globalThis.document = { createElement: () => ({ innerHTML: '', style: {} }) };
const { clusterLayer } = await import('../js/cluster.js');

function fakeMap(zoom) {
  const map = {
    zoom, idle: [],
    getZoom: () => map.zoom,
    setZoom(z) { map.zoom = z; map.idle.forEach(f => f()); },
    setCenter() {},
    fitBounds(b) { map.zoom += 3; map.idle.forEach(f => f()); },
    addListener(ev, fn) { if (ev === 'idle') map.idle.push(fn); return { remove() {} }; },
  };
  return map;
}

// four within a few hundred metres, one far away
const cafes = [
  { lat: 40.7128, lng: -74.0060 }, { lat: 40.7131, lng: -74.0063 },
  { lat: 40.7126, lng: -74.0057 }, { lat: 40.7129, lng: -74.0061 },
  { lat: 40.7580, lng: -73.9855 },
];

function setup(zoom) {
  const map = fakeMap(zoom);
  clusterLayer(map, {
    marker: (c) => { const m = new google.maps.marker.AdvancedMarkerElement({ map, position: c, content: 'pin' }); return m; },
    clusterHtml: (g) => `<div class="pin-cluster">${g.length}</div>`,
  }).set(cafes);
  return { map };
}
// what is on the map right now: markers whose map is still set
const live = [];
function counts(map) {
  const all = live.filter(m => m.map === map);
  return {
    pins: all.filter(m => m.content === 'pin').length,
    clusters: all.filter(m => m.content !== 'pin').map(m => Number(/>(\d+)</.exec(m.content.innerHTML ?? m.content)?.[1])),
  };
}
// track every marker made
const Made = google.maps.marker.AdvancedMarkerElement;
google.maps.marker.AdvancedMarkerElement = class extends Made { constructor(o) { super(o); live.push(this); } };

test('nearby pins merge into one cluster, the far one stands alone', () => {
  const { map } = setup(11);
  const c = counts(map);
  assert.ok(c.clusters.includes(4), JSON.stringify(c));
  assert.equal(c.pins, 1);
});

/* Partway in, the closest pair is still within the merge radius: two of
   these are 14 m apart, only ~31 px at zoom 18. */
test('zooming in breaks the cluster up as the pins separate', () => {
  const { map } = setup(11);
  map.setZoom(18);
  const c = counts(map);
  assert.ok(c.pins > 1 && (c.clusters.length === 0 || Math.max(...c.clusters) < 4), JSON.stringify(c));
});

test('fully zoomed in, every pin stands alone; back out they merge again', () => {
  const { map } = setup(11);
  map.setZoom(20);
  let c = counts(map);
  assert.ok(c.clusters.length === 0 && c.pins >= 4, JSON.stringify(c));
  map.setZoom(11);
  c = counts(map);
  assert.ok(c.clusters.includes(4), JSON.stringify(c));
});

test('tapping a cluster zooms in', () => {
  const { map } = setup(11);
  const cluster = live.find(m => m.map === map && m.content !== 'pin');
  const before = map.getZoom();
  cluster.on.click();
  assert.ok(map.getZoom() > before, `${before} -> ${map.getZoom()}`);
});
