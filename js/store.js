/* Local-first domain store.
   IndexedDB is the source of truth on device; Supabase is an optional
   sync target. Everything works fully offline with no Supabase config. */

import { idb, metaGet, metaSet, getBlob, putBlob, delBlob } from './idb.js';
import * as sb from './supabase.js';
import { accessToken, isSignedIn, userId, onAuthChange } from './auth.js';
import { getImageAPIConfig, setImageAPIConfig } from './imaging.js';
import { fold } from './search.js';
import { verdictMajority } from './feed.js';
export { verdictMajority };

// every Supabase request goes out as the signed-in user
sb.setTokenProvider(accessToken);

export const AXES = ['aromatics', 'acidity', 'sweetness', 'aftertaste', 'body'];
export const AXIS_LABELS = {
  aromatics: 'Aromatics',
  acidity: 'Acidity',
  sweetness: 'Sweetness',
  aftertaste: 'Aftertaste',
  body: 'Body',
};

/* A brew starts with no tasting profile at all: an axis counts only once
   its slider has been moved. Brews logged before that started at 3 on every
   axis, so a profile of exactly 3 everywhere is read as "never rated". */
export function ratedOf(ratings) {
  const out = {};
  for (const a of AXES) {
    const v = ratings?.[a];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) out[a] = Math.max(0, Math.min(5, n));
  }
  if (AXES.every(a => out[a] === 3)) return {};
  return out;
}

/** True when at least one axis has a score. */
export function isRated(ratings) {
  return Object.keys(ratedOf(ratings)).length > 0;
}

export const BREW_METHODS = [
  'Espresso', 'Latte', 'Cappuccino', 'Cortado', 'Flat White',
  'Drip', 'Pour Over', 'V60', 'Chemex', 'AeroPress',
  'French Press', 'Moka Pot', 'Cold Brew', 'Iced',
];

export const ROAST_LEVELS = ['Light', 'Medium-Light', 'Medium', 'Medium-Dark', 'Dark'];
export const PROCESSES = ['Washed', 'Natural', 'Honey', 'Anaerobic', 'Wet-Hulled', 'Carbonic Maceration', 'Other'];

/* ------------------------------------------------------------------ */

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const now = () => new Date().toISOString();

export function blankBean() {
  return {
    id: uid(),
    name: '',
    roaster: '',
    origin: '',
    region: '',
    process: '',
    varietal: '',
    roast_level: '',
    roast_date: '',
    price: '',
    weight_g: '',
    cafe_id: '',
    flavor_notes: [],
    image_url: '',
    created_at: now(),
    updated_at: now(),
    deleted: false,
  };
}

/* A café you mean to try, rather than one you've been to. Derived rather
   than stored in its own column: "no visit date and no rating" already
   means exactly this, and inventing a column would break syncing for any
   project that hasn't run the newest schema.sql. Rating it, or dating a
   visit, graduates it off the list on its own. */
export const isWishlist = (c) => !!c && !c.visited_on && !Number(c.rating) && !c.verdict;

/* Cafés and visits are rated with thumbs, like brews. Ones rated before that
   carry stars: 4–5 read as a thumbs up, 3 as fine, 1–2 as a thumbs down. */
const VERDICTS = new Set(['up', 'neutral', 'down']);
export const starsToVerdict = (n) => (n >= 4 ? 'up' : n === 3 ? 'neutral' : n > 0 ? 'down' : null);
export const verdictOf = (x) => (VERDICTS.has(x?.verdict) ? x.verdict : starsToVerdict(Number(x?.rating) || 0));

export function blankCafe() {
  return {
    id: uid(),
    name: '',
    address: '',
    lat: null,
    lng: null,
    rating: 0,
    verdict: null,
    notes: '',
    visited_on: localDay(),
    created_at: now(),
    updated_at: now(),
    deleted: false,
  };
}

/* ---- read ---------------------------------------------------------- */

async function allLive(store, { shared = false } = {}) {
  const rows = await idb.all(store);
  const me = userId();
  return rows
    .filter(r => !r.deleted)
    .filter(r => (shared ? true : (!r.user_id || r.user_id === me)))
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

export const listBeans = (opts) => allLive('beans', opts);
export const listCafes = (opts) => allLive('cafes', opts);

/* Which entries the list screens are currently showing. The detail screen
   needs the same answer so that paging through beans walks the list you
   were actually looking at. */
export const SCOPE_KEYS = { beans: 'brewlog.scope.beans', cafes: 'brewlog.scope.cafes' };
export function scopeShared(kind) {
  try { return localStorage.getItem(SCOPE_KEYS[kind]) === '1'; } catch { return false; }
}

/** The entries either side of `id`, in list order, wrapping at both ends. */
export async function beanNeighbours(id) {
  const list = await listBeans({ shared: scopeShared('beans') });
  const i = list.findIndex(b => b.id === id);
  if (i < 0 || list.length < 2) return { prev: null, next: null, index: i, total: list.length };
  return {
    prev: list[(i - 1 + list.length) % list.length],
    next: list[(i + 1) % list.length],
    index: i,
    total: list.length,
  };
}
export const getBean = (id) => idb.get('beans', id);
export const getCafe = (id) => idb.get('cafes', id);

/* ---- bean ↔ café ---------------------------------------------------- */

/* A bag records the one café it came from, in `beans.cafe_id`. The column is
   text with no foreign key: a uuid column rejects the empty string the form
   produces, and a constraint would fail the whole batch upsert whenever a
   bean syncs ahead of its café. */

/** The café a bag came from, or null. A deleted café counts as none. */
export async function cafeForBean(bean) {
  const id = bean?.cafe_id;
  if (!id) return null;
  const cafe = await getCafe(id);
  return cafe && !cafe.deleted ? cafe : null;
}

/** Every bag logged as bought at this café, newest first. */
export async function beansForCafe(cafeId, opts = { shared: true }) {
  if (!cafeId) return [];
  /* Shared on purpose: a friend's bag bought at your café is worth seeing,
     and ids can't collide. */
  return (await listBeans(opts)).filter(b => b.cafe_id === cafeId);
}

/* ---- roasters -------------------------------------------------------
 *
 * A roaster has no record of its own — it is a name typed on a bag. The key
 * is that name folded, so "Onyx Coffee Lab" and "  onyx coffee lab " are one
 * roaster, and the page exists for exactly as long as you own a bag from
 * them.
 */

export const roasterKey = (name) => fold(name);

/** Everything derived for one roaster, or null if no bag points there. */
export async function getRoaster(key, opts = { shared: true }) {
  const want = roasterKey(key);
  if (!want) return null;
  const beans = (await listBeans(opts)).filter(b => roasterKey(b.roaster) === want);
  if (!beans.length) return null;

  const uniq = (vals) => [...new Set(vals.map(v => String(v || '').trim()).filter(Boolean))];
  /* The display name is the spelling on the most recently logged bag: people
     correct a roaster's name over time, and the latest is the one they mean. */
  const newest = [...beans].sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];

  // each bag counts once, and only on the axes someone actually rated
  const perBean = await Promise.all(beans.map(b => beanAverageRatings(b.id)));
  const ratings = {};
  for (const a of AXES) {
    const vals = perBean.map(r => r[a]).filter(Number.isFinite);
    if (vals.length) ratings[a] = vals.reduce((s, v) => s + v, 0) / vals.length;
  }

  const allBrews = (await Promise.all(beans.map(b => listBrews(b.id)))).flat();
  const verdict = verdictAverage(allBrews);

  return {
    key: want,
    name: String(newest?.roaster || '').trim(),
    beans,
    count: beans.length,
    brewCount: allBrews.length,
    verdict,
    ratings,
    origins: uniq(beans.map(b => b.origin)),
    processes: uniq(beans.map(b => b.process)),
    methods: uniq(allBrews.map(b => b.method)),
  };
}

