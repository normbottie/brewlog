/* Brewlog API — the self-hosted replacement for Supabase.
 *
 * It answers the same handful of calls js/supabase.js and js/auth.js make
 * (a PostgREST-shaped /rest/v1, /storage/v1 for bag photos, /auth/v1/user and
 * the gemini-proxy function), so the app needs only small changes. Data lives
 * in one SQLite file and a folder of images under DATA_DIR.
 *
 * Identity comes from Cloudflare Access (see access.mjs). The access rules
 * are the ones schema.sql used to enforce with row-level security:
 *   read   your own rows; everything if admin; members who share, if approved
 *   write  your own rows if approved; anything if admin
 *
 * No dependencies: node:http, node:sqlite, node:crypto. Node 24+.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { vapidKeys, sendPush } from './push.mjs';
import { DatabaseSync } from 'node:sqlite';
import { identify, configured as accessConfigured } from './access.mjs';

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || '/data';
const IMG_DIR = path.join(DATA_DIR, 'images');
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const PLACES_KEY = process.env.GOOGLE_PLACES_API_KEY || '';
// The browser's map key: restricted (in Google Cloud) to the Maps JavaScript API
// and this site, so it's safe to hand to signed-in browsers.
const MAPS_BROWSER_KEY = process.env.GOOGLE_MAPS_BROWSER_KEY || '';
const MAPS_MAP_ID = process.env.GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';
// Google bills per request: a hard daily ceiling on what this server will send.
const PLACES_DAILY_CAP = Number(process.env.GOOGLE_PLACES_DAILY_CAP || 300);
/* ...and monthly ones, kept in the database so a restart doesn't reset them, set
   under Google's free monthly calls so Brewlog never runs up a bill: searches
   (Text Search Enterprise, because of the rating fields: 1,000 free a month)
   and place details (Essentials: 10,000 free). At the cap the app falls back to
   OpenStreetMap until the next month (UTC). */
const PLACES_MONTHLY_CAP = {
  search: Number(process.env.GOOGLE_PLACES_MONTHLY_SEARCH_CAP || 900),
  details: Number(process.env.GOOGLE_PLACES_MONTHLY_DETAILS_CAP || 9000),
};
const BUCKET = 'bag-images';
const ROW_TABLES = new Set(['beans', 'cafes', 'brews', 'visits', 'hearts', 'comments']);
const MAX_JSON = 5 * 1024 * 1024;
const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_GEMINI = 40 * 1024 * 1024;

fs.mkdirSync(IMG_DIR, { recursive: true });

/* ------------------------------------------------------------ database -- */

export const db = new DatabaseSync(path.join(DATA_DIR, 'brewlog.db'));
db.exec(`
  pragma journal_mode = wal;
  pragma busy_timeout = 5000;
  create table if not exists users (
    id         text primary key,
    email      text not null unique,
    created_at text not null
  );
  create table if not exists profiles (
    user_id      text primary key,
    display_name text not null default '',
    share_log    integer not null default 0,
    approved     integer not null default 1,
    is_admin     integer not null default 0,
    created_at   text not null,
    updated_at   text not null
  );
  create table if not exists rows (
    tbl        text not null,
    id         text not null,
    user_id    text not null,
    updated_at text not null,
    data       text not null,
    primary key (tbl, id)
  );
  create index if not exists rows_tbl_updated on rows (tbl, updated_at);
  create table if not exists settings (
    user_id    text primary key,
    data       text not null default '{}',
    updated_at text not null
  );
  create table if not exists meta (k text primary key, v text not null);
  create table if not exists push_subs (
    endpoint   text primary key,
    user_id    text not null,
    sub        text not null,
    ua         text not null default '',
    created_at text not null
  );
`);
/* Each device chooses whether it also hears about new posts. */
if (!db.prepare(`select 1 from pragma_table_info('push_subs') where name = 'posts'`).get()) {
  db.exec(`alter table push_subs add column posts integer not null default 0`);
}
/* Was a separate opt-in for brews; no longer read (brews count as posts). */
if (!db.prepare(`select 1 from pragma_table_info('push_subs') where name = 'brews'`).get()) {
  db.exec(`alter table push_subs add column brews integer not null default 0`);
}

/* Signing secret for short-lived image links; kept so links survive restarts. */
let SIGN_KEY = db.prepare(`select v from meta where k = 'sign_key'`).get()?.v;
if (!SIGN_KEY) {
  SIGN_KEY = crypto.randomBytes(32).toString('hex');
  db.prepare(`insert into meta (k, v) values ('sign_key', ?)`).run(SIGN_KEY);
}

/* One clock, strictly increasing: sync pulls with `updated_at >= watermark`,
   so two writes must never share or reverse a timestamp. */
