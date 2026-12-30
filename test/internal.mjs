/* The internal service API for Bianca (server.mjs, "internal service API").
   Runs the real server module against a throwaway data folder, no browser:
     docker run --rm -v "$PWD":/w -w /w node:24-alpine node --test test/internal.mjs */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-internal-'));
process.env.DATA_DIR = dir;
process.env.BIANCA_SERVICE_TOKEN = 'test-token-123';
process.env.BIANCA_SERVICE_EMAIL = 'norm@example.com';
const { db, internalServer } = await import('../server/server.mjs');

let base;
const NORM = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const at = '2026-12-01T00:00:00.000Z';

function put(tbl, id, user, data) {
  db.prepare('insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)')
    .run(tbl, id, user, data.updated_at || at, JSON.stringify({ id, user_id: user, ...data }));
}
const call = async (method, p, body, token = 'test-token-123') => {
  const r = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const brewRow = (id) => JSON.parse(db.prepare(`select data from rows where tbl = 'brews' and id = ?`).get(id).data);
const brewStamp = (id) => db.prepare(`select updated_at from rows where tbl = 'brews' and id = ?`).get(id).updated_at;

before(async () => {
  db.prepare('insert into users (id, email, created_at) values (?, ?, ?)').run(NORM, 'norm@example.com', at);
  db.prepare('insert into users (id, email, created_at) values (?, ?, ?)').run(OTHER, 'other@example.com', at);
  put('beans', 'bean-old', NORM, { name: 'Old Kenya', roaster: 'Onyx', created_at: '2026-10-01T00:00:00Z' });
  put('beans', 'bean-used', NORM, { name: 'Used Colombia', roaster: 'Sey', created_at: '2026-09-01T00:00:00Z' });
  put('beans', 'bean-new', NORM, { name: 'New Ethiopia', roaster: 'Tim', created_at: '2026-11-20T00:00:00Z' });
  put('beans', 'bean-gone', NORM, { name: 'Deleted', deleted: true, created_at: '2026-12-01T00:00:00Z' });
  put('beans', 'bean-theirs', OTHER, { name: 'Not Norm\'s', created_at: '2026-12-02T00:00:00Z' });
  put('brews', 'brew-1', NORM, { bean_id: 'bean-used', brewed_on: '2026-12-15', method: 'V60' });
  put('brews', 'brew-2', NORM, { bean_id: 'bean-old', brewed_on: '2026-11-02', method: 'V60' });
  put('brews', 'brew-x', OTHER, { bean_id: 'bean-theirs', brewed_on: '2026-12-20' });
  await new Promise(r => internalServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${internalServer.address().port}`;
});
after(() => { internalServer.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('refuses a missing or wrong token', async () => {
  assert.equal((await call('GET', '/internal/v1/beans', undefined, null)).status, 401);
  assert.equal((await call('GET', '/internal/v1/beans', undefined, 'wrong')).status, 401);
  assert.equal((await call('GET', '/internal/v1/beans', undefined, 'test-token-12')).status, 401);
});

test('lists only my live beans, most recently used first, then newest', async () => {
  const r = await call('GET', '/internal/v1/beans');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.map(b => b.id), ['bean-used', 'bean-old', 'bean-new']);
  assert.deepEqual(r.body[0], { id: 'bean-used', name: 'Used Colombia', roaster: 'Sey', source: null, last_used: '2026-12-15', created_at: '2026-09-01T00:00:00Z' });
  assert.equal(r.body[2].last_used, null);
});

test('creates a brew with the app\'s blank fields, stamped for sync', async () => {
  const before = new Date().toISOString();
  const r = await call('POST', '/internal/v1/brews', {
    id: 'bianca-shot-1', bean_id: 'bean-new', brewed_on: '2026-12-21', method: 'Espresso',
    grind: '12', recipe: '18 g → 36.2 g in 28 s · 9.1 bar peak',
  });
  assert.equal(r.status, 200);
  const b = brewRow('bianca-shot-1');
  assert.equal(b.user_id, NORM);
  assert.equal(b.recipe, '18 g → 36.2 g in 28 s · 9.1 bar peak');
  assert.equal(b.verdict, null);
  assert.equal(b.notes, '');
  assert.equal(b.deleted, false);
  assert.deepEqual(b.ratings, {});
  assert.equal(b.source, 'bianca');
  assert.ok(brewStamp('bianca-shot-1') >= before, 'row stamp is fresh so phones pull it');
  assert.equal(b.updated_at, brewStamp('bianca-shot-1'));
  // and it now counts as the most recent use
  assert.equal((await call('GET', '/internal/v1/beans')).body[0].id, 'bean-new');
});

test('an update changes only the fields sent and moves the stamp forward', async () => {
  // the phone edited the notes in the meantime
  const cur = brewRow('bianca-shot-1');
  db.prepare(`update rows set data = ? where tbl = 'brews' and id = ?`)
    .run(JSON.stringify({ ...cur, notes: 'phone note' }), 'bianca-shot-1');
  const s1 = brewStamp('bianca-shot-1');
  const r = await call('POST', '/internal/v1/brews', { id: 'bianca-shot-1', verdict: 'up' });
  assert.equal(r.status, 200);
  const b = brewRow('bianca-shot-1');
  assert.equal(b.verdict, 'up');
  assert.equal(b.notes, 'phone note');
  assert.equal(b.recipe, '18 g → 36.2 g in 28 s · 9.1 bar peak');
  assert.equal(b.created_at, cur.created_at);
  assert.ok(brewStamp('bianca-shot-1') > s1);
});

test('rejects bad input and other people\'s rows', async () => {
  assert.equal((await call('POST', '/internal/v1/brews', { bean_id: 'bean-new' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/brews', { id: 'bad id!', bean_id: 'bean-new' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/brews', { id: 'b2', bean_id: 'bean-nope' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/brews', { id: 'b3', bean_id: 'bean-theirs' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/brews', { id: 'b4', bean_id: 'bean-new', verdict: 'great' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/brews', { id: 'b5', bean_id: 'bean-new', brewed_on: 'today' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/brews', { id: 'brew-x', verdict: 'down' })).status, 403);
  assert.equal(brewRow('brew-x').verdict, undefined);
  // unknown fields are dropped, not stored
  await call('POST', '/internal/v1/brews', { id: 'bianca-shot-1', user_id: OTHER, is_admin: true });
  assert.equal(brewRow('bianca-shot-1').user_id, NORM);
  assert.equal(brewRow('bianca-shot-1').is_admin, undefined);
});

test('can mark a brew deleted', async () => {
  await call('POST', '/internal/v1/brews', { id: 'bianca-shot-1', deleted: true });
  assert.equal(brewRow('bianca-shot-1').deleted, true);
});

test('unknown paths are 404', async () => {
  assert.equal((await call('GET', '/rest/v1/beans')).status, 404);
});

test('a brew can carry the shot graph; bad graphs are refused', async () => {
  const shot = { seconds: 28.04, yield_g: 36.2, dose_g: 19, peak_bar: 9.1, url: 'https://bianca.example/#shot-7',
    t: [0, 0.5, 1], p: [0, 4.2, 9.1], w: [0, null, 1.2], f: [0, 0.4, 1.1] };
  let r = await call('POST', '/internal/v1/brews', { id: 'brew-shot', bean_id: 'bean-new', shot });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.shot, { ...shot, seconds: 28.04 });
  // a later edit without shot keeps it
  r = await call('POST', '/internal/v1/brews', { id: 'brew-shot', verdict: 'up' });
  assert.equal(brewRow('brew-shot').shot.peak_bar, 9.1);
  for (const bad of [
    { ...shot, url: 'javascript:alert(1)' },
    { ...shot, p: [1, 2] },
    { ...shot, w: [0, 'x', 1] },
    { ...shot, t: [0, null, 1] },
    { ...shot, seconds: 'long' },
    { ...shot, t: Array(601).fill(0), p: null, w: null, f: null },
    [1, 2],
  ]) assert.equal((await call('POST', '/internal/v1/brews', { id: 'brew-shot', shot: bad })).status, 400, JSON.stringify(bad).slice(0, 60));
  r = await call('POST', '/internal/v1/brews', { id: 'brew-shot', shot: null });
  assert.equal(r.body.shot, null);
});

test('Bianca can make a placeholder bean, rename it, and remove it once empty', async () => {
  let r = await call('POST', '/internal/v1/beans', { id: 'bean-ph', name: 'New bean · Dec 21' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { id: 'bean-ph', name: 'New bean · Dec 21', roaster: '', source: 'bianca', deleted: false });
  const row = JSON.parse(db.prepare(`select data from rows where tbl = 'beans' and id = 'bean-ph'`).get().data);
  assert.equal(row.user_id, NORM); assert.deepEqual(row.flavor_notes, []); assert.ok(row.created_at);
  assert.ok((await call('GET', '/internal/v1/beans')).body.some(b => b.id === 'bean-ph' && b.source === 'bianca'));
  assert.equal((await call('POST', '/internal/v1/beans', { id: 'bean-ph', name: '  ' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/beans', { id: 'bean-ph2' })).status, 400);
  assert.equal((await call('POST', '/internal/v1/beans', { id: 'bean-theirs', name: 'x' })).status, 403);
  // a bag made on the phone can't be removed from here
  assert.equal((await call('POST', '/internal/v1/beans', { id: 'bean-old', deleted: true })).status, 403);
  // not while it has brews
  await call('POST', '/internal/v1/brews', { id: 'brew-ph', bean_id: 'bean-ph' });
  r = await call('POST', '/internal/v1/beans', { id: 'bean-ph', deleted: true });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'has_brews');
  await call('POST', '/internal/v1/brews', { id: 'brew-ph', bean_id: 'bean-new' });  // moved to the real bag
  r = await call('POST', '/internal/v1/beans', { id: 'bean-ph', deleted: true });
  assert.equal(r.status, 200); assert.equal(r.body.deleted, true);
  assert.ok(!(await call('GET', '/internal/v1/beans')).body.some(b => b.id === 'bean-ph'));
});

test('Bianca can set, replace and remove a brew\'s cup photo', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const put = (id, size, body, type = 'image/jpeg', token = 'test-token-123') => fetch(
    `${base}/internal/v1/brews/${id}/photo${size ? `?size=${size}` : ''}`,
    { method: 'PUT', headers: { 'Content-Type': type, Authorization: `Bearer ${token}` }, body });
  const before = brewStamp('brew-1');
  let r = await put('brew-1', 'full', jpeg);
  assert.equal(r.status, 200);
  let b = brewRow('brew-1');
  assert.match(b.image_url, new RegExp(`^${NORM}/brew-brew-1\\.jpg\\?v=`));
  assert.ok(fs.existsSync(path.join(dir, 'images', NORM, 'brew-brew-1.jpg')));
  assert.ok(brewStamp('brew-1') > before, 'stamped so phones pull it');
  assert.equal((await put('brew-1', 'thumb', jpeg)).status, 200);
  assert.match(brewRow('brew-1').thumb_url, /brew-brew-1-t\.jpg\?v=/);
  assert.equal(brewRow('brew-1').method, 'V60', 'other fields untouched');
  // a second one replaces it with a new version stamp
  const first = brewRow('brew-1').image_url;
  await new Promise(res => setTimeout(res, 5));
  await put('brew-1', 'full', jpeg);
  assert.notEqual(brewRow('brew-1').image_url, first);
  // refused: not a JPEG, a brew not there yet, someone else's, a bad size, a bad token
  assert.equal((await put('brew-1', 'full', Buffer.from('hello'))).status, 415);
  assert.equal((await put('no-such-brew', 'full', jpeg)).status, 404);
  assert.equal((await put('brew-x', 'full', jpeg)).status, 404);
  assert.equal((await put('brew-1', 'huge', jpeg)).status, 400);
  assert.equal((await put('brew-1', 'full', jpeg, 'image/jpeg', 'wrong')).status, 401);
  // DELETE takes both sizes away
  r = await fetch(`${base}/internal/v1/brews/brew-1/photo`, { method: 'DELETE', headers: { Authorization: 'Bearer test-token-123' } });
  assert.equal(r.status, 200);
  b = brewRow('brew-1');
  assert.equal(b.image_url, ''); assert.equal(b.thumb_url, '');
  assert.ok(!fs.existsSync(path.join(dir, 'images', NORM, 'brew-brew-1.jpg')));
});

test('Bianca can set the tasting compass; only real axes, 0-5 in tenths', async () => {
  let r = await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: { acidity: 4.25, body: 3 } });
  assert.equal(r.status, 200);
  assert.deepEqual(brewRow('brew-2').ratings, { acidity: 4.3, body: 3 });
  assert.equal(brewRow('brew-2').method, 'V60', 'other fields untouched');
  // the whole compass is replaced: an axis left out is unscored
  await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: { sweetness: 0, aromatics: null } });
  assert.deepEqual(brewRow('brew-2').ratings, { sweetness: 0 });
  await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: null });
  assert.deepEqual(brewRow('brew-2').ratings, {});
  for (const bad of [{ acidity: 6 }, { acidity: -1 }, { acidity: 'x' }, { acidity: true }, { flavour: 3 }, [3], 'high']) {
    assert.equal((await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: bad })).status, 400, JSON.stringify(bad));
  }
  // a new brew made by Bianca with ratings keeps them, not the blank default
  r = await call('POST', '/internal/v1/brews', { id: 'brew-r', bean_id: 'bean-new', ratings: { body: 2.5 } });
  assert.deepEqual(brewRow('brew-r').ratings, { body: 2.5 });
});

test('Bianca can read a brew\'s compass the way the app reads it', async () => {
  await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: { acidity: 4, body: 2.5 } });
  let r = await call('GET', '/internal/v1/brews/brew-2');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.ratings, { acidity: 4, body: 2.5 });
  assert.equal(r.body.id, 'brew-2');
  assert.equal(r.body.updated_at, brewStamp('brew-2'));
  // never rated, and the old all-3 default, both read as null
  await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: {} });
  assert.equal((await call('GET', '/internal/v1/brews/brew-2')).body.ratings, null);
  await call('POST', '/internal/v1/brews', { id: 'brew-2', ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 } });
  assert.equal((await call('GET', '/internal/v1/brews/brew-2')).body.ratings, null);
  // not there yet, someone else's, no token
  assert.equal((await call('GET', '/internal/v1/brews/nope')).status, 404);
  assert.equal((await call('GET', '/internal/v1/brews/brew-x')).status, 404);
  assert.equal((await call('GET', '/internal/v1/brews/brew-2', undefined, null)).status, 401);
});
