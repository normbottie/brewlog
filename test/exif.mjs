/* Photo dates for visits: node --test test/exif.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { exifDate } = await import('../js/imaging.js').catch(async () => {
  // imaging.js touches browser globals at import time in places; load just the parser
  const src = fs.readFileSync(new URL('../js/imaging.js', import.meta.url), 'utf8');
  const i = src.indexOf('export function exifDate');
  return import('data:text/javascript,' + encodeURIComponent(src.slice(src.indexOf('export const exifDate'))));
});
const read = (f) => { const b = fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)); return exifDate(new DataView(b.buffer, b.byteOffset, b.byteLength)); };

test('DateTimeOriginal wins over DateTime (little-endian)', () => assert.equal(read('exif-le.jpg'), '2026-12-29'));
test('big-endian EXIF, as iPhones write it', () => assert.equal(read('exif-be.jpg'), '2025-07-04'));
test('no EXIF, or not a JPEG: no date', () => {
  assert.equal(read('no-exif.jpg'), null);
  assert.equal(exifDate(new DataView(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)), null);
});

test('GPS: degrees/minutes/seconds with N/W refs', async () => {
  const { exifMeta } = await import('../js/imaging.js').catch(async () => {
    const src = fs.readFileSync(new URL('../js/imaging.js', import.meta.url), 'utf8');
    return import('data:text/javascript,' + encodeURIComponent(src.slice(src.indexOf('export const exifDate'))));
  });
  const b = fs.readFileSync(new URL('./fixtures/exif-gps.jpg', import.meta.url));
  const m = exifMeta(new DataView(b.buffer, b.byteOffset, b.byteLength));
  assert.equal(m.day, '2026-12-30');
  assert.ok(Math.abs(m.lat - 36.27861) < 1e-4, m.lat);
  assert.ok(Math.abs(m.lng - -80.82731) < 1e-4, m.lng);
  const n = fs.readFileSync(new URL('./fixtures/exif-le.jpg', import.meta.url));
  assert.equal(exifMeta(new DataView(n.buffer, n.byteOffset, n.byteLength)).lat, null);
});
