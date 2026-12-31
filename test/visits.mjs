/* Café visits: the one-time migration that gives each rated or visited café
   its first visit row.
     docker run --rm -v "$PWD":/w -w /w node:24-alpine node --test test/visits.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-visits-'));
const { db, migrateVisits, migrateVerdicts } = await import('../server/server.mjs');

const U = '11111111-1111-4111-8111-111111111111';
const put = (id, data) => db.prepare('insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)')
  .run('cafes', id, U, '2026-01-01T00:00:00.000Z', JSON.stringify({ id, user_id: U, created_at: '2026-03-04T10:00:00.000Z', ...data }));
const visits = () => db.prepare(`select data from rows where tbl = 'visits'`).all().map(r => JSON.parse(r.data));

test('each rated or visited café gets exactly one visit, once', () => {
  put('c-rated', { name: 'A', rating: 4, visited_on: '2026-05-06' });
  put('c-dated', { name: 'B', rating: 0, visited_on: '2026-07-08' });
  put('c-stars', { name: 'C', rating: 3, visited_on: '' });
  put('c-want', { name: 'D', rating: 0, visited_on: '' });
  put('c-gone', { name: 'E', rating: 5, visited_on: '2026-01-01', deleted: true });

  assert.equal(migrateVisits(), 3);
  const v = Object.fromEntries(visits().map(x => [x.cafe_id, x]));
  assert.deepEqual(Object.keys(v).sort(), ['c-dated', 'c-rated', 'c-stars']);
  assert.equal(v['c-rated'].rating, 4);
  assert.equal(v['c-rated'].visited_on, '2026-05-06');
  assert.equal(v['c-stars'].visited_on, '2026-03-04');   // no date: the day it was added
  assert.equal(v['c-dated'].rating, 0);
  assert.equal(v['c-rated'].user_id, U);
  assert.deepEqual(v['c-rated'].photos, []);

  put('c-later', { name: 'F', rating: 5, visited_on: '2026-09-09' });
  assert.equal(migrateVisits(), 0, 'runs only once');
  assert.equal(visits().length, 3);
});

test('stars become thumbs once, and the stars stay', () => {
  const row = (tbl, id) => JSON.parse(db.prepare('select data from rows where tbl = ? and id = ?').get(tbl, id).data);
  db.prepare('insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)')
    .run('visits', 'v-two', U, '2026-01-01T00:00:00.000Z', JSON.stringify({ id: 'v-two', cafe_id: 'c-want', rating: 2 }));
  db.prepare('insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)')
    .run('visits', 'v-set', U, '2026-01-01T00:00:00.000Z', JSON.stringify({ id: 'v-set', cafe_id: 'c-want', rating: 5, verdict: 'neutral' }));
  const n = migrateVerdicts();
  assert.ok(n >= 5);
  assert.equal(row('cafes', 'c-rated').verdict, 'up');        // 4 stars
  assert.equal(row('cafes', 'c-stars').verdict, 'neutral');   // 3
  assert.equal(row('visits', 'v-two').verdict, 'down');       // 2
  assert.equal(row('visits', 'v-two').rating, 2, 'stars kept');
  assert.equal(row('visits', 'v-set').verdict, 'neutral', 'a thumb already set is left alone');
  assert.equal(row('cafes', 'c-want').verdict, undefined, 'unrated stays unrated');
  assert.ok(row('cafes', 'c-rated').updated_at > '2026-01-01', 'stamped so devices pull it');
  assert.equal(migrateVerdicts(), 0, 'runs only once');
});
