/* The feed's order toggle: Latest (newest posts first) or Timeline (when things happened). */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

fs.mkdirSync('test/shots', { recursive: true });
const t = await stack('feedorder');
const { check } = t;
const { page } = await t.device('fo', { hash: '#/feed', context: { deviceScaleFactor: 2 } });
await t.go(page, '#/feed', 1500);
const labels = await page.$$eval('.feed-order button', b => b.map(x => x.textContent.trim()));
check('the toggle reads Latest | Timeline', labels.join('|') === 'Latest|Timeline', labels);
await page.click('.feed-order [data-o="happened"]');
await page.waitForTimeout(300);
check('Timeline can be chosen', await page.$eval('.feed-order [data-o="happened"]', b => b.getAttribute('aria-pressed')) === 'true');
await page.screenshot({ path: 'test/shots/feedorder.png', clip: { x: 0, y: 0, width: 414, height: 260 } });
await t.done();
