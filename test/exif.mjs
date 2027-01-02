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

/* When it was taken, not just the day: built here so each case is plain.
   A minimal JPEG whose EXIF has DateTimeOriginal and, optionally, the
   camera's zone (OffsetTimeOriginal), as iPhones write them. */
function jpegWith(date, offset) {
  const tags = [[0x9003, date + '\0']];
  if (offset) tags.push([0x9011, offset + '\0']);
  const enc = (s) => [...s].map(c => c.charCodeAt(0));
  // TIFF, big-endian: header, IFD0 (one entry: the Exif IFD pointer), Exif IFD, then the strings
  const exifAt = 8 + 2 + 12 + 4;
  let dataAt = exifAt + 2 + tags.length * 12 + 4;
  const out = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8];
  const u16 = (n) => [n >> 8 & 255, n & 255], u32 = (n) => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255];
  out.push(...u16(1), ...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifAt), ...u32(0));
  out.push(...u16(tags.length));
  const blobs = [];
  for (const [tag, s] of tags) {
    const bytes = enc(s);
    out.push(...u16(tag), ...u16(2), ...u32(bytes.length));
    if (bytes.length <= 4) out.push(...bytes, ...Array(4 - bytes.length).fill(0));
    else { out.push(...u32(dataAt)); blobs.push(...bytes); dataAt += bytes.length; }
  }
  out.push(...u32(0), ...blobs);
  const app1 = [...enc('Exif'), 0, 0, ...out];
  const len = app1.length + 2;
  const all = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...app1, 0xff, 0xd9]);
  return new DataView(all.buffer);
}
const meta = async () => (await import('../js/imaging.js').catch(async () => {
  const src = fs.readFileSync(new URL('../js/imaging.js', import.meta.url), 'utf8');
  return import('data:text/javascript,' + encodeURIComponent(src.slice(src.indexOf('export const exifDate'))));
})).exifMeta;

test('the time it was taken, in the camera’s zone when it says', async () => {
  const exifMeta = await meta();
  const m = exifMeta(jpegWith('2026:12:29 08:42:10', '-05:00'));
  assert.equal(m.day, '2026-12-29');
  assert.equal(m.at, '2026-12-29T13:42:10.000Z');
});
test('no zone: the wall-clock time on this device', async () => {
  const exifMeta = await meta();
  const m = exifMeta(jpegWith('2026:12:29 08:42:10'));
  assert.equal(m.day, '2026-12-29');
  assert.equal(new Date(m.at).getHours(), 8);
  assert.equal(new Date(m.at).getMinutes(), 42);
});
test('a date with no time, or a broken one: day only', async () => {
  const exifMeta = await meta();
  assert.equal(exifMeta(jpegWith('2026:12:29')).at, null);
  assert.equal(exifMeta(jpegWith('2026:12:29 99:99:00')).at, null);
  assert.equal(exifMeta(jpegWith('2026:12:29')).day, '2026-12-29');
});
