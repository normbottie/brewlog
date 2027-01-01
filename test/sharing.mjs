/* A shared log on the real test stack: Deb's entries show in Everyone with
   her name and colour, drop out of Mine, and are read-only everywhere —
   in the page, in the store, and at the server. */
import { stack } from './lib/stack.mjs';

const t = await stack('sharing');
const { check } = t;
const scope = () => { try { localStorage.setItem('brewlog.scope.beans', '1'); localStorage.setItem('brewlog.scope.cafes', '1'); } catch {} };
const now = new Date().toISOString();

await t.device('deb', { name: 'Deb', share: true });
await t.rows('deb', 'beans', [{ id: 'sh-theirs', name: 'Their Ethiopia', roaster: 'Sey',
  ratings: { aromatics: 5, acidity: 4, sweetness: 4, aftertaste: 4, body: 2 }, overall: 5,
  flavor_notes: [], created_at: now, updated_at: now, deleted: false }]);
await t.rows('deb', 'cafes', [{ id: 'sh-cafe', name: 'Their Cafe', address: '1 Main St', lat: 40.7, lng: -73.9,
  rating: 4, notes: 'nice', created_at: now, updated_at: now, deleted: false }]);
await t.rows('norm', 'beans', [{ id: 'sh-mine', name: 'My Kenya', roaster: 'Onyx',
  ratings: { aromatics: 4, acidity: 4, sweetness: 3, aftertaste: 3, body: 3 }, overall: 4,
  flavor_notes: [], created_at: now, updated_at: now, deleted: false }]);

const { page } = await t.device('norm', { hash: '#/beans', init: scope });
const names = () => page.$$eval('.bean-card .name', els => els.map(e => e.textContent.trim()));

let shown = await names();
check('Everyone shows both logs', shown.includes('My Kenya') && shown.includes('Their Ethiopia'), shown);
const shared = await page.$$eval('.bean-card.shared .name', e => e.map(x => x.textContent.trim()));
check('her card is marked shared, mine is not', shared.includes('Their Ethiopia') && !shared.includes('My Kenya'), shared);
const badge = await page.$$eval('.bean-card.shared', cards => cards
  .filter(c => c.querySelector('.name')?.textContent.trim() === 'Their Ethiopia')
  .map(c => ({ name: c.querySelector('.owner-name')?.textContent.trim(),
               color: c.querySelector('.owner-dot') && getComputedStyle(c.querySelector('.owner-dot')).backgroundColor }))[0]);
check('with her name on it', badge?.name === 'Deb', badge);
check('and her colour', !!badge?.color && badge.color !== 'rgba(0, 0, 0, 0)', badge);

await page.click('[data-sc="mine"]');
await page.waitForTimeout(900);
shown = await names();
check('Mine shows only mine', shown.includes('My Kenya') && !shown.includes('Their Ethiopia'), shown);

await t.go(page, '#/bean/sh-theirs', 1200);
check('no edit button on her bean', !(await page.$('[data-edit]')), 'shown');
check('no delete button on her bean', !(await page.$('[data-del]')), 'shown');
check('a read-only note says so', !!(await page.$('.read-only-note')), 'missing');

await t.go(page, '#/bean/sh-theirs/edit', 1200);
check('her edit URL bounces', !/\/edit$/.test(await page.evaluate(() => location.hash)), await page.evaluate(() => location.hash));

const refused = await t.store(page, async (s) => {
  try { await s.saveBean(await s.getBean('sh-theirs')); return false; } catch (e) { return e.message; }
});
check('the store refuses to write her row', !!refused, refused);
const server = await t.api('norm', 'POST', '/rest/v1/beans', [{ id: 'sh-theirs', name: 'Mine now' }]);
check('and so does the server', server.status >= 400, server);

await t.go(page, '#/cafe/sh-cafe', 1200);
check('her café has no save button', !(await page.$('[data-save]')), 'shown');
const notes = await page.$eval('[data-notes]', e => e.readOnly).catch(() => 'no notes field');
check('and its notes are read-only', notes === true, notes);

await t.go(page, '#/beans', 1400);
await page.screenshot({ path: 'test/shots/sharing-beans.png' });
await t.go(page, '#/settings', 900);
await page.screenshot({ path: 'test/shots/sharing-settings.png' });

await t.done();
