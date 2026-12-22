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
  assert.deepEqual(r.body[0], { id: 'bean-used', name: 'Used Colombia', roaster: 'Sey', last_used: '2026-12-15' });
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
  assert.deepEqual(b.ratings, { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 });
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
