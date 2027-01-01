/* Café search by name: you must be able to find a place you haven't rated
   yet. Google Places (through our server) is asked first; if it isn't
   available, OpenStreetMap's Nominatim is the fallback. Both are stubbed so
   this tests our wiring, not their uptime. The "This map area" search needs
   Google's map itself, which the test stack can't load; the server side of
   Places is covered by test/placescap.mjs. */
import { stack } from './lib/stack.mjs';

const t = await stack('cafesearch');
const { check } = t;

let googleUp = true;
const googleAsked = [];
const stubs = (page) => {
  page.route('**/functions/v1/places', async (r) => {
    googleAsked.push(JSON.parse(r.request().postData() || '{}'));
    if (!googleUp) return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"off"}' });
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ places: [
      { id: 'g-diner', name: 'Unrated Diner', address: '9 Elm St, New York, NY', lat: 40.719, lng: -74.011,
        types: ['restaurant'], rating: 4.1, rating_count: 80 },
      { id: 'g-coffee', name: 'Unrated Coffee Bar', address: '5 Elm St, New York, NY', lat: 40.718, lng: -74.010,
        types: ['cafe'], rating: 4.6, rating_count: 212 },
    ] }) });
  });
  page.route('**/nominatim.openstreetmap.org/search**', r => r.fulfill({
    contentType: 'application/json',
    body: JSON.stringify([
      { lat: '40.9000', lon: '-74.2000', name: 'Unrated Bagels',
        display_name: 'Unrated Bagels, Nowhere', category: 'shop', type: 'bakery', address: {} },
      { lat: '40.7180', lon: '-74.0100', name: 'Unrated Coffee Bar',
        display_name: 'Unrated Coffee Bar, 5 Elm St, New York, NY',
        category: 'amenity', type: 'cafe',
        address: { house_number: '5', road: 'Elm St', city: 'New York', state: 'NY' } },
    ]),
  }));
};

// a café of your own, so the list has something to filter
await t.rows('norm', 'cafes', [{ id: 'cs-mine', name: 'Sey Coffee', address: '18 Grattan St', lat: 40.7069, lng: -73.9339,
  rating: 5, notes: '', visited_on: '2026-06-01', deleted: false,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }]);
const { page } = await t.device('norm', { hash: '#/cafes', share: false, before: stubs });
await page.waitForTimeout(1500);

async function lookUp(q) {
  await page.fill('[data-q]', q);
  await page.waitForTimeout(500);
}

/* --- 1. look up a café you haven't rated, via Google ---------------- */
check('no lookup button before typing', await page.$$eval('[data-osm]', e => e.length) === 0, 'button present');
await lookUp('Unrated Coffee');

const emptyMsg = await page.$eval('[data-list]', e => e.textContent.trim());
check('empty state points at the lookup', /None of yours match/i.test(emptyMsg) && /look it up/i.test(emptyMsg), emptyMsg);
const btnText = await page.$eval('[data-osm]', e => e.textContent.trim());
check('lookup button quotes the query', /Unrated Coffee/.test(btnText), btnText);

await page.click('[data-osm]');
await page.waitForTimeout(2000);
check('Google was asked, by name', googleAsked.some(b => b.mode === 'text' && b.q === 'Unrated Coffee'), googleAsked);

const t2 = await page.$eval('.sheet-head h3', e => e.textContent.trim()).catch(() => 'no sheet');
check('sheet titled for the query', /Matches for/.test(t2) && /Unrated Coffee/.test(t2), t2);
let names = await page.$$eval('.sheet-body .cafe-row .nm', els => els.map(e => e.textContent.trim()));
check('coffee places rank first', names[0] === 'Unrated Coffee Bar', names);

await page.click('.sheet-body .cafe-row');
await page.waitForTimeout(900);
check('add sheet is pre-filled with the place', await page.$eval('[data-n]', e => e.value).catch(() => '') === 'Unrated Coffee Bar',
  await page.$eval('[data-n]', e => e.value).catch(() => 'no add sheet'));
check('add sheet carries the address', /Elm St/.test(await page.$eval('[data-a]', e => e.value).catch(() => '')),
  await page.$eval('[data-a]', e => e.value).catch(() => ''));

/* --- 2. Google off: OpenStreetMap steps in --------------------------- */
googleUp = false;
// a fresh load, so the add sheet from part 1 is gone
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(2000);
await lookUp('Unrated Coffee');
await page.click('[data-osm]');
await page.waitForTimeout(2500);
names = await page.$$eval('.sheet-body .cafe-row .nm', els => els.map(e => e.textContent.trim()));
check('with Google off, the fallback still finds it', names.includes('Unrated Coffee Bar'), names);
check('cafés rank above bakeries', names[0] === 'Unrated Coffee Bar', names);
const addr = await page.$$eval('.sheet-body .cafe-row .addr', els => els[0]?.textContent.trim());
check('address is built from parts, not the raw display name', addr === '5 Elm St, New York, NY', addr);

await t.done();