let lastStamp = 0;
export function stamp() {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

function tx(fn) {
  db.exec('begin immediate');
  try { const r = fn(); db.exec('commit'); return r; }
  catch (err) { db.exec('rollback'); throw err; }
}

/* A café used to hold one visit (visited_on + rating), so a second visit
   overwrote the first. Visits are their own rows now; once, give every café
   that was rated or visited the visit it already described. The café keeps
   those two fields as a summary of its latest visit, so older app versions
   still show something. */
export function migrateVisits() {
  if (db.prepare(`select 1 from meta where k = 'migrated:visits'`).get()) return 0;
  let n = 0;
  tx(() => {
    const has = db.prepare(`select 1 from rows where tbl = 'visits' and id = ?`);
    const put = db.prepare(`insert into rows (tbl, id, user_id, updated_at, data) values ('visits', ?, ?, ?, ?)`);
    for (const r of db.prepare(`select id, user_id, data from rows where tbl = 'cafes'`).all()) {
      const c = JSON.parse(r.data);
      const rating = Number(c.rating) || 0;
      if (c.deleted || (!c.visited_on && !rating)) continue;
      const id = `${r.id}-v1`.slice(0, 64);
      if (has.get(id)) continue;
      const on = /^\d{4}-\d{2}-\d{2}$/.test(c.visited_on || '') ? c.visited_on : String(c.created_at || stamp()).slice(0, 10);
      const at = stamp();
      put.run(id, r.user_id, at, JSON.stringify({
        // the café's note was about that visit: it goes with it (the café keeps its copy)
        id, user_id: r.user_id, cafe_id: r.id, visited_on: on, rating, notes: String(c.notes || ''), photos: [],
        migrated: true, created_at: `${on}T12:00:00.000Z`, updated_at: at, deleted: false,
      }));
      n++;
    }
    db.prepare(`insert into meta (k, v) values ('migrated:visits', ?)`).run(stamp());
  });
  return n;
}

/* migrateVisits first left the café's note on the café, so a visit that
   showed its note in the feed showed none once it became its own row.
   Once, give each of those visits the café's note (the café keeps it too). */
export function migrateVisitNotes() {
  if (db.prepare(`select 1 from meta where k = 'migrated:visit-notes'`).get()) return 0;
  let n = 0;
  tx(() => {
    const cafe = db.prepare(`select data from rows where tbl = 'cafes' and id = ?`);
    const put = db.prepare(`update rows set data = ?, updated_at = ? where tbl = 'visits' and id = ?`);
    for (const r of db.prepare(`select id, data from rows where tbl = 'visits'`).all()) {
      const v = JSON.parse(r.data);
      if (!v.migrated || v.deleted || String(v.notes || '').trim()) continue;
      const c = cafe.get(v.cafe_id);
      const note = c ? String(JSON.parse(c.data).notes || '').trim() : '';
      if (!note) continue;
      const at = stamp();
      put.run(JSON.stringify({ ...v, notes: note, updated_at: at }), at, r.id);
      n++;
    }
    db.prepare(`insert into meta (k, v) values ('migrated:visit-notes', ?)`).run(stamp());
  });
  return n;
}

/* Cafés and visits moved from stars to thumbs, like brews. Once, give every
   one rated with stars the matching thumb (4–5 up, 3 fine, 1–2 down); the
   stars stay, so nothing is lost. */
export const starsToVerdict = (n) => (n >= 4 ? 'up' : n === 3 ? 'neutral' : n > 0 ? 'down' : null);
export function migrateVerdicts() {
  if (db.prepare(`select 1 from meta where k = 'migrated:verdicts'`).get()) return 0;
  let n = 0;
  tx(() => {
    const put = db.prepare(`update rows set data = ?, updated_at = ? where tbl = ? and id = ?`);
    for (const r of db.prepare(`select tbl, id, data from rows where tbl in ('cafes', 'visits')`).all()) {
      const d = JSON.parse(r.data);
      if (d.verdict !== undefined && d.verdict !== null) continue;
      const verdict = starsToVerdict(Number(d.rating) || 0);
      if (!verdict) continue;
      const at = stamp();
      put.run(JSON.stringify({ ...d, verdict, updated_at: at }), at, r.tbl, r.id);
      n++;
    }
    db.prepare(`insert into meta (k, v) values ('migrated:verdicts', ?)`).run(stamp());
  });
  return n;
}

/* A café's overall thumb became "what most of its visits say" (js/feed.js
   verdictMajority); work it out once for the cafés already there. */
export function migrateCafeMajority() {
  if (db.prepare(`select 1 from meta where k = 'migrated:cafe-majority'`).get()) return 0;
  const byCafe = new Map();
  for (const r of db.prepare(`select data from rows where tbl = 'visits'`).all()) {
    const v = JSON.parse(r.data);
    if (v.deleted || !v.cafe_id) continue;
    const verdict = v.verdict || starsToVerdict(Number(v.rating) || 0);
    if (!verdict) continue;
    const c = byCafe.get(v.cafe_id) || { up: 0, neutral: 0, down: 0 };
    c[verdict]++;
    byCafe.set(v.cafe_id, c);
  }
  let n = 0;
  tx(() => {
    const put = db.prepare(`update rows set data = ?, updated_at = ? where tbl = 'cafes' and id = ?`);
    for (const r of db.prepare(`select id, data from rows where tbl = 'cafes'`).all()) {
      const d = JSON.parse(r.data);
      const c = byCafe.get(r.id);
      if (d.deleted || !c) continue;
      const total = c.up + c.neutral + c.down;
      const verdict = c.up * 2 > total ? 'up' : c.down * 2 > total ? 'down' : 'neutral';
      if (d.verdict === verdict) continue;
      const at = stamp();
      put.run(JSON.stringify({ ...d, verdict, updated_at: at }), at, r.id);
      n++;
    }
    db.prepare(`insert into meta (k, v) values ('migrated:cafe-majority', ?)`).run(stamp());
  });
  return n;
}

/* --------------------------------------------------------------- users -- */

function profileOut(p) {
  return p && {
    user_id: p.user_id,
    display_name: p.display_name,
    share_log: !!p.share_log,
    approved: !!p.approved,
    is_admin: !!p.is_admin,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

const getProfile = (id) => db.prepare('select * from profiles where user_id = ?').get(id);

/** The user for this email, created (with a profile) on first sight. */
function userFor(email) {
  let u = db.prepare('select * from users where email = ?').get(email);
  if (!u) {
    u = tx(() => {
      const now = stamp();
      const id = crypto.randomUUID();
      db.prepare('insert into users (id, email, created_at) values (?, ?, ?)').run(id, email, now);
      return { id, email, created_at: now };
    });
  }
  if (!getProfile(u.id)) {
    /* Getting past Cloudflare Access is the approval, so new members are in.
       The first account (or ADMIN_EMAIL) is the admin. */
    const anyAdmin = db.prepare('select 1 from profiles where is_admin = 1').get();
    const admin = (ADMIN_EMAIL ? email === ADMIN_EMAIL : !anyAdmin) ? 1 : 0;
    const now = stamp();
    db.prepare(`insert or ignore into profiles
      (user_id, display_name, share_log, approved, is_admin, created_at, updated_at)
      values (?, '', 0, 1, ?, ?, ?)`).run(u.id, admin, now, now);
  }
  const p = getProfile(u.id);
  return { id: u.id, email: u.email, admin: !!p.is_admin, approved: !!(p.approved || p.is_admin) };
}

function sharers() {
  return new Set(db.prepare('select user_id from profiles where share_log = 1').all().map(r => r.user_id));
}

function canRead(me, owner, shared) {
  return owner === me.id || me.admin || (me.approved && shared.has(owner));
}
const canWrite = (me, owner) => (owner === me.id && me.approved) || me.admin;

/* ------------------------------------------------------------- helpers -- */

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = body === null || body === undefined ? '' : isBuf ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'That is too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJSON(req) {
  const buf = await readBody(req, MAX_JSON);
  if (!buf.length) return null;
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new HttpError(400, 'Body is not valid JSON', 'PGRST102'); }
}

/** `user_id=eq.<x>` style filters → { column: value } (eq only). */
function eqFilters(params) {
  const out = {};
  for (const [k, v] of params) {
    if (['select', 'order', 'limit'].includes(k)) continue;
    const m = /^eq\.(.*)$/s.exec(v);
    if (m) out[k] = m[1];
  }
  return out;
}

const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const MAX_ROW = 256 * 1024;   // the largest real row is ~2 KB; this is room for long shot graphs

/* --------------------------------------------------------------- /rest -- */

function selectRows(me, table, params) {
  const since = /^gte\.(.+)$/.exec(params.get('updated_at') || '')?.[1] || '';
  const limit = Math.min(Number(params.get('limit')) || 1e9, 1e9);
  const rows = db.prepare(
    'select user_id, data from rows where tbl = ? and updated_at >= ? order by updated_at asc'
  ).all(table, since);
  const shared = sharers();
  const out = [];
  for (const r of rows) {
    const data = JSON.parse(r.data);
    // a heart is seen by whoever can see the card it is on
    const owner = table === 'hearts' || table === 'comments' ? data.card_owner : r.user_id;
    if (!canRead(me, owner, shared) && r.user_id !== me.id) continue;
    out.push(data);
    if (out.length >= limit) break;
  }
  return out;
}

function upsertRows(me, table, body) {
  const list = Array.isArray(body) ? body : [body];
  const get = db.prepare('select user_id, data from rows where tbl = ? and id = ?');
  const plan = [];
  for (const row of list) {
    if (!row || typeof row !== 'object' || !ID_RE.test(String(row.id || ''))) {
      throw new HttpError(400, 'Every row needs a valid id', '22P02');
    }
    if (JSON.stringify(row).length > MAX_ROW) throw new HttpError(413, 'That entry is too large');
    const existing = get.get(table, row.id);
    const owner = existing ? existing.user_id : (row.user_id || me.id);
    if (!canWrite(me, owner) || (row.user_id && row.user_id !== owner && !me.admin)) {
      throw new HttpError(403, `new row violates row-level security policy for table "${table}"`, '42501');
    }
    const prior = existing ? JSON.parse(existing.data) : null;
    if (table === 'hearts') checkHeart(me, row, owner, prior);
    if (table === 'comments') checkComment(me, row, owner, prior);
    plan.push({ row, existing: prior, owner });
  }
  tx(() => {
    const put = db.prepare(`insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)
      on conflict (tbl, id) do update set user_id = excluded.user_id,
        updated_at = excluded.updated_at, data = excluded.data`);
    for (const { row, existing, owner } of plan) {
      const at = stamp();
      const merged = {
        ...(existing || {}),
        ...row,
        user_id: owner,
        created_at: existing?.created_at || row.created_at || at,
        updated_at: at,
      };
      put.run(table, merged.id, owner, at, JSON.stringify(merged));
    }
  });
  if (table === 'hearts') {
    for (const { row, existing, owner } of plan) {
      /* Only the first time this person likes this post: taking a like back
         and giving it again (on any device) is not news, and tapping it on
         and off shouldn't be a way to spam someone. */
      const first = !existing && !row.deleted && !db.prepare(`select data from rows where tbl = 'hearts' and user_id = ? and id != ?`)
        .all(owner, row.id).some(r => JSON.parse(r.data).card === row.card);
      if (first && row.card_owner !== owner) queueHeart(owner, row);
    }
  }
  if (table === 'comments') {
    for (const { row, existing, owner } of plan) {
      if (!existing && !row.deleted) notifyComment(owner, row).catch(err => console.error('[push]', err.message));
    }
  }
  if (POST_TABLES[table]) {
    // a brew can get its photo or rating later, so its edits count too
    for (const { row, existing } of plan) if ((!existing || table === 'brews') && !row.deleted) queuePost(table, row.id);
  }
}

/* ------------------------------------------------------------- hearts -- */

/* card keys (js/feed.js): bean:<id>, visit:<id>, wish:<cafe id>, brews:<first brew id> */
const CARD_TABLE = { bean: 'beans', visit: 'visits', wish: 'cafes', brews: 'brews' };

function cardRow(card) {
  const m = /^(bean|visit|wish|brews):([A-Za-z0-9-]{1,64})$/.exec(String(card || ''));
  if (!m) return null;
  const r = db.prepare('select user_id, data from rows where tbl = ? and id = ?').get(CARD_TABLE[m[1]], m[2]);
  const data = r && JSON.parse(r.data);
  // a deleted post takes no new hearts or comments, and sends no news about them
  return r && !data.deleted ? { kind: m[1], owner: r.user_id, data } : null;
}

/* The card must exist and be visible to whoever hearts it, and card_owner is
   what the server says, never what the client claims: it decides who may read the heart. */
function checkHeart(me, row, owner, prior) {
  if (owner !== me.id && !me.admin) throw new HttpError(403, 'You can only heart as yourself', '42501');
  if (prior) {
    // a heart stays on the card it was made for; taking it back needs no other check
    row.card = prior.card;
    row.card_owner = prior.card_owner;
    if (row.deleted) return;
  }
  const c = cardRow(row.card);
  if (!c) throw new HttpError(400, 'That card does not exist');
  if (!canRead(me, c.owner, sharers())) throw new HttpError(403, 'Not allowed to see that card', '42501');
  row.card_owner = c.owner;
}

/* Comments: same card rules as hearts. Text is set once; afterwards the
   author (or an admin) can only delete it. */
const COMMENT_MAX = 2000;
function checkComment(me, row, owner, prior) {
  if (owner !== me.id && !me.admin) throw new HttpError(403, 'You can only comment as yourself', '42501');
  if (prior) {
    row.card = prior.card;
    row.card_owner = prior.card_owner;
    row.text = prior.text;
    return;
  }
  const text = typeof row.text === 'string' ? row.text.trim() : '';
  if (!text) throw new HttpError(400, 'A comment needs some text');
  if (text.length > COMMENT_MAX) throw new HttpError(400, `Comments are up to ${COMMENT_MAX} characters`);
  row.text = text;
  const c = cardRow(row.card);
  if (!c) throw new HttpError(400, 'That card does not exist');
  if (!canRead(me, c.owner, sharers())) throw new HttpError(403, 'Not allowed to see that card', '42501');
  row.card_owner = c.owner;
}

const PUSH_SUBJECT = process.env.PUSH_SUBJECT || 'https://brewlog.norm.network';
let vapid = null;
const getVapid = () => (vapid ||= vapidKeys(db));

function cardWords(c, whose = 'your') {
  const d = c.data;
  if (c.kind === 'bean') return `${whose} new bag ${d.name ? `“${d.name}”` : ''}`.trim();
  if (c.kind === 'brews') {
    const bean = db.prepare(`select data from rows where tbl = 'beans' and id = ?`).get(d.bean_id);
    const name = bean ? JSON.parse(bean.data).name : '';
    return name ? `${whose} ${name} brew` : `${whose} brew`;
  }
  const cafe = c.kind === 'wish' ? d : (() => {
    const r = db.prepare(`select data from rows where tbl = 'cafes' and id = ?`).get(d.cafe_id);
    return r ? JSON.parse(r.data) : {};
  })();
  return c.kind === 'wish' ? `${whose} want-to-go ${cafe.name || 'café'}` : `${whose} visit to ${cafe.name || 'a café'}`;
}

export const postURL = (card) => `#/post/${encodeURIComponent(card)}`;

async function pushTo(userIds, data, fetchImpl, only = '1 = 1') {
  let sent = 0;
  for (const uid of userIds) {
    const subs = db.prepare(`select endpoint, sub from push_subs where user_id = ? and ${only}`).all(uid);
    pushLog.push({ to: uid, data, subs: subs.length });
    for (const s of subs) {
      if (!pushHostOK(s.endpoint)) continue;
      try {
        const status = await sendPush(JSON.parse(s.sub), data, getVapid(), { subject: PUSH_SUBJECT, fetchImpl });
        if (status === 404 || status === 410) db.prepare('delete from push_subs where endpoint = ?').run(s.endpoint);
        else if (status < 300) sent++;
        else console.warn('[push]', status, new URL(s.endpoint).host);
      } catch (err) { console.warn('[push]', err.message); }
    }
  }
  return sent;
}

/* The card's owner, and everyone else who has commented on it, hear about a new comment. */
export async function notifyComment(fromId, row, { fetchImpl } = {}) {
  const c = cardRow(row.card);
  if (!c) return 0;
  const from = getProfile(fromId)?.display_name || 'Someone';
  const ownerName = getProfile(c.owner)?.display_name || 'someone';
  const quote = row.text.length > 120 ? `${row.text.slice(0, 117)}…` : row.text;
  const others = new Set(db.prepare(`select user_id, data from rows where tbl = 'comments'`).all()
    .filter(r => { const d = JSON.parse(r.data); return d.card === row.card && !d.deleted; })
    .map(r => r.user_id));
  others.add(c.owner);
  others.delete(fromId);
  const shared = sharers();
  let sent = 0;
  for (const uid of others) {
    // someone who commented may have lost sight of the card since
    const u = db.prepare('select p.approved, p.is_admin from profiles p where p.user_id = ?').get(uid);
    const meLike = { id: uid, admin: !!u?.is_admin, approved: !!(u?.approved || u?.is_admin) };
    if (!canRead(meLike, c.owner, shared)) continue;
    const whose = uid === c.owner ? 'your' : fromId === c.owner ? 'their' : `${ownerName}’s`;
    sent += await pushTo([uid], { title: 'Brewlog', body: `${from} on ${cardWords(c, whose)}: “${quote}”`,
      tag: `comment:${row.card}`, url: postURL(row.card) }, fetchImpl);
  }
  return sent;
}

/* ---------------------------------------------------------- new posts -- */
/* Devices that opted in hear when someone they can see posts. The ping waits a
   couple of minutes, so the photos and a quick edit land first and a café
   added together with its visit is one post, not two. */
const POST_TABLES = { beans: 'bean', visits: 'visit', brews: 'brews', cafes: 'wish' };
const POST_DELAY_MS = Number(process.env.BREWLOG_POST_NOTIFY_MS ?? 120000);
const POST_MAX_AGE_MS = 36 * 3600 * 1000;   // an old row arriving from a phone that was offline is not news
const STACK_GAP_MS = 3 * 3600 * 1000;        // as js/feed.js: brews this close join one post
const LEGACY_NOTE = 'Tasting notes from the bag, before ratings moved to brews.';
const ESPRESSO = /espresso|ristretto|lungo|cortado|latte|cappuccino|flat white|macchiato|americano/i;
const postTimers = new Map();
/* A held post is sent later, in one push with the others: see flushPosts. */
/* Per poster, per person told: any post at most once every 6 hours, and a
   brew at most once a day. Kept in meta so a restart doesn't reset them. */
const POST_QUIET_MS = 6 * 3600 * 1000;
const BREW_QUIET_MS = 24 * 3600 * 1000;
const lastPing = (k) => Number(db.prepare('select v from meta where k = ?').get(k)?.v ?? -Infinity);
const setPing = (k, ms) => db.prepare('insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v').run(k, String(ms));
export const resetPostQuiet = () => db.prepare(`delete from meta where k like 'ping:%' or k like 'pend:%'`).run();
function queuePost(table, id) {
  const key = `${table}:${id}`;
  if (postTimers.has(key) || !(POST_DELAY_MS >= 0)) return;
  postTimers.set(key, setTimeout(() => {
    postTimers.delete(key);
    notifyPost(table, id).catch(err => console.error('[push]', err.message));
  }, POST_DELAY_MS).unref());
}
const rowData = (tbl, id) => {
  const r = db.prepare('select user_id, data from rows where tbl = ? and id = ?').get(tbl, id);
  return r && { owner: r.user_id, d: JSON.parse(r.data) };
};

/** What the post says, as the feed headline does, or null if it isn't a post of its own. */
export function postNews(table, id, now = Date.now()) {
  const r = rowData(table, id);
  if (!r || r.d.deleted) return null;
  const { owner, d } = r;
  const made = Date.parse(d.created_at || '');
  if (!(now - made < POST_MAX_AGE_MS)) return null;
  const who = getProfile(owner)?.display_name || 'Someone';
  if (table === 'beans') {
    if (d.source === 'bianca' && !d.roaster) return null;   // a placeholder bag from the machine
    return { owner, card: `bean:${id}`, text: `${who} opened a new bag of ${d.name || 'beans'}` };
  }
  if (table === 'visits') {
    const cafe = rowData('cafes', d.cafe_id);
    if (!cafe || cafe.d.deleted) return null;
    return { owner, card: `visit:${id}`, text: `${who} went to ${cafe.d.name || 'a café'}` };
  }
  if (table === 'cafes') {
    if (d.visited_on || Number(d.rating) || d.verdict) return null;
    const visited = db.prepare(`select data from rows where tbl = 'visits' and user_id = ?`).all(owner)
      .some(v => { const x = JSON.parse(v.data); return x.cafe_id === id && !x.deleted; });
    if (visited) return null;
    return { owner, card: `wish:${id}`, text: `${who} wants to go to ${d.name || 'a café'}` };
  }
  if (table === 'brews') {
    if (d.notes === LEGACY_NOTE) return null;
    // only a brew worth showing: it has a photo AND a thumb
    if (!d.verdict || !(d.image_url || d.thumb_url)) return null;
    const bean = rowData('beans', d.bean_id);
    if (!bean || bean.d.deleted) return null;
    // the feed stacks brews of one bag less than 3 h apart into one post, keyed by its first brew
    const mine = db.prepare(`select id, data from rows where tbl = 'brews' and user_id = ?`).all(owner)
      .map(x => ({ id: x.id, b: JSON.parse(x.data) }))
      .filter(x => !x.b.deleted && x.b.bean_id === d.bean_id)
      .map(x => ({ id: x.id, t: Date.parse(x.b.created_at) }));
    let start = { id, t: Date.parse(d.created_at) };
    for (;;) {
      const before = mine.filter(x => x.id !== start.id && x.t <= start.t && start.t - x.t <= STACK_GAP_MS)
        .sort((x, y) => x.t - y.t)[0];
      if (!before) break;
      start = before;
    }
    const card = `brews:${start.id}`;
    if (db.prepare('select 1 from meta where k = ?').get(`notified:${card}`)) return null;   // that post was already news
    const shot = ESPRESSO.test(d.method || '') || !!d.shot;
    return { owner, card, text: `${who} ${shot ? 'pulled a shot of' : 'brewed'} ${bean.d.name || 'a bag'}` };
  }
  return null;
}

/* Posts gather for each (reader, poster) pair before anything is sent: a
   burst of posts becomes one push, headlined by the most interesting of them
   ("Norm went to Ray’s and 2 more"). A post inside the 6-hour quiet window is
   held, not dropped, and goes out in the next window's push. Stored in meta,
   so a restart keeps them. */
const POST_GATHER_MS = Number(process.env.BREWLOG_POST_GATHER_MS ?? 10 * 60 * 1000);
// a visit or a new bag beats a brew, and a want-to-go save only headlines when nothing else was posted
const POST_RANK = { visit: 3, bean: 3, brews: 2, wish: 1 };
const getPend = (k) => { const v = db.prepare('select v from meta where k = ?').get(`pend:${k}`)?.v; return v ? JSON.parse(v) : null; };
const setPend = (k, p) => db.prepare('insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v').run(`pend:${k}`, JSON.stringify(p));
const dropPend = (k) => db.prepare('delete from meta where k = ?').run(`pend:${k}`);
const readerOf = (uid) => {
  const u = db.prepare('select approved, is_admin from profiles where user_id = ?').get(uid);
  return { id: uid, admin: !!u?.is_admin, approved: !!(u?.approved || u?.is_admin) };
};

/** Is a held post still worth telling? Gone posts are dropped, and a want-to-go café visited since is the visit's news. */
function stillNews(item) {
  const c = cardRow(item.card);
  if (!c) return false;
  if (c.kind !== 'wish') return true;
  const id = item.card.slice(5);
  return !db.prepare(`select data from rows where tbl = 'visits' and user_id = ?`).all(c.owner)
    .some(v => { const x = JSON.parse(v.data); return x.cafe_id === id && !x.deleted; });
}

/** Adds a new post to each reader's waiting push, then sends whatever is due. */
export async function notifyPost(table, id, { fetchImpl, now = Date.now(), gather = POST_GATHER_MS } = {}) {
  const news = postNews(table, id, now);
  if (!news) return flushPosts({ fetchImpl, now });
  if (table === 'brews') db.prepare('insert or ignore into meta (k, v) values (?, ?)').run(`notified:${news.card}`, stamp());
  const shared = sharers();
  const people = db.prepare(`select distinct user_id from push_subs where posts = 1 and user_id != ?`).all(news.owner);
  for (const { user_id: uid } of people) {
    if (!canRead(readerOf(uid), news.owner, shared)) continue;
    const k = `${uid}|${news.owner}`;
    const p = getPend(k) || { uid, owner: news.owner, due: Math.max(now + gather, lastPing(`ping:post:${k}`) + POST_QUIET_MS), items: [] };
    if (p.items.some(x => x.card === news.card)) continue;
    p.items.push({ card: news.card, kind: news.card.split(':')[0], text: news.text, at: now });
    setPend(k, p);
  }
  return flushPosts({ fetchImpl, now });
}

/** Sends every waiting push that is due: one per reader and poster. */
export async function flushPosts({ fetchImpl, now = Date.now() } = {}) {
  const due = db.prepare(`select k, v from meta where k like 'pend:%'`).all()
    .map(r => ({ k: r.k.slice(5), p: JSON.parse(r.v) })).filter(x => x.p.due <= now);
  const shared = sharers();
  let sent = 0;
  for (const { k, p } of due) {
    dropPend(k);
    if (!canRead(readerOf(p.uid), p.owner, shared)) continue;
    const items = p.items.filter(stillNews);
    // a brew only headlines once a day; otherwise it is one of the "more"
    const brewOK = now - lastPing(`ping:brew:${k}`) >= BREW_QUIET_MS;
    const head = items.filter(x => x.kind !== 'brews' || brewOK)
      .sort((x, y) => POST_RANK[y.kind] - POST_RANK[x.kind] || y.at - x.at)[0];
    if (!head) continue;
    setPing(`ping:post:${k}`, now);
    if (head.kind === 'brews') setPing(`ping:brew:${k}`, now);
    const more = items.length - 1;
    sent += await pushTo([p.uid], { title: 'Brewlog', body: more ? `${head.text} and ${more} more` : head.text,
      tag: `post:${head.card}`, url: postURL(head.card) }, fetchImpl, 'posts = 1');
  }
  return sent;
}

export const pushLog = [];   // what was sent, for the tests
export async function notifyHeart(fromId, row, { fetchImpl } = {}) {
  const c = cardRow(row.card);
  if (!c || c.owner === fromId) return 0;
  const from = getProfile(fromId)?.display_name || 'Someone';
  const data = { title: 'Brewlog', body: `${from} ❤️ ${cardWords(c)}`, tag: `heart:${row.card}`, url: postURL(row.card) };
  return pushTo([c.owner], data, fetchImpl);
}

/* Likes wait a minute, so someone scrolling back and liking several posts
   sends one push ("Micah liked 3 of your posts"). Each new like restarts the
   wait, up to 3 minutes from the first. A like taken back meanwhile is dropped. */
const HEART_GATHER_MS = Number(process.env.BREWLOG_HEART_GATHER_MS ?? 60 * 1000);
const HEART_MAX_MS = 3 * 60 * 1000;
const heartPend = new Map();
function queueHeart(fromId, row) {
  const k = `${row.card_owner}|${fromId}`;
  const p = heartPend.get(k) || { owner: row.card_owner, from: fromId, cards: new Set(), first: Date.now(), timer: null };
  p.cards.add(row.card);
  heartPend.set(k, p);
  clearTimeout(p.timer);
  if (!(HEART_GATHER_MS >= 0)) return;   // the tests send with flushHearts
  const wait = Math.max(0, Math.min(HEART_GATHER_MS, p.first + HEART_MAX_MS - Date.now()));
  p.timer = setTimeout(() => sendHearts(k).catch(err => console.error('[push]', err.message)), wait).unref();
}
async function sendHearts(k, fetchImpl) {
  const p = heartPend.get(k);
  heartPend.delete(k);
  if (!p) return 0;
  clearTimeout(p.timer);
  const live = db.prepare(`select data from rows where tbl = 'hearts' and user_id = ?`).all(p.from)
    .map(r => JSON.parse(r.data)).filter(h => !h.deleted).map(h => h.card);
  const cards = [...p.cards].filter(card => live.includes(card) && cardRow(card)?.owner === p.owner);
  if (cards.length === 1) return notifyHeart(p.from, { card: cards[0] }, { fetchImpl });
  if (!cards.length) return 0;
  const from = getProfile(p.from)?.display_name || 'Someone';
  return pushTo([p.owner], { title: 'Brewlog', body: `${from} liked ${cards.length} of your posts`,
    tag: `hearts:${p.from}`, url: '#/feed' }, fetchImpl);
}
export async function flushHearts({ fetchImpl } = {}) {
  let sent = 0;
  for (const k of [...heartPend.keys()]) sent += await sendHearts(k, fetchImpl);
  return sent;
}

/* The server POSTs to whatever endpoint a device subscribes with, so only
   the browsers' own push services are accepted: never an address of our choosing. */
const PUSH_HOSTS = /^(web\.push\.apple\.com|api\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|push\.example\.com)$/;
export function pushHostOK(endpoint) {
  try {
    const u = new URL(String(endpoint || ''));
    if (u.protocol !== 'https:' || u.port || u.username) return false;
    return PUSH_HOSTS.test(u.hostname) && (u.hostname !== 'push.example.com' || !!process.env.BREWLOG_DEV_IDENTITY);
  } catch { return false; }
}

async function handlePush(req, res, me, what) {
  if (what === 'key' && req.method === 'GET') return send(res, 200, { key: getVapid().publicKey });
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const body = await readJSON(req);
  if (what === 'subscribe') {
    const sub = body?.sub;
    if (!sub || !pushHostOK(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
      throw new HttpError(400, 'Not a push subscription');
    }
    db.prepare(`insert into push_subs (endpoint, user_id, sub, ua, created_at) values (?, ?, ?, ?, ?)
      on conflict (endpoint) do update set user_id = excluded.user_id, sub = excluded.sub, ua = excluded.ua`)
      .run(sub.endpoint, me.id, JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys }),
        String(req.headers['user-agent'] || '').slice(0, 200), stamp());
    for (const k of ['posts', 'brews']) {
      if (typeof body[k] === 'boolean') db.prepare(`update push_subs set ${k} = ? where endpoint = ?`).run(body[k] ? 1 : 0, sub.endpoint);
    }
    const r = db.prepare('select posts, brews from push_subs where endpoint = ?').get(sub.endpoint);
    return send(res, 200, { ok: true, posts: !!r?.posts, brews: !!r?.brews });
  }
  if (what === 'unsubscribe') {
    db.prepare('delete from push_subs where endpoint = ? and user_id = ?').run(String(body?.endpoint || ''), me.id);
    return send(res, 200, { ok: true });
  }
  if (what === 'test') {
    const s = db.prepare('select sub from push_subs where endpoint = ? and user_id = ?').get(String(body?.endpoint || ''), me.id);
    if (!s) throw new HttpError(404, 'This device is not subscribed');
    const status = await sendPush(JSON.parse(s.sub), { title: 'Brewlog', body: 'Notifications are on for this device.', tag: 'test', url: '#/feed' },
      getVapid(), { subject: PUSH_SUBJECT });
    return send(res, 200, { status });
  }
  throw new HttpError(404, 'Not found');
}

