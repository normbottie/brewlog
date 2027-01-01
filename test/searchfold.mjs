/* The text folding behind every search box (js/search.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, matches } from '../js/search.js';

test('apostrophes, accents, dashes and case all fold', () => {
  assert.ok(matches('Sweet Caroline’s', "Sweet Caroline's"), 'a straight apostrophe finds a curly one');
  assert.ok(matches("Sweet Caroline's", 'Sweet Caroline’s'), 'and a curly one finds a straight one');
  assert.ok(matches('Sweet Caroline’s', 'sweet carolines'), 'leaving it out still finds it');
  assert.ok(matches('Abraço', 'abraco'), 'accents fold too');
  assert.ok(matches('Nine–Bar', 'nine-bar'), 'and so do dashes');
  assert.ok(matches('Sey Coffee', 'SEY'), 'case is ignored');
  assert.ok(matches('anything', '   '), 'an empty query matches everything');
  assert.ok(!matches('Sey Coffee', 'onyx'), 'a query that is really absent still misses');
  assert.equal(fold('  Sweet   Caroline’s — Café '), 'sweet carolines - cafe', 'the fold is stable');
});
