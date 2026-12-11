import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createEventBus } from '../src/domain/events.js';
import { ingest } from '../src/integrations/index.js';
import { toDay } from '../src/domain/dates.js';
import { publishToFamily, familyCalendarEntries, shareableEntries, setCalendarShareSettings, CAL_TYPE } from '../src/integrations/calendar-share.js';
import { upcoming } from '../src/integrations/calendar.js';

function ctx() {
  const db = openDb(':memory:');
  return { db, events: createEventBus(db), fetch: async () => { throw new Error('no network in tests'); } };
}
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return toDay(d); };

function fakeRpc() {
  const feed = new Map();
  const calls = [];
  return {
    feed, calls,
    rpc: async (fn, args) => {
      calls.push(fn);
      if (fn === 'log_events') for (const e of args.events) feed.set(e.id, e);
      else if (fn === 'delete_event') feed.delete(args.event_id);
      return null;
    },
  };
}

const entries = () => [
  { kind: 'episode', date: day(2), title: 'Severance', detail: 'S2 E3 · Who Is Alive?', season: 2, number: 3, type: 'show', item_id: 7 },
  { kind: 'release', date: day(10), title: 'Wind and Truth', detail: 'Audiobook out', type: 'book', format: 'audiobook', item_id: 9 },
  { kind: 'release', date: null, title: 'Hollow Knight: Silksong', detail: 'Coming soon', item_id: 11 }, // no date: not a calendar event
  { kind: 'event', date: day(1), title: 'Dentist', type: 'event' }, // 128bit Calendar's own: never sent back
];

test('shareable entries: dated, Tracker\'s own, readable titles, stable uids', () => {
  const list = shareableEntries(entries());
  assert.equal(list.length, 2);
  assert.equal(list[0].title, '📺 Severance S2 E3');
  assert.match(list[0].description, /TV · S2 E3 · Who Is Alive\? · 128bit Tracker/);
  assert.equal(list[1].title, '🎧 Wind and Truth · Audiobook out');
  assert.deepEqual(shareableEntries(entries()).map((e) => e.uid), list.map((e) => e.uid));
});

test('128bit Calendar: sends Upcoming once, resends only changes, deletes what is no longer coming', async () => {
  const c = ctx();
  const f = fakeRpc();
  const r1 = await publishToFamily(c, { rpc: f.rpc, entries: entries() });
  assert.deepEqual(r1, { sent: 2, removed: 0 });
  const ev = [...f.feed.values()][0];
  assert.equal(ev.app, 'tracker');
  assert.equal(ev.type, CAL_TYPE);
  assert.equal(ev.data.date, day(2));
  assert.equal(ev.data.all_day, true);
  assert.match(ev.id, /^tracker-cal:/);

  // Nothing changed: nothing sent.
  const r2 = await publishToFamily(c, { rpc: f.rpc, entries: entries() });
  assert.deepEqual(r2, { sent: 0, removed: 0 });

  // The episode moved a week; the book is no longer on your list.
  const moved = entries();
  moved[0].date = day(9);
  moved.splice(1, 1);
  const r3 = await publishToFamily(c, { rpc: f.rpc, entries: moved });
  assert.deepEqual(r3, { sent: 1, removed: 1 });
  assert.equal(f.feed.size, 1);
  assert.equal([...f.feed.values()][0].data.date, day(9));

  // Switched off: Tracker's entries come back out of the feed.
  setCalendarShareSettings(c, { family: false });
  const r4 = await publishToFamily(c, { rpc: f.rpc, entries: moved });
  assert.deepEqual(r4, { sent: 0, removed: 1 });
  assert.equal(f.feed.size, 0);
});

test('events made in 128bit Calendar show on Upcoming (newest version, deleted ones gone, past ones not)', async () => {
  const c = ctx();
  const now = new Date().toISOString();
  const add = (id, type, data) => ingest(c, { id, source: '128bitcalendar', type, occurred_at: now, data });
  add('c1', 'event.created', { title: 'Dentist', start: `${day(3)}T15:30:00`, location: 'Main St' });
  add('c2', 'event.created', { title: 'Mom\'s birthday', date: day(5), all_day: true });
  add('c3', 'event.created', { title: 'Old thing', date: day(-3) });
  add('c4', 'event.created', { title: 'Cancelled', date: day(4), event_id: 'e4' });
  add('c5', 'event.deleted', { event_id: 'e4' });
  const list = familyCalendarEntries(c);
  assert.deepEqual(list.map((e) => e.title).sort(), ['Dentist', 'Mom\'s birthday']);
  const dentist = list.find((e) => e.title === 'Dentist');
  assert.equal(dentist.kind, 'event');
  assert.equal(dentist.date, day(3));
  assert.match(dentist.detail, /Main St/);
  assert.equal(list.find((e) => e.title === 'Mom\'s birthday').detail, 'All day');

  // On the Upcoming calendar, but never sent on to other calendars.
  const all = await upcoming(c);
  assert.ok(all.some((e) => e.title === 'Dentist'));
  const mine = await upcoming(c, { withCalendar: false });
  assert.ok(!mine.some((e) => e.kind === 'event'));
});
