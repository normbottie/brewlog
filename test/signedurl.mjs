/* Bag photos come down through short-lived signed URLs.

   The bucket is private now, so the only thing that may reach the network is
   a POST to /object/sign followed by a GET carrying that token. Anything
   hitting /object/public/ is the old, permanently-readable path and is a
   failure here — including for rows written before the change, which still
   hold a full public URL and must be folded back to a path by the client. */
import { stack } from './lib/stack.mjs';

const PROJECT = 'https://uszcbsovcdzzfxqtzazb.supabase.co';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC', 'base64');

const t = await stack('signedurl');
const { check } = t;
const ME = await t.idOf('norm');

const iso = (d) => new Date(d).toISOString();
const bean = (id, over) => ({
  id, name: 'Bean ' + id, roaster: 'Onyx Coffee Lab', origin: 'Kenya',
  region: '', process: 'Washed', varietal: '', roast_level: 'Light', roast_date: '',
  price: '', weight_g: '', brew_method: 'V60', grind: '', flavor_notes: [],
  ratings: { aromatics: 4, acidity: 4, sweetness: 4, aftertaste: 4, body: 4 },
  overall: 4, notes: '', image_url: '', deleted: false,
  created_at: iso('2026-02-01'), updated_at: iso('2026-02-01'), ...over,
});

await t.upload('norm', 'sg-new.jpg', PNG);
await t.upload('norm', 'sg-old.jpg', PNG);
await t.rows('norm', 'beans', [
  // written by this build: a bucket-relative path with our cache-buster
  bean('sg-new', { name: 'Path Row', image_url: `${ME}/sg-new.jpg?v=abc` }),
  // written before the bucket went private: a full public URL
  bean('sg-old', { name: 'Legacy Row',
    image_url: `${PROJECT}/storage/v1/object/public/bag-images/${ME}/sg-old.jpg?v=xyz` }),
]);

const hits = { sign: [], token: 0, public: 0 };
const { page } = await t.device('norm', { share: false, before: (pg) => pg.on('request', (r) => {
  const u = new URL(r.url());
  if (u.pathname.includes('/storage/v1/object/public/')) hits.public++;
  if (u.pathname.startsWith('/storage/v1/object/sign/')) {
    if (r.method() === 'POST') hits.sign.push(decodeURI(u.pathname.replace('/storage/v1/object/sign/bag-images/', '')));
    else if (u.searchParams.get('token')) hits.token++;
  }
}) });

const go = (hash) => t.go(page, hash, 2500);

/* ---- 1. path extraction, both row shapes --------------------------- */

await go('#/beans');
const paths = await page.evaluate(async (project) => {
  const sb = await import('./js/supabase.js');
  return {
    fromPath: sb.storagePath('11111111/bean.jpg?v=abc'),
    fromPublic: sb.storagePath(`${project}/storage/v1/object/public/bag-images/11111111/bean.jpg?v=abc`),
    fromSigned: sb.storagePath(`${project}/storage/v1/object/sign/bag-images/11111111/bean.jpg?token=t`),
    fromBucketPrefixed: sb.storagePath('bag-images/11111111/bean.jpg'),
    fromForeign: sb.storagePath('https://example.com/somebodys.jpg'),
  };
}, PROJECT);
check('a stored path stays a path', paths.fromPath === '11111111/bean.jpg', paths.fromPath);
check('a legacy public URL folds back to its path', paths.fromPublic === '11111111/bean.jpg', paths.fromPublic);
check('so does an already-signed URL', paths.fromSigned === '11111111/bean.jpg', paths.fromSigned);
check('and a bucket-prefixed path', paths.fromBucketPrefixed === '11111111/bean.jpg', paths.fromBucketPrefixed);
check('another host is not treated as ours', paths.fromForeign === '', paths.fromForeign);

const signed = await page.evaluate(async (me) => {
  const sb = await import('./js/supabase.js');
  return sb.signedImageURL(`${me}/sg-new.jpg`);
}, ME);
check('signing returns an absolute URL with a token',
  signed?.startsWith('http') && /\/storage\/v1\/object\/sign\/bag-images\/[^/]+\/sg-new\.jpg\?token=/.test(signed || ''), signed);
const fetched = await page.evaluate(async (u) => (await fetch(u)).status, signed);
check('and that URL serves the photo', fetched === 200, fetched);

/* ---- 2. the bag screens fetch through a signature ------------------ */

/* Forget the copies the list screen already cached, or the screens below
   would pass without going near the network at all. The reload matters as
   much as the clear: a hash-only navigation keeps the module's object-URL
   cache alive, and the photo would come back from memory. */
await page.evaluate(async () => {
  const { idb } = await import('./js/idb.js');
  await idb.clear('blobs');
  await idb.clear('meta');
});
hits.sign = []; hits.token = 0; hits.public = 0;

await page.goto(t.BASE + '#/bean/sg-new', { waitUntil: 'load' });
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(3000);
const heroNew = await page.$eval('[data-hero]',
  el => ({ src: el.getAttribute('src') || '', w: el.naturalWidth }));
check('a path row renders its photo', heroNew.src.startsWith('blob:') && heroNew.w > 0, heroNew);
check('by signing that exact path', hits.sign.includes(`${ME}/sg-new.jpg`), hits.sign);
check('and fetching it with the token', hits.token > 0, hits.token);

await go('#/bean/sg-old');
await page.waitForTimeout(1500);
const heroOld = await page.$eval('[data-hero]',
  el => ({ src: el.getAttribute('src') || '', w: el.naturalWidth }));
check('a legacy row renders too', heroOld.src.startsWith('blob:') && heroOld.w > 0, heroOld);
check('by signing the path inside its old URL', hits.sign.includes(`${ME}/sg-old.jpg`), hits.sign);
check('nothing reaches the public endpoint', hits.public === 0, hits.public);

/* ---- 3. nothing durable is a working link -------------------------- */

const stored = await page.evaluate(async () => {
  const { idb } = await import('./js/idb.js');
  return (await idb.all('beans')).map(b => b.image_url);
});
check('no row holds a token', !stored.some(u => /token=/.test(String(u))), stored);

const upload = await page.evaluate(async ({ me, b64 }) => {
  const sb = await import('./js/supabase.js');
  const png = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return sb.uploadImage(`${me}/sg-x.jpg`, new Blob([png], { type: 'image/png' }));
}, { me: ME, b64: PNG.toString('base64') });
check('uploading hands back a path, not a URL', upload === `${ME}/sg-x.jpg`, upload);
const foreign = await page.evaluate(async () => {
  const sb = await import('./js/supabase.js');
  try { await sb.uploadImage('someone-else/x.jpg', new Blob([new Uint8Array([1])], { type: 'image/jpeg' })); return 'accepted'; }
  catch (e) { return 'refused'; }
});
check('and the server refuses an upload into someone else’s folder', foreign === 'refused', foreign);

await t.done();
