/* Export / import, photos included.

   The point of this file is the thing a backup is for: wipe the device,
   restore, and still have the picture of the bag. It also pins the merge
   rule, because the failure mode nobody notices until later is an old
   backup quietly overwriting entries that had moved on. */
import { stack, BASE as base } from './lib/stack.mjs';

const t = await stack('backup');
const { check } = t;
const { page } = await t.device('norm');
const iso = (d) => new Date(d).toISOString();
await t.store(page, async (s) => {
  const cafe = { ...s.blankCafe(), id: 'cafe-sey', name: 'Sey Coffee', address: '18 Grattan St', lat: 40.7069, lng: -73.9339, verdict: 'up' };
  await s.saveCafe(cafe);
  const bean = { ...s.blankBean(), id: 'bean-a', name: 'Kirinyaga AB', roaster: 'Onyx Coffee Lab', origin: 'Kenya', region: 'Kirinyaga',
    process: 'Washed', varietal: 'SL28', roast_level: 'Light', notes: 'Bright.' };
  await s.saveBean(bean);
  await s.saveBrew({ ...s.blankBrew('bean-a', 'V60'), id: 'brew-1', recipe: '15g / 250g', verdict: 'up', notes: 'Nailed it.' });
  await s.sync();
});

/* A photo on the bag and one on the brew, so the export has both shapes. */
await page.evaluate(async () => {
  const { putBlob } = await import('/js/idb.js');
  const bytes = (n, fill) => new Blob([new Uint8Array(n).fill(fill)], { type: 'image/jpeg' });
  await putBlob('bean:bean-a:studio', bytes(2048, 7));
  await putBlob('bean:bean-a:raw', bytes(4096, 9));
  await putBlob('brew:brew-1:thumb', bytes(512, 3));
});

/* ---- 1. what an export contains ------------------------------------ */

const dump = await page.evaluate(async () => {
  const store = await import('/js/store.js');
  const seen = [];
  const { blob, counts } = await store.exportBackup((d, t) => seen.push(`${d}/${t}`));
  const text = await blob.text();
  return { text, counts, size: blob.size, progress: seen };
});
const parsed = JSON.parse(dump.text);

check('the file names itself', parsed.app === 'brewlog' && parsed.version === 2,
  { app: parsed.app, version: parsed.version });
/* A backup holds what this device has, and that includes entries shared with
   you; other tests' sharers on the same stack show up here, so count yours. */
const ME = await t.idOf('norm');
const own = (rows) => rows.filter(r => r.user_id === ME);
const shared = parsed.beans.length + parsed.cafes.length + parsed.brews.length
  - own(parsed.beans).length - own(parsed.cafes).length - own(parsed.brews).length;
check('rows are all there',
  own(parsed.beans).length === 1 && own(parsed.cafes).length === 1 && own(parsed.brews).length === 1,
  [own(parsed.beans).length, own(parsed.cafes).length, own(parsed.brews).length]);
check('photos ride along', parsed.blobs.length === 3, parsed.blobs.map(b => b.key));
check('including the raw original',
  parsed.blobs.some(b => b.key === 'bean:bean-a:raw'), parsed.blobs.map(b => b.key));
check('each photo carries real bytes',
  parsed.blobs.every(b => typeof b.data === 'string' && b.data.length > 100),
  parsed.blobs.map(b => b.data?.length));
check('sync bookkeeping stays out of the file',
  !/"_dirty"|"_imgDirty"|"_base"/.test(dump.text), dump.text.slice(0, 200));
check('progress is reported per photo', dump.progress.length === 3, dump.progress);
check('the counts match the contents',
  dump.counts.photos === 3 && dump.counts.beans === parsed.beans.length && dump.counts.brews === parsed.brews.length, dump.counts);

/* ---- 2. wipe the device, then restore ------------------------------ */

const restored = await page.evaluate(async (text) => {
  const { idb, getBlob } = await import('/js/idb.js');
  const store = await import('/js/store.js');
  for (const s of ['beans', 'cafes', 'brews', 'blobs']) await idb.clear(s);
  const before = (await idb.all('beans')).length;
  const counts = await store.importBackup(text);
  const bean = await idb.get('beans', 'bean-a');
  const studio = await getBlob('bean:bean-a:studio');
  const raw = await getBlob('bean:bean-a:raw');
  const thumb = await getBlob('brew:brew-1:thumb');
  return {
    before, counts,
    name: bean?.name,
    dirty: !!bean?._dirty,
    imgDirty: !!bean?._imgDirty,
    sizes: [studio?.size, raw?.size, thumb?.size],
    types: [studio?.type, thumb?.type],
    brews: (await idb.all('brews')).length,
    cafes: (await idb.all('cafes')).length,
  };
}, dump.text);

check('the wipe really emptied it', restored.before === 0, restored.before);
check('every row comes back', restored.counts.rows === 3 + shared, { ...restored.counts, shared });
check('the bag is itself again', restored.name === 'Kirinyaga AB', restored.name);
check('all three photos come back', restored.counts.photos === 3, restored.counts);
check('byte for byte',
  restored.sizes[0] === 2048 && restored.sizes[1] === 4096 && restored.sizes[2] === 512,
  restored.sizes);
check('with their content type', restored.types.every(t => t === 'image/jpeg'), restored.types);
check('restored rows are queued to push back up', restored.dirty && restored.imgDirty,
  { dirty: restored.dirty, imgDirty: restored.imgDirty });

/* ---- 3. an old backup must not undo newer work --------------------- */

const merge = await page.evaluate(async (text) => {
  const { idb } = await import('/js/idb.js');
  const store = await import('/js/store.js');
  const bean = await idb.get('beans', 'bean-a');
  bean.name = 'Renamed today';
  bean.updated_at = new Date(Date.now() + 60000).toISOString();
  await idb.put('beans', bean);
  const counts = await store.importBackup(text);
  return { counts, name: (await idb.get('beans', 'bean-a'))?.name };
}, dump.text);

check('a newer local entry is left alone', merge.name === 'Renamed today', merge.name);
check('and is counted as skipped', merge.counts.skipped >= 1, merge.counts);

/* ---- 4. rubbish in, a sentence out --------------------------------- */

const bad = await page.evaluate(async () => {
  const store = await import('/js/store.js');
  const out = {};
  try { await store.importBackup('{"app":"something-else"}'); } catch (e) { out.wrong = e.message; }
  try { await store.importBackup('not json at all'); } catch (e) { out.broken = e.message; }
  return out;
});
check('the wrong file is named as such', /Brewlog export/i.test(bad.wrong || ''), bad.wrong);
check('a corrupt file says so', /JSON/i.test(bad.broken || ''), bad.broken);

/* ---- 5. the button actually downloads ------------------------------ */

await page.goto(base + '#/settings', { waitUntil: 'load' });
await page.waitForTimeout(2000);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 20000 }).catch(() => null),
  page.click('[data-export]'),
]);
check('Export backup downloads a file', !!download, download?.suggestedFilename());
check('named for today',
  /^brewlog-\d{4}-\d{2}-\d{2}\.json$/.test(download?.suggestedFilename() || ''),
  download?.suggestedFilename());

await t.done();