function deleteRows(me, table, params) {
  const f = eqFilters(params);
  if (!f.id && !f.user_id) throw new HttpError(400, 'A filter is required');
  const rows = db.prepare('select id, user_id from rows where tbl = ?').all(table)
    .filter(r => (!f.id || r.id === f.id) && (!f.user_id || r.user_id === f.user_id));
  const del = db.prepare('delete from rows where tbl = ? and id = ?');
  tx(() => { for (const r of rows) if (canWrite(me, r.user_id)) del.run(table, r.id); });
}

function selectProfiles(me) {
  const rows = (me.approved || me.admin)
    ? db.prepare('select * from profiles').all()
    : db.prepare('select * from profiles where user_id = ?').all(me.id);
  return rows.map(profileOut);
}

function upsertProfiles(me, body) {
  const list = Array.isArray(body) ? body : [body];
  tx(() => {
    for (const row of list) {
      if (!row || row.user_id !== me.id) {
        throw new HttpError(403, 'new row violates row-level security policy for table "profiles"', '42501');
      }
      const cur = getProfile(me.id);
      db.prepare('update profiles set display_name = ?, share_log = ?, updated_at = ? where user_id = ?').run(
        row.display_name !== undefined ? String(row.display_name).slice(0, 80) : cur.display_name,
        row.share_log !== undefined ? (row.share_log ? 1 : 0) : cur.share_log,
        stamp(), me.id);
    }
  });
}

