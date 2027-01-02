/* A notification opens a post this phone hasn't synced yet. It fetches
   before deciding the post is gone, and shows it when it arrives; a post
   that really is gone still says so. */
import { stack } from './lib/stack.mjs';

const t = await stack('postlink');
const { check } = t;
const { page } = await t.device('pl', { hash: '#/feed' });
await t.go(page, '#/feed', 1500);

// made on the server only (as if from Bianca, or another phone)
await t.rows('pl', 'beans', [{ id: 'pl-new', name: 'Fresh From Bianca', roaster: 'R', created_at: new Date().toISOString() }]);
await page.evaluate(() => { location.hash = '#/post/bean%3Apl-new'; });
let saw = '';
for (let i = 0; i < 40; i++) {
  saw = await page.evaluate(() => document.querySelector('#app').innerText);
  if (saw.includes('Fresh From Bianca')) break;
  await page.waitForTimeout(250);
}
check('the post shows once it arrives, not “Post not found”', saw.includes('Fresh From Bianca'), saw.slice(0, 200));

await page.evaluate(() => { location.hash = '#/post/bean%3Apl-never'; });
await page.waitForTimeout(4000);
const gone = await page.evaluate(() => document.querySelector('#app').innerText);
check('a post that isn’t there still says so', gone.includes('Post not found'), gone.slice(0, 200));

await t.done();
