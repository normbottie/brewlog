/* A screenshot tour of every main screen on an iPhone-sized touch screen,
   with sample data. It checks only that each screen renders without an
   error; the pictures land in test/shots/ for looking at. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const OUT = 'test/shots';
fs.mkdirSync(OUT, { recursive: true });

const t = await stack('shots');
const { check } = t;
const { page } = await t.device('norm', { hash: '#/beans', share: false, context: {
  deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
} });

async function shot(name, ms = 900) {
  await page.waitForTimeout(ms);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  check(`${name} renders`, (await page.$$('#app *')).length > 0, 'blank');
}

await shot('01-empty-beans');
await t.go(page, '#/settings', 900);
await shot('02-settings');
await t.store(page, async (s) => { const { seedDemoData } = await import('/js/seed.js'); await seedDemoData(); await s.sync(); });

await t.go(page, '#/feed', 1500);
await shot('03-feed', 1500);
await t.go(page, '#/beans', 1500);
await shot('04-beans-list', 1000);

const firstId = await page.$eval('[data-go^="#/bean/"]', el => el.dataset.go);
await t.go(page, firstId, 1600);
await shot('05-bean-detail', 600);
await page.evaluate(() => window.scrollTo(0, 700));
await shot('06-bean-detail-lower', 700);

await t.go(page, '#/new', 1200);
await shot('07-new-bean');
await page.evaluate(() => window.scrollTo(0, 1100));
await shot('08-new-bean-lower', 500);

await t.go(page, '#/cafes', 2500);
await shot('09-cafes', 1000);
const cafeId = await page.$eval('[data-go^="#/cafe/"]', el => el.dataset.go);
await t.go(page, cafeId, 2000);
await shot('10-cafe-detail', 500);

await t.go(page, '#/settings', 900);
await shot('11-settings-full');

await t.done();
