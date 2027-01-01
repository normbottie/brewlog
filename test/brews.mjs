/* Brews: logging a cup against a bag, the strip, the verdict, the count
   badge, and — the reason the feature is affordable at all — that the full
   photo is only fetched when a brew is actually opened. Runs on the real
   test stack (test/run-browser.sh). */
import { stack } from './lib/stack.mjs';

// distinguishable by a single pixel: thumb is red, full is blue
const RED = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC', 'base64');
const BLUE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGNkYPjPgAqYGEgVGFUwqgAAjbABI+8YlwUAAAAASUVORK5CYII=', 'base64');
// a real JPEG for the file picker, so brewVariants has something to decode
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
  'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAgACABAREA/8QAHwAAAQUBAQEB' +
  'AQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1Fh' +
  'ByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZ' +
  'WmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
  'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiiigAooooAKKKKA' +
  'CiiigAooooAKKKKACiiigAooooAKKKKAP//Z', 'base64');

const t = await stack('brews');
const { check } = t;

const bean = (id, name) => ({
  id, name, roaster: 'Buddy Brew', origin: 'Sumatra',
  brew_method: 'Espresso', flavor_notes: [],
  ratings: { aromatics: 3, acidity: 3, sweetness: 3, aftertaste: 3, body: 3 },
  overall: 4, notes: '', image_url: '', deleted: false,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
});
let pics = {};
const brew = (who, id, bean_id, over = {}) => ({
  id, bean_id, brewed_on: '2026-08-20', method: 'Espresso',
  recipe: '18 g → 38 g, 27 s', verdict: 'up', notes: 'Syrupy.',
  thumb_url: `${pics[who].thumb}?v=1`, image_url: `${pics[who].full}?v=1`,
  deleted: false,
  created_at: '2026-08-20T00:00:00.000Z', updated_at: '2026-08-20T00:00:00.000Z',
  ...over,
});
for (const who of ['norm', 'micah']) {
  pics[who] = { thumb: await t.upload(who, 'brew-seed-t.jpg', RED), full: await t.upload(who, 'brew-seed.jpg', BLUE) };
}

/* Each part gets a fresh person, so earlier brews don't leak into later counts. */
let n = 0, hits;
async function open(hashFor, seed, late) {
  const who = `norm${++n}`;
  const hash = hashFor(n);
  pics[who] = { thumb: await t.upload(who, 'brew-seed-t.jpg', RED), full: await t.upload(who, 'brew-seed.jpg', BLUE) };
  await t.rows(who, 'beans', [bean(`bean-1-${n}`, 'Sumatra'), bean(`bean-2-${n}`, 'Kenya')]);
  if (seed) await seed(who, n);
  hits = { thumb: 0, full: 0 };
  const bagsBefore = (await server.writes(who, 'beans')).map(b => b.updated_at);
  // land on first-run setup, not the feed: the feed shows full photos on
  // purpose, and it would drown out what the bag and brew screens fetch
  const d = await t.device(who, { setup: false, before: (page) => page.on('request', (r) => {
    const u = r.url();
    if (!/\/storage\/v1\/object\/sign\//.test(u) || r.method() !== 'GET') return;
    if (/-t\.jpg/.test(u)) hits.thumb++; else hits.full++;
  }) });
  hits.thumb = hits.full = 0;
  await t.store(d.page, async (s) => {
    await s.saveMyProfile({ display_name: 'Norm', share_log: false });
    await s.finishOnboarding();
    await s.sync();
  });
  // the app falls through to the feed once setup ends, and the feed shows
  // full photos by design; only what the screen under test fetches counts
  await d.page.waitForTimeout(1500);
  hits.full = 0;
  // a brew that arrives after the feed has drawn, so nothing has warmed it
  if (late) { await late(who, n); await t.store(d.page, (s) => s.sync()); }
  await t.go(d.page, hash, 3500);
  d.bagsBefore = bagsBefore;
  return d;
}
// what the server holds for this person: their own rows, not ones shared with them
const server = { writes: async (who, table) => {
  const me = await t.idOf(who);
  return ((await t.api(who, 'GET', `/rest/v1/${table}`)).body || []).filter(r => r.user_id === me);
} };

/** The colour of a rendered image, to tell thumb from full. */
const pixelOf = (page, sel) => page.evaluate((s) => new Promise((resolve) => {
  const img = document.querySelector(s);
  if (!img || !img.src || img.src.startsWith('data:')) return resolve(null);
  const read = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data;
    resolve([d[0], d[1], d[2]]);
  };
  if (img.complete && img.naturalWidth) read();
  else img.onload = read;
}), sel);
const isRed = (c) => c && c[0] > c[2] + 40;
const isBlue = (c) => c && c[2] > c[0] + 40;

