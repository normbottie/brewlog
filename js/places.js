/* Nearby cafe lookup via OpenStreetMap Overpass — free, no key, no billing.
   Coverage is community-sourced: excellent in cities, patchier than Google in
   suburbs. Anything missing can still be added by dropping a pin. */

import { fold } from './search.js';

/* Our own Overpass servers, on the Brewlog server (same origin, behind
   Cloudflare Access), one per state; they answer in well under a second.
   Boxes are the states' rough bounds. Outside them, or if one is down, the
   public servers below take over. */
const LOCAL_OVERPASS = [
  { state: 'FL', url: './overpass/fl/api/interpreter', south: 24.3, north: 31.1, west: -87.7, east: -79.8 },
  { state: 'NC', url: './overpass/nc/api/interpreter', south: 33.8, north: 36.6, west: -84.4, east: -75.4 },
];
const localOverpassFor = ({ lat, lng }) => LOCAL_OVERPASS.find(r =>
  lat > r.south && lat < r.north && lng > r.west && lng < r.east);

/* Public Overpass servers. overpass.kumi.systems and overpass.private.coffee
   stopped working (HTML error pages, no CORS), and overpass-api.de is often at
   capacity, answering with a 502 or a 200 that carries {"error": ...} instead
   of data. So: two mirrors, any error payload counts as a failure, and
   Nominatim joins in if they're slow (see below). */
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

/* Chains, excluded from the *sweep* of an area — "every café near me" is a
   question about places worth going, and forty Starbucks drown the answer.
   Matched on OSM's `brand` first (that is what the tag is for) and on the
   name second, folded, so "Dunkin'" and "Dunkin Donuts" both land.

   Deliberately NOT applied to searching by name: if you go looking for a
   Starbucks you mean it, and one may well be on your want-to-visit list. */
const CHAINS = [
  'starbucks', 'dunkin', 'tim hortons', 'costa coffee', 'caribou coffee',
  'peets coffee', 'peets coffee tea', 'the coffee bean tea leaf',
  'coffee bean tea leaf', 'mcdonalds', 'mccafe', 'panera bread', 'panera',
  'krispy kreme', 'dutch bros', 'dutch bros coffee', 'scooters coffee',
  'biggby coffee', 'gloria jeans coffees', 'pret a manger', 'einstein bros bagels',
  'brueggers bagels', 'au bon pain', 'cinnabon', 'seattles best coffee',
  '7 eleven', 'wawa', 'sheetz', 'circle k', 'speedway', 'quiktrip', 'racetrac',
  'cumberland farms', 'kwik trip', 'buc ees', 'subway', 'chick fil a',
];

function isChain(tags = {}) {
  const brand = fold(tags.brand || tags.operator || '');
  const name = fold(tags.name || '');
  return CHAINS.some(c => brand === c || name === c || name.startsWith(c + ' '));
}

const R_EARTH = 6371000;

export function distanceMeters(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

const M_PER_MILE = 1609.344;

export function formatDistance(m) {
  const miles = m / M_PER_MILE;
  if (miles < 0.19) return `${Math.round(m / M_PER_MILE * 5280 / 50) * 50} ft`;
  if (miles < 10) return `${miles.toFixed(1)} mi`;
  return `${Math.round(miles)} mi`;
}

/** Current position as {lat, lng}; rejects with a readable message. */
export function locate(options = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('This device has no location support')); return; }
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      err => reject(new Error(
        err.code === 1 ? 'Location permission denied — allow it in Settings, or drop a pin on the map'
        : err.code === 3 ? 'Timed out getting your location'
        : 'Could not get your location'
      )),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000, ...options }
    );
  });
}

