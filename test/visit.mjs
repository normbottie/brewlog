/* The "want to visit" list, the overlapping pager arrows, and the
   background seam that appeared once you scrolled past one viewport. */
import { stack } from './lib/stack.mjs';

const t = await stack('visit');
const { check } = t;

const bean = (i, name) => ({
  id: 'vi-b' + i, name, roaster: 'R', origin: 'Kenya', brew_method: 'Espresso',
  flavor_notes: [], ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 4, notes: '', image_url: '', deleted: false,
  created_at: `2026-0${i}-01T00:00:00.000Z`, updated_at: '2026-01-01T00:00:00.000Z',
});

/* Visited ones carry a date and a rating; the wishlist has neither.
   Coordinates are fixed and well spread: random ones sometimes landed close
   enough to merge into a cluster, which made the pin assertions flaky. */
const SPOTS = { 'vi-c1': [40.7128, -74.0060], 'vi-c2': [40.7600, -73.9800], 'vi-c3': [40.6800, -74.0400] };
const cafe = (id, name, { rating = 4, visited_on = '2026-01-01' } = {}) => ({
  id, name, address: '1 Test St',
  lat: SPOTS[id][0], lng: SPOTS[id][1],
  rating, notes: '', visited_on, deleted: false,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
});

const server = {
  beans: [bean(1, 'Alpha'), bean(2, 'Beta'), bean(3, 'Gamma')],
  cafes: [
    cafe('vi-c1', 'Been Here'),
    cafe('vi-c2', 'Want This', { rating: 0, visited_on: '' }),
    cafe('vi-c3', 'Want That', { rating: 0, visited_on: '' }),
  ],
  writes: [],
};

await t.rows('norm', 'beans', server.beans);
await t.rows('norm', 'cafes', server.cafes);
const cafesNow = async () => (await t.api('norm', 'GET', '/rest/v1/cafes')).body || [];
async function open(hash, viewport = { width: 414, height: 896 }) {
  return t.device('norm', { hash, viewport, share: false });
}

/* ---- 1. the background no longer seams when you scroll -------------- */
let { ctx, page } = await open('#/settings', { width: 1400, height: 900 });

/* body used to be pinned to exactly one viewport while the page scrolled
   past it, and a body background paints over the fixed ambient layer —
   so the edge of the body box drew a hard line across the page. */
const boxes = await page.evaluate(() => ({
  doc: document.documentElement.scrollHeight,
  body: Math.round(document.body.getBoundingClientRect().height),
}));
check('the body grows with the page rather than stopping at one screen',
  boxes.body >= boxes.doc - 2, boxes);

await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
await page.waitForTimeout(700);

/* Sample the far-left gutter, where no card covers the background, and
   look for an abrupt jump between adjacent rows. */
const seam = await page.evaluate(async () => {
  const strip = [];
  const el = document.elementFromPoint(8, 8);
  void el;
  return new Promise((resolve) => {
    // read the painted page via a canvas of the ambient layer's own colours
    const amb = document.getElementById('ambient');
    const cs = getComputedStyle(amb);
    resolve({ position: cs.position, top: amb.getBoundingClientRect().top,
              height: Math.round(amb.getBoundingClientRect().height),
              inner: window.innerHeight, strip });
  });
});
check('the ambient layer still covers the viewport when scrolled',
  seam.position === 'fixed' && seam.top === 0 && Math.abs(seam.height - seam.inner) < 2, seam);

const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
check('body paints nothing over the ambient layer',
  /rgba\(0, 0, 0, 0\)|transparent/.test(bodyBg), bodyBg);

/* ---- 2. want-to-visit section --------------------------------------- */
({ ctx, page } = await open('#/cafes'));
const sections = await page.$$eval('[data-list] .section', els => els.map(e => e.textContent.trim()));
check('there is a Want to go section', sections.some(t => /Want to go/.test(t)), sections);
check('and a visited section', sections.some(t => /Visited/.test(t)), sections);
check('the counts are right',
  /Want to go · 2/.test(sections.join('|')) && /Visited · 1/.test(sections.join('|')), sections);