function patchProfiles(me, params, body) {
  const target = eqFilters(params).user_id;
  if (!target) throw new HttpError(400, 'user_id filter is required');
  if (!me.admin && target !== me.id) return;          // RLS: silently matches nothing
  const cur = getProfile(target);
  if (!cur) return;
  const next = { ...cur };
  if (body?.display_name !== undefined) next.display_name = String(body.display_name).slice(0, 80);
  if (body?.share_log !== undefined) next.share_log = body.share_log ? 1 : 0;
  if (me.admin && target !== me.id) {
    if (body?.approved !== undefined) next.approved = body.approved ? 1 : 0;
    if (body?.is_admin !== undefined) next.is_admin = body.is_admin ? 1 : 0;
  }
  db.prepare(`update profiles set display_name = ?, share_log = ?, approved = ?, is_admin = ?,
    updated_at = ? where user_id = ?`).run(next.display_name, next.share_log, next.approved,
    next.is_admin, stamp(), target);
}

function deleteProfiles(me, params) {
  const target = eqFilters(params).user_id;
  if (!target || !me.admin || target === me.id) return;
  db.prepare('delete from profiles where user_id = ?').run(target);
}

function selectSettings(me) {
  const r = db.prepare('select * from settings where user_id = ?').get(me.id);
  return r ? [{ user_id: r.user_id, data: JSON.parse(r.data), updated_at: r.updated_at }] : [];
}

