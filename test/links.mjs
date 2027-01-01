/* Bean ↔ café linking, roaster pages, and the share card.

   Everything here is derived rather than stored — a café's bean list, a
   roaster's averages — so the risk is that a link silently points nowhere.
   These checks follow each link in both directions. */
import { stack } from './lib/stack.mjs';


const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC', 'base64');


const t = await stack('links');
const { check } = t;
const ME = await t.idOf('norm');

const iso = (d) => new Date(d).toISOString();
const CAFE = {
  id: 'ln-cafe-sey', user_id: ME, name: 'Sey Coffee', address: '18 Grattan St, Brooklyn',
  lat: 40.7069, lng: -73.9339, rating: 5, notes: 'Bright room.', visited_on: '2026-06-01',
  deleted: false, created_at: iso('2026-01-01'), updated_at: iso('2026-01-01'),
};
const OTHER_CAFE = {
  ...CAFE, id: 'ln-cafe-other', name: 'Abraço', address: '81 E 7th St', rating: 4,
};

const bean = (id, over) => ({
  id, user_id: ME, name: 'Bean ' + id, roaster: 'Onyx Coffee Lab', origin: 'Kenya',
  region: 'Kirinyaga', process: 'Washed', varietal: 'SL28', roast_level: 'Light',
  roast_date: '2026-05-01', price: '24.00', weight_g: '250', brew_method: 'V60',
  grind: '22g in', cafe_id: CAFE.id, flavor_notes: ['blackcurrant', 'grapefruit'],
  ratings: { aromatics: 4, acidity: 5, sweetness: 4, aftertaste: 5, body: 3 },
  overall: 5, notes: 'Bright.', image_url: '', deleted: false,
  created_at: iso('2026-02-01'), updated_at: iso('2026-02-01'), ...over,
});

const BEANS = [
  bean('ln-bean-a', { name: 'Kirinyaga AB', overall: 5 }),
  bean('ln-bean-b', { name: 'Gatomboya', overall: 3, created_at: iso('2026-01-15') }),
  // same roaster, spelled differently and bought somewhere else
  bean('ln-bean-c', {
    name: 'Geometry', roaster: '  onyx coffee lab ', cafe_id: OTHER_CAFE.id,
    overall: 0, origin: 'Ethiopia', process: 'Natural', created_at: iso('2026-01-10'),
  }),
  // a different roaster entirely — must not leak into the roaster page
  bean('ln-bean-d', { name: 'Monarch', roaster: 'Counter Culture', cafe_id: '', overall: 4 }),
];

const server = {
  beans: BEANS,
  cafes: [CAFE, OTHER_CAFE],
  profiles: [{ user_id: ME, display_name: 'Norm', share_log: false, created_at: iso('2026-01-01'), updated_at: iso('2026-01-01') }],
  settings: [],
  upserts: [],
};


await t.rows('norm', 'cafes', server.cafes);
await t.rows('norm', 'beans', server.beans);
// the roaster page counts thumbs on brews now, not the old bag score
const brewOf = (id, bean_id, verdict) => ({ id, bean_id, brewed_on: '2026-05-10', method: 'V60', verdict,
  created_at: iso('2026-05-10'), updated_at: iso('2026-05-10') });
await t.rows('norm', 'brews', [brewOf('ln-brew-1', 'ln-bean-a', 'up'), brewOf('ln-brew-2', 'ln-bean-b', 'up'),
  brewOf('ln-brew-3', 'ln-bean-b', 'down'), brewOf('ln-brew-4', 'ln-bean-d', 'up')]);
const { page, errs } = await t.device('norm', { share: false });

