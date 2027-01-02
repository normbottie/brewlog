/* On a home-screen install, iOS sometimes leaves the fixed tab bar part-way
   up the screen. Once scrolling stops the app puts it back on the bottom
   edge, whatever it takes. Here a stylesheet stands in for iOS, holding the
   bar 300px up, where hiding and re-showing it can't help. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const OUT = 'test/shots';
fs.mkdirSync(OUT, { recursive: true });

const t = await stack('tabbarfix');
const { check } = t;

// pretend to be installed to the Home Screen
const init = `(() => { const mm = window.matchMedia.bind(window);
  window.matchMedia = (q) => /display-mode:\\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q); })()`;
const { page } = await t.device('tb', { hash: '#/feed', init, viewport: { width: 390, height: 844 } });
await t.go(page, '#/beans', 1500);
await page.addStyleTag({ content: '#app { min-height: 3000px !important; }' });   // room to scroll, whatever's on the page

// how far the bar sits from where its own `bottom` puts it
const gap = () => page.evaluate(() => { const tb = document.getElementById('tabbar');
  return Math.round(innerHeight - parseFloat(getComputedStyle(tb).bottom) - tb.getBoundingClientRect().bottom); });
check('the bar starts on the bottom edge', Math.abs(await gap()) < 2);
await page.addStyleTag({ content: '#tabbar { margin-bottom: 300px !important; }' });
check('stuck 300px up', Math.abs((await gap()) - 300) < 2);
await page.mouse.move(200, 300);
await page.mouse.wheel(0, 400);
await page.waitForTimeout(700);
check('the page scrolled', await page.evaluate(() => scrollY) > 0);
check(`back on the bottom edge once scrolling stops (gap ${await gap()})`, Math.abs(await gap()) < 2);
await page.screenshot({ path: `${OUT}/tabbarfix.png` });

await page.evaluate(() => document.querySelectorAll('style').forEach(s => { if (s.textContent.includes('300px')) s.remove(); }));
await page.mouse.wheel(0, -200);
await page.waitForTimeout(700);
check(`and the shift goes once iOS has it right again (gap ${await gap()})`, Math.abs(await gap()) < 2);

await t.done();