function upsertSettings(me, body) {
  const row = Array.isArray(body) ? body[0] : body;
  if (!row || row.user_id !== me.id) {
    throw new HttpError(403, 'new row violates row-level security policy for table "settings"', '42501');
  }
  db.prepare(`insert into settings (user_id, data, updated_at) values (?, ?, ?)
    on conflict (user_id) do update set data = excluded.data, updated_at = excluded.updated_at`)
    .run(me.id, JSON.stringify(row.data ?? {}), stamp());
}

async function handleRest(req, res, me, table, params) {
  const m = req.method;
  if (ROW_TABLES.has(table)) {
    if (m === 'GET') return send(res, 200, selectRows(me, table, params));
    if (m === 'POST') { upsertRows(me, table, await readJSON(req)); return send(res, 201, null); }
    if (m === 'DELETE') { deleteRows(me, table, params); return send(res, 204, null); }
  } else if (table === 'profiles') {
    if (m === 'GET') return send(res, 200, selectProfiles(me));
    if (m === 'POST') { upsertProfiles(me, await readJSON(req)); return send(res, 201, null); }
    if (m === 'PATCH') { patchProfiles(me, params, await readJSON(req)); return send(res, 204, null); }
    if (m === 'DELETE') { deleteProfiles(me, params); return send(res, 204, null); }
  } else if (table === 'settings') {
    if (m === 'GET') return send(res, 200, selectSettings(me));
    if (m === 'POST') { upsertSettings(me, await readJSON(req)); return send(res, 201, null); }
  } else {
    throw new HttpError(404, `Could not find the table 'public.${table}' in the schema cache`, 'PGRST205');
  }
  throw new HttpError(405, 'Method not allowed');
}

/* ------------------------------------------------------------ /storage -- */

/* <owner-uuid>/<file>.jpg — nothing else is a valid object name. */
const OBJ_RE = /^([0-9a-f-]{36})\/([A-Za-z0-9._-]{1,120})$/;

function objectPath(raw) {
  let p;
  try { p = decodeURIComponent(raw); } catch { throw new HttpError(400, 'Bad object path'); }
  const m = OBJ_RE.exec(p);
  if (!m || m[2].startsWith('.')) throw new HttpError(400, 'Bad object path');
  return { rel: p, owner: m[1], file: path.join(IMG_DIR, m[1], m[2]) };
}

function sign(rel, exp) {
  return crypto.createHmac('sha256', SIGN_KEY).update(`${rel}\n${exp}`).digest('base64url');
}

function imageType(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return '';
}

async function handleStorage(req, res, me, rest, params) {
  // POST object/bag-images/<path>          upload (your own folder only)
  // POST object/sign/bag-images/<path>     mint a short-lived link
  // GET  object/sign/bag-images/<path>?token=…   fetch through that link
  const signRe = new RegExp(`^object/sign/${BUCKET}/(.+)$`);
  const upRe = new RegExp(`^object/${BUCKET}/(.+)$`);
  let m;
  if ((m = signRe.exec(rest))) {
    const obj = objectPath(m[1]);
    if (req.method === 'POST') {
      if (!canRead(me, obj.owner, sharers())) throw new HttpError(403, 'Not allowed to read that image');
      if (!fs.existsSync(obj.file)) throw new HttpError(404, 'Object not found');
      const body = await readJSON(req);
      const ttl = Math.min(Math.max(Number(body?.expiresIn) || 300, 10), 3600);
      const exp = Math.floor(Date.now() / 1000) + ttl;
      const q = new URLSearchParams({ token: `${exp}.${sign(obj.rel, exp)}` });
      return send(res, 200, { signedURL: `/object/sign/${BUCKET}/${encodeURI(obj.rel)}?${q}` });
    }
    if (req.method === 'GET') {
      const [exp, sig] = String(params.get('token') || '').split('.');
      const want = Buffer.from(sign(obj.rel, Number(exp)));
      const got = Buffer.from(String(sig || ''));
      const good = Number(exp) > Date.now() / 1000 &&
        got.length === want.length && crypto.timingSafeEqual(got, want);
      if (!good) throw new HttpError(403, 'That image link has expired');
      let buf;
      try { buf = fs.readFileSync(obj.file); } catch { throw new HttpError(404, 'Object not found'); }
      return send(res, 200, buf, {
        'Content-Type': imageType(buf) || 'application/octet-stream',
        'Cache-Control': 'private, max-age=300',
      });
    }
  } else if ((m = upRe.exec(rest)) && req.method === 'POST') {
    const obj = objectPath(m[1]);
    if (obj.owner !== me.id || !me.approved) throw new HttpError(403, 'You can only upload to your own folder');
    const buf = await readBody(req, MAX_IMAGE);
    if (!imageType(buf)) throw new HttpError(415, 'Only JPEG, PNG or WebP images');
    fs.mkdirSync(path.dirname(obj.file), { recursive: true });
    const tmp = obj.file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, obj.file);
    return send(res, 200, { Key: `${BUCKET}/${obj.rel}` });
  }
  throw new HttpError(404, 'Not found');
}

