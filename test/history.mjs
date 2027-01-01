/* After a mutation (save or delete) the screen you left must not be in the
   back stack. Regression for: "edit a bean, hit back, you're in the editor". */
import { stack } from './lib/stack.mjs';

const t = await stack('history');
const { page } = await t.device('norm');
await t.store(page, async (s) => {
  for (const n of ['First bag', 'Second bag']) { const b = s.blankBean(); b.name = n; b.roaster = 'R'; await s.saveBean(b); }
});
await t.go(page, '#/beans');
const id = await page.$eval('[data-go^="#/bean/"]', el => el.dataset.go.split('/').pop());

await page.click(`[data-go="#/bean/${id}"]`); await page.waitForTimeout(900);
await page.click('[data-edit]'); await page.waitForTimeout(1500);
t.check('landed in editor', /\/edit$/.test(page.url()), page.url());
await page.click('[data-save]'); await page.waitForTimeout(2000);
t.check('save leaves the editor', !/\/edit$/.test(page.url()), page.url());
await page.goBack(); await page.waitForTimeout(1000);
t.check('back after save does not return to the editor', !/\/edit$/.test(page.url()), page.url());

await t.go(page, '#/beans');
const delId = await page.$eval('[data-go^="#/bean/"]', el => el.dataset.go.split('/').pop());
await page.click(`[data-go="#/bean/${delId}"]`); await page.waitForTimeout(1000);
await page.click('[data-del]'); await page.waitForTimeout(500);
await page.click('[data-yes]'); await page.waitForTimeout(2000);
t.check('delete lands on the list', /#\/beans$/.test(page.url()), page.url());
await page.goBack(); await page.waitForTimeout(1000);
t.check('back after delete does not return to the deleted bean', !new RegExp(`#/bean/${delId}$`).test(page.url()), page.url());
await t.done();
