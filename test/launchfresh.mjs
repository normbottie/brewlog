/* After a deploy, launching the app opens the new version straight away:
   no old screen first, no "Brewlog updated" pill. (The deploy is faked by
   changing the version files under the test server for a moment.) */
import { stack } from './lib/stack.mjs';
import fs from 'node:fs';

const t = await stack('launchfresh', { sw: true });
const { check } = t;
const files = ['js/version.js', 'sw.js'];
const before = Object.fromEntries(files.map(f => [f, fs.readFileSync(f, 'utf8')]));
const cur = /BREWLOG_VERSION = '([^']+)'/.exec(before['js/version.js'])[1];
check('sw.js and js/version.js carry the same version', before['sw.js'].includes(`const VERSION = '${cur}'`), cur);
const next = `${cur}-next`;

try {
  const { page } = await t.device('lf', { hash: '#/feed' });
  await t.go(page, '#/feed', 1500);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();                       // now served by the service worker, from its saved copy
  await page.waitForTimeout(1500);
  check('running the current version', await page.evaluate(() => self.BREWLOG_VERSION) === cur);
  check('controlled by the service worker', await page.evaluate(() => !!navigator.serviceWorker.controller));
  await page.close();

  // deploy
  for (const f of files) fs.writeFileSync(f, before[f].replaceAll(`'${cur}'`, `'${next}'`));

  // a real phone reaches the server far slower than this test does: 100 KB/s
  await page.context().addCookies([{ name: 'bltest_slow', value: '1', url: t.BASE }]);
  const p2 = await page.context().newPage();
  // what each load of the page showed first, before anything could reload it
  await p2.addInitScript(`addEventListener('DOMContentLoaded', () => {
    const seen = JSON.parse(sessionStorage.getItem('lf-seen') || '[]');
    seen.push(self.BREWLOG_VERSION); sessionStorage.setItem('lf-seen', JSON.stringify(seen)); })`);
  await p2.goto(`${t.BASE}#/feed`);
  await p2.waitForTimeout(6000);
  const seen = await p2.evaluate(() => JSON.parse(sessionStorage.getItem('lf-seen') || '[]'));
  check('it opened once, on the new version: no old screen first', seen.length === 1 && seen[0] === next, seen);
  check('the launch opens on the new version', await p2.evaluate(() => self.BREWLOG_VERSION) === next,
    await p2.evaluate(() => self.BREWLOG_VERSION));
  check('and no “updated” pill', !(await p2.$('#update-pill')));

  // already open when the next deploy lands: that is when the pill belongs
  const third = `${cur}-third`;
  for (const f of files) fs.writeFileSync(f, before[f].replaceAll(`'${cur}'`, `'${third}'`));
  await new Promise(r => setTimeout(r, 21000));   // past the worker's 20 s refresh limit
  await p2.evaluate(() => navigator.serviceWorker.controller.postMessage({ type: 'brewlog:check' }));   // back to the foreground
  let pill = false;
  for (let i = 0; i < 40 && !pill; i++) { await p2.waitForTimeout(250); pill = !!(await p2.$('#update-pill')); }
  check('a deploy while the app is open still offers the reload', pill);
} finally {
  for (const f of files) fs.writeFileSync(f, before[f]);
}
await t.done();
