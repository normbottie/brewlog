/* The time beside the date on the feed and the post, in the phone's own
   clock: 12 hour on one set that way, 24 hour on another. (A browser's
   locale stands in for the phone's setting here.) A visit logged for an
   earlier day shows only its day. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const OUT = 'test/shots';
fs.mkdirSync(OUT, { recursive: true });

const t = await stack('feedtime');
const { check } = t;

const seed = (page) => t.store(page, async (s) => {
  const cafe = { ...s.blankCafe(), id: 'ft-cafe', name: 'Time Café', lat: 40.71, lng: -74 };
  await s.saveCafe(cafe);
  // logged now, for a day last week: no real time to show
  const d = new Date(Date.now() - 5 * 86400000);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await s.saveVisit({ ...s.blankVisit('ft-cafe'), id: 'ft-late', visited_on: day, verdict: 'up' });
  await s.saveBean({ ...s.blankBean(), id: 'ft-bean', name: 'Timed Bag', roaster: 'R' });
  await s.sync();
});

const lines = (page) => page.$$eval('.feed-card', cards => cards.map(c => ({
  key: c.dataset.key,
  when: c.querySelector('.fc-sub2 time')?.textContent.trim(),
  time: c.querySelector('.fc-time')?.textContent.trim() || '',
})));

for (const [who, locale, re, label] of [
  ['us', 'en-US', /^\d{1,2}:\d{2}\s?[AP]M$/i, '12 hour'],
  ['uk', 'en-GB', /^\d{2}:\d{2}$/, '24 hour'],
]) {
  const { page } = await t.device(who, { hash: '#/feed', context: { locale, deviceScaleFactor: 2 } });
  await seed(page);
  await t.go(page, '#/feed', 2500);
  const all = await lines(page);
  const bag = all.find(l => l.key === 'bean:ft-bean');
  const late = all.find(l => l.key === 'visit:ft-late');
  check(`${label}: the new bag shows its time beside the day`, /^Today\s/.test(bag?.when || '') && re.test(bag?.time || ''), bag);
  check(`${label}: a visit logged for another day shows only the day`, !!late && late.time === '', late);
  await page.screenshot({ path: `${OUT}/feedtime-${who}.png`, clip: { x: 0, y: 0, width: 414, height: 700 } });

  await t.go(page, '#/post/bean%3Aft-bean', 2000);
  const post = await lines(page).catch(() => []);
  const onPost = post.length === 1 ? post[0] : null;   // the post page: just this card
  check(`${label}: the post shows it too`, re.test(onPost?.time || ''), { post, url: page.url() });
}

await t.done();