/* ---- 1. a bag with no brews invites one -------------------------- */
let { ctx, page, who, bagsBefore } = await open(k => `#/bean/bean-1-${k}`);
const k1 = n;
check('the bean screen has a brews section',
  !!(await page.$('[data-brews]')), 'missing');
check('an empty bag offers to log the first cup',
  !!(await page.$('[data-newbrew]')), 'no add tile');
check('and says what the section is for',
  /lands here, next to the bag/.test(await page.textContent('[data-brews]')),
  await page.textContent('[data-brews]'));

/* ---- 2. logging one ------------------------------------------------ */
await page.click('[data-newbrew]');
await page.waitForTimeout(700);
check('the sheet opens', !!(await page.$('.sheet [data-save]')), 'no sheet');
/* An img styled `display: block` outranks the browser's [hidden] rule, so
   the empty preview can silently reserve a full square of nothing. */
check('the empty photo well is not holding a blank square open',
  await page.$eval('.brew-drop', e => e.getBoundingClientRect().height) < 220,
  await page.$eval('.brew-drop', e => Math.round(e.getBoundingClientRect().height)));
check('a first brew offers the quick methods',
  (await page.$$('[data-m]')).length >= 5, await page.$$eval('[data-m]', e => e.length));
await page.click('[data-m="Espresso"]');

await page.setInputFiles('.sheet [data-file]', {
  name: 'cup.jpg', mimeType: 'image/jpeg', buffer: JPEG,
});
await page.waitForTimeout(1800);
check('the photo previews once chosen',
  await page.$eval('[data-preview]', e => !e.hidden), 'still hidden');

await page.click('[data-v="up"]');
await page.waitForTimeout(200);
check('a verdict can be set',
  await page.$eval('[data-v="up"]', e => e.getAttribute('aria-pressed')) === 'true', 'not set');
// tapping it again clears it — no verdict is a legitimate answer
await page.click('[data-v="up"]');
await page.waitForTimeout(200);
check('and cleared again',
  await page.$eval('[data-v="up"]', e => e.getAttribute('aria-pressed')) === 'false', 'still set');
await page.click('[data-v="up"]');

await page.fill('[data-recipe]', '18 g → 38 g, 27 s');
await page.fill('[data-notes]', 'Ground finer, stopped gushing.');
await page.click('[data-save]');
await page.waitForTimeout(3500);

const saved = await server.writes(who, 'brews');
check('the brew is pushed', saved.length > 0, saved);
check('it belongs to the bag',
  saved.every(r => r.bean_id === `bean-1-${k1}`), saved.map(r => r.bean_id));
check('the verdict is recorded', saved.at(-1)?.verdict === 'up', saved.at(-1)?.verdict);
check('the recipe and note are recorded',
  /27 s/.test(saved.at(-1)?.recipe || '') && /gushing/.test(saved.at(-1)?.notes || ''),
  { recipe: saved.at(-1)?.recipe, notes: saved.at(-1)?.notes });

/* Two files, not one: the thumbnail everything pulls and the full photo
   only an opened brew fetches. */
check('both sizes are uploaded',
  /-t\.jpg/.test(saved.at(-1)?.thumb_url || '') && /brew-[^/]+\.jpg/.test(saved.at(-1)?.image_url || '') &&
  !/-t\.jpg/.test(saved.at(-1)?.image_url || ''),
  { thumb: saved.at(-1)?.thumb_url, full: saved.at(-1)?.image_url });
const bags = await server.writes(who, 'beans');
check('the bag itself is untouched',
  JSON.stringify(bags.map(b => b.updated_at)) === JSON.stringify(bagsBefore), { before: bagsBefore, after: bags.map(b => b.updated_at) });

/* ---- 3. the strip, and fetch-on-open ------------------------------- */
({ ctx, page } = await open(k => `#/bean/bean-1-${k}`, (w, k) => t.rows(w, 'brews', [
  brew(w, `brew-1-${k}`, `bean-1-${k}`, { brewed_on: '2026-08-24' }),
  brew(w, `brew-2-${k}`, `bean-1-${k}`, { brewed_on: '2026-08-22', verdict: 'down' }),
  brew(w, `brew-3-${k}`, `bean-1-${k}`, { brewed_on: '2026-08-20', verdict: null }),
])));
const k3 = n;