/* ---- write --------------------------------------------------------- */

async function save(store, rec) {
  if (!canEdit(rec)) throw new Error('This entry belongs to another member');
  rec.updated_at = now();
  rec._dirty = true;
  await idb.put(store, rec);
  queueSync();
  return rec;
}

export const saveBean = (b) => save('beans', b);
export const saveCafe = (c) => save('cafes', c);

export async function removeBean(id) {
  const b = await getBean(id);
  if (!b) return;
  b.deleted = true;
  await save('beans', b);
  await delBlob(imgKey(id));
  // a brew with no bag is an orphan nothing can reach — take them along
  for (const brew of await listBrews(id)) await removeBrew(brew.id);
}

export async function removeCafe(id) {
  const c = await getCafe(id);
  if (!c) return;
  c.deleted = true;
  await save('cafes', c);
  for (const v of await listVisits(id)) if (canEdit(v)) await removeVisit(v.id);
}

/* ---- images -------------------------------------------------------- */

export const imgKey = (beanId) => `bean:${beanId}:studio`;
export const rawKey = (beanId) => `bean:${beanId}:raw`;

/* Which image_url the cached blob was fetched from. A bean's storage path
   never changes when you re-shoot it, so without this the first download
   is cached forever and other devices keep showing the old photo. */
const imgSrcKey = (beanId) => `imgsrc:${beanId}`;

const urlCache = new Map();   // id -> { url, src }

function releaseURL(beanId) {
  const c = urlCache.get(beanId);
  if (c) { URL.revokeObjectURL(c.url); urlCache.delete(beanId); }
}

const rawSrcKey = (beanId) => `rawsrc:${beanId}`;

export async function setBeanImage(beanId, blob, rawBlob) {
  await putBlob(imgKey(beanId), blob);
  if (rawBlob) await putBlob(rawKey(beanId), rawBlob);
  releaseURL(beanId);
  const bean = await getBean(beanId);
  if (bean) {
    bean._imgDirty = true;
    if (rawBlob) bean._rawDirty = true;
    await save('beans', bean);
  }
}

/** The original camera photo, kept so the framing can be redone later. It
    goes up with sync (raw_url), so the editor on another device can redo the
    framing too; this fetches it when this device doesn't have it yet. */
export async function beanRawBlob(beanOrId) {
  const bean = typeof beanOrId === 'string' ? await getBean(beanOrId) : beanOrId;
  if (!bean) return null;
  let blob = await getBlob(rawKey(bean.id));
  const src = bean.raw_url || '';
  // a local copy is good if it's waiting to go up, or came from (or became) the uploaded one
  if (blob && src && !bean._rawDirty && (await metaGet(rawSrcKey(bean.id), null)) !== src) blob = null;
  if (!blob && src) {
    try { blob = await sb.downloadImage(src); } catch { return null; }
    try { await putBlob(rawKey(bean.id), blob); await metaSet(rawSrcKey(bean.id), src); } catch {}
  }
  return blob || null;
}

/* The original goes up at most 2400 px on its long side: plenty to re-frame,
   and a phone photo stays well under the server's 10 MB limit. */
async function uploadableRaw(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    if (k === 1 && blob.size < 4e6 && /jpe?g|png|webp/.test(blob.type)) { bmp.close?.(); return blob; }
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('encode')), 'image/jpeg', 0.9));
  } catch {
    return blob.size < 9.5e6 ? blob : null;
  }
}

/** Object URL for a bean's studio shot, pulling from Supabase if needed. */
export async function beanImageURL(bean) {
  if (!bean) return null;
  const src = bean.image_url || '';

  const cached = urlCache.get(bean.id);
  if (cached && cached.src === src) return cached.url;
  releaseURL(bean.id);

  let blob = await getBlob(imgKey(bean.id));
  /* A local blob that hasn't been pushed yet is always the freshest thing
     we have. Otherwise it's only good if it came from the current URL. */
  if (blob && src && !bean._imgDirty) {
    const from = await metaGet(imgSrcKey(bean.id), null);
    if (from !== src) blob = null;
  }

  if (!blob && src) {
    try {
      blob = await sb.downloadImage(src);
    } catch {
      /* `src` is a storage path now, not a URL — handing it to an <img> would
         only paint a broken frame. An empty slot is the honest answer. */
      return null;
    }
    /* Caching is an optimisation, not the point. A private window, a browser
       that refuses Blobs in IndexedDB, or a full quota must not cost us a
       photo we are already holding. */
    try {
      await putBlob(imgKey(bean.id), blob);
      await metaSet(imgSrcKey(bean.id), src);
    } catch {}
  }
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urlCache.set(bean.id, { url, src });
  return url;
}

/* ---- brews ---------------------------------------------------------- */

/* One cup on one day: how it was brewed, how it tasted, and what you
   thought of it. `verdict` is 'up', 'neutral', 'down', or null — null is
   the common case, since most cups do not warrant an opinion. */

export const BREW_VERDICTS = { up: 'Good one', neutral: 'Fine', down: 'Not great' };

export function blankBrew(beanId, method = '') {
  return {
    id: uid(),
    bean_id: beanId,
    brewed_on: localDay(),
    method,
    grind: '',
    recipe: '',
    verdict: null,
    ratings: {},
    notes: '',
    image_url: '',
    thumb_url: '',
    created_at: now(),
    updated_at: now(),
    deleted: false,
  };
}

/** 'up' / 'neutral' / 'down' nearest an average verdict score. */
export function verdictLean(avg) {
  return avg > 0.15 ? 'up' : avg < -0.15 ? 'down' : 'neutral';
}

/** Average verdict across a set of brews, or null if none were scored. */
export function verdictAverage(brews) {
  const score = { up: 1, neutral: 0, down: -1 };
  const scored = (brews || []).filter(b => b.verdict in score);
  if (!scored.length) return null;
  const counts = { up: 0, neutral: 0, down: 0 };
  let sum = 0;
  for (const b of scored) { counts[b.verdict]++; sum += score[b.verdict]; }
  return { avg: sum / scored.length, count: scored.length, counts };
}

/* Per axis, over the brews that rated it; an axis nobody rated is left out. */
function averageRatings(brews) {
  const rated = (brews || []).map(b => ratedOf(b.ratings));
  const out = {};
  for (const a of AXES) {
    const vals = rated.map(r => r[a]).filter(Number.isFinite);
    if (vals.length) out[a] = vals.reduce((s, v) => s + v, 0) / vals.length;
  }
  return out;
}

