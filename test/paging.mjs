/* Paging between bags. */
import { stack } from './lib/stack.mjs';

const t = await stack('paging');
const { check } = t;

const bean = (i, name) => ({
  id: 'pg-b' + i, name, roaster: 'R', origin: 'Kenya',
  brew_method: 'Espresso', flavor_notes: [],
  ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 4, notes: '', image_url: '', deleted: false,
  // newest first, so the list order is b3, b2, b1
  created_at: `2026-0${i}-01T00:00:00.000Z`, updated_at: '2026-01-01T00:00:00.000Z',
});

const server = {
  beans: [bean(1, 'Alpha'), bean(2, 'Beta'), bean(3, 'Gamma')],
};

async function open(hash, who = 'norm', beans = server.beans) {
  await t.rows(who, 'beans', beans);
  return t.device(who, { hash, share: false });
}

/* ---- paging through bags ------------------------------------------- */
let { ctx, page } = await open('#/bean/pg-b3');
const title = () => page.$eval('.bean-head h2', e => e.textContent.trim());
const pos = () => page.$eval('.pager-pos', e => e.textContent.trim()).catch(() => '');

check('the pager shows where you are', (await pos()) === '1 of 3', await pos());

await page.click('[data-next]');
await page.waitForTimeout(1500);
check('next moves along the list', (await title()) === 'Beta', await title());
check('and the position follows', (await pos()) === '2 of 3', await pos());

await page.click('[data-next]');
await page.waitForTimeout(1500);
check('next again', (await title()) === 'Alpha', await title());

// the whole point of "cycle": the end wraps to the start
await page.click('[data-next]');
await page.waitForTimeout(1500);
check('next from the last wraps to the first', (await title()) === 'Gamma', await title());

await page.click('[data-prev]');
await page.waitForTimeout(1500);
check('previous from the first wraps to the last', (await title()) === 'Alpha', await title());

await page.keyboard.press('ArrowRight');
await page.waitForTimeout(1500);
check('the arrow keys work too', (await title()) === 'Gamma', await title());

/* Paging replaces rather than pushes, so Back returns to the list instead
   of retracing every bag you flicked through. */
await page.goBack();
await page.waitForTimeout(1500);
check('Back leaves the bags, not one step along them',
  !/#\/bean\//.test(page.url()), page.url());

/* ---- a single bag has nothing to page through ---------------------- */
({ ctx, page } = await open('#/bean/pg-b9', 'solo', [{ ...bean(1, 'Only One'), id: 'pg-b9' }]));
check('no pager when there is only one bag', !(await page.$('.pager-pos')) && !(await page.$('.pager-btn')), 'pager shown');

/* Pin clustering on the café map lives in test/cluster.mjs now: the map is
   Google's, which this stack can't load, and the clustering is plain math. */

await t.done();
