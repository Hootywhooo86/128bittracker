import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createEventBus } from '../src/domain/events.js';
import { createItem, updateItem, addSession } from '../src/domain/library.js';
import { finishedShelf } from '../src/domain/finished.js';

const ctx = () => { const db = openDb(':memory:'); return { db, events: createEventBus(db) }; };
let n = 0;
const event = (c, type, at, data) => c.db.prepare('INSERT INTO events (id, type, source, occurred_at, received_at, title, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
  .run(`e${n++}`, type, '128bitplay', at, at, null, JSON.stringify(data));
const dates = (c, id, start, end) => c.db.prepare('UPDATE items SET started_at = ?, finished_at = ? WHERE id = ?').run(start, end, id);
const find = (c, title, season = null) => finishedShelf(c).items.find((e) => e.title === title && e.season === season);

test('an audiobook: hours from its sittings, days from the first one to the finish', () => {
  const c = ctx();
  const b = createItem(c, { type: 'book', title: 'Dune', status: 'done', meta: { format: 'audiobook' } });
  dates(c, b.id, '2026-12-10T12:00:00.000Z', '2026-12-10T12:00:00.000Z');
  event(c, 'listen.session', '2026-12-01T13:00:00.000Z', { title: 'Dune', minutes: 60, started_at: '2026-12-01T12:00:00.000Z' });
  event(c, 'listen.session', '2026-12-10T12:00:20.000Z', { title: 'DUNE', minutes: 30, started_at: '2026-12-10T11:30:00.000Z' });
  event(c, 'listen.session', '2026-12-20T13:00:00.000Z', { title: 'Dune', minutes: 45, started_at: '2026-12-20T12:00:00.000Z' }); // again, later
  event(c, 'watch.session', '2026-12-05T13:00:00.000Z', { kind: 'movie', title: 'Dune', minutes: 155 }); // the film
  const e = find(c, 'Dune');
  assert.equal(e.kind, 'audiobook');
  assert.equal(e.minutes, 90);
  assert.equal(e.days, 10);
});

test('added as already finished: no made-up time', () => {
  const c = ctx();
  createItem(c, { type: 'movie', title: 'Alien', status: 'done' });
  createItem(c, { type: 'movie', title: 'Aliens', status: 'planned' });
  const s = finishedShelf(c);
  assert.equal(s.total, 1);
  assert.equal(s.items[0].days, null);
  assert.equal(s.items[0].minutes, null);
});

test('a game: platform play time or logged sessions, whichever is more', () => {
  const c = ctx();
  const g = createItem(c, { type: 'game', title: 'Portal', status: 'active', meta: { playtime_minutes: 600 } });
  addSession(c, g.id, { minutes: 45 });
  updateItem(c, g.id, { status: 'done' });
  assert.equal(find(c, 'Portal').minutes, 600);
});

test('a show: each finished season on its own, even while the show goes on', () => {
  const c = ctx();
  createItem(c, { type: 'show', title: 'Severance', status: 'active', meta: { season: 3, seasons: {
    1: { p: 9, n: 9, done: '2026-10-05T20:00:00.000Z' }, 2: { p: 10, n: 10, done: '2026-11-02T20:00:00.000Z' }, 3: { p: 1, n: 10 } } } });
  event(c, 'watch.session', '2026-10-01T20:00:00.000Z', { show: 'Severance', episode: 'S1 E1', season: 1, minutes: 50 });
  event(c, 'watch.session', '2026-11-01T20:00:00.000Z', { show: 'Severance', episode: 'S2 E9 · x', minutes: 40 });
  assert.equal(finishedShelf(c).total, 2);
  assert.deepEqual([find(c, 'Severance', 1).days, find(c, 'Severance', 1).minutes], [5, 50]);
  assert.deepEqual([find(c, 'Severance', 2).days, find(c, 'Severance', 2).minutes], [2, 40]);
  assert.equal(finishedShelf(c).items[0].season, 2, 'newest first');
});
