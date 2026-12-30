/* Photo dates for visits: node --test test/exif.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { exifDate } = await import('../js/imaging.js').catch(async () => {
  // imaging.js touches browser globals at import time in places; load just the parser
  const src = fs.readFileSync(new URL('../js/imaging.js', import.meta.url), 'utf8');
  const i = src.indexOf('export function exifDate');
  return import('data:text/javascript,' + encodeURIComponent(src.slice(i)));
});
const read = (f) => { const b = fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)); return exifDate(new DataView(b.buffer, b.byteOffset, b.byteLength)); };

test('DateTimeOriginal wins over DateTime (little-endian)', () => assert.equal(read('exif-le.jpg'), '2026-12-29'));
test('big-endian EXIF, as iPhones write it', () => assert.equal(read('exif-be.jpg'), '2025-07-04'));
test('no EXIF, or not a JPEG: no date', () => {
  assert.equal(read('no-exif.jpg'), null);
  assert.equal(exifDate(new DataView(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)), null);
});