/** How many of these brews carry any tasting score. */
export function ratedCount(brews) {
  return (brews || []).filter(b => isRated(b.ratings)).length;
}

/** A bag's tasting profile: the average of its brews' own profiles — the
    "compass" on its page moves every time a new one is logged. */
export async function beanAverageRatings(beanId) {
  return averageRatings(await listBrews(beanId));
}

/** Per-bag tasting-profile and verdict averages, for the beans list grid —
    one pass over every brew rather than one IndexedDB round trip per bag. */
export async function beanAverages() {
  const rows = await idb.all('brews');
  const byBean = new Map();
  for (const b of rows) {
    if (b.deleted) continue;
    if (!byBean.has(b.bean_id)) byBean.set(b.bean_id, []);
    byBean.get(b.bean_id).push(b);
  }
  const out = new Map();
  for (const [beanId, list] of byBean) {
    out.set(beanId, { ratings: averageRatings(list), verdict: verdictAverage(list) });
  }
  return out;
}

/** A bag's brews, newest first. */
export async function listBrews(beanId) {
  const rows = await idb.all('brews');
  return rows
    .filter(b => !b.deleted && b.bean_id === beanId)
    .sort((a, b) =>
      String(b.brewed_on || '').localeCompare(String(a.brewed_on || '')) ||
      String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export const getBrew = (id) => idb.get('brews', id);
export const saveBrew = (b) => save('brews', b);

/** How many brews each bag has, for the grid badges. */
export async function brewCounts() {
  const rows = await idb.all('brews');
  const me = userId();
  const counts = new Map();
  for (const b of rows) {
    if (b.deleted) continue;
    if (b.user_id && b.user_id !== me) continue;   // count only your own
    counts.set(b.bean_id, (counts.get(b.bean_id) || 0) + 1);
  }
  return counts;
}

export async function removeBrew(id) {
  const b = await getBrew(id);
  if (!b) return;
  b.deleted = true;
  await save('brews', b);
  await delBlob(brewThumbKey(id));
  await delBlob(brewFullKey(id));
}

export const brewThumbKey = (id) => `brew:${id}:thumb`;
export const brewFullKey = (id) => `brew:${id}:full`;
const brewSrcKey = (id) => `brewsrc:${id}`;

const brewURLs = new Map();   // id -> { url, src, size }
const brewDownloads = new Map();   // id:size:src -> a download in flight

/* Keyed by id and size: a screen can show a brew's thumbnail and its full
   photo at once (a feed stack), and one used to revoke the other's URL. */
function releaseBrewURL(id, size) {
  for (const sz of size ? [size] : ['thumb', 'full']) {
    const c = brewURLs.get(`${id}:${sz}`);
    if (c) { URL.revokeObjectURL(c.url); brewURLs.delete(`${id}:${sz}`); }
  }
}

/** Store both sizes for a brew and mark it for upload. */
export async function setBrewImage(brewId, thumbBlob, fullBlob) {
  await putBlob(brewThumbKey(brewId), thumbBlob);
  if (fullBlob) await putBlob(brewFullKey(brewId), fullBlob);
  releaseBrewURL(brewId);
  const brew = await getBrew(brewId);
  if (brew) { brew._imgDirty = true; await save('brews', brew); }
}

/**
 * Object URL for a brew photo.
 * @param {'thumb'|'full'} size — thumbnails ride along with sync; the full
 *   photo is only fetched when someone actually opens the brew, which is the
 *   whole reason a bag with thirty cups doesn't cost thirty full images on
 *   every device.
 */
export async function brewImageURL(brew, size = 'thumb') {
  if (!brew) return null;
  const wantFull = size === 'full';
  const src = (wantFull ? brew.image_url : brew.thumb_url) || '';
  const key = wantFull ? brewFullKey(brew.id) : brewThumbKey(brew.id);

  const cached = brewURLs.get(`${brew.id}:${size}`);
  if (cached && cached.src === src) return cached.url;

  let blob = await getBlob(key);
  if (blob && src && !brew._imgDirty) {
    const from = await metaGet(`${brewSrcKey(brew.id)}:${size}`, null);
    if (from !== src) blob = null;
  }
  if (!blob && src) {
    try {
      /* Two parts of a screen asking at once (the photo and its backdrop,
         a render and the re-render after sync) share one download. */
      const k = `${brew.id}:${size}:${src}`;
      let p = brewDownloads.get(k);
      if (!p) {
        p = sb.downloadImage(src).finally(() => brewDownloads.delete(k));
        brewDownloads.set(k, p);
      }
      blob = await p;
    } catch {
      // a storage path is not something an <img> can load — see beanImageURL
      if (wantFull) return brewImageURL(brew, 'thumb');
      return null;
    }
    // see beanImageURL: a failed cache write must not lose the photo
    try {
      await putBlob(key, blob);
      await metaSet(`${brewSrcKey(brew.id)}:${size}`, src);
    } catch {}
  }
  /* Falling back to the thumbnail beats an empty frame while the full photo
     is still coming down — or when it never does. */
  if (!blob && wantFull) return brewImageURL(brew, 'thumb');
  if (!blob) return null;

  releaseBrewURL(brew.id, size);
  const url = URL.createObjectURL(blob);
  brewURLs.set(`${brew.id}:${size}`, { url, src, size });
  return url;
}


/* ---- café visits ------------------------------------------------------
 * A visit is its own row: when, a thumb, a note and up to six photos. The café
 * keeps `visited_on` and `rating` as a summary of its latest visit, written
 * here whenever a visit changes, so the lists, the map and older app
 * versions read them as before. A café with no visits is a Want to go. */

export const VISIT_PHOTOS_MAX = 6;

export function blankVisit(cafeId) {
  return {
    id: uid(),
    cafe_id: cafeId,
    visited_on: localDay(),
    rating: 0,
    verdict: null,
    notes: '',
    photos: [],
    created_at: now(),
    updated_at: now(),
    deleted: false,
  };
}

/** Today as YYYY-MM-DD in local time (toISOString would give UTC's day). */
export function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const byVisitDate = (a, b) => (b.visited_on || '').localeCompare(a.visited_on || '')
  || (b.created_at || '').localeCompare(a.created_at || '');

/** A café's visits, newest first. */
export async function listVisits(cafeId) {
  return (await idb.all('visits'))
    .filter(v => !v.deleted && v.cafe_id === cafeId)
    .sort(byVisitDate);
}
export const getVisit = (id) => idb.get('visits', id);
export async function allVisits() {
  return (await idb.all('visits')).filter(v => !v.deleted);
}

/* Write the café's summary from its visits. */
async function summarizeCafe(cafeId) {
  const cafe = await getCafe(cafeId);
  if (!cafe || cafe.deleted || !canEdit(cafe)) return;
  const visits = await listVisits(cafeId);
  const [latest] = visits;
  const visited_on = latest?.visited_on || '';
  const rating = latest ? Number(latest.rating) || 0 : 0;
  // the café's thumb is what most of its visits say; a mixed bag is Fine
  const avg = verdictAverage(visits.map(v => ({ verdict: verdictOf(v) })));
  const verdict = avg ? verdictMajority(avg.counts) : null;
  if (cafe.visited_on === visited_on && Number(cafe.rating || 0) === rating && (cafe.verdict ?? null) === verdict) return;
  cafe.visited_on = visited_on;
  cafe.rating = rating;
  cafe.verdict = verdict;
  await save('cafes', cafe);
}

export const visitPhotoKey = (visitId, pid, size) => `visit:${visitId}:${pid}:${size}`;

/**
 * Save a visit. `added` are new photos ({ thumb, full } blobs from
 * brewVariants), stored here and uploaded by the next sync.
 */
export async function saveVisit(visit, added = []) {
  const photos = (visit.photos || []).slice();
  for (const p of added) {
    if (photos.length >= VISIT_PHOTOS_MAX) break;
    const pid = uid().replace(/-/g, '').slice(0, 10);
    await putBlob(visitPhotoKey(visit.id, pid, 'thumb'), p.thumb);
    if (p.full) await putBlob(visitPhotoKey(visit.id, pid, 'full'), p.full);
    // when the photo was taken, if it says: the feed shows it as the visit's time
    photos.push(p.takenAt ? { id: pid, taken_at: p.takenAt } : { id: pid });
  }
  visit.photos = photos;
  if (photos.some(p => !p.thumb_url)) visit._imgDirty = true;
  await save('visits', visit);
  await summarizeCafe(visit.cafe_id);
  document.dispatchEvent(new CustomEvent('brewlog:data'));
  return visit;
}

export async function removeVisit(id) {
  const v = await getVisit(id);
  if (!v) return;
  v.deleted = true;
  delete v._imgDirty;
  await save('visits', v);
  for (const p of v.photos || []) {
    await delBlob(visitPhotoKey(v.id, p.id, 'thumb'));
    await delBlob(visitPhotoKey(v.id, p.id, 'full'));
  }
  await summarizeCafe(v.cafe_id);
  document.dispatchEvent(new CustomEvent('brewlog:data'));
}

async function uploadVisitPhotos(v, owner) {
  const folder = v.user_id || owner;
  for (const p of v.photos || []) {
    if (p.thumb_url) continue;
    const thumb = await getBlob(visitPhotoKey(v.id, p.id, 'thumb'));
    if (!thumb) continue;   // gone from this device: the row keeps a frame nobody can fill
    const ver = Date.now().toString(36);
    const t = await sb.uploadImage(`${folder}/visit-${v.id}-${p.id}-t.jpg`, thumb);
    const full = await getBlob(visitPhotoKey(v.id, p.id, 'full'));
    const f = full ? await sb.uploadImage(`${folder}/visit-${v.id}-${p.id}.jpg`, full) : null;
    p.thumb_url = `${t}?v=${ver}`;
    await metaSet(`src:${visitPhotoKey(v.id, p.id, 'thumb')}`, p.thumb_url);
    if (f) {
      p.image_url = `${f}?v=${ver}`;
      await metaSet(`src:${visitPhotoKey(v.id, p.id, 'full')}`, p.image_url);
    }
  }
  v.photos = (v.photos || []).filter(p => p.thumb_url);   // drop frames with no photo behind them
}

const photoURLs = new Map();   // blob key -> { url, src }

/** Object URL for one visit photo; the full size falls back to the thumbnail. */
export async function visitPhotoURL(visit, photo, size = 'thumb') {
  const src = (size === 'full' ? photo.image_url : photo.thumb_url) || '';
  const key = visitPhotoKey(visit.id, photo.id, size);
  const cached = photoURLs.get(key);
  if (cached && cached.src === src) return cached.url;
  let blob = await getBlob(key);
  if (blob && src && (await metaGet(`src:${key}`, null)) !== src) blob = null;
  if (!blob && src) {
    try {
      blob = await sb.downloadImage(src);
      try { await putBlob(key, blob); await metaSet(`src:${key}`, src); } catch {}
    } catch { blob = null; }
  }
  if (!blob) return size === 'full' ? visitPhotoURL(visit, photo, 'thumb') : null;
  if (cached) URL.revokeObjectURL(cached.url);
  const url = URL.createObjectURL(blob);
  photoURLs.set(key, { url, src });
  return url;
}

/* ---- hearts -------------------------------------------------------------
 * One row per person per feed card (js/feed.js keys), soft-deleted when taken
 * back so the server can tell a new heart from a repeat. */

/** card key -> [user_id, ...] of everyone whose heart is on it. */
export async function heartsByCard() {
  const out = new Map();
  for (const h of await idb.all('hearts')) {
    if (h.deleted || !h.card) continue;
    if (!out.has(h.card)) out.set(h.card, new Set());
    out.get(h.card).add(h.user_id || userId());
  }
  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/** Heart or un-heart a card; resolves to whether it is now hearted. */
export async function toggleHeart(card, cardOwner) {
  const me = userId();
  const mine = (await idb.all('hearts')).filter(h => h.card === card && (!h.user_id || h.user_id === me));
  const on = mine.find(h => !h.deleted);
  if (on) {
    for (const h of mine.filter(x => !x.deleted)) { h.deleted = true; await save('hearts', h); }
    return false;
  }
  const rec = mine[0] || { id: uid(), card, card_owner: cardOwner, created_at: now() };
  rec.deleted = false;
  await save('hearts', rec);
  return true;
}

/* ---- comments -----------------------------------------------------------
 * On feed cards, like hearts. Written once; the author can delete. */

/** card key -> comments, oldest first. */
export async function commentsByCard() {
  const out = new Map();
  for (const c of await idb.all('comments')) {
    if (c.deleted || !c.card) continue;
    if (!out.has(c.card)) out.set(c.card, []);
    out.get(c.card).push(c);
  }
  for (const list of out.values()) list.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
  return out;
}

export async function addComment(card, cardOwner, text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('Write something first');
  if (t.length > 2000) throw new Error('Comments are up to 2,000 characters');
  const rec = { id: uid(), user_id: userId(), card, card_owner: cardOwner, text: t, created_at: now(), deleted: false };
  await save('comments', rec);
  queueSync(300);
  return rec;
}

export async function removeComment(id) {
  const c = await idb.get('comments', id);
  if (!c) return;
  c.deleted = true;
  await save('comments', c);
}

/* ---- importing someone else's bag ---------------------------------- */

/* What's printed on the bag comes across; what somebody thought of it does
   not. A copy starts with no brews of its own — the whole point is to
   record your own tasting of the same coffee. Roast date is left out too:
   their bag is not your bag. */
const BAG_FIELDS = [
  'name', 'roaster', 'origin', 'region', 'process', 'varietal',
  'roast_level', 'weight_g', 'price',
];

/** An entry of yours that looks like the same coffee, or null. */
export async function myBeanLike(src) {
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  if (!norm(src?.name)) return null;
  const mine = await listBeans({ shared: false });
  return mine.find(b =>
    norm(b.name) === norm(src.name) && norm(b.roaster) === norm(src.roaster)) || null;
}

/**
 * Copy a shared bag into your own log, ready for your own tasting notes.
 * @returns {Promise<object>} the new bean, already saved
 */
export async function importBean(sourceId) {
  const src = await getBean(sourceId);
  if (!src || src.deleted) throw new Error('That entry is no longer available');
  if (!isForeign(src)) throw new Error('That entry is already yours');

  const mine = blankBean();
  BAG_FIELDS.forEach(f => { if (src[f]) mine[f] = src[f]; });
  // the roaster's printed notes describe the bag, they aren't a verdict on it
  mine.flavor_notes = Array.isArray(src.flavor_notes) ? [...src.flavor_notes] : [];
  await save('beans', mine);

  /* Take a copy of the photo rather than pointing at theirs, so your entry
     keeps working if they re-shoot the bag or stop sharing. */
  try {
    const blob = (await getBlob(imgKey(src.id)))
      || (src.image_url ? await sb.downloadImage(src.image_url) : null);
    if (blob) await setBeanImage(mine.id, blob);
  } catch { /* the photo is a nicety — the entry stands without it */ }

  return mine;
}

/* ---- members & sharing --------------------------------------------- */

/* Rows owned by someone else arrive through sync when that member has opted
   into sharing. They are marked _foreign: never pushed, never editable. */
export const isForeign = (rec) => !!rec && rec.user_id && rec.user_id !== userId();

let profileCache = [];   // [{ user_id, display_name, share_log, _slot }]

export function membersById() {
  const m = new Map();
  profileCache.forEach(p => m.set(p.user_id, p));
  return m;
}

export function sharingMembers() {
  return profileCache.filter(p => p.share_log && p.user_id !== userId());
}

/* ---- admins and approval ------------------------------------------- */

/* These flags live in columns added by a later schema.sql. If the project
   hasn't run it, no profile carries them — and the safe reading of that is
   "nobody is an admin, and approval isn't gating anything", rather than
   locking every member out of their own log. */
export function approvalEnabled() {
  return profileCache.some(p => Object.prototype.hasOwnProperty.call(p, 'approved'));
}

export function isAdmin() { return !!myProfile()?.is_admin; }

export function isApproved() {
  if (!approvalEnabled()) return true;
  const p = myProfile();
  return !!(p?.approved || p?.is_admin);
}

/** Everyone with a profile, admins first, then pending, then by name. */
export function allMembers() {
  const rank = (p) => (p.is_admin ? 0 : p.approved ? 2 : 1);
  return [...profileCache].sort((a, b) =>
    rank(a) - rank(b) ||
    String(a.display_name || '').localeCompare(String(b.display_name || '')));
}

export function pendingMembers() {
  if (!approvalEnabled()) return [];
  return profileCache.filter(p => !p.approved && !p.is_admin);
}

/** Admins may let a member in, or put them back out. */
export async function setMemberApproval(memberId, approved) {
  if (!isAdmin()) throw new Error('Only an admin can do that');
  if (memberId === userId()) throw new Error('You cannot change your own access');
  /* A PATCH, not an upsert: upserting someone else's row has to satisfy the
     insert policy too, and that one is rightly "your own row only". */
  await sb.patch('profiles', `user_id=eq.${encodeURIComponent(memberId)}`,
    { approved: !!approved, updated_at: now() });
  await pullProfiles();
  document.dispatchEvent(new CustomEvent('brewlog:data'));
}

/** Admins may drop a pending request or an approved member from the roster.
 * Deletes only the `profiles` row: their beans/cafes/brews (which point at
 * auth.users, not profiles) are untouched, and so is their actual login —
 * a publishable key can't delete that, only a service_role key can, and
 * that never ships to the browser. If they sign back in, a fresh, unapproved
 * profile is created for them same as any new member. */
export async function removeMember(memberId) {
  if (!isAdmin()) throw new Error('Only an admin can do that');
  if (memberId === userId()) throw new Error('You cannot remove yourself');
  await sb.del('profiles', `user_id=eq.${encodeURIComponent(memberId)}`);
  await pullProfiles();
  document.dispatchEvent(new CustomEvent('brewlog:data'));
}

/** Whether this account may change `rec` — its owner, or an admin. */
export function canEdit(rec) { return !isForeign(rec) || isAdmin(); }

export function myProfile() {
  return profileCache.find(p => p.user_id === userId()) || null;
}

/** Colour slots are assigned by a stable order so a member keeps their hue. */
function assignSlots(rows) {
  const others = rows
    .filter(p => p.user_id !== userId())
    .sort((a, b) => String(a.created_at || a.user_id).localeCompare(String(b.created_at || b.user_id)));
  others.forEach((p, i) => { p._slot = i; });
  rows.filter(p => p.user_id === userId()).forEach(p => { p._slot = -1; });
  return rows;
}

let profilesFresh = false;   // have we read profiles from the server this session?

async function pullProfiles() {
  try {
    const rows = await sb.selectSince('profiles', null);
    profileCache = assignSlots(rows || []);
    profilesFresh = true;
    await metaSet('profiles', profileCache);
  } catch { /* table may predate this feature */ }
}

/* ---- onboarding ---------------------------------------------------- */

/* A new account has no profile row, so it has no name to put on shared
   entries and has never been asked whether it wants to share at all.
   Answered once and remembered; only an account still without a name is asked again. */
let onboardingDone = false;

const hasName = () => !!(myProfile()?.display_name || '').trim();

export async function needsOnboarding() {
  if (!isSignedIn()) return false;
  if (hasName()) {
    if (!onboardingDone) await finishOnboarding();
    return false;
  }
  /* Onboarded before but still nameless: accounts moved over from the old app
     were created without a name on the server, while their devices remembered
     the old app's "onboarded", so they were never asked and appeared to others
     as "Unnamed member". Ask them, but only on the server's word: launch
     doesn't wait for it, the background sync's profile pull re-routes here
     (see nudgeNameless). */
  if (onboardingDone || await metaGet('onboarded', false)) return profilesFresh;

  // Don't guess from an empty cache on a fresh device — ask the server first.
  if (!profilesFresh) await pullProfiles();
  if (!profilesFresh) return false;   // offline: never block on a form that can't submit

  if (hasName()) {
    await finishOnboarding();
    return false;
  }
  return true;
}

/* After a sync's profile pull: a nameless account gets the name form once a
   session (re-routing again would wipe what they are typing into it). */
let nudgedNameless = false;
function nudgeNameless() {
  if (nudgedNameless || !isSignedIn() || hasName() || !profilesFresh) return;
  nudgedNameless = true;
  document.dispatchEvent(new CustomEvent('brewlog:data'));
}

export async function finishOnboarding() {
  onboardingDone = true;
  await metaSet('onboarded', true);
}

export async function loadCachedProfiles() {
  const cached = await metaGet('profiles', null);
  if (cached) profileCache = cached;
  return profileCache;
}

/** Update my own profile row (display name / sharing opt-in). */
export async function saveMyProfile({ display_name, share_log }) {
  const me = userId();   // don't shadow the exported uid() generator
  if (!me) throw new Error('Sign in first');
  const row = {
    user_id: me,
    ...(display_name !== undefined ? { display_name } : {}),
    ...(share_log !== undefined ? { share_log } : {}),
    updated_at: now(),
  };
  await sb.upsert('profiles', [row]);
  await pullProfiles();
  document.dispatchEvent(new CustomEvent('brewlog:data'));
  return row;
}

/* ---- sync ---------------------------------------------------------- */

const listeners = new Set();
export function onSyncChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export let syncState = { status: 'off', message: 'Local only', at: null, pending: 0 };

/* `pending` is how many rows this device is still holding that the server has
   not taken. Nothing used to surface that number, so a device could sit on
   weeks of unsent entries while looking idle. Carried through unchanged unless
   a caller recounts it. */
function setState(status, message, extra = {}) {
  syncState = {
    status,
    message,
    at: Date.now(),
    pending: extra.pending ?? syncState.pending ?? 0,
  };
  listeners.forEach(fn => { try { fn(syncState); } catch {} });
}

/** Rows written here that the server has not accepted yet. */
async function countPending() {
  let n = 0;
  for (const t of TABLES) {
    n += (await idb.all(t)).filter(r => r._dirty).length;
  }
  return n;
}

const LOCAL_FIELDS = ['_dirty', '_imgDirty', '_rawDirty', '_base'];
function toRemote(rec, owner) {
  const out = { ...rec };
  LOCAL_FIELDS.forEach(f => delete out[f]);
  /* Keep whoever owns it. Stamping `owner` unconditionally would have an
     admin's correction quietly transfer the entry into their own log —
     and RLS would reject it anyway, since the row already belongs to
     someone else. New local rows have no owner yet, so they get one. */
  out.user_id = rec.user_id || owner;
  /* "No café" is null, never "". The column is text with no foreign key, so
     an empty string would sync happily and then read back as a link to a
     café whose id is the empty string. */
  if ('cafe_id' in out) out.cafe_id = out.cafe_id || null;
  return out;
}

/* What goes up for an edit: only the fields that changed since this device
   last saw the row on the server (_base), so two devices editing different
   fields of one entry don't wipe each other's changes. The server merges a
   partial row into what it holds. A row with no _base yet (new here, or saved
   before this existed) goes up whole, as it always did. */
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
export function changedFields(rec, owner) {
  const full = toRemote(rec, owner);
  const base = rec._base;
  if (!base || typeof base !== 'object') return full;
  const out = { id: full.id, user_id: full.user_id };
  for (const [k, v] of Object.entries(full)) if (!same(v, base[k])) out[k] = v;
  // a field removed here is cleared there too
  for (const k of Object.keys(base)) if (!(k in full) && k !== 'user_id') out[k] = null;
  return out;
}
/** Local-only flags a pulled copy must not drop (a photo still waiting to go up). */
const keepLocal = (mine) => {
  const out = {};
  for (const f of ['_imgDirty', '_rawDirty']) if (mine?.[f]) out[f] = mine[f];
  return out;
};
/** The server's copy of a row, kept beside it as the base for the next edit. */
const baseOf = (row) => { const b = { ...row }; LOCAL_FIELDS.forEach(f => delete b[f]); return b; };

/* App settings (currently the image-API key) sync through the account so a
   second device gets them after sign-in instead of asking again. */
const LS_SETTINGS_DIRTY = 'brewlog.settings.dirty';

export function markSettingsDirty() {
  try { localStorage.setItem(LS_SETTINGS_DIRTY, '1'); } catch {}
  queueSync(400);
}

async function syncSettings(owner) {
  try {
    let dirty = false;
    try { dirty = localStorage.getItem(LS_SETTINGS_DIRTY) === '1'; } catch {}
    const local = getImageAPIConfig();

    if (dirty) {
      await sb.upsert('settings', [{
        user_id: owner,
        data: { img: local },        // null when the key was removed
        updated_at: new Date().toISOString(),
      }]);
      try { localStorage.removeItem(LS_SETTINGS_DIRTY); } catch {}
      return;
    }

    if (!local) {
      const rows = await sb.selectSince('settings', null);
      const img = rows?.[0]?.data?.img;
      if (img?.key) {
        setImageAPIConfig(img.provider, img.key, img.model);
        document.dispatchEvent(new CustomEvent('brewlog:data'));
      }
    }
  } catch { /* settings table may not exist yet — harmless */ }
}

/** Drop locally-cached rows belonging to members who no longer share. */
async function purgeUnshared(table) {
  const me = userId();
  if (!me) return;   // without an identity every row looks foreign — never guess
  const sharers = new Set(profileCache.filter(p => p.share_log).map(p => p.user_id));
  const rows = await idb.all(table);
  for (const r of rows) {
    // a heart goes with the card it is on: yours stay, whoever gave them
    const owner = table === 'hearts' || table === 'comments' ? r.card_owner : r.user_id;
    if (owner && owner !== me && !sharers.has(owner)) {
      await idb.del(table, r.id);
    }
  }
}

let syncTimer = null;
let syncing = false;
let lastSyncAt = 0;

export function queueSync(delay = 1500) {
  if (!sb.isConfigured()) { setState('off', 'Local only'); return; }
  if (!isSignedIn()) { setState('off', 'Sign in to sync'); return; }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { sync().catch(() => {}); }, delay);
}

/* A batch upsert is all-or-nothing, so a single row the database refuses used
   to abort the whole sync — including the *pull*, which is how one un-pushable
   row left a device silently stale for three weeks. On a refusal, split the
   batch and keep everything that is actually fine; only genuinely rejected
   rows stay dirty.

   Splitting only makes sense for a refusal (4xx). A dropped connection has no
   status, and halving the batch would just make the same failure N times, so
   that one is rethrown for the caller's normal error handling. */
async function pushBatch(table, rows, owner) {
  try {
    await sb.upsert(table, rows.map(r => changedFields(r, owner)));
    return { pushed: rows, rejected: [] };
  } catch (err) {
    const refused = err.status >= 400 && err.status < 500;
    if (!refused) throw err;
    if (rows.length === 1) return { pushed: [], rejected: [{ row: rows[0], err }] };
    const mid = Math.ceil(rows.length / 2);
    const a = await pushBatch(table, rows.slice(0, mid), owner);
    const b = await pushBatch(table, rows.slice(mid), owner);
    return {
      pushed: [...a.pushed, ...b.pushed],
      rejected: [...a.rejected, ...b.rejected],
    };
  }
}

export async function sync() {
  if (!sb.isConfigured()) { setState('off', 'Local only'); return false; }
  if (!isSignedIn()) { setState('off', 'Sign in to sync'); return false; }
  if (syncing) return false;
  if (!navigator.onLine) { setState('err', 'Offline — will retry'); return false; }
  syncing = true;
  setState('busy', 'Syncing…');
  const owner = userId();
  try {
    /* Profiles first: who is sharing decides what the row pull can even
       see, so a stale roster makes the pull below fetch the wrong set. */
    await pullProfiles();
    nudgeNameless();

    /* When someone turns sharing on, their existing rows become visible to
       us but their updated_at is older than our pull watermark — an
       incremental fetch would never ask for them, which is why shared
       entries only appeared after a fresh sign-in. Start over when the
       roster changes. */
    const roster = profileCache
      .filter(p => p.share_log && p.user_id !== owner)
      .map(p => p.user_id).sort().join(',');
    const rosterChanged = (await metaGet('sync:roster', null)) !== roster;
    if (rosterChanged) {
      for (const t of TABLES) await metaSet(`sync:${t}`, null);
      await metaSet('sync:roster', roster);
    }

    /* `updated_at` used to be stamped by whichever device wrote the row. A
       phone running even slightly behind the desktop produced rows *below*
       the desktop's pull watermark, and an incremental fetch never asked for
       them again — cafés added on one device simply never arrived on the
       other. The column is server-stamped now (see schema.sql); clear the
       watermarks once so anything stranded under the old scheme comes down. */
    if (!(await metaGet('sync:servertime', null))) {
      await metaSet('sync:beans', null);
      await metaSet('sync:cafes', null);
      await metaSet('sync:brews', null);
      await metaSet('sync:servertime', '1');
    }

    /* Only repaint if the sync actually brought news. Firing this every time
       made returning to the window look like a page reload. */
    let changed = false;
    /* Rows the server would not take. Collected rather than thrown, so the
       rest of the sync still runs and the message can name them. */
    const refused = [];

    for (const table of TABLES) {
      const justPushed = new Set();
      /* --- push --- */
      const local = await idb.all(table);
      // admins edit other members' entries, so those have to push too
      const dirty = local.filter(r => r._dirty && canEdit(r));

      if (table === 'brews') {
        /* Two sizes go up: the thumbnail every device pulls with its sync,
           and the full photo only opened brews ever fetch. */
        for (const b of dirty.filter(r => r._imgDirty)) {
          const thumb = await getBlob(brewThumbKey(b.id));
          if (!thumb) { delete b._imgDirty; continue; }
          try {
            const v = Date.now().toString(36);
            const t = await sb.uploadImage(`${owner}/brew-${b.id}-t.jpg`, thumb);
            b.thumb_url = `${t}?v=${v}`;
            await metaSet(`brewsrc:${b.id}:thumb`, b.thumb_url);

            const full = await getBlob(brewFullKey(b.id));
            if (full) {
              const f = await sb.uploadImage(`${owner}/brew-${b.id}.jpg`, full);
              b.image_url = `${f}?v=${v}`;
              await metaSet(`brewsrc:${b.id}:full`, b.image_url);
            }
            delete b._imgDirty;
          } catch { /* retry next round */ }
        }
      }

      if (table === 'beans') {
        /* Originals: a new one, or one taken on this device before originals
           were uploaded at all (they lived only here), goes up and the row
           carries its path. Only to your own folder: the server allows no other. */
        for (const b of local) {
          if (b.deleted || (b.user_id && b.user_id !== owner)) continue;
          if (!b._rawDirty && b.raw_url) continue;
          const raw = await getBlob(rawKey(b.id));
          if (!raw) { if (b._rawDirty) { delete b._rawDirty; await idb.put(table, b); } continue; }
          try {
            const up = await uploadableRaw(raw);
            if (!up) { delete b._rawDirty; await idb.put(table, b); continue; }
            const base = await sb.uploadImage(`${owner}/${b.id}-raw.jpg`, up);
            b.raw_url = `${base}?v=${Date.now().toString(36)}`;
            await metaSet(rawSrcKey(b.id), b.raw_url);
            delete b._rawDirty;
            b._dirty = true;
            await idb.put(table, b);
            if (!dirty.includes(b)) dirty.push(b);
          } catch { /* retry next round */ }
        }
        for (const b of dirty.filter(r => r._imgDirty)) {
          const blob = await getBlob(imgKey(b.id));
          if (!blob) { delete b._imgDirty; continue; }
          try {
            const base = await sb.uploadImage(`${owner}/${b.id}.jpg`, blob);
            /* What lands in the row is the storage path, never a URL: the
               bucket is private and any link to it expires. The path is
               stable across re-shoots, so stamp a version onto it — that is
               how another device tells that the photo behind it changed. */
            b.image_url = `${base}?v=${Date.now().toString(36)}`;
            await metaSet(imgSrcKey(b.id), b.image_url);
            delete b._imgDirty;
          } catch { /* retry next round */ }
        }
      }

      if (table === 'visits') {
        /* A visit goes up only once all its photos have: the row names them,
           and another device would otherwise show empty frames. */
        for (const v of dirty.filter(r => r._imgDirty)) {
          try {
            await uploadVisitPhotos(v, owner);
            delete v._imgDirty;
          } catch { /* retry next round */ }
        }
        for (let i = dirty.length - 1; i >= 0; i--) if (dirty[i]._imgDirty) dirty.splice(i, 1);
      }

      if (dirty.length) {
        const { pushed, rejected } = await pushBatch(table, dirty, owner);
        for (const r of pushed) {
          delete r._dirty;
          r._base = baseOf(toRemote(r, owner));
          justPushed.add(r.id);
          await idb.put(table, r);
        }
        for (const { row, err } of rejected) {
          refused.push(`${table}/${row.id}: ${err.message}`);
        }
      }

      /* --- pull --- */
      const since = await metaGet(`sync:${table}`, null);
      const remote = await sb.selectSince(table, since);
      if (remote.length) {
        const byId = new Map(local.map(r => [r.id, r]));
        const merged = [];
        let watermark = since;
        for (const r of remote) {
          if (!watermark || (r.updated_at || '') > watermark) watermark = r.updated_at;
          const mine = byId.get(r.id);
          // never let a pull overwrite an edit that hasn't been pushed yet
          if (mine?._dirty) continue;
          /* A row just pushed comes back merged with whatever another device
             changed, so take it whatever the clocks say. */
          if (!mine || justPushed.has(r.id) || (r.updated_at || '') > (mine.updated_at || '')) {
            merged.push({ ...r, ...keepLocal(mine), _base: baseOf(r) });
          }
        }
        if (merged.length) { await idb.putAll(table, merged); changed = true; }
        if (watermark) await metaSet(`sync:${table}`, watermark);
      }

      /* RLS simply stops returning the rows of a member who switched
         sharing off; the copies already on this device have to go too. */
      if (rosterChanged) { await purgeUnshared(table); changed = true; }
    }
    await syncSettings(owner);
    lastSyncAt = Date.now();
    const pending = await countPending();
    if (refused.length) {
      console.warn('[brewlog] the server refused these rows:', refused);
      const n = refused.length;
      setState('err', `The server refused ${n} ${n === 1 ? 'entry' : 'entries'}`, { pending });
    } else {
      setState('on', 'Synced', { pending });
    }
    if (changed) document.dispatchEvent(new CustomEvent('brewlog:data'));
    return true;
  } catch (err) {
    setState('err', err.message || 'Sync failed', { pending: await countPending().catch(() => 0) });
    return false;
  } finally {
    syncing = false;
  }
}

window.addEventListener('online', () => queueSync(500));

/* An installed PWA is frozen, not closed, so without this nothing pulls
   between launches — which is why signing out and back in looked like the
   only way to see another device's changes. */
function syncOnResume() {
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - lastSyncAt < 15000) return;
  queueSync(300);
}
document.addEventListener('visibilitychange', syncOnResume);
window.addEventListener('pageshow', syncOnResume);
window.addEventListener('focus', syncOnResume);

onAuthChange(async (s) => {
  const previous = await metaGet('sync:owner', null);
  const current = s?.user?.id || null;
  if (current && previous && current !== previous) {
    // switching accounts: forget the pull watermarks so the new account
    // fetches its own rows from scratch
    await metaSet('sync:beans', null);
    await metaSet('sync:cafes', null);
  }
  if (current) { await metaSet('sync:owner', current); queueSync(400); }
  else setState('off', 'Sign in to sync');
});

/* ---- export / import ------------------------------------------------
 *
 * A backup that leaves the photos behind is not a backup: the bags are
 * re-typable, the shot of the bag on your counter is not. So every blob in
 * IndexedDB rides along base64-encoded — bag shots, the original camera
 * frames kept for re-cropping, and both sizes of every brew photo.
 *
 * The file is assembled as a list of Blob fragments rather than one giant
 * string. A hundred bags is tens of megabytes, and building that as a single
 * JS string is how a phone runs out of memory mid-export; Blobs can be
 * spilled to disk by the browser as they are created.
 *
 * Format (version 2):
 *   { app, version, exported_at, beans[], cafes[], brews[], settings,
 *     blobs: [ { key, type, data } ] }
 * Version 1 files (rows only, no brews, no photos) still import.
 */

export const BACKUP_VERSION = 2;

const TABLES = ['beans', 'cafes', 'brews', 'visits', 'hearts', 'comments'];

/** Local-only bookkeeping that must not travel in a backup file. */
function clean(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) if (!k.startsWith('_')) out[k] = v;
  return out;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || '');
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error || new Error('Could not read a photo'));
    r.readAsDataURL(blob);
  });
}