const go = async (hash) => {
  await page.goto(t.BASE + hash, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
};

/* ---- bean → café --------------------------------------------------- */

await go('#/bean/ln-bean-a');
const cafeLink = await page.$('a.cafe-row[href="#/cafe/ln-cafe-sey"]');
check('a bean shows the café it came from', !!cafeLink,
  await page.$$eval('a.cafe-row', els => els.map(e => e.getAttribute('href'))));

await page.click('a.cafe-row[href="#/cafe/ln-cafe-sey"]');
await page.waitForTimeout(2200);
check('following it lands on the café', page.url().includes('#/cafe/ln-cafe-sey'), page.url());

/* ---- café → beans -------------------------------------------------- */

const listed = await page.$$eval('[data-beans] a.cafe-row', els => els.map(e => e.getAttribute('href')));
check('the café lists both bags bought there',
  listed.includes('#/bean/ln-bean-a') && listed.includes('#/bean/ln-bean-b'), listed);
check('and not the bag bought elsewhere', !listed.includes('#/bean/ln-bean-c'), listed);

await go('#/cafe/ln-cafe-other');
const other = await page.$$eval('[data-beans] a.cafe-row', els => els.map(e => e.getAttribute('href')));
check('a different café lists only its own', other.length === 1 && other[0] === '#/bean/ln-bean-c', other);

/* ---- the link survives a round trip through the editor ------------- */

await go('#/bean/ln-bean-a/edit');
const picked = await page.$eval('[data-f="cafe_id"]', el => el.value).catch(() => 'no picker');
check('the editor pre-selects the linked café', picked === CAFE.id, picked);

await page.selectOption('[data-f="cafe_id"]', OTHER_CAFE.id);
await page.click('[data-save]');
await page.waitForTimeout(3000);
check('changing it re-points the bean',
  !!(await page.$(`a.cafe-row[href="#/cafe/${OTHER_CAFE.id}"]`)),
  await page.$$eval('a.cafe-row', els => els.map(e => e.getAttribute('href'))));

const mine = async () => (await t.api('norm', 'GET', '/rest/v1/beans')).body || [];
const pushedBean = (await mine()).find(r => r.id === 'ln-bean-a');
check('and the new café id syncs', pushedBean?.cafe_id === OTHER_CAFE.id, pushedBean?.cafe_id);

/* An unlinked bean must push null, not "" — the column is text now, but an
   empty string is not "no café" and would read back as a dangling link. */
await go('#/bean/ln-bean-d/edit');
await page.click('[data-save]');
await page.waitForTimeout(3000);
const pushedD = (await mine()).find(r => r.id === 'ln-bean-d');
check('no café pushes as null', pushedD && pushedD.cafe_id === null, pushedD?.cafe_id);

/* ---- roaster page --------------------------------------------------
   The header was rebuilt in 9db8985 (portrait beside the facts, not a
   full-bleed hero), so the roaster link now lives in .head-meta. */

await go('#/bean/ln-bean-a');
const roasterHref = await page.$eval('.head-meta a.roaster', el => el.getAttribute('href')).catch(() => 'none');
check('the roaster name is a link', roasterHref === '#/roaster/onyx%20coffee%20lab', roasterHref);

await page.click('.head-meta a.roaster');
await page.waitForTimeout(2500);
const bags = await page.$$eval('a.cafe-row', els => els.map(e => e.getAttribute('href')));
check('the roaster page gathers every bag of theirs',
  ['#/bean/ln-bean-a', '#/bean/ln-bean-b', '#/bean/ln-bean-c'].every(h => bags.includes(h)), bags);
check('including one spelled differently', bags.includes('#/bean/ln-bean-c'), bags);
check('and nobody else’s', !bags.includes('#/bean/ln-bean-d'), bags);

const avg = await page.$eval('.stat-row .big', el => el.textContent.trim());
check('it counts the thumbs up on its own bags only', avg === '2', avg);   // a + b, not d

const heading = await page.$eval('.topbar h1', el => el.textContent.trim());
check('and it is titled with the spelling you used last', heading === 'Onyx Coffee Lab', heading);

await go('#/roaster/nobody%20at%20all');
check('an unknown roaster says so, rather than throwing',
  (await page.textContent('.empty h3').catch(() => '')).includes('Nothing from this roaster'),
  await page.textContent('.view').catch(() => 'no view'));

/* ---- share card ---------------------------------------------------- */

await go('#/bean/ln-bean-a');
await page.click('[data-card]');
await page.waitForTimeout(2500);
const cardSrc = await page.$eval('.sheet-body img', el => el.getAttribute('src')).catch(() => '');
check('the card sheet shows a rendered image', cardSrc.startsWith('blob:'), cardSrc.slice(0, 20));
const dl = await page.$eval('.sheet-body a[download]', el => el.getAttribute('download')).catch(() => '');
check('and offers it as a png download', /\.png$/.test(dl), dl);

const size = await page.evaluate(async () => {
  const src = document.querySelector('.sheet-body img').src;
  const blob = await (await fetch(src)).blob();
  const bmp = await createImageBitmap(blob);
  return { type: blob.type, w: bmp.width, h: bmp.height, bytes: blob.size };
});
check('the png is a 1080×1350 portrait',
  size.type === 'image/png' && size.w === 1080 && size.h === 1350, size);
check('and is not a blank canvas', size.bytes > 20000, size);

await t.done();