/* ------------------------------------------------------- gemini proxy -- */

async function handleGemini(req, res, me, params) {
  if (!me.approved) throw new HttpError(403, 'Your account is waiting for approval');
  const p = params.get('path') || '';
  const allowed =
    (req.method === 'GET' && /^\/v1beta\/models(\?pageSize=\d{1,4})?$/.test(p)) ||
    (req.method === 'POST' && (/^\/v1beta\/models\/[A-Za-z0-9._-]+:generateContent$/.test(p) ||
      p === '/v1beta/interactions'));
  if (!allowed) return send(res, 400, { error: { message: 'Bad path' } });
  if (!GEMINI_KEY) {
    return send(res, 503, { error: { message: 'AI features are off: no Gemini key on the server. Add your own key in Settings.' } });
  }
  const body = req.method === 'POST' ? await readBody(req, MAX_GEMINI) : undefined;
  const up = await fetch('https://generativelanguage.googleapis.com' + p, {
    method: req.method,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
    body,
    signal: AbortSignal.timeout(180_000),
  });
  const out = Buffer.from(await up.arrayBuffer());
  return send(res, up.status, out, { 'Content-Type': up.headers.get('content-type') || 'application/json' });
}

/* ------------------------------------------------------- google places -- */

/* Cafe search through Google Places (New), so the key stays on this server.
   POST { mode: 'nearby', lat, lng, radius }  -> coffee places inside the circle
   POST { mode: 'text', q, lat?, lng? }       -> places matching a name, near a point
   Both answer { places: [{ id, name, address, lat, lng, types }] }. */
const placesUse = { day: '', count: 0 };
const PLACES_FIELDS = [
  'places.id', 'places.displayName', 'places.shortFormattedAddress', 'places.formattedAddress',
  'places.location', 'places.types', 'places.businessStatus', 'nextPageToken',
  // what the results list shows beside each place (rating fields put the call in Google's Enterprise tier)
  'places.rating', 'places.userRatingCount', 'places.googleMapsUri',
].join(',');
const COFFEEISH = /cafe|coffee|tea_house|bakery|juice|dessert/;

export function countPlacesCall(kind = 'search') {
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  if (placesUse.day !== day) { placesUse.day = day; placesUse.count = 0; }
  if (placesUse.count >= PLACES_DAILY_CAP) throw new HttpError(429, 'Daily Google search limit reached', 'places_cap');
  const key = `places:${kind}:${now.slice(0, 7)}`;
  const used = Number(db.prepare('select v from meta where k = ?').get(key)?.v || 0);
  if (used >= PLACES_MONTHLY_CAP[kind]) {
    throw new HttpError(429, 'Free Google searches for this month are used up', 'places_cap');
  }
  db.prepare(`insert into meta (k, v) values (?, '1')
    on conflict (k) do update set v = cast(cast(v as integer) + 1 as text)`).run(key);
  placesUse.count++;
}

async function placesCall(body) {
  countPlacesCall();
  const up = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': PLACES_KEY, 'X-Goog-FieldMask': PLACES_FIELDS },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await up.json().catch(() => ({}));
  if (!up.ok) {
    console.error('[places] google', up.status, json?.error?.status || '', String(json?.error?.message || '').slice(0, 200));
    throw new HttpError(502, 'Google place search failed', 'places_upstream');
  }
  return json;
}

/* Place Details for one saved place ID: only location and address (the
   cheapest field tier). Google may answer with a newer ID for the same place. */
const DETAILS_FIELDS = 'id,location,shortFormattedAddress,formattedAddress,businessStatus';
const PLACE_ID_RE = /^[A-Za-z0-9_-]{10,300}$/;
async function placeDetails(id) {
  countPlacesCall('details');
  const up = await fetch('https://places.googleapis.com/v1/places/' + encodeURIComponent(id), {
    headers: { 'X-Goog-Api-Key': PLACES_KEY, 'X-Goog-FieldMask': DETAILS_FIELDS },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await up.json().catch(() => ({}));
  if (up.status === 404 || json?.error?.status === 'NOT_FOUND') return { request_id: id, missing: true };
  if (!up.ok) {
    console.error('[places] details', up.status, json?.error?.status || '');
    throw new HttpError(502, 'Google place details failed', 'places_upstream');
  }
  if (json.businessStatus === 'CLOSED_PERMANENTLY') return { request_id: id, missing: true };
  return { request_id: id, ...placeOut(json), name: undefined, types: undefined, rating: undefined, rating_count: undefined, maps_url: undefined };
}

const placeOut = (p) => ({
  id: p.id,
  name: p.displayName?.text || '',
  address: p.shortFormattedAddress || p.formattedAddress || '',
  lat: p.location?.latitude,
  lng: p.location?.longitude,
  types: p.types || [],
  rating: Number.isFinite(p.rating) ? p.rating : undefined,
  rating_count: Number.isFinite(p.userRatingCount) ? p.userRatingCount : undefined,
  maps_url: /^https:\/\/(maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl)\//.test(p.googleMapsUri || '') ? p.googleMapsUri : undefined,
});
const usable = (p) => p.name && Number.isFinite(p.lat) && Number.isFinite(p.lng);
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

async function handlePlaces(req, res, me) {
  if (!me.approved) throw new HttpError(403, 'Your account is waiting for approval');
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
  if (!PLACES_KEY) return send(res, 503, { code: 'places_off', message: 'Google place search is not set up on the server' });
  const b = (await readJSON(req)) || {};
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);

  if (b.mode === 'nearby') {
    const radius = num(b.radius, 50, 50_000);
    if (lat === null || lng === null || radius === null) throw new HttpError(400, 'Need lat, lng and radius');
    // Text Search pages (up to 3 x 20) inside the circle's bounding box, then trimmed to the circle.
    const dLat = radius / 111_320, dLng = dLat / Math.max(0.2, Math.cos(lat * Math.PI / 180));
    const base = {
      textQuery: 'coffee',
      pageSize: 20,
      locationRestriction: { rectangle: {
        low: { latitude: lat - dLat, longitude: lng - dLng },
        high: { latitude: lat + dLat, longitude: lng + dLng },
      } },
    };
    const seen = new Map();
    let token = '';
    for (let page = 0; page < 3; page++) {
      let j;
      try { j = await placesCall(token ? { ...base, pageToken: token } : base); }
      catch (err) { if (page && err.code === 'places_cap') break; throw err; }   // out of calls: keep the pages we have
      for (const p of j.places || []) {
        if (p.businessStatus === 'CLOSED_PERMANENTLY') continue;
        const o = placeOut(p);
        if (usable(o) && o.types.some(t => COFFEEISH.test(t))) seen.set(o.id, o);
      }
      token = j.nextPageToken || '';
      if (!token) break;
    }
    return send(res, 200, { places: [...seen.values()] });
  }

  if (b.mode === 'text') {
    const q = String(b.q || '').trim().slice(0, 120);
    if (!q) throw new HttpError(400, 'Need q');
    const body = { textQuery: q, pageSize: 12 };
    if (lat !== null && lng !== null) {
      body.locationBias = { circle: { center: { latitude: lat, longitude: lng }, radius: 50_000 } };
    }
    const j = await placesCall(body);
    const places = (j.places || [])
      .filter(p => p.businessStatus !== 'CLOSED_PERMANENTLY')
      .map(placeOut).filter(usable);
    return send(res, 200, { places });
  }

  if (b.mode === 'details') {
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))].filter(i => PLACE_ID_RE.test(i)).slice(0, 25) : [];
    if (!ids.length) throw new HttpError(400, 'Need ids');
    const places = [];
    for (const id of ids) places.push(await placeDetails(id));
    return send(res, 200, { places });
  }

  throw new HttpError(400, 'mode must be nearby, text or details');
}

/* ---------------------------------------------- internal service API -- */

