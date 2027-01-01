/* First-run setup, and the bean-card top alignment.

   The card check belongs here because both symptoms had the same trigger:
   a shared entry makes its card taller, the grid stretches the rest of the
   row to match, and a <button> centres its content box — so every other
   card pushed its photo down and showed a band of card chrome above it. */
import { stack } from './lib/stack.mjs';

const t = await stack('onboard');
const { check } = t;
const profile = async () => (await t.api('norm', 'GET', '/rest/v1/profiles')).body?.find(p => p.user_id === ME);
const ME = await t.idOf('norm');

/* ---- 1. a brand-new account is asked to set up ---------------------- */
let { ctx, page } = await t.device('norm', { setup: false });
await t.go(page, '#/beans', 3000);

check('setup is shown before the app', !!(await page.$('[data-done]')), await page.title());
check('the tab bar is hidden during setup',
  await page.$eval('#tabbar', e => e.hidden) === true, 'visible');
check('name is pre-filled from the email',
  await page.$eval('[data-name]', e => e.value) === 'Norm Onboard',   // norm.onboard@example.com
  await page.$eval('[data-name]', e => e.value));
check('sharing starts off — opting in has to be deliberate',
  await page.$eval('[data-share]', e => e.checked) === false, 'checked');

// an empty name is refused rather than saved as blank
await page.fill('[data-name]', '   ');
await page.click('[data-done]');
await page.waitForTimeout(700);
check('an empty name is refused',
  /Pick a name/.test(await page.$eval('[data-status]', e => e.textContent)),
  await page.$eval('[data-status]', e => e.textContent));
check('still on setup after the refusal', !!(await page.$('[data-done]')), 'left setup');

await page.fill('[data-name]', 'Norm');
await page.click('[data-share]');
await page.click('[data-done]');
await page.waitForTimeout(3000);

check('setup hands off to the feed, the home screen',
  !(await page.$('[data-done]')) && /#\/feed/.test(page.url()), page.url());
const saved = await profile();
check('the profile was saved', saved?.display_name === 'Norm' && !!saved?.share_log, saved);

// Back must not return to setup
await page.goBack();
await page.waitForTimeout(1200);
check('Back does not return to setup', !(await page.$('[data-done]')), page.url());


/* ---- 2. it does not appear again ------------------------------------ */
// a second device for the same account: the server remembers the setup
({ ctx, page } = await t.device('norm', { setup: false }));
await t.go(page, '#/beans', 3000);
check('a returning account skips setup', !(await page.$('[data-done]')), 'setup shown again');
check('the app is usable', await page.$eval('#tabbar', e => e.hidden) === false, 'tabbar hidden');

/* ---- 3. bean cards line up, shared or not -------------------------- */
const bean = (id, user_id, name, extra = {}) => ({
  id, name, roaster: 'R', origin: 'Kenya', brew_method: 'Espresso',
  flavor_notes: [], ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 4, notes: '', image_url: '', deleted: false,
  created_at: '2026-0' + id.slice(-1) + '-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z', ...extra,
});
// the shared card is the tall one: it carries an owner badge the others lack
await t.device('micah', { name: 'Micah', share: true });
await t.rows('micah', 'beans', [bean('ob-bean-1', null, 'Shared one')]);
await t.rows('norm', 'beans', [bean('ob-bean-2', null, 'Mine two'),
  bean('ob-bean-3', null, 'Mine three'), bean('ob-bean-4', null, 'Mine four')]);

({ ctx, page } = await t.device('norm', { setup: false }));
await t.go(page, '#/beans', 3500);
await page.click('[data-sc="all"]').catch(() => {});
await page.waitForTimeout(1500);

const ours = ['Shared one', 'Mine two', 'Mine three', 'Mine four'];
const geom = (await page.$$eval('.bean-card', cards => cards.map(c => {
  const img = c.querySelector('img.shot');
  return {
    name: c.querySelector('.name')?.textContent.trim(),
    gap: Math.round(img.getBoundingClientRect().top - c.getBoundingClientRect().top),
  };
}))).filter(g => ours.includes(g.name));   // other tests' members share too
check('cards were rendered', geom.length === 4, geom);
// 1px of border is expected; anything more is card chrome showing above the photo
check('no card shows a band above its photo', geom.every(g => g.gap <= 2), geom);
check('every photo starts at the same offset',
  new Set(geom.map(g => g.gap)).size === 1, geom);

await t.done();
