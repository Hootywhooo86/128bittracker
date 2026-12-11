import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createEventBus } from '../src/domain/events.js';
import { createItem, updateItem } from '../src/domain/library.js';
import { trophyCounts } from '../src/domain/trophies.js';

const ctx = () => {
  const db = openDb(':memory:');
  return { db, events: createEventBus(db) };
};

test('an audiobook 98% in is finished, with a Golden CD', () => {
  const c = ctx();
  const book = createItem(c, { type: 'book', title: 'Red Rising', status: 'active', meta: { format: 'audiobook', pct: 60 } });
  assert.equal(book.status, 'active');
  const done = updateItem(c, book.id, { meta: { pct: 98 } });
  assert.equal(done.status, 'done');
  assert.equal(done.meta.pct, 100);
  assert.ok(done.finished_at);
  assert.equal(done.new_trophy?.kind, 'cd');
  assert.equal(trophyCounts(c).cd, 1);
  // Straight in at 99%: done too.
  assert.equal(createItem(c, { type: 'book', title: 'Golden Son', status: 'active', meta: { format: 'audiobook', pct: 99 } }).status, 'done');
});

test('not finished: 97%, a paper book, or you put it back to listening', () => {
  const c = ctx();
  const a = createItem(c, { type: 'book', title: 'A', status: 'active', meta: { format: 'audiobook', pct: 97 } });
  assert.equal(a.status, 'active');
  const paper = createItem(c, { type: 'book', title: 'B', status: 'active', meta: { pct: 99 } });
  assert.equal(paper.status, 'active');
  const done = updateItem(c, a.id, { meta: { pct: 99 } });
  assert.equal(done.status, 'done');
  assert.equal(updateItem(c, a.id, { status: 'active' }).status, 'active', 'a manual change sticks');
});