const tiles = await page.$$eval('.brew-tile', els => els.map(e => e.dataset.brew));
check('every brew has a tile', tiles.length === 3, tiles);
check('newest first', tiles[0] === `brew-1-${k3}` && tiles.at(-1) === `brew-3-${k3}`, tiles);
check('verdicts show on the tiles',
  (await page.$$('.brew-verdict')).length === 2, await page.$$eval('.brew-verdict', e => e.length));
check('an unrated brew gets no verdict mark',
  !(await page.$(`[data-brew="brew-3-${k3}"] .brew-verdict`)), 'marked');

/* A thumbs-down must actually be drawn. Rotating the <svg> root instead of
   an inner <g> carried it out of its own box: still in the DOM, still the
   right size, and completely invisible. */
const downGlyph = await page.evaluate((k) => {
  const badge = document.querySelector(`[data-brew="brew-2-${k}"] .brew-verdict`);
  const g = badge?.querySelector('svg g');
  if (!g) return { ok: false, why: 'no inner group' };
  const box = g.getBoundingClientRect();
  // measured against the badge, which never moves — measuring against the
  // <svg> would follow the very transform this is meant to catch
  const host = badge.getBoundingClientRect();
  return {
    ok: box.width > 2 && box.height > 2 &&
        box.left >= host.left - 1 && box.right <= host.right + 1 &&
        box.top >= host.top - 1 && box.bottom <= host.bottom + 1,
    glyph: [Math.round(box.width), Math.round(box.height)],
    slack: [Math.round(box.left - host.left), Math.round(box.top - host.top)],
  };
}, k3);
check('the thumbs-down is actually visible', downGlyph.ok, downGlyph);
check('the strip summarises the verdicts',
  /1 up, 1 down/.test(await page.textContent('.brew-foot')),
  await page.textContent('.brew-foot'));
check('thumbnails render', isRed(await pixelOf(page, `[data-bimg="brew-1-${k3}"]`)),
  await pixelOf(page, `[data-bimg="brew-1-${k3}"]`));

/* THE POINT: three brews on screen must not have pulled three full photos. */
check('the strip fetches only thumbnails',
  hits.thumb >= 3 && hits.full === 0, hits);

/* ---- 4. opening one pulls the full photo --------------------------- */
({ ctx, page } = await open(k => `#/brew/brew-1-${k}`, null, (w, k) => t.rows(w, 'brews', [brew(w, `brew-1-${k}`, `bean-1-${k}`)])));
await page.waitForTimeout(2200);

check('the full photo is fetched on open', hits.full === 1, hits);
check('and it is what gets shown', isBlue(await pixelOf(page, '[data-photo]')),
  await pixelOf(page, '[data-photo]'));
check('the details are shown',
  /27 s/.test(await page.textContent('.kv')), await page.textContent('.kv').catch(() => ''));
check('the verdict is shown', !!(await page.$('.verdict-chip')), 'missing');
check('it links back to the bag', !!(await page.$('[data-bean]')), 'no link');

/* ---- 5. the count badge on the grid -------------------------------- */
({ ctx, page } = await open(() => '#/beans', (w, k) => t.rows(w, 'brews', [
  brew(w, `brew-1-${k}`, `bean-1-${k}`), brew(w, `brew-2-${k}`, `bean-1-${k}`),
  brew(w, `brew-3-${k}`, `bean-2-${k}`, { deleted: true }),
])));
const badges = await page.$$eval('.bean-card', cards => cards.map(c => ({
  name: c.querySelector('.name')?.textContent.trim(),
  count: c.querySelector('.brew-count')?.textContent.trim(),
})));
check('a bag with brews shows the count',
  badges.find(b => b.name === 'Sumatra')?.count === '2', badges);
check('a deleted brew is not counted',
  !badges.find(b => b.name === 'Kenya')?.count, badges);

/* ---- 6. someone else's brew is read-only --------------------------- */
await t.api('micah', 'POST', '/rest/v1/profiles', [{ user_id: await t.idOf('micah'), display_name: 'Micah', share_log: true }]);
await t.rows('micah', 'beans', [bean('bean-theirs', 'Their Bag')]);
await t.rows('micah', 'brews', [brew('micah', 'brew-theirs', 'bean-theirs')]);
({ ctx, page } = await open(() => '#/brew/brew-theirs'));
check('a shared brew is marked read-only',
  /read only/i.test(await page.textContent('.read-only-note').catch(() => '')),
  await page.textContent('.read-only-note').catch(() => 'no note'));
check('with no edit button', !(await page.$('[data-edit]')), 'edit shown');

await page.goto(t.BASE + '#/bean/bean-theirs', { waitUntil: 'load' });
await page.waitForTimeout(2500);
check('and their bag offers no add tile', !(await page.$('[data-newbrew]')), 'add shown');

await t.done();