/* For the Bianca espresso app on the same server: it lists one person's
   beans and logs each shot as a brew. A second listener on INTERNAL_PORT,
   which nginx never proxies (it forwards only to :8080), published on the
   host's 127.0.0.1 only. A shared secret (BIANCA_SERVICE_TOKEN in .env)
   authenticates it; with no secret set, the listener doesn't start. Rows go
   through upsertRows, so stamp() orders them and phones pull them on sync.
     GET  /internal/v1/beans    -> [{ id, name, roaster, last_used }] newest use first
     POST /internal/v1/brews    { id, bean_id, brewed_on, method, grind, recipe, verdict, notes, deleted,
                                   ratings: { aromatics?, acidity?, sweetness?, aftertaste?, body? } (0-5, tenths) }
     PUT  /internal/v1/brews/<id>/photo?size=full|thumb   body: the JPEG, made the way the brew sheet makes
                                 them (js/imaging.js brewVariants: full = long side 1280, q .86;
                                 thumb = 320 square centre crop, q .78); the brew's photo, as if taken in Brewlog
     DELETE /internal/v1/brews/<id>/photo                 removes both sizes
     GET  /internal/v1/brews/<id>  -> { id, ratings: {...} | null, updated_at }   the compass as the app reads it
                                 creates or updates (only the fields sent change) */
const INTERNAL_PORT = Number(process.env.INTERNAL_PORT || 8092);
const SERVICE_TOKEN = process.env.BIANCA_SERVICE_TOKEN || '';
const SERVICE_EMAIL = (process.env.BIANCA_SERVICE_EMAIL || ADMIN_EMAIL).trim().toLowerCase();
const BREW_FIELDS = ['bean_id', 'brewed_on', 'method', 'grind', 'recipe', 'verdict', 'notes', 'deleted', 'shot', 'ratings'];
const SHOT_SERIES = ['t', 'p', 'w', 'f'];   // seconds, pressure (bar), weight (g), flow (g/s)
const SHOT_MAX_POINTS = 600;

/* The espresso machine's record of the pull, drawn as a graph on the brew page:
   { seconds, yield_g, dose_g, peak_bar, url, t: [...], p: [...], w: [...], f: [...] }.
   Numbers or null only, every series as long as t, and the link must be http(s). null clears it. */
/* The tasting compass, as the brew sheet stores it: only the axes that were
   scored, each 0-5 in tenths. {} (or null) means not rated; the whole object
   replaces the brew's, so an axis left out is unscored. */
const TASTE_AXES = ['aromatics', 'acidity', 'sweetness', 'aftertaste', 'body'];
function cleanRatings(v) {
  if (v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'ratings must be an object');
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (!TASTE_AXES.includes(k)) throw new HttpError(400, `ratings: unknown axis ${k}`);
    if (x === null || x === undefined) continue;
    const n = Number(x);
    if (typeof x === 'boolean' || x === '' || !Number.isFinite(n) || n < 0 || n > 5) throw new HttpError(400, `ratings.${k} must be 0-5`);
    out[k] = Math.round(n * 10) / 10;
  }
  return out;
}

function cleanShot(v) {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'shot must be an object or null');
  const num = (x) => (x === null || x === undefined) ? null
    : (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN);
  const out = {};
  for (const k of ['seconds', 'yield_g', 'dose_g', 'peak_bar']) {
    out[k] = num(v[k]);
    if (Number.isNaN(out[k])) throw new HttpError(400, `shot.${k} must be a number or null`);
  }
  if (v.url != null) {
    const u = String(v.url);
    if (u.length > 300 || !/^https?:\/\/[^\s"'<>]+$/.test(u)) throw new HttpError(400, 'shot.url must be an http(s) link');
    out.url = u;
  }
  const t = Array.isArray(v.t) ? v.t : [];
  if (t.length > SHOT_MAX_POINTS) throw new HttpError(400, `shot has more than ${SHOT_MAX_POINTS} points`);
  for (const k of SHOT_SERIES) {
    if (v[k] == null) continue;
    if (!Array.isArray(v[k]) || v[k].length !== t.length) throw new HttpError(400, `shot.${k} must be a list as long as shot.t`);
    out[k] = v[k].map(num);
    if (out[k].some(Number.isNaN) || (k === 't' && out[k].some(x => x === null))) throw new HttpError(400, `shot.${k} must hold numbers`);
  }
  return out;
}
const VERDICTS = new Set(['up', 'neutral', 'down', null]);

function tokenOK(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!SERVICE_TOKEN || !m) return false;
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(m[1]), h(SERVICE_TOKEN));
}

/** The service's user, never created here: it must have signed in to Brewlog once. */
function serviceUser() {
  if (!SERVICE_EMAIL) throw new HttpError(503, 'No BIANCA_SERVICE_EMAIL or ADMIN_EMAIL set', 'no_user');
  if (!db.prepare('select 1 from users where email = ?').get(SERVICE_EMAIL)) {
    throw new HttpError(503, 'That Brewlog account has not signed in yet', 'no_user');
  }
  return { ...userFor(SERVICE_EMAIL), admin: false };
}

function ownRows(me, table) {
  return db.prepare('select data from rows where tbl = ? and user_id = ?').all(table, me.id)
    .map(r => JSON.parse(r.data));
}

export function serviceBeans(me) {
  const used = new Map();
  for (const b of ownRows(me, 'brews')) {
    if (b.deleted || !b.bean_id) continue;
    const t = String(b.brewed_on || '') + '|' + String(b.updated_at || '');
    if (t > (used.get(b.bean_id) || '')) used.set(b.bean_id, t);
  }
  return ownRows(me, 'beans')
    .filter(b => !b.deleted)
    .map(b => ({
      id: b.id, name: String(b.name || ''), roaster: String(b.roaster || ''), source: b.source || null,
      last_used: used.get(b.id)?.split('|')[0] || null, created_at: b.created_at || null,
      _k: used.get(b.id) || '', _c: String(b.created_at || ''),
    }))
    .sort((a, b) => b._k.localeCompare(a._k) || b._c.localeCompare(a._c))
    .map(({ _k, _c, ...b }) => b);
}

export function serviceSaveBrew(me, body) {
  if (!body || typeof body !== 'object' || !ID_RE.test(String(body.id || ''))) {
    throw new HttpError(400, 'A brew needs a valid id');
  }
  const existing = db.prepare('select user_id, data from rows where tbl = ? and id = ?').get('brews', body.id);
  if (existing && existing.user_id !== me.id) throw new HttpError(403, 'Not your brew');
  const row = { id: body.id };
  for (const k of BREW_FIELDS) if (body[k] !== undefined) row[k] = body[k];
  if ('verdict' in row && !VERDICTS.has(row.verdict)) throw new HttpError(400, 'verdict must be up, neutral, down or null');
  if ('deleted' in row) row.deleted = !!row.deleted;
  if ('brewed_on' in row && !/^\d{4}-\d{2}-\d{2}$/.test(String(row.brewed_on))) throw new HttpError(400, 'brewed_on must be YYYY-MM-DD');
  for (const k of ['method', 'grind', 'recipe', 'notes']) {
    if (k in row) row[k] = String(row[k] ?? '').slice(0, k === 'notes' ? 4000 : 200);
  }
  if ('shot' in row) row.shot = cleanShot(row.shot);
  if ('ratings' in row) row.ratings = cleanRatings(row.ratings);
  const beanId = row.bean_id ?? (existing && JSON.parse(existing.data).bean_id);
  const bean = beanId && db.prepare('select user_id, data from rows where tbl = ? and id = ?').get('beans', String(beanId));
  if (!bean || bean.user_id !== me.id) throw new HttpError(400, 'Unknown bean');
  if (!existing) {
    // the same blank record the app makes (js/store.js blankBrew), so the brew opens normally on the phone
    Object.assign(row, {
      brewed_on: new Date().toISOString().slice(0, 10), method: '', grind: '', recipe: '',
      verdict: null, notes: '', image_url: '', thumb_url: '', deleted: false,
      ratings: {},   // unrated until someone moves a slider
      source: 'bianca',
      ...row,
    });
  }
  upsertRows(me, 'brews', row);
  return JSON.parse(db.prepare('select data from rows where tbl = ? and id = ?').get('brews', row.id).data);
}

/* A bag made from the machine ("NEW BEAN": a bag not in Brewlog yet; the details are filled in on the phone).
   { id, name } creates or renames it; { id, deleted: true } removes it, but only a bag Bianca made, and only
   once no brew is left on it (Bianca moves its shots to the real bag first). */
