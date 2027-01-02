/* Café visits: the one-time migration that gives each rated or visited café
   its first visit row.
     docker run --rm -v "$PWD":/w -w /w node:24-alpine node --test test/visits.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-visits-'));
const { db, migrateVisits, migrateVisitNotes, migrateVerdicts, migrateCafeMajority } = await import('../server/server.mjs');

const U = '11111111-1111-4111-8111-111111111111';
const put = (id, data) => db.prepare('insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)')
  .run('cafes', id, U, '2026-01-01T00:00:00.000Z', JSON.stringify({ id, user_id: U, created_at: '2026-03-04T10:00:00.000Z', ...data }));
const visits = () => db.prepare(`select data from rows where tbl = 'visits'`).all().map(r => JSON.parse(r.data));

test('each rated or visited café gets exactly one visit, once', () => {
  put('c-rated', { name: 'A', rating: 4, visited_on: '2026-05-06', notes: 'Very creamy latte!' });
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
  assert.equal(v['c-rated'].notes, 'Very creamy latte!', 'the café’s note goes with its visit');

  put('c-later', { name: 'F', rating: 5, visited_on: '2026-09-09' });
  assert.equal(migrateVisits(), 0, 'runs only once');
  assert.equal(visits().length, 3);
});

test('visits moved over without their café’s note get it back, once', () => {
  const putRow = (tbl, id, data) => db.prepare('insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)')
    .run(tbl, id, U, '2026-01-01T00:00:00.000Z', JSON.stringify({ id, user_id: U, ...data }));
  putRow('cafes', 'n-cafe', { name: 'Noted', notes: '  Primarily an eatery.  ' });
  putRow('cafes', 'n-own', { name: 'Own note', notes: 'Café note' });
  putRow('cafes', 'n-none', { name: 'No note' });
  putRow('visits', 'n-v1', { cafe_id: 'n-cafe', migrated: true, notes: '' });
  putRow('visits', 'n-v2', { cafe_id: 'n-own', migrated: true, notes: 'Typed again since' });
  putRow('visits', 'n-v3', { cafe_id: 'n-cafe', notes: '' });              // a later visit of its own: not the café's
  putRow('visits', 'n-v4', { cafe_id: 'n-none', migrated: true, notes: '' });
  putRow('visits', 'n-v5', { cafe_id: 'n-cafe', migrated: true, notes: '', deleted: true });
  assert.equal(migrateVisitNotes(), 1);
  const v = Object.fromEntries(visits().map(x => [x.id, x]));
  assert.equal(v['n-v1'].notes, 'Primarily an eatery.');
  assert.ok(v['n-v1'].updated_at > '2026-01-01', 'stamped, so phones pull it');
  assert.equal(v['n-v2'].notes, 'Typed again since', 'a note written since is kept');
  assert.equal(v['n-v3'].notes, '');
  assert.equal(v['n-v4'].notes, '');
  assert.equal(v['n-v5'].notes, '');
  const cafe = JSON.parse(db.prepare(`select data from rows where tbl = 'cafes' and id = 'n-cafe'`).get().data);
  assert.equal(cafe.notes.trim(), 'Primarily an eatery.', 'the café keeps its copy');
  assert.equal(migrateVisitNotes(), 0, 'only once');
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

test('a café shows up or down only when most of its visits agree', async () => {
  const { verdictMajority } = await import('../js/feed.js');
  assert.equal(verdictMajority({ up: 1, neutral: 2, down: 0 }), 'neutral');
  assert.equal(verdictMajority({ up: 2, neutral: 1, down: 0 }), 'up');
  assert.equal(verdictMajority({ up: 2, neutral: 2, down: 0 }), 'neutral', 'a tie is not most');
  assert.equal(verdictMajority({ up: 1, neutral: 0, down: 2 }), 'down');
  assert.equal(verdictMajority({ up: 1, neutral: 0, down: 1 }), 'neutral');
  assert.equal(verdictMajority({ up: 1, neutral: 0, down: 0 }), 'up');
  assert.equal(verdictMajority({ up: 0, neutral: 0, down: 0 }), null);
});

test('existing cafés are redone once by majority', () => {
  const U = 'u-maj', at = '2026-01-01T00:00:00.000Z';
  const put = db.prepare(`insert into rows (tbl, id, user_id, updated_at, data) values (?, ?, ?, ?, ?)`);
  put.run('cafes', 'c-maj', U, at, JSON.stringify({ id: 'c-maj', name: 'Mixed', verdict: 'up' }));
  for (const [id, v] of [['m1', 'up'], ['m2', 'neutral'], ['m3', 'neutral']]) put.run('visits', id, U, at, JSON.stringify({ id, cafe_id: 'c-maj', verdict: v }));
  put.run('cafes', 'c-maj2', U, at, JSON.stringify({ id: 'c-maj2', name: 'Loved', verdict: 'up' }));
  for (const [id, v] of [['m4', 'up'], ['m5', 'up'], ['m6', 'neutral']]) put.run('visits', id, U, at, JSON.stringify({ id, cafe_id: 'c-maj2', verdict: v }));
  const get = (id) => JSON.parse(db.prepare(`select data from rows where tbl = 'cafes' and id = ?`).get(id).data);
  assert.ok(migrateCafeMajority() >= 1);
  assert.equal(get('c-maj').verdict, 'neutral');
  assert.equal(get('c-maj2').verdict, 'up');
  assert.equal(migrateCafeMajority(), 0, 'only once');
});