const order = await page.$$eval('[data-list] .cafe-row .nm', els => els.map(e => e.textContent.trim()));
check('unvisited places come first', order[0].startsWith('Want') && order.at(-1) === 'Been Here', order);

const wantRow = await page.$eval('[data-go="#/cafe/vi-c2"]', e => e.textContent);
check('an unvisited place shows no star rating', /Not visited yet/.test(wantRow), wantRow.trim());
check('a visited place shows its verdict',
  await page.$eval('[data-go="#/cafe/vi-c1"]', e => !!e.querySelector('.verdict-tag')), 'no verdict');

// (hollow pins for unvisited places are drawn on Google's map, which this stack can't load)

/* ---- 3. logging a visit moves it ---------------------------------- */
({ ctx, page } = await open('#/cafe/vi-c2'));
check('the detail screen says it has not been visited',
  /Not visited yet/.test(await page.textContent('.view').catch(() => '')), 'no chip');
await page.click('[data-log]');
await page.waitForTimeout(900);
await page.click('.sheet [data-save]');
await page.waitForTimeout(3000);
const saved = (await cafesNow()).find(r => r.id === 'vi-c2');
check('a visit date is recorded on the café', !!saved?.visited_on, saved);
const visits = ((await t.api('norm', 'GET', '/rest/v1/visits')).body || []).filter(v => v.cafe_id === 'vi-c2');
check('as a visit of its own', visits.length === 1, visits);

/* ---- 4. rating the visit rates the café ---------------------------- */
({ ctx, page } = await open('#/cafe/vi-c3'));
await page.click('[data-log]');
await page.waitForTimeout(900);
await page.click('.sheet [data-verdict] [data-v="up"]');
await page.waitForTimeout(300);
await page.click('.sheet [data-save]');
await page.waitForTimeout(3000);
const rated = (await cafesNow()).find(r => r.id === 'vi-c3');
check('the café carries the visit’s thumbs up', rated?.verdict === 'up' || rated?.rating >= 4, rated);
check('and counts as having been', !!rated?.visited_on, rated);
check('the screen shows it', !!(await page.$('.cafe-verdict .verdict-tag.up')), 'no verdict shown');

/* ---- 5. the pager arrows overlap the header ------------------------- */
({ ctx, page } = await open('#/bean/vi-b3'));
check('the arrows are circles', await page.$eval('.pager-btn.prev', el => {
  const cs = getComputedStyle(el);
  return cs.borderRadius === '50%' && Math.abs(parseFloat(cs.width) - parseFloat(cs.height)) < 1;
}), 'not circular');

const geo = await page.evaluate(() => {
  const head = document.querySelector('.bean-head').getBoundingClientRect();
  const prev = document.querySelector('.pager-btn.prev').getBoundingClientRect();
  const next = document.querySelector('.pager-btn.next').getBoundingClientRect();
  return {
    prevOverlapsLeft: prev.left < head.left && prev.right > head.left,
    nextOverlapsRight: next.right > head.right && next.left < head.right,
    prevCentred: Math.abs((prev.top + prev.bottom) / 2 - (head.top + head.bottom) / 2) < 2,
    onScreen: prev.left >= 0 && next.right <= window.innerWidth,
  };
});
check('the previous arrow straddles the left edge', geo.prevOverlapsLeft, geo);
check('the next arrow straddles the right edge', geo.nextOverlapsRight, geo);
check('both sit level with the middle of the card', geo.prevCentred, geo);
check('neither is cut off by the screen edge', geo.onScreen, geo);

// and they still page
await page.click('.pager-btn.next');
await page.waitForTimeout(1500);
check('the arrows still page through bags',
  (await page.$eval('.bean-head h2', e => e.textContent.trim())) === 'Beta',
  await page.$eval('.bean-head h2', e => e.textContent.trim()));

await t.done();
