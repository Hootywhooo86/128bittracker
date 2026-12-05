import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createEventBus } from '../src/domain/events.js';
import { createItem, listItems } from '../src/domain/library.js';
import { overview, yearInPixels } from '../src/domain/stats.js';
import { ingest } from '../src/integrations/index.js';
import { toDay } from '../src/domain/dates.js';

function ctx() {
  const db = openDb(':memory:');
  return { db, events: createEventBus(db) };
}

test("stats: Play's sittings count as time, and colour the day by what you did most", () => {
  const c = ctx();
  createItem(c, { type: 'book', title: 'Vengeance', meta: { format: 'audiobook' } });
  createItem(c, { type: 'book', title: 'Dune' });
  const now = new Date();
  const at = (min) => new Date(now.getTime() - min * 60000).toISOString();
  ingest(c, { id: 'l1', type: 'listen.session', source: '128bitplay', occurred_at: at(1), data: { title: 'Vengeance', minutes: 50 } }, { applyMedia: false });
  ingest(c, { id: 'w1', type: 'watch.session', source: '128bitplay', occurred_at: at(2), data: { show: 'Shangri-La Frontier', anime: true, minutes: 20, finished: true } }, { applyMedia: false });
  ingest(c, { id: 'w2', type: 'watch.session', source: '128bitplay', occurred_at: at(3), data: { kind: 'movie', title: 'Spider-Man', minutes: 30 } }, { applyMedia: false });

  const s = overview(c);
  assert.equal(s.library.audiobook.total, 1, 'audiobooks apart from books');
  assert.equal(s.library.book.total, 1);
  assert.equal(s.library.audiobook.minutes, 50);
  assert.equal(s.library.anime.minutes, 20);
  assert.equal(s.library.movie.minutes, 30);

  const day = yearInPixels(c).days.find((d) => d.day === toDay(at(1)));
  assert.equal(day.top, 'audiobook');
  assert.equal(day.minutes, 100);
  assert.deepEqual(day.kinds.anime, { n: 1, minutes: 20 });

  assert.deepEqual(listItems(c, { type: 'audiobook' }).map((i) => i.title), ['Vengeance']);
  assert.deepEqual(listItems(c, { type: 'book' }).map((i) => i.title), ['Dune']);
});

test('migration 6: books from Hardcover are audiobooks', () => {
  const db = openDb(':memory:');
  db.exec('PRAGMA user_version = 5');
  const now = new Date().toISOString();
  db.prepare("INSERT INTO items (type, title, source, meta, created_at, updated_at) VALUES ('book', 'The Divine Witness', 'hardcover', '{}', ?, ?), ('book', 'Dune', 'manual', '{}', ?, ?)").run(now, now, now, now);
  db.exec('PRAGMA user_version = 5');
  return import('../src/db/schema.js').then(({ migrate: m }) => {
    m(db);
    const rows = db.prepare("SELECT title, json_extract(meta, '$.format') AS f FROM items ORDER BY title").all();
    assert.deepEqual(rows.map((r) => [r.title, r.f]), [['Dune', null], ['The Divine Witness', 'audiobook']]);
  });
});

test('stats: the 128bit family apps, this week and this year', async () => {
  const { familyStats } = await import('../src/domain/stats.js');
  const { addDays } = await import('../src/domain/dates.js');
  const c = ctx();
  const now = new Date();
  const today = toDay(now);
  const at = (day, h = 12) => new Date(`${day}T${String(h).padStart(2, '0')}:00:00`).toISOString();
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const ev = (id, type, source, day, data = {}) => ingest(c, { id, type, source, occurred_at: at(day), data });
  assert.deepEqual(familyStats(c), {}, 'nothing posted yet: no family section');
  ev('r1', 'recipe.cooked', '128bitrecipe', today, { recipe: { title: 'Pad Thai' } });
  ev('r2', 'recipe.cooked', '128bitrecipe', yearStart, { title: 'Soup' });
  ev('r3', 'recipe.saved', '128bitrecipe', today, {});
  ev('x1', 'xp.earned', '128bitrecipe', today, { xp: 40 });
  ev('l1', 'level.up', '128bitrecipe', today, { level: 3 });
  ev('s1', 'reading.session', '128bitschool', today, { book: 'Matilda', minutes: 20 });
  ev('s2', 'reading.session', '128bitschool', today, { seconds: 600 });
  ev('w1', 'workout.logged', '128bitfit', today, { name: 'Legs', minutes: 45 });
  ev('c1', 'event.created', '128bitcalendar', today, { title: 'Dentist' });
  ev('m1', 'med.taken', '128bitmeds', today, { name: 'Vitamin D' });
  ev('m2', 'med.taken', '128bitmeds', addDays(today, -1), {});
  ev('m3', 'med.taken', '128bitmeds', addDays(today, -2), {});
  ev('m4', 'med.taken', '128bitmeds', addDays(today, -4), {});
  ev('old', 'recipe.cooked', '128bitrecipe', addDays(yearStart, -3), {});
  const f = familyStats(c, now);
  assert.equal(f.recipe.week.cooked, 1 + (yearStart >= addDays(today, -((now.getDay() + 6) % 7)) ? 1 : 0));
  assert.equal(f.recipe.year.cooked, 2, 'last year does not count');
  assert.equal(f.recipe.year.saved, 1);
  assert.equal(f.recipe.year.xp, 40);
  assert.equal(f.recipe.level, 3);
  assert.equal(f.school.week.reading, 2);
  assert.equal(f.school.week.minutes, 30);
  assert.equal(f.fit.year.workouts, 1);
  assert.equal(f.fit.year.minutes, 45);
  assert.equal(f.calendar.week.events, 1);
  assert.equal(f.meds.streak, 3, 'today, yesterday, the day before; the gap ends it');
  assert.equal(f.meds.today, true);
  assert.ok(!('sports' in f) && !('wallet' in f));
  // Part of the overview, and the timeline title reads well.
  assert.equal(overview(c).family.school.year.reading, 2);
  const title = c.db.prepare("SELECT title FROM events WHERE id = 'r1'").get().title;
  assert.equal(title, '🍳 Cooked Pad Thai');
});