function base64ToBlob(b64, type) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: type || 'image/jpeg' });
}

/**
 * Whole-log backup, photos included.
 * @param {(done:number, total:number) => void} [onProgress] photo counter
 * @returns {Promise<{ blob: Blob, counts: object }>}
 */
export async function exportBackup(onProgress) {
  const rows = {};
  for (const t of TABLES) rows[t] = (await idb.all(t)).map(clean);

  const parts = [];
  parts.push('{"app":"brewlog"' +
    `,"version":${BACKUP_VERSION}` +
    `,"exported_at":${JSON.stringify(now())}`);
  for (const t of TABLES) parts.push(`,${JSON.stringify(t)}:${JSON.stringify(rows[t])}`);

  /* The image-API key lives here too. It is the user's own key in the user's
     own file, and a restore that silently dropped it would look like a bug. */
  let settings = null;
  try { settings = getImageAPIConfig(); } catch {}
  parts.push(`,"settings":${JSON.stringify(settings || null)}`);

  parts.push(',"blobs":[');
  const keys = await idb.keys('blobs');
  let written = 0, bytes = 0;
  for (const key of keys) {
    if (String(key).startsWith('visit:')) continue;   // visit photos live on the server
    const blob = await getBlob(key);
    if (!blob) continue;
    const fragment = (written ? ',' : '') + JSON.stringify({
      key,
      type: blob.type || 'image/jpeg',
      data: await blobToBase64(blob),
    });
    // hand each fragment to the browser as a Blob so it need not stay in RAM
    parts.push(new Blob([fragment]));
    written++;
    bytes += blob.size;
    onProgress?.(written, keys.length);
  }
  parts.push(']}');

  return {
    blob: new Blob(parts, { type: 'application/json' }),
    counts: {
      beans: rows.beans.length,
      cafes: rows.cafes.length,
      brews: rows.brews.length,
      photos: written,
      photoBytes: bytes,
    },
  };
}

