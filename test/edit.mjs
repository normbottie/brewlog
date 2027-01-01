/* The bag editor with sample data: the photo variants are offered, the old
   backdrop picker is gone, and nothing throws. Screenshots go to test/shots/. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const OUT = 'test/shots';
fs.mkdirSync(OUT, { recursive: true });

const t = await stack('edit');
const { check } = t;
const { page } = await t.device('norm', { hash: '#/beans', share: false, context: { deviceScaleFactor: 2 } });
await t.store(page, async (s) => { const { seedDemoData } = await import('/js/seed.js'); await seedDemoData(); await s.sync(); });
await t.go(page, '#/beans', 1500);
const id = await page.$eval('[data-go^="#/bean/"]', el => el.dataset.go.split('/').pop());

await t.go(page, `#/bean/${id}/edit`, 2500);
const variants = await page.$$eval('[data-v]', els => els.map(e => e.dataset.v));
check('the photo variants are offered', variants.includes('plain'), variants);
await page.screenshot({ path: `${OUT}/edit-before.png` });
check('no backdrop picker', (await page.$$('[data-bd]')).length === 0, 'shown');

await page.waitForTimeout(2500);
const thumbs = await page.$$eval('[data-v] img', els => els.length);
check('the variants fill in with pictures', thumbs > 0, thumbs);
await page.screenshot({ path: `${OUT}/edit-after.png` });

await t.done();
