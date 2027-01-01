/* Searching for a café you have already logged.
   The bug this pins: iOS smart punctuation saves "Sweet Caroline’s" with a
   curly apostrophe, and typing a straight one found nothing. Both sides are
   folded now, and the list reacts on every keystroke.
   The matching itself is tested without a browser in test/searchfold.mjs. */
import { stack } from './lib/stack.mjs';

const t = await stack('search');
const { page } = await t.device('norm', { setup: true });
await t.store(page, async (s) => {
  for (const name of ['Sweet Caroline’s', 'Abraço', 'Sey Coffee']) {
    const c = s.blankCafe(); c.name = name; c.address = '1 Test St'; c.lat = 40.7; c.lng = -74; c.verdict = 'up';
    await s.saveCafe(c);
  }
});
await t.go(page, '#/cafes', 2000);

const names = () => page.$$eval('.cafe-row .nm', els => els.map(e => e.textContent.trim()));
const all = await names();
t.check('all three are listed to begin with', all.length === 3, all);

const box = page.locator('[data-q]');
const seen = [];
for (const chunk of ['Sw', 'eet Car', "oline's"]) {
  await box.pressSequentially(chunk, { delay: 20 });
  await page.waitForTimeout(150);
  seen.push(await names());
}
t.check('results narrow while typing, before any Enter', seen[0].length === 1 && seen[0][0].startsWith('Sweet'), seen[0]);
t.check('a straight apostrophe keeps the match', seen[2].length === 1 && seen[2][0].startsWith('Sweet'), seen[2]);
await box.fill('sweet carolines'); await page.waitForTimeout(150);
t.check('so does dropping the apostrophe', (await names()).length === 1, await names());
await box.fill('abraco'); await page.waitForTimeout(150);
const acc = await names();
t.check('an unaccented query finds the accented café', acc.length === 1 && acc[0] === 'Abraço', acc);
await box.fill(''); await page.waitForTimeout(150);
t.check('clearing the box brings everyone back', (await names()).length === 3, await names());
await t.done();
