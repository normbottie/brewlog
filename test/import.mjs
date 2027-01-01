/* Importing someone else's bag into your own log.
   The bag's facts should come across; their verdict on it should not. */
import { stack } from './lib/stack.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGP8z4AKmBhIFRhVMKoAAI5QAR9Qm0MgAAAAAElFTkSuQmCC', 'base64');

const t = await stack('import');
const { check } = t;

const THEIRS = {
  id: 'bean-imp-theirs', name: 'Slow Motion', roaster: 'Counter Culture',
  origin: 'Colombia', region: 'Huila', process: 'Washed', varietal: 'Caturra',
  roast_level: 'Medium', roast_date: '2026-05-01', price: '22.00', weight_g: '340',
  brew_method: 'Flat White', grind: '18g in, 38g out',
  flavor_notes: ['cocoa', 'orange'],
  ratings: { aromatics: 4.5, acidity: 2, sweetness: 5, aftertaste: 4, body: 3.5 },
  overall: 5, notes: 'Micah thought it was superb.', deleted: false,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
};

await t.device('micah', { name: 'Micah', share: true });
THEIRS.image_url = (await t.upload('micah', 't.jpg', PNG)) + '?v=1';
await t.rows('micah', 'beans', [THEIRS]);
const ME = await t.idOf('norm');
const { page, errs } = await t.device('norm', { hash: `#/bean/${THEIRS.id}` });
await page.waitForTimeout(2500);

check('their entry is marked read-only', !!(await page.$('.read-only-note')), 'no note');
check('no edit button on their entry', !(await page.$('[data-edit]')), 'edit shown');
check('the import button is offered', !!(await page.$('[data-import]')), 'missing');

await page.click('[data-import]');
await page.waitForTimeout(3500);

check('lands in the editor for a new entry',
  /\/edit$/.test(page.url()) && !page.url().includes(THEIRS.id), page.url());

const f = async (k) => page.$eval(`[data-f="${k}"]`, e => e.value).catch(() => null);
check('bag facts came across',
  (await f('name')) === 'Slow Motion' && (await f('roaster')) === 'Counter Culture' &&
  (await f('origin')) === 'Colombia' && (await f('region')) === 'Huila',
  { name: await f('name'), roaster: await f('roaster'), origin: await f('origin') });
check('process and varietal came across',
  (await f('process')) === 'Washed' && (await f('varietal')) === 'Caturra',
  { process: await f('process'), varietal: await f('varietal') });
check('the roaster\'s printed notes came across',
  /cocoa/.test(await f('flavor_notes') || '') && /orange/.test(await f('flavor_notes') || ''),
  await f('flavor_notes'));

check('their roast date did NOT come across', (await f('roast_date')) === '', await f('roast_date'));

// save it, then confirm ownership and that it's mine to edit
await page.click('[data-save]');
await page.waitForTimeout(3500);

const pushed = ((await t.api('norm', 'GET', '/rest/v1/beans')).body || [])
  .filter(r => r.user_id === ME);
check('the copy is pushed as mine', pushed.length > 0 && pushed.every(r => r.user_id === ME),
  pushed.map(r => ({ id: r.id, user_id: r.user_id, name: r.name })));
check('the copy carries no trace of their rating',
  pushed.every(r => !r.overall && !r.notes), pushed.map(r => ({ overall: r.overall, notes: r.notes })));
// the editor no longer shows these (tasting moved to brews), so check the row
check('their grind did NOT come across', pushed.every(r => !r.grind), pushed.map(r => r.grind));
check('their tasting profile did NOT come across',
  pushed.every(r => !r.ratings || Object.values(r.ratings).every(v => v == null || v === 3)),
  pushed.map(r => r.ratings));

/* The photo has to be a copy under my own path — not a link to theirs,
   which would break the day they re-shoot the bag or stop sharing. */
const newId = pushed[0]?.id;
check('the photo was uploaded under my own id',
  String(pushed[0]?.image_url || '').includes(`${ME}/${newId}`),
  { image: pushed[0]?.image_url, newId });
check('and does not point at their file',
  pushed.every(r => !String(r.image_url || '').includes('/t.jpg')),
  pushed.map(r => r.image_url));

/* ---- importing the same bag twice asks first ----------------------- */
await page.goto(t.BASE + `#/bean/${THEIRS.id}`, { waitUntil: 'load' });
await page.waitForTimeout(3000);
await page.click('[data-import]');
await page.waitForTimeout(1500);

check('a duplicate import asks instead of silently copying',
  !!(await page.$('[data-open]')) && !!(await page.$('[data-again]')),
  await page.$eval('.sheet-head h3', e => e.textContent.trim()).catch(() => 'no sheet'));

await page.click('[data-open]');
await page.waitForTimeout(2000);
check('opening mine leaves their entry',
  !page.url().includes(THEIRS.id) && /#\/bean\//.test(page.url()), page.url());
check('the opened entry is editable — it is mine now',
  !!(await page.$('[data-edit]')), 'read-only');

await t.done();
