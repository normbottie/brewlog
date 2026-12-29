/* The monthly Google Places ceilings (server.mjs countPlacesCall): kept in the
   database, so a restart can't reset them, and separate for searches and details.
     docker run --rm -v "$PWD":/w -w /w node:24-alpine node --test test/placescap.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-cap-'));
process.env.GOOGLE_PLACES_MONTHLY_SEARCH_CAP = '3';
process.env.GOOGLE_PLACES_MONTHLY_DETAILS_CAP = '2';
const { db, countPlacesCall } = await import('../server/server.mjs');
const month = new Date().toISOString().slice(0, 7);

test('searches stop at the monthly cap, with the count in the database', () => {
  for (let i = 0; i < 3; i++) countPlacesCall('search');
  assert.throws(() => countPlacesCall('search'), (e) => e.status === 429 && e.code === 'places_cap');
  assert.equal(db.prepare('select v from meta where k = ?').get(`places:search:${month}`).v, '3');
});

test('details have their own cap', () => {
  countPlacesCall('details');
  countPlacesCall('details');
  assert.throws(() => countPlacesCall('details'), (e) => e.code === 'places_cap');
});

test("last month's count doesn't block this month", () => {
  db.prepare("update meta set v = '0' where k = ?").run(`places:search:${month}`);
  db.prepare("insert into meta (k, v) values ('places:search:2000-01', '999')").run();
  countPlacesCall('search');
});
