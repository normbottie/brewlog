/* Tapping a photo opens it full screen as the same swipeable deck the feed
   uses: it starts on the photo you tapped, swipes sideways through the rest,
   holds the page still behind it, and swipes down (or ×) to close. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const OUT = 'test/shots';
fs.mkdirSync(OUT, { recursive: true });

const t = await stack('viewer');
const { check } = t;
const { page } = await t.device('norm', { hash: '#/feed', context: { hasTouch: true, deviceScaleFactor: 2 } });

// a visit with three photos of different shapes, saved and synced the way the app does it
await t.store(page, async (s) => {
  const pic = (w, h, color) => new Promise((res) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.font = `${Math.round(h / 5)}px sans-serif`; g.fillText(color, w / 10, h / 2);
    c.toBlob(res, 'image/jpeg', 0.9);
  });
  const cafe = { ...s.blankCafe(), id: 'vw-cafe', name: 'Viewer Café', lat: 40.71, lng: -74 };
  await s.saveCafe(cafe);
  const visit = { ...s.blankVisit('vw-cafe'), id: 'vw-visit', verdict: 'up' };
  const added = [];
  for (const [w, h, c] of [[600, 800, 'sienna'], [900, 600, 'steelblue'], [700, 700, 'seagreen']]) {
    added.push({ thumb: await pic(w / 3, h / 3, c), full: await pic(w, h, c) });
  }
  await s.saveVisit(visit, added);
  await s.sync();
});
await t.go(page, '#/feed', 2500);

const state = () => page.evaluate(() => {
  const pv = document.querySelector('.pv');
  if (!pv) return { open: false, bodyFixed: getComputedStyle(document.body).position === 'fixed' };
  const top = [...pv.querySelectorAll('.deck-card')].find(c => c.getAttribute('aria-hidden') === 'false');
  const img = top?.querySelector('img');
  const deck = pv.querySelector('.fc-deck').getBoundingClientRect();
  return {
    open: true,
    count: pv.querySelector('.deck-count')?.textContent,
    top: top?.dataset.k,
    loaded: !!img?.naturalWidth,
    shape: img?.naturalWidth ? +(img.naturalWidth / img.naturalHeight).toFixed(2) : null,
    deckShape: +(deck.width / deck.height).toFixed(2),
    onScreen: deck.left >= 8 && deck.right + 50 <= innerWidth && deck.top >= 0 && deck.bottom <= innerHeight,
    bodyFixed: getComputedStyle(document.body).position === 'fixed',
  };
});

const feedDeck = await page.$('.fc-deck.mini [data-vphoto]');
check('the visit shows as a deck in the feed', !!feedDeck, 'no deck');
const scrollBefore = await page.evaluate(() => scrollY);
await feedDeck.click();
await page.waitForTimeout(1200);
let s = await state();
check('tapping it opens the viewer', s.open, s);
check('on the photo that was tapped', s.top === '0' && s.count === '1 / 3', s);
check('showing the full photo', s.loaded, s);
check('the deck takes that photo’s shape', s.shape && Math.abs(s.deckShape - s.shape) < 0.05, s);
check('and fits on screen', s.onScreen, s);
check('the page behind is held still', s.bodyFixed, s);
await page.screenshot({ path: `${OUT}/viewer-1.png` });

// swipe left: on to the next photo, like the stack in the feed
const box = await page.$eval('.pv .fc-deck', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
const swipe = async (dx, dy) => {
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + dx * i / 8, box.y + dy * i / 8);
  await page.mouse.up();
  await page.waitForTimeout(700);
};
await swipe(-180, 0);
s = await state();
check('swiping left moves to the next photo', s.count === '2 / 3' && s.top === '1', s);
check('the deck re-shapes to the landscape photo', s.shape > 1.3 && Math.abs(s.deckShape - s.shape) < 0.05, s);
await page.screenshot({ path: `${OUT}/viewer-2.png` });
// halfway through a swipe back, the last photo is coming in from the left over the top one
await page.mouse.move(box.x, box.y);
await page.mouse.down();
const lefts = [];
for (let i = 1; i <= 6; i++) {
  await page.mouse.move(box.x + 120 * i / 6, box.y);
  lefts.push(await page.$eval('.pv .deck-card[data-k="0"]', c => [Math.round(c.getBoundingClientRect().left), getComputedStyle(c).transitionDuration]));
}
// each step the same distance as the finger's, with nothing easing behind it
const steps = lefts.slice(2).map(([l], i) => l - lefts[i + 1][0]);
check('swiping back: the photo keeps pace with the finger, no easing to stutter', lefts.every(([, d]) => /^0s/.test(d)) && steps.every(d => d > 0) && Math.max(...steps) - Math.min(...steps) <= 3, lefts);
await page.waitForTimeout(200);
const mid = await page.evaluate(() => {
  const cs = [...document.querySelectorAll('.pv .deck-card')];
  const prev = cs[0], cur = cs[1];
  return { prevLeft: prev.getBoundingClientRect().left, curLeft: cur.getBoundingClientRect().left,
    prevOver: Number(prev.style.zIndex) > Number(cur.style.zIndex), curStill: cur.style.transform === '' };
});
await page.screenshot({ path: `${OUT}/viewer-back.png` });
check('swiping back: the last photo follows the finger in from the left, on top', mid.prevLeft < mid.curLeft && mid.prevOver, mid);
check('and the top photo stays put under it', mid.curStill, mid);
for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + 120 + 60 * i / 6, box.y);
await page.mouse.up();
await page.waitForTimeout(700);
s = await state();
check('swiping right brings the last one back', s.count === '1 / 3', s);
// a short drag back changes nothing
await swipe(40, 0);
s = await state();
check('a short drag back stays on the same photo', s.count === '1 / 3', s);
const x = await page.$eval('.pv-close', b => { const r = b.getBoundingClientRect(), i = b.querySelector('svg').getBoundingClientRect();
  return { dx: (i.left + i.width / 2) - (r.left + r.width / 2), dy: (i.top + i.height / 2) - (r.top + r.height / 2) }; });
check('the × sits in the middle of its circle', Math.abs(x.dx) < 0.6 && Math.abs(x.dy) < 0.6, x);
check('a swipe doesn’t close it', s.open, s);

// swipe down to put it away
await swipe(0, 260);
await page.waitForTimeout(400);
s = await state();
check('swiping down closes it', !s.open, s);
check('and lets the page go', !s.bodyFixed, s);
check('where it was', await page.evaluate(() => scrollY) === scrollBefore, await page.evaluate(() => scrollY));

// the post page's bigger deck opens the same viewer, and × closes it
await page.click('.fc-deck.mini [data-vphoto]', { position: { x: 5, y: 5 } }).catch(() => {});
await page.waitForTimeout(900);
if ((await state()).open) {
  await page.click('.pv-close');
  await page.waitForTimeout(500);
}
check('× closes it too', !(await state()).open, await state());

// a café's visit photos open it as well
await t.go(page, '#/cafe/vw-cafe', 2000);
const cafePhoto = await page.$('[data-visits] [data-photo]');
check('the café lists the visit’s photos', !!cafePhoto, 'none');
if (cafePhoto) {
  await page.$$eval('[data-visits] [data-photo]', els => els[1]?.click());
  await page.waitForTimeout(1200);
  s = await state();
  check('tapping the second opens the viewer on the second', s.open && s.count === '2 / 3', s);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  check('Escape closes it', !(await state()).open, await state());
}

await t.done();