function addressOf(tags = {}) {
  const parts = [
    [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
    tags['addr:city'],
    tags['addr:state'],
  ].filter(Boolean);
  return parts.join(', ');
}

/* Google Places, through Brewlog's server (it holds the key and a daily cap).
   Resolves to null when Google isn't available for any reason (not set up,
   over the cap, offline), so the caller falls back to OpenStreetMap. */
/* Google's star rating and its own Maps link for a place; a link is made from
   the place ID if Google didn't send one. */
function googleExtras(p) {
  return {
    google_rating: Number.isFinite(p.rating) ? p.rating : null,
    google_rating_count: Number.isFinite(p.rating_count) ? p.rating_count : null,
    maps_url: p.maps_url || (p.id ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name || 'cafe')}&query_place_id=${encodeURIComponent(p.id)}` : ''),
  };
}

async function googlePlaces(body) {
  if (typeof location === 'undefined') return null;
  try {
    const res = await fetch(new URL('./functions/v1/places', location.href), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json?.places) ? json.places : null;
  } catch {
    return null;
  }
}

/**
 * Current location and address for saved Google place IDs.
 * Resolves to { [placeId]: { id, lat, lng, address } | { missing: true } },
 * or null if Google isn't available right now.
 */
export async function googleDetails(ids) {
  if (!ids.length) return {};
  const places = await googlePlaces({ mode: 'details', ids });
  if (!places) return null;
  const out = {};
  for (const p of places) out[p.request_id] = p.missing ? { missing: true } : p;
  return out;
}

const googleTags = (types = []) =>
  types.includes('coffee_shop') ? { shop: 'coffee' }
  : types.includes('cafe') ? { amenity: 'cafe' }
  : types.includes('bakery') ? { shop: 'bakery' }
  : types.includes('restaurant') ? { amenity: 'restaurant' }
  : { google: types[0] || 'place' };

/**
 * Cafes near a point: Google first, OpenStreetMap if Google isn't available.
 * @returns {Promise<Array<{osm_id, name, address, lat, lng, distance, tags}>>}
 */
export async function nearbyCafes({ lat, lng }, radius = 1500, { chains = false } = {}) {
  const g = await googlePlaces({ mode: 'nearby', lat, lng, radius });
  if (g) {
    return g
      .filter(p => chains || !isChain({ name: p.name }))
      .map(p => ({
        osm_id: `google/${p.id}`,
        source: 'google',
        place_id: p.id,
        name: p.name,
        address: p.address,
        lat: p.lat,
        lng: p.lng,
        distance: distanceMeters({ lat, lng }, p),
        tags: googleTags(p.types),
        ...googleExtras(p),
      }))
      .filter(p => p.distance <= radius)
      .sort((a, b) => a.distance - b.distance);
  }
  return osmNearbyCafes({ lat, lng }, radius);
}

/** Cafes near a point, from OpenStreetMap (Overpass, then Nominatim). */
async function osmNearbyCafes({ lat, lng }, radius) {
  // Deliberately broad: some cafes are tagged as bakeries, restaurants or
  // plain shops that happen to sell coffee.
  const a = `(around:${radius},${lat},${lng})`;
  const query = `[out:json][timeout:20];
(
  nwr["amenity"="cafe"]${a};
  nwr["shop"="coffee"]${a};
  nwr["cuisine"~"coffee",i]${a};
  nwr["amenity"="fast_food"]["cuisine"~"coffee",i]${a};
);
out center;`;

  /* Public Overpass mirrors vary from fast to unusable minute to minute, so
     ask both at once (each retried once if it's briefly overloaded), take
     whichever answers first, and give up after 25s rather than leaving the
     user watching a spinner. */
  const ask = async (url, signal) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw Object.assign(new Error(
          res.status === 429 ? 'The cafe database is rate-limiting us — try again in a minute'
          : res.status === 504 ? 'The cafe database timed out — try again'
          : `Cafe lookup failed (${res.status})${body ? ': ' + body.slice(0, 120) : ''}`
        ), { retry: res.status >= 502 && res.status <= 504 });
      }
      let json;
      try { json = await res.json(); }
      catch { throw new Error('The cafe database sent back something unreadable'); }
      // Overpass reports bans, timeouts and runtime errors inside a 200
      if (!json || json.error || (!json.elements && json.remark)) {
        throw new Error('The cafe database refused the search: ' +
          String(json?.error || json?.remark || 'no data').slice(0, 120));
      }
      const seen = new Set();
      return (json.elements || [])
        .map((el) => {
          const p = el.type === 'node' ? el : el.center;
          if (!p) return null;
          const tags = el.tags || {};
          const name = (tags.name || '').trim();
          if (!name) return null;
          if (isChain(tags)) return null;
          const key = name.toLowerCase() + Math.round(p.lat * 1e4) + Math.round(p.lon * 1e4);
          if (seen.has(key)) return null;
          seen.add(key);
          return {
            osm_id: `${el.type}/${el.id}`,
            name,
            address: addressOf(tags),
            lat: p.lat,
            lng: p.lon,
            distance: distanceMeters({ lat, lng }, { lat: p.lat, lng: p.lon }),
            tags,
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.distance - b.distance);
  };

  /* 1. Our own server for that state, if there is one. A failure here (it's
        being rebuilt, or the server is down) just falls through to the public ones. */
  const local = localOverpassFor({ lat, lng });
  if (local && typeof location !== 'undefined') {
    try {
      return await ask(new URL(local.url, location.href).href, AbortSignal.timeout(8000));
    } catch { /* fall through */ }
  }

  /* 2. Public servers, with Nominatim as backup. */
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  const askRetry = async (url, signal) => {
    try { return await ask(url, signal); }
    catch (err) {
      if (!err.retry || signal.aborted) throw err;
      await new Promise(r => setTimeout(r, 1000));
      return ask(url, signal);
    }
  };

  const overpass = Promise.any(ENDPOINTS.map(u => askRetry(u, controller.signal)));
  /* Nominatim joins the race if Overpass has failed, or hasn't answered in
     4s. An empty Nominatim answer doesn't count, so a slow but complete
     Overpass reply can still win. */
  const nominatim = new Promise((resolve, reject) => {
    let started = false;
    const go = () => {
      if (started) return;
      started = true;
      nominatimCafes({ lat, lng }, radius)
        .then(r => (r.length ? resolve(r) : reject(new Error('no results'))), reject);
    };
    const wait = setTimeout(go, 4000);
    overpass.then(() => clearTimeout(wait), () => { clearTimeout(wait); go(); });
  });

  try {
    return await Promise.any([overpass, nominatim]);
  } catch (err) {
    const [op, nom] = err?.errors || [];
    if (nom?.message === 'no results' && !controller.signal.aborted) return [];
    if (controller.signal.aborted) {
      throw new Error('The cafe database is being slow right now — try again in a moment');
    }
    const msg = op?.errors?.[0]?.message || op?.message || '';
    throw new Error(!msg || /failed to fetch|load failed|networkerror/i.test(msg)
      ? 'Could not reach the cafe database — check your connection and try again'
      : msg);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/* Fallback for nearbyCafes: Nominatim's amenity=cafe search inside the circle's
   bounding box. It caps at 40 results and misses shop=coffee, so it's only used
   when every Overpass mirror has failed. */
async function nominatimCafes(center, radius) {
  const d = radius / 111320; // metres to degrees of latitude
  const params = new URLSearchParams({
    format: 'jsonv2', amenity: 'cafe', limit: '40', addressdetails: '1',
    viewbox: viewbox(center, d), bounded: '1',
  });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`,
    { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Place search failed (${res.status})`);
  const seen = new Set();
  return ((await res.json()) || [])
    .map((p) => {
      const plat = parseFloat(p.lat), plng = parseFloat(p.lon);
      const name = (p.name || '').trim();
      if (!name || !Number.isFinite(plat) || !Number.isFinite(plng)) return null;
      if (isChain({ name })) return null;
      const distance = distanceMeters(center, { lat: plat, lng: plng });
      if (distance > radius) return null;
      const key = name.toLowerCase() + Math.round(plat * 1e4) + Math.round(plng * 1e4);
      if (seen.has(key)) return null;
      seen.add(key);
      return {
        osm_id: `${p.osm_type}/${p.osm_id}`,
        name,
        address: nominatimAddress(p.address, p.display_name),
        lat: plat,
        lng: plng,
        distance,
        tags: { amenity: 'cafe' },
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.distance - b.distance);
}

/* Places matching a name, for finding somewhere you haven't logged yet.
   Nominatim rather than Overpass: it does fuzzy name matching and will
   turn up roasters and bakeries that aren't tagged amenity=cafe. */
const PLACE_RANK = (p) => {
  const cat = `${p.category || ''}=${p.type || ''}`;
  if (cat === 'amenity=cafe' || cat === 'shop=coffee') return 0;
  if (cat === 'shop=bakery' || cat === 'amenity=restaurant' || cat === 'amenity=fast_food') return 1;
  if (p.category === 'shop' || p.category === 'amenity') return 2;
  return 3;
};

/**
 * Approximate street address for a point (a dropped pin), from Nominatim's
 * reverse lookup: "123 Main St, Cary, North Carolina", or just the street and
 * town when there's no house number nearby. Resolves to '' if nothing's found.
 */
export async function addressAt({ lat, lng }) {
  const params = new URLSearchParams({
    format: 'jsonv2', lat: String(lat), lon: String(lng), zoom: '18', addressdetails: '1',
  });
  const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`,
    { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Address lookup failed (${res.status})`);
  const d = await res.json();
  if (!d || d.error) return '';
  return nominatimAddress(d.address, d.display_name || '');
}

function nominatimAddress(a = {}, fallback = '') {
  const line = [
    [a.house_number, a.road].filter(Boolean).join(' '),
    a.city || a.town || a.village || a.suburb,
    a.state,
  ].filter(Boolean).join(', ');
  return line || fallback;
}

/** How well the place's own name answers what was typed. */
function nameScore(name, q) {
  // same fold as the in-app search, so a typed ' ranks a listed ’ correctly
  const n = fold(name), t = fold(q);
  if (n === t) return 0;
  if (n.startsWith(t)) return 1;
  if (n.includes(t)) return 2;
  return 3;
}

/* Search boxes, in degrees of latitude: the map's neighbourhood, then a
   wide net over the surrounding region. Both are hard bounds, not hints.
   Unbounded Nominatim answers "9bar" with a shop in Russia, which is never
   what you want from a café log — pan the map instead. */
const NEAR_BOX = 0.6;   // ~40 miles
const WIDE_BOX = 4.0;   // ~275 miles

function viewbox({ lat, lng }, d) {
  // widen longitude with latitude so the box stays roughly square on the ground
  const dLng = d / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return [lng - dLng, lat + d, lng + dLng, lat - d].join(',');
}

/**
 * Search places by name, within reach of `near`.
 * @returns {Promise<Array<{name, address, lat, lng, distance, tags}>>}
 */
export async function searchPlacesByName(q, near = null, limit = 12) {
  const query = (q || '').trim();
  if (!query) return [];
  const anchored = near && Number.isFinite(near.lat) && Number.isFinite(near.lng);

  // Google first: it knows far more small businesses. Its order is relevance,
  // except that coffee places go first: this is a coffee app.
  const g = await googlePlaces({ mode: 'text', q: query, ...(anchored ? { lat: near.lat, lng: near.lng } : {}) });
  if (g && g.length) {
    const coffee = (p) => (p.types || []).some(t => /cafe|coffee|tea_house|bakery/.test(t)) ? 0 : 1;
    return g.map((p, i) => ({ p, i })).sort((a, b) => coffee(a.p) - coffee(b.p) || a.i - b.i).map(x => x.p)
      .slice(0, limit).map(p => ({
      source: 'google',
      place_id: p.id,
      name: p.name,
      address: p.address,
      lat: p.lat,
      lng: p.lng,
      distance: anchored ? distanceMeters(near, p) : null,
      tags: googleTags(p.types),
      ...googleExtras(p),
    }));
  }

  const ask = async (box) => {
    const params = new URLSearchParams({
      format: 'jsonv2', limit: String(limit), addressdetails: '1', q: query,
    });
    if (box) { params.set('viewbox', viewbox(near, box)); params.set('bounded', '1'); }

    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
    if (res.status === 429) throw new Error('Place search is rate-limiting us — try again in a minute');
    if (!res.ok) throw new Error(`Place search failed (${res.status})`);
    return (await res.json()) || [];
  };

  let raw;
  try {
    if (!anchored) {
      raw = await ask(null);
    } else {
      raw = await ask(NEAR_BOX);
      // Nominatim asks for one request per second; stay a polite citizen
      if (!raw.length) {
        await new Promise(r => setTimeout(r, 1100));
        raw = await ask(WIDE_BOX);
      }
    }
  } catch (err) {
    throw new Error(err.message || 'Could not reach the place database');
  }

  return raw
    .map((p) => {
      const lat = parseFloat(p.lat), lng = parseFloat(p.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      const name = (p.name || (p.display_name || '').split(',')[0] || '').trim();
      if (!name) return null;
      return {
        name,
        address: nominatimAddress(p.address, p.display_name),
        lat,
        lng,
        distance: anchored ? distanceMeters(near, { lat, lng }) : null,
        tags: { [p.category]: p.type },
        _name: nameScore(name, query),
        _rank: PLACE_RANK(p),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a._name - b._name || a._rank - b._rank ||
      (a.distance ?? Infinity) - (b.distance ?? Infinity));
}

/**
 * Widen the search until something turns up, so "nothing here" is a real
 * answer rather than an artefact of the starting radius.
 * @returns {Promise<{results: Array, radius: number}>}
 */
export async function findCafesAround(point, radii = [2400, 8000]) {
  let lastErr = null;
  for (const radius of radii) {
    try {
      const results = await nearbyCafes(point, radius);
      if (results.length) return { results, radius };
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return { results: [], radius: radii[radii.length - 1] };
}
