/* The shot graph leaves off the machine venting after the pull:
   node --test test/shotchart.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// shot-chart.js imports the DOM helpers; load just the trimming
const src = fs.readFileSync(new URL('../js/views/shot-chart.js', import.meta.url), 'utf8');
const part = src.slice(src.indexOf('const RELEASE_S'), src.indexOf('/** SVG markup'));
const { withoutRelease } = await import('data:text/javascript,' + encodeURIComponent(part));

const secs = (n, step = 0.5) => Array.from({ length: n }, (_, i) => i * step);

test('the vent at the end is cut', () => {
  // ramp to 8.5, hold, then 7.7 -> 0 in one sample, as in Bianca's graphs
  const p = [0.3, 1.5, 1.7, 1.7, 6, 8.2, 8.5, 8.3, 8.1, 7.9, 7.7, 0.1];
  const w = [0, 0, 0, 0, 1, 4, 8, 12, 15, 17, 18, 18.4];
  const t = secs(p.length, 0.5);   // Bianca samples about twice a second
  const out = withoutRelease({ t, p, w, seconds: 29 });
  assert.equal(out.p.length, 11);
  assert.equal(out.p.at(-1), 7.7);
  assert.equal(out.w.length, 11);
  assert.equal(out.seconds, 29);
});

test('a slow decline on purpose is kept', () => {
  // a lever profile: 9 bar falling to 3 over ten seconds
  const p = [2, 9, 8.5, 8, 7, 6, 5, 4.4, 4, 3.5, 3];
  const out = withoutRelease({ t: secs(p.length, 2), p });
  assert.equal(out.p.length, p.length);
});

test('nothing to cut, or nothing to go on: unchanged', () => {
  const held = { t: [0, 5, 10, 15], p: [2, 9, 9, 8.8] };
  assert.equal(withoutRelease(held), held);
  assert.equal(withoutRelease({ t: [0, 1], p: [0, 0] }).p.length, 2);
  assert.equal(withoutRelease(null), null);
});
