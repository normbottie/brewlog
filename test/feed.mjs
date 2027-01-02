/* Feed stacking: node --test test/feed.mjs (TZ fixed so "local day" is known) */
process.env.TZ = 'America/New_York';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { buildFeed, STACK_GAP_MS } = await import('../js/feed.js');

const N = 'norm', M = 'micah';
const bean = (id, extra = {}) => ({ id, user_id: N, name: id, roaster: 'R', created_at: '2026-01-01T00:00:00Z', ...extra });
let n = 0;
const brew = (bean_id, created_at, extra = {}) => ({ id: `br${++n}`, user_id: N, bean_id, method: 'Espresso',
  created_at, brewed_on: created_at.slice(0, 10), ...extra });
const stacks = (cards) => cards.filter(c => c.kind === 'brews').map(c => c.brews.length);

test('close shots on one bag stack; a gap over 3 h splits them', () => {
  const cards = buildFeed({ beans: [bean('a')], brews: [
    brew('a', '2026-12-30T13:00:00Z'), brew('a', '2026-12-30T13:20:00Z'), brew('a', '2026-12-30T15:30:00Z'),
    brew('a', '2026-12-30T20:00:00Z'),   // 4.5 h later
  ] });
  assert.deepEqual(stacks(cards), [1, 3]);
  assert.ok(STACK_GAP_MS === 3 * 3600e3);
});

test('different bag, different person, or different local day never stack', () => {
  const cards = buildFeed({ beans: [bean('a'), bean('b'), bean('m', { user_id: M })], brews: [
    brew('a', '2026-12-30T13:00:00Z'), brew('b', '2026-12-30T13:05:00Z'),
    brew('m', '2026-12-30T13:06:00Z', { user_id: M }),
    // 11:30 pm and 12:30 am New York: an hour apart but two days
    brew('a', '2026-12-31T04:30:00Z'), brew('a', '2026-12-31T05:30:00Z'),
  ] });
  assert.deepEqual(stacks(cards).sort(), [1, 1, 1, 1, 1]);
});

test('the stack sits at its newest brew, newest first inside', () => {
  const cards = buildFeed({ beans: [bean('a')], brews: [
    brew('a', '2026-12-30T13:00:00Z'), brew('a', '2026-12-30T14:00:00Z')] });
  const s = cards.find(c => c.kind === 'brews');
  assert.equal(s.at.toISOString(), '2026-12-30T14:00:00.000Z');
  assert.equal(s.brews[0].created_at, '2026-12-30T14:00:00Z');
});

test('what is left out: deleted, legacy-rating brews, unfilled Bianca bags, orphans', () => {
  const cards = buildFeed({
    beans: [bean('a'), bean('ph', { source: 'bianca', roaster: '' }), bean('gone', { deleted: true })],
    brews: [
      brew('a', '2026-12-30T13:00:00Z', { deleted: true }),
      brew('a', '2026-12-28T13:00:00Z', { notes: 'Tasting notes from the bag, before ratings moved to brews.' }),
      brew('gone', '2026-12-30T13:00:00Z'),
      brew('ph', '2026-12-30T13:00:00Z'),
    ],
  });
  assert.deepEqual(cards.map(c => c.key), ['brews:br' + n, 'bean:a']);
});

test('visits, want to go, backdated brew', () => {
  const cafes = [{ id: 'c1', user_id: N, name: 'Ray', rating: 4, visited_on: '2026-12-01', created_at: '2026-11-01T00:00:00Z' },
                 { id: 'c2', user_id: N, name: 'Sey', rating: 0, visited_on: '', created_at: '2026-12-20T00:00:00Z' }];
  const visits = [{ id: 'v1', user_id: N, cafe_id: 'c1', visited_on: '2026-12-01', migrated: true, created_at: '2026-12-01T12:00:00Z' }];
  const cards = buildFeed({ beans: [bean('a')], cafes, visits, brews: [
    brew('a', '2026-12-30T13:00:00Z', { brewed_on: '2026-12-25' })] });
  const k = Object.fromEntries(cards.map(c => [c.key, c]));
  assert.ok(k['visit:v1'] && k['wish:c2'] && !k['wish:c1']);
  const b = cards.find(c => c.kind === 'brews');
  assert.equal(b.at.getDate(), 25);
});

test('order: posted vs when it happened', () => {
  const cafes = [{ id: 'c1', user_id: N, name: 'Talia', rating: 5, visited_on: '2026-12-20', created_at: '2026-12-01T00:00:00Z' }];
  const visits = [{ id: 'v1', user_id: N, cafe_id: 'c1', visited_on: '2026-12-20', created_at: '2026-12-30T19:00:00Z' }];
  const brews = [brew('a', '2026-12-25T15:00:00Z')];
  const posted = buildFeed({ beans: [bean('a')], cafes, visits, brews });
  assert.deepEqual(posted.map(c => c.kind), ['visit', 'brews', 'bean']);
  const real = buildFeed({ beans: [bean('a')], cafes, visits, brews, order: 'happened' });
  assert.deepEqual(real.map(c => c.kind), ['brews', 'visit', 'bean']);
  assert.equal(real[1].happened.getDate(), 20);
  // a visit logged on the day keeps its time
  const same = buildFeed({ cafes, visits: [{ ...visits[0], visited_on: '2026-12-30' }], order: 'happened' });
  assert.equal(same[0].happened.toISOString(), '2026-12-30T19:00:00.000Z');
});

/* The feed shows a time beside the date; a day logged after the fact has no
   real time, so it must not show its noon placeholder as "12:00 PM". */
test('only a real time is marked as one', () => {
  const cafes = [{ id: 'c1', user_id: N, name: 'Ray', rating: 4, visited_on: '2026-12-01', created_at: '2026-11-01T00:00:00Z' }];
  const visits = [
    { id: 'same', user_id: N, cafe_id: 'c1', visited_on: '2026-12-20', created_at: '2026-12-20T14:05:00Z' },
    { id: 'late', user_id: N, cafe_id: 'c1', visited_on: '2026-12-10', created_at: '2026-12-20T14:05:00Z' },
  ];
  const cards = buildFeed({ beans: [bean('a')], cafes, visits, brews: [
    brew('a', '2026-12-30T13:00:00Z', { brewed_on: '2026-12-25' }),
    brew('a', '2026-12-31T13:00:00Z')] });
  const k = Object.fromEntries(cards.map(c => [c.key, c]));
  assert.ok(!k['visit:same'].happened.untimed, 'logged the same day: its real time');
  assert.equal(k['visit:same'].happened.getHours(), 9);   // 14:05Z in New York
  assert.ok(k['visit:late'].happened.untimed, 'logged for another day: day only');
  const [recent, backdated] = cards.filter(c => c.kind === 'brews').sort((x, y) => y.at - x.at);
  assert.ok(!recent.at.untimed && backdated.at.untimed);
  assert.ok(!k['bean:a'].at.untimed);
});
