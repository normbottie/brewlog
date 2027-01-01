/* The tab bar shown in the app, collapsible settings, and the style
   reference sent to Gemini (proxy stubbed: the test stack has no key).
   Gone from here: the sign-in gate (Cloudflare Access does that now), the
   waiting screen's tab bar (test/admin.mjs), and double tap on the map
   (Google's map, which this stack can't load, handles its own). */
import { stack } from './lib/stack.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC', 'base64');

const t = await stack('polish');
const { check } = t;

let geminiBodies = [];
const stubs = (page) => page.route('**/functions/v1/gemini-proxy**', async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  const json = (b, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
  const path = url.searchParams.get('path') || '';
  geminiBodies.push({ path, body: JSON.parse(req.postData() || '{}') });
  if (path.startsWith('/v1beta/models?')) return json({ models: [] });
  return json({ candidates: [{ content: { parts: [
    { inline_data: { mime_type: 'image/png', data: PNG.toString('base64') } },
  ] } }] });
});
// the render settings are admin-only: sign in as the stack's admin (run-browser.sh)
const ADMIN = 'admin.admin@example.com';
const open = async (hash) => (await t.device(ADMIN, { hash, name: 'Admin', share: false, before: stubs }));

/** Is the tab bar actually painted, rather than merely marked hidden? */
const barVisible = (page) => page.evaluate(() => {
  const el = document.getElementById('tabbar');
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
});

/* ---- 3. settings sections fold --------------------------------------- */
let { page } = await open('#/settings');
check('the tab bar IS shown in the app', await barVisible(page), 'missing');

const folds = await page.$$eval('.fold', els => els.map(e => e.dataset.fold));
check('sync and rendering are collapsible', folds.includes('sync') && folds.includes('render'), folds);
check('the ones you rarely need start collapsed',
  await page.$$eval('.fold', els => els.filter(e => ['notify', 'sync', 'render'].includes(e.dataset.fold)).every(e => !e.open)),
  await page.$$eval('.fold', els => els.map(e => `${e.dataset.fold}:${e.open}`)));
check('a collapsed section hides its fields',
  !(await page.isVisible('[data-sync-now]')), 'Sync now visible');

await page.click('.fold[data-fold="sync"] > summary');
await page.waitForTimeout(500);
check('opening one reveals its fields', await page.isVisible('[data-sync-now]'), 'still hidden');
check('the other stays closed',
  await page.$eval('.fold[data-fold="render"]', e => !e.open), 'both opened');

// account and data are not folded — they are the ones you actually come for
check('the account section is not folded', !!(await page.$('[data-saveprof]')), 'hidden');

/* ---- 5. the style reference reaches Gemini -------------------------- */
geminiBodies = [];
({ page } = await open('#/new'));
await page.setInputFiles('[data-file]', {
  name: 'bag.jpg', mimeType: 'image/png', buffer: PNG,
});
await page.waitForTimeout(4000);
// the studio render is on demand, not automatic
await page.click('[data-v="ai"]');
await page.waitForTimeout(6000);

const render = geminiBodies.find(b => /interactions|generateContent/.test(b.path));
check('a render request was made', !!render, geminiBodies.map(b => b.path));

const images = render ? JSON.stringify(render.body).match(/"(?:data|inline_data)"/g) || [] : [];
const parts = render?.body?.input || render?.body?.contents?.[0]?.parts || [];
const imageParts = parts.filter(p => p.type === 'image' || p.inline_data);
check('two images are sent — the reference and the bag', imageParts.length === 2,
  { imageParts: imageParts.length, images: images.length });

const text = JSON.stringify(parts.filter(p => p.text || p.type === 'text'));
check('the prompt says image 1 is reference only', /STYLE REFERENCE ONLY/.test(text), text.slice(0, 200));
check('and warns against copying its label',
  /must not appear in your output/i.test(text), text.slice(0, 200));
check('and names image 2 as the subject', /IMAGE 2 IS THE SUBJECT/.test(text), text.slice(0, 200));

// the reference must come first, or the labels point at the wrong picture
const order = parts.map(p => (p.type === 'image' || p.inline_data) ? 'img' : 'txt').join(',');
check('reference is labelled before the subject',
  /txt.*img.*txt.*img/.test(order), order);

await t.done();
