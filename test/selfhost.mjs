/* End-to-end: two devices of the same person, and a second member, against
   the real self-hosted stack. Identity is injected with X-Dev-Email (test
   instance only). */
import { chromium } from 'playwright';

const base = process.env.BASE || 'http://bl-web:8080/';
const fails = [];
const check = (name, ok, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (got ${JSON.stringify(got)})`}`);
  if (!ok) fails.push(name);
};

const browser = await chromium.launch();
async function device(email) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-dev-email': email }, viewport: { width: 414, height: 896 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  return { ctx, page, errs };
}

const RED_JPEG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC';

// --- Alice, phone ---
const a1 = await device('alice@example.com');
const signedIn = await a1.page.evaluate(async () => (await import('/js/auth.js')).isSignedIn());
check('alice is signed in on load (no lock screen)', signedIn, signedIn);
const r = await a1.page.evaluate(async (png) => {
  const s = await import('/js/store.js');
  await s.saveMyProfile({ display_name: 'Alice', share_log: true });
  await s.finishOnboarding();
  const b = s.blankBean();
  b.name = 'Kenya AA'; b.roaster = 'Onyx';
  await s.saveBean(b);
  const bin = Uint8Array.from(atob(png), c => c.charCodeAt(0));
  await s.setBeanImage(b.id, new Blob([bin], { type: 'image/png' }));
  await s.sync();
  return { id: b.id, state: s.syncState };
}, RED_JPEG);
check('alice sync reports Synced', r.state.status === 'on', r.state);

// --- Alice, laptop (fresh device) ---
const a2 = await device('alice@example.com');
const got = await a2.page.evaluate(async (id) => {
  const s = await import('/js/store.js');
  await s.sync();
  const b = await s.getBean(id);
  const url = b ? await s.beanImageURL(b) : null;
  let size = 0;
  if (url) size = (await (await fetch(url)).blob()).size;
  return { name: b?.name, image_url: b?.image_url, size, state: s.syncState };
}, r.id);
check('second device pulls the bean', got.name === 'Kenya AA', got);
check('second device downloads the photo', got.size > 0, got);

// --- Bob, another member ---
const b1 = await device('bob@example.com');
const bob = await b1.page.evaluate(async (id) => {
  const s = await import('/js/store.js');
  await s.sync();
  const bean = await s.getBean(id);
  const sees = bean?.name;
  let refused = '';
  if (bean) {
    try { bean.name = 'hijacked'; await s.saveBean(bean); } catch (e) { refused = e.message; }
  }
  return { sees, admin: s.isAdmin(), refused };
}, r.id);
check('bob sees alice\'s shared bean', bob.sees === 'Kenya AA', bob);
check('bob is not admin', bob.admin === false, bob);
check('bob cannot edit alice\'s bean', /another member/.test(bob.refused), bob);

// --- two devices edit different fields of one bag: both edits survive ---
const bagId = await a1.page.evaluate(async () => {
  const s = await import('/js/store.js');
  const x = s.blankBean(); x.name = 'Two devices'; x.roaster = 'R'; x.notes = 'first notes';
  await s.saveBean(x); await s.sync(); return x.id;
});
await a2.page.evaluate(async () => (await import('/js/store.js')).sync());
await a1.page.evaluate(async (id) => {
  const s = await import('/js/store.js'); const x = await s.getBean(id); x.notes = 'notes from the phone'; await s.saveBean(x); await s.sync();
}, bagId);
await a2.page.evaluate(async (id) => {   // this device hasn't seen the new notes
  const s = await import('/js/store.js'); const x = await s.getBean(id); x.name = 'Renamed on the laptop'; await s.saveBean(x); await s.sync();
}, bagId);
const both = [];
for (const d of [a1, a2]) {
  both.push(await d.page.evaluate(async (id) => {
    const s = await import('/js/store.js'); await s.sync(); const x = await s.getBean(id); return [x.name, x.notes];
  }, bagId));
}
check('edits on two devices to different fields both survive',
  both.every(([n, t]) => n === 'Renamed on the laptop' && t === 'notes from the phone'), both);

// --- expired session: API answers with a redirect ---
await a2.page.route('**/rest/v1/**', route => route.fulfill({ status: 302, headers: { location: 'https://example.cloudflareaccess.com/login' } }));
await a2.page.route('**/auth/v1/**', route => route.fulfill({ status: 302, headers: { location: 'https://example.cloudflareaccess.com/login' } }));
const exp = await a2.page.evaluate(async () => {
  const s = await import('/js/store.js');
  const a = await import('/js/auth.js');
  await s.sync();
  await new Promise(r => setTimeout(r, 300));
  return { signedIn: a.isSignedIn(), lock: !!document.querySelector('[data-signin]') };
});
check('expired Access session signs the app out', exp.signedIn === false, exp);
check('lock screen offers Sign in', exp.lock === true, exp);

for (const [n, d] of [['alice1', a1], ['alice2', a2], ['bob', b1]]) {
  const real = d.errs.filter(e => !/stadiamaps|tile|Failed to load resource|ERR_|example\.cloudflareaccess/i.test(e));
  check(`no page errors (${n})`, real.length === 0, real);
}

await browser.close();
console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL PASSED');
process.exit(fails.length ? 1 : 0);