/** Kept for callers that only want the rows as a string. */
export async function exportJSON() {
  const beans = (await idb.all('beans')).map(clean);
  const cafes = (await idb.all('cafes')).map(clean);
  const brews = (await idb.all('brews')).map(clean);
  return JSON.stringify(
    { app: 'brewlog', version: BACKUP_VERSION, exported_at: now(), beans, cafes, brews },
    null, 2);
}

/**
 * Restore a backup, merging rather than replacing.
 *
 * A row in the file only wins if the log has nothing under that id, or what
 * it has is older — restoring an old backup on top of a live log must not
 * undo this morning's tasting. Restored rows are marked dirty so they push
 * to Supabase, which is what makes "export, wipe, import" actually recover
 * an account rather than leaving everything stranded on one device.
 */
export async function importBackup(input, onProgress) {
  const text = typeof input === 'string' ? input : await input.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That file is not valid JSON'); }
  if (!data || data.app !== 'brewlog') throw new Error('Not a Brewlog export file');

  const counts = { rows: 0, skipped: 0, photos: 0 };
  const accepted = new Set();

  for (const t of TABLES) {
    const incoming = data[t];
    if (!Array.isArray(incoming) || !incoming.length) continue;
    const local = new Map((await idb.all(t)).map(r => [r.id, r]));
    const keep = [];
    for (const raw of incoming) {
      if (!raw || !raw.id) continue;
      const row = clean(raw);
      const mine = local.get(row.id);
      if (mine && (mine.updated_at || '') > (row.updated_at || '')) { counts.skipped++; continue; }
      keep.push({ ...row, _dirty: true });
      accepted.add(row.id);
    }
    if (keep.length) { await idb.putAll(t, keep); counts.rows += keep.length; }
  }

  const blobs = Array.isArray(data.blobs) ? data.blobs : [];
  const touched = new Map();   // id -> table the blob's key says it belongs to
  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    if (!b?.key || !b?.data) continue;
    const [kind, id = ''] = String(b.key).split(':');
    if (kind === 'visit') continue;
    const table = kind === 'brew' ? 'brews' : 'beans';
    /* Don't let an old photo land on a row the merge above just refused —
       that would pair today's notes with last month's picture. */
    if (!accepted.has(id) && (await getBlob(b.key))) continue;
    try {
      await putBlob(b.key, base64ToBlob(b.data, b.type));
      counts.photos++;
      touched.set(id, table);
    } catch { /* one unreadable photo shouldn't sink the restore */ }
    onProgress?.(i + 1, blobs.length);
  }

  /* A restored photo has no counterpart in storage yet (or points at another
     account's folder), so flag its row to re-upload on the next sync. */
  for (const [id, table] of touched) {
    const row = await idb.get(table, id);
    if (row?.id === id) { row._imgDirty = true; row._dirty = true; await idb.put(table, row); }
  }

  /* An API key in the file is handed back, not installed: a backup from
     someone else could otherwise quietly route your photos through their
     key. The caller asks first. Only offered to fill a gap — never to
     replace a key this device is already using. */
  const s = data.settings;
  if (typeof s?.key === 'string' && s.key.trim() && !getImageAPIConfig()) {
    counts.apiKey = {
      provider: s.provider === 'openai' ? 'openai' : 'gemini',
      key: s.key.trim(),
      model: typeof s.model === 'string' ? s.model : '',
    };
  }

  queueSync(300);
  return counts;
}

/** Older callers passed the file's text and wanted a row count back. */
export async function importJSON(text) {
  const { rows } = await importBackup(text);
  return rows;
}
