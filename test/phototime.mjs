/* The feed takes a post's time from its photo: a brew or a visit logged
   later with a photo taken at 2:52 PM shows "2:52 PM" on its day, not the
   time it was saved. Fixtures: exif-le.jpg was taken 2026-12-29 14:52:10,
   exif-gps.jpg 2026-12-30 14:40:00, both in the camera's local time. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const t = await stack('phototime');
const { check } = t;
const fixture = (f) => ({ name: f, mimeType: 'image/jpeg', buffer: fs.readFileSync(`test/fixtures/${f}`) });

await t.rows('norm', 'beans', [{ id: 'pt-bean', name: 'Photo Bag', roaster: 'R', brew_method: 'Espresso', flavor_notes: [],
  ratings: {}, overall: 0, notes: '', image_url: '', deleted: false,
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }]);
await t.rows('norm', 'cafes', [{ id: 'pt-cafe', name: 'Photo Café', address: '1 Main St', lat: 40.7, lng: -73.9,
  rating: 0, notes: '', visited_on: '', deleted: false,
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }]);
const { page } = await t.device('norm', { hash: '#/bean/pt-bean',
  context: { locale: 'en-US', timezoneId: 'America/New_York' } });

/* ---- a brew ---------------------------------------------------------- */
await page.click('[data-newbrew]');
await page.waitForTimeout(700);
await page.setInputFiles('.sheet [data-file]', fixture('exif-le.jpg'));
await page.waitForTimeout(1800);
check('the brew takes the photo’s day', await page.$eval('.sheet [data-date]', e => e.value) === '2026-12-29',
  await page.$eval('.sheet [data-date]', e => e.value));
await page.click('.sheet [data-v="up"]');
await page.click('.sheet [data-save]');
await page.waitForTimeout(3000);

/* ---- a visit --------------------------------------------------------- */
await t.go(page, '#/cafe/pt-cafe', 1500);
await page.click('[data-log]');
await page.waitForTimeout(800);
await page.setInputFiles('.sheet [data-file]', fixture('exif-gps.jpg'));
await page.waitForTimeout(1800);
check('the visit takes the photo’s day', await page.$eval('.sheet [data-date]', e => e.value) === '2026-12-30',
  await page.$eval('.sheet [data-date]', e => e.value));
await page.click('.sheet [data-save]');
await page.waitForTimeout(3000);

/* ---- the feed -------------------------------------------------------- */
await t.store(page, (s) => s.sync());
await t.go(page, '#/feed', 2500);
const cards = await page.$$eval('.feed-card', els => els.map(c => ({
  key: c.dataset.key, when: c.querySelector('.fc-sub2 time')?.textContent.replace(/\s+/g, ' ').trim(),
})));
const brewCard = cards.find(c => c.key.startsWith('brews:'));
const visitCard = cards.find(c => c.key.startsWith('visit:'));
check('the brew shows when its photo was taken', /(Dec 29|Tuesday).*2:52\sPM/.test(brewCard?.when || ''), cards);
check('the visit shows when its photo was taken', /(Dec 30|Wednesday).*2:40\sPM/.test(visitCard?.when || ''), cards);

// and the time survives the round trip through the server
const brews = (await t.api('norm', 'GET', '/rest/v1/brews')).body || [];
check('the brew row carries the photo’s time', brews.some(b => b.taken_at === '2026-12-29T19:52:10.000Z'), brews.map(b => b.taken_at));
const visits = (await t.api('norm', 'GET', '/rest/v1/visits')).body || [];
check('the visit’s photo carries its time',
  visits.some(v => (v.photos || []).some(p => p.taken_at === '2026-12-30T19:40:00.000Z')), visits.map(v => v.photos));

await t.done();
