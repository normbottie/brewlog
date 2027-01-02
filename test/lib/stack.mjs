/* Shared setup for the browser tests: a real self-hosted stack (API +
   nginx) with BREWLOG_DEV_IDENTITY=1, so each test can be any member by
   sending an X-Dev-Email header. Run them with test/run-browser.sh, which
   starts a throwaway stack and a Playwright container on one network.

     const t = await stack('history');          // names this test's users
     const { page } = await t.device('norm');   // signed in, set up, synced
     await t.store(page, s => s.seedDemoData?.());
     t.check('…', ok, got);
     await t.done();
*/
import { chromium } from 'playwright';

export const BASE = process.env.BASE || 'http://bl-web:8080/';
export const API = process.env.API || 'http://bl-api:8080';

// sw: the test server is plain http, where browsers run no service worker unless told it's safe
export async function stack(name, { headless = true, sw = false } = {}) {
  // so a test's routes also see what the service worker fetches
  if (sw) process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
  const browser = await chromium.launch({ headless, channel: sw ? 'chromium' : undefined,   // the headless shell ignores the flag
    args: sw ? [`--unsafely-treat-insecure-origin-as-secure=${new URL(BASE).origin}`] : [] });
  const fails = [];
  const devices = [];
  // every test gets its own people, so tests can share one stack
  // a full address signs in as exactly that account (e.g. the stack's admin)
  const email = (who) => who.includes('@') ? who : `${who}.${name}@example.com`;

  const check = (label, ok, got) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (got ${JSON.stringify(got)?.slice(0, 300)})`}`);
    if (!ok) fails.push(label);
  };

  /** The API as this person, for seeding another member's data or reading the server. */
  const api = async (who, method, path, body) => {
    const r = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', 'x-dev-email': email(who) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text();
    let b; try { b = t ? JSON.parse(t) : null; } catch { b = t; }
    return { status: r.status, body: b };
  };
  /** Put an image in someone's storage folder; returns the bucket path. */
  const upload = async (who, rel, buf) => {
    const id = await idOf(who);
    const r = await fetch(`${API}/storage/v1/object/bag-images/${id}/${rel}`, { method: 'POST',
      headers: { 'Content-Type': 'image/png', 'x-dev-email': email(who) }, body: buf });
    if (!r.ok) throw new Error(`upload ${rel}: ${r.status} ${await r.text()}`);
    return `${id}/${rel}`;
  };
  /** Upsert rows as someone, the way the app's sync does. */
  const rows = async (who, table, list) => {
    const r = await api(who, 'POST', `/rest/v1/${table}`, list);
    if (r.status >= 300) throw new Error(`seed ${table}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const idOf = async (who) => (await api(who, 'GET', '/auth/v1/user')).body.id;

  /** A browser signed in as `who`. setup: false leaves first-run setup on screen. */
  async function device(who, { hash = '', viewport = { width: 414, height: 896 }, setup = true, name: display, share = false, init, before, context = {} } = {}) {
    // not sharing unless a test asks: other tests' people would leak into its screens
    const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-dev-email': email(who) }, viewport, acceptDownloads: true, ...context });
    if (init) await ctx.addInitScript(init);
    const page = await ctx.newPage();
    const errs = [];
    if (before) before(page);
    page.on('pageerror', e => errs.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|maps\.googleapis|ERR_/i.test(m.text())) errs.push(m.text()); });
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForTimeout(2000);
    if (setup) {
      await page.evaluate(async ([n, sh]) => {
        const s = await import('/js/store.js');
        await s.saveMyProfile({ display_name: n, share_log: sh });
        await s.finishOnboarding();
        await s.sync();
      }, [display || who[0].toUpperCase() + who.slice(1), share]);
    }
    if (hash || setup) { await page.goto(BASE + hash, { waitUntil: 'load' }); await page.waitForTimeout(1500); }
    const d = { ctx, page, errs, who };
    devices.push(d);
    return d;
  }

  /** Run store functions in the page: t.store(page, async (s, arg) => …, arg).
      Sent as an expression (the page's CSP rightly refuses eval). */
  const store = (page, fn, arg) => page.evaluate(
    `(async () => { const s = await import('/js/store.js'); return (${fn.toString()})(s, ${JSON.stringify(arg ?? null)}); })()`);

  const go = async (page, hash, wait = 1200) => { await page.goto(BASE + hash, { waitUntil: 'load' }); await page.waitForTimeout(wait); };

  async function done() {
    for (const d of devices) check(`no page errors (${d.who})`, d.errs.length === 0, d.errs);
    await browser.close();
    console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL PASSED');
    process.exit(fails.length ? 1 : 0);
  }

  return { BASE, browser, check, api, upload, rows, idOf, device, store, go, done, email, fails };
}
