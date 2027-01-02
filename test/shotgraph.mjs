/* The shot graph on a brew: the pressure line ends where the pull ended, not
   with the machine venting to zero, and a shot without scale data doesn't
   list a weight line that isn't there. */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const OUT = 'test/shots';
fs.mkdirSync(OUT, { recursive: true });
const t = await stack('shotgraph');
const { check } = t;

// shaped like Bianca's: about two samples a second, the vent as the last one
const times = Array.from({ length: 58 }, (_, i) => +(i * 0.5).toFixed(1));
const p = times.map(s => s < 7 ? 0.3 + s * 0.2 : s < 10 ? 1.7 + (s - 7) * 2.2 : 8.5 - (s - 10) * 0.04);
p[p.length - 1] = 0.2;
const shot = { t: times, p, seconds: 29, peak_bar: 8.5 };
const stamp = '2026-12-30T14:00:00.000Z';
await t.rows('norm', 'beans', [{ id: 'sg-bean', name: 'Jamaican Blue Mountain', roaster: 'R', brew_method: 'Espresso',
  flavor_notes: [], ratings: {}, overall: 0, notes: '', image_url: '', deleted: false, created_at: stamp, updated_at: stamp }]);
await t.rows('norm', 'brews', [{ id: 'sg-brew', bean_id: 'sg-bean', brewed_on: '2026-12-30', method: 'Espresso',
  recipe: '19 g in 29 s · 8.5 bar peak', verdict: 'neutral', shot, deleted: false, created_at: stamp, updated_at: stamp }]);

const { page } = await t.device('norm', { hash: '#/brew/sg-brew', context: { deviceScaleFactor: 2 } });
await page.waitForTimeout(1000);
const g = await page.evaluate(() => {
  const svg = document.querySelector('.shot-chart');
  const line = svg?.querySelector('path.sc-p')?.getAttribute('d') || '';
  const ys = [...line.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(m => +m[2]);
  const base = Math.max(...[...svg.querySelectorAll('line.sc-grid')].map(l => +l.getAttribute('y1')).filter(y => y));
  return { lastY: ys.at(-1), base, points: ys.length,
    key: [...document.querySelectorAll('.sc-key span')].map(s => s.textContent.trim()) };
});
check('the graph is drawn', g.points > 40, g);
check('the pressure line ends up high, where the pull ended', g.lastY < g.base - 40, g);
check('no weight in the key when there is no weight', g.key.length === 1 && /pressure/.test(g.key[0]), g.key);
const chart = await page.$('.shot-chart');
await chart.scrollIntoViewIfNeeded();
await chart.screenshot({ path: `${OUT}/shotgraph.png` });

await t.done();