export function serviceSaveBean(me, body) {
  if (!body || typeof body !== 'object' || !ID_RE.test(String(body.id || ''))) {
    throw new HttpError(400, 'A bean needs a valid id');
  }
  const existing = db.prepare('select user_id, data from rows where tbl = ? and id = ?').get('beans', body.id);
  if (existing && existing.user_id !== me.id) throw new HttpError(403, 'Not your bean');
  const cur = existing ? JSON.parse(existing.data) : null;
  const row = { id: body.id };
  if (body.name !== undefined) {
    row.name = String(body.name ?? '').trim().slice(0, 120);
    if (!row.name) throw new HttpError(400, 'A bean needs a name');
  }
  if (body.deleted !== undefined) {
    row.deleted = !!body.deleted;
    if (row.deleted) {
      if (!cur) throw new HttpError(404, 'No such bean');
      if (cur.source !== 'bianca') throw new HttpError(403, 'Only a bean made from the machine can be removed here');
      if (ownRows(me, 'brews').some(b => b.bean_id === body.id && !b.deleted)) {
        throw new HttpError(409, 'That bean still has brews', 'has_brews');
      }
    }
  }
  if (!cur) {
    if (!row.name) throw new HttpError(400, 'A bean needs a name');
    const t = new Date().toISOString();
    // the app's blank bag (js/store.js blankBean), marked as made by Bianca
    Object.assign(row, {
      roaster: '', origin: '', region: '', process: '', varietal: '', roast_level: '', roast_date: '',
      price: '', weight_g: '', cafe_id: '', flavor_notes: [], image_url: '', created_at: t,
      deleted: false, source: 'bianca', ...row,
    });
  }
  upsertRows(me, 'beans', row);
  const b = JSON.parse(db.prepare('select data from rows where tbl = ? and id = ?').get('beans', row.id).data);
  return { id: b.id, name: String(b.name || ''), roaster: String(b.roaster || ''), source: b.source || null, deleted: !!b.deleted };
}

/* A brew's cup photo from Bianca. Stored where the app's own sync puts it
   (<owner>/brew-<id>.jpg and -t.jpg) and stamped onto the row with a fresh
   ?v=, so every device pulls the new picture on its next sync. */
const BREW_PHOTO_SIZES = { full: ['image_url', '.jpg'], thumb: ['thumb_url', '-t.jpg'] };
function serviceBrewPhoto(me, id, size, buf) {
  if (!ID_RE.test(String(id || ''))) throw new HttpError(400, 'Bad brew id');
  const r = db.prepare('select user_id, data from rows where tbl = ? and id = ?').get('brews', id);
  if (!r || r.user_id !== me.id || JSON.parse(r.data).deleted) throw new HttpError(404, 'No such brew (yet)');
  if (buf === null) {   // DELETE: both sizes
    for (const [, suffix] of Object.values(BREW_PHOTO_SIZES)) {
      try { fs.unlinkSync(path.join(IMG_DIR, me.id, `brew-${id}${suffix}`)); } catch {}
    }
    upsertRows(me, 'brews', { id, image_url: '', thumb_url: '' });
    return { ok: true };
  }
  const which = BREW_PHOTO_SIZES[size];
  if (!which) throw new HttpError(400, 'size must be full or thumb');
  if (imageType(buf) !== 'image/jpeg') throw new HttpError(415, 'Send a JPEG');
  const rel = `${me.id}/brew-${id}${which[1]}`;
  const file = path.join(IMG_DIR, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
  const url = `${rel}?v=${Date.now().toString(36)}`;
  upsertRows(me, 'brews', { id, [which[0]]: url });
  return { ok: true, [which[0]]: url };
}

/* A brew's compass as the app reads it (js/store.js ratedOf): only scored
   axes, and the old all-3 default counts as never rated. */
function serviceGetBrew(me, id) {
  const r = ID_RE.test(String(id || '')) && db.prepare('select user_id, updated_at, data from rows where tbl = ? and id = ?').get('brews', id);
  const b = r && JSON.parse(r.data);
  if (!b || r.user_id !== me.id || b.deleted) throw new HttpError(404, 'No such brew (yet)');
  const out = {};
  for (const a of TASTE_AXES) {
    const v = b.ratings?.[a];
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') continue;
    const n = Number(v);
    if (Number.isFinite(n)) out[a] = Math.max(0, Math.min(5, n));
  }
  const legacy = TASTE_AXES.every(a => out[a] === 3);
  return { id: b.id, ratings: legacy || !Object.keys(out).length ? null : out, updated_at: r.updated_at };
}

async function routeInternal(req, res) {
  const p = new URL(req.url, 'http://local').pathname;
  if (!tokenOK(req)) throw new HttpError(401, 'Bad service token');
  const me = serviceUser();
  if (p === '/internal/v1/beans' && req.method === 'GET') return send(res, 200, serviceBeans(me));
  if (p === '/internal/v1/beans' && req.method === 'POST') return send(res, 200, serviceSaveBean(me, await readJSON(req)));
  if (p === '/internal/v1/brews' && req.method === 'POST') return send(res, 200, serviceSaveBrew(me, await readJSON(req)));
  const one = /^\/internal\/v1\/brews\/([^/]+)$/.exec(p);
  if (one && req.method === 'GET') return send(res, 200, serviceGetBrew(me, decodeURIComponent(one[1])));
  const ph = /^\/internal\/v1\/brews\/([^/]+)\/photo$/.exec(p);
  if (ph && req.method === 'PUT') {
    const size = new URL(req.url, 'http://local').searchParams.get('size') || 'full';
    return send(res, 200, serviceBrewPhoto(me, decodeURIComponent(ph[1]), size, await readBody(req, MAX_IMAGE)));
  }
  if (ph && req.method === 'DELETE') return send(res, 200, serviceBrewPhoto(me, decodeURIComponent(ph[1]), null, null));
  throw new HttpError(404, 'Not found');
}

export const internalServer = http.createServer(async (req, res) => {
  try {
    await routeInternal(req, res);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error('[internal]', req.method, req.url.split('?')[0], err);
    if (!res.headersSent) send(res, status, { code: err.code || String(status), message: status >= 500 && !err.code ? 'Server error' : err.message });
    else res.destroy();
  }
});

/* -------------------------------------------------------------- router -- */

async function route(req, res) {
  const url = new URL(req.url, 'http://local');
  const p = url.pathname;

  if (p === '/healthz') {
    db.prepare('select 1').get();
    return send(res, 200, { ok: true, access: accessConfigured });
  }

  // Signed image links are their own authorisation (the token), so a photo
  // can load in an <img> without the API session dance.
  const isSignedGet = req.method === 'GET' && p.startsWith('/storage/v1/object/sign/');
  if (isSignedGet) return handleStorage(req, res, null, p.slice('/storage/v1/'.length), url.searchParams);

  const email = await identify(req);
  if (!email) {
    return send(res, 401, { code: 'not_signed_in', message: 'Sign in to sync', msg: 'Sign in to sync' });
  }
  const me = userFor(email);

  if (p === '/auth/v1/user' && req.method === 'GET') {
    return send(res, 200, { id: me.id, email: me.email, role: 'authenticated' });
  }
  let m;
  if ((m = /^\/rest\/v1\/([a-z_]+)$/.exec(p))) return handleRest(req, res, me, m[1], url.searchParams);
  if (p.startsWith('/storage/v1/')) return handleStorage(req, res, me, p.slice('/storage/v1/'.length), url.searchParams);
  if (p === '/functions/v1/gemini-proxy') return handleGemini(req, res, me, url.searchParams);
  if (p === '/functions/v1/places') return handlePlaces(req, res, me);
  if ((m = /^\/functions\/v1\/push\/(key|subscribe|unsubscribe|test)$/.exec(p))) return handlePush(req, res, me, m[1]);
  if (p === '/functions/v1/maps-config' && req.method === 'GET') {
    if (!MAPS_BROWSER_KEY) return send(res, 503, { code: 'maps_off', message: 'No Google Maps key on the server' });
    return send(res, 200, { key: MAPS_BROWSER_KEY, mapId: MAPS_MAP_ID });
  }
  throw new HttpError(404, 'Not found');
}

export const server = http.createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error('[api]', req.method, req.url.split('?')[0], err);
    if (!res.headersSent) {
      send(res, status, { code: err.code || String(status), message: status >= 500 ? 'Server error' : err.message });
    } else res.destroy();
  }
});

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const moved = migrateVisits();
  if (moved) console.log(`[api] gave ${moved} cafés their first visit row`);
  const noted = migrateVisitNotes();
  if (noted) console.log(`[api] gave ${noted} visits the note their café held for them`);
  const thumbed = migrateVerdicts();
  if (thumbed) console.log(`[api] gave ${thumbed} cafés and visits a thumb for their stars`);
  const majority = migrateCafeMajority();
  if (majority) console.log(`[api] ${majority} cafés now show what most of their visits say`);
  server.listen(PORT, () => {
    console.log(`[api] listening on :${PORT}, data in ${DATA_DIR}, Access ${accessConfigured ? 'on' : 'NOT CONFIGURED (all requests refused)'}`);
  });
  if (SERVICE_TOKEN) {
    internalServer.listen(INTERNAL_PORT, () => console.log(`[internal] service API on :${INTERNAL_PORT}`));
  }
  const stop = () => { internalServer.close(); server.close(() => { db.close(); process.exit(0); }); };
  // held post pushes go out when their window opens
  setInterval(() => flushPosts().catch(err => console.error('[push]', err.message)), 60 * 1000).unref();
  flushPosts().catch(err => console.error('[push]', err.message));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
