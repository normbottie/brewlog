/* Cross-device sync, on the real test stack: the API plays the part of
   "the other device" and changes what the server holds between loads. Regressions covered:
     - a re-shot photo kept showing the old image on the second device
     - rows shared by a member who opted in later never arrived, because the
       incremental pull watermark had already passed their updated_at
     - nothing re-synced when the installed app was resumed  */
import { stack } from './lib/stack.mjs';

// 2x2 PNGs, one solid red, one solid blue — distinguishable from a pixel
const RED = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC', 'base64');
const BLUE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGNkYPjPgAqYGEgVGFUwqgAAjbABI+8YlwUAAAAASUVORK5CYII=', 'base64');

const t = await stack('sync');
const { check } = t;

const bean = {
  id: 'sy-mine', name: 'Kenya Nyeri', roaster: 'Test Roasters',
  origin: 'Kenya', brew_method: 'Espresso', flavor_notes: [],
  ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 4, notes: '', deleted: false,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
};
const path = await t.upload('norm', 'x.jpg', RED);
await t.rows('norm', 'beans', [{ ...bean, image_url: `${path}?v=one` }]);

// Deb has an entry from before she shares her log
await t.device('deb', { name: 'Deb', share: false });
await t.rows('deb', 'beans', [{
  id: 'sy-theirs', name: 'Deb’s Sidamo', roaster: 'Deb Roasts',
  origin: 'Ethiopia', brew_method: 'Drip', flavor_notes: [],
  ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 3, notes: '', deleted: false, image_url: '',
  created_at: '2025-06-01T00:00:00.000Z', updated_at: '2025-06-01T00:00:00.000Z',
}]);
const debShares = (on) => t.api('deb', 'POST', '/rest/v1/profiles', [{ user_id: DEB, display_name: 'Deb', share_log: on }]);
const DEB = await t.idOf('deb');

let restGets = 0;
const { page } = await t.device('norm', { share: false, before: (p) => p.on('request', (r) => {
  if (r.method() === 'GET' && /\/rest\/v1\//.test(r.url())) restGets++;
}) });

/** Average colour of the first bean card's image, as [r,g,b]. */
const cardColor = () => page.evaluate(() => new Promise((resolve) => {
  const img = document.querySelector('.bean-card img.shot');
  if (!img || !img.src || img.src.startsWith('data:')) return resolve(null);
  const done = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data;
    resolve([d[0], d[1], d[2]]);
  };
  if (img.complete && img.naturalWidth) done();
  else img.onload = done;
}));

const isRed = (c) => c && c[0] > c[2] + 40;
const isBlue = (c) => c && c[2] > c[0] + 40;

/* ---- 1. first device load: the photo arrives ----------------------- */
await t.go(page, '#/beans', 4000);

check('bean pulled from the server', await page.$$eval('.bean-card', e => e.length) === 1,
  await page.$$eval('.bean-card .name', e => e.map(x => x.textContent.trim())));
check('photo downloaded', isRed(await cardColor()), await cardColor());

/* ---- 2. the other device re-shoots the bag ------------------------- */
// same storage path, new version stamp — this is what our sync writes
await t.upload('norm', 'x.jpg', BLUE);
await t.rows('norm', 'beans', [{ ...bean, image_url: `${path}?v=two` }]);

await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(4000);
check('re-shot photo replaces the cached one', isBlue(await cardColor()), await cardColor());

/* ---- 3. a member opts into sharing, with older rows ---------------- */
await debShares(true);

await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(4000);
await page.click('[data-sc="all"]').catch(() => {});
await page.waitForTimeout(1500);

const names = await page.$$eval('.bean-card .name', els => els.map(e => e.textContent.trim()));
check('a late sharer\'s older entries still arrive', names.includes('Deb’s Sidamo'), names);

/* ---- 4. sharing switched back off --------------------------------- */
await debShares(false);

await page.reload({ waitUntil: 'load' });
/* Wait for the sync rather than a fixed time: with other tests' sharers on
   the same stack, one launch sync can take longer than any fixed pause. */
let after = [];
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(1000);
  after = await page.$$eval('.bean-card .name', els => els.map(e => e.textContent.trim()));
  if (!after.includes('Deb’s Sidamo')) break;
}
check('their entries are dropped when they stop sharing', !after.includes('Deb’s Sidamo'), after);

/* ---- 5. resuming the app re-syncs ---------------------------------- */
await page.waitForTimeout(16000);          // clear the resume throttle
const before = restGets;
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForTimeout(3000);
check('resuming triggers a sync', restGets > before, { before, after: restGets });

await t.done();
