import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createEventBus } from '../src/domain/events.js';
import { createItem } from '../src/domain/library.js';
import { toDay, addDays } from '../src/domain/dates.js';
import {
  releaseAlerts, markAlertsSeen, setAlertSettings, planAlertNotifications, alertNotifications,
  alertNotificationId, isAlertNotification, NOTIFY_HOUR,
} from '../src/integrations/alerts.js';
import { upcomingIcs, entrySummary } from '../src/integrations/ics.js';
import { createApp } from '../src/server.js';

function ctx() {
  const db = openDb(':memory:');
  return { db, events: createEventBus(db), fetch: async () => { throw new Error('offline'); } };
}
const kvPut = (c, k, v) => c.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

function library(c) {
  const today = toDay();
  const sev = createItem(c, { type: 'show', title: 'Severance', status: 'active' });
  const frieren = createItem(c, { type: 'anime', title: 'Frieren', status: 'done' });
  const planned = createItem(c, { type: 'show', title: 'Planned Show', status: 'planned' });
  // A series you're reading: finished #1 and #2; #3 comes out tomorrow, #2's re-release doesn't count.
  createItem(c, { type: 'book', title: 'Dungeon Crawler Carl', status: 'done', meta: { format: 'audiobook', series: 'DCC', series_asin: 'S1', series_position: 1 } });
  createItem(c, { type: 'book', title: 'Carl\'s Doomsday Scenario', status: 'done', meta: { format: 'audiobook', series: 'DCC', series_asin: 'S1', series_position: 2 } });
  kvPut(c, 'aud.series.S1', { at: Date.now(), books: [
    { asin: 'B1', title: 'Dungeon Crawler Carl', position: 1, release_date: '2020-09-01' },
    { asin: 'B2b', title: 'Doomsday (new edition)', position: 2, release_date: addDays(today, 3) },
    { asin: 'B3', title: 'The Dungeon Anarchist\'s Cookbook', position: 3, release_date: addDays(today, 1), cover_url: 'https://x/c.jpg' },
    { asin: 'B9', title: 'Far Future', position: 9, release_date: addDays(today, 400) },
  ] });
  const entries = [
    { kind: 'episode', date: today, title: 'Severance', detail: 'S2 E3 · Who Is Alive?', season: 2, number: 3, type: 'show', item_id: sev.id },
    { kind: 'episode', date: addDays(today, 1), title: 'Frieren', detail: 'Episode 29', number: 29, type: 'anime', item_id: frieren.id },
    { kind: 'episode', date: addDays(today, 30), title: 'Severance', detail: 'S2 E7', season: 2, number: 7, type: 'show', item_id: sev.id },
    { kind: 'episode', date: today, title: 'Planned Show', detail: 'S1 E1', season: 1, number: 1, type: 'show', item_id: planned.id },
    { kind: 'release', date: addDays(today, 2), title: 'Dune 3', detail: 'In cinemas', type: 'movie', item_id: 99 },
  ];
  return { entries, sev, frieren };
}

test('alerts: new episodes of what you watch and the next book of a series you read', async () => {
  const c = ctx();
  const { entries, sev } = library(c);
  const today = toDay();
  const { enabled, alerts } = await releaseAlerts(c, { entries });
  assert.equal(enabled, true);
  assert.deepEqual(alerts.map((a) => a.title), ['Severance', 'Frieren', 'The Dungeon Anarchist\'s Cookbook']);
  const [ep, anime, book] = alerts;
  assert.equal(ep.key, `ep:${sev.id}:s2e3`);
  assert.equal(ep.soon, true);
  assert.equal(anime.type, 'anime');
  assert.equal(book.kind, 'book');
  assert.equal(book.type, 'audiobook');
  assert.equal(book.date, addDays(today, 1));
  assert.match(book.detail, /DCC #3 · Audiobook out/);

  // Dismissed on the web: still listed, marked seen.
  markAlertsSeen(c, [ep.key]);
  const again = await releaseAlerts(c, { entries });
  assert.equal(again.alerts.find((a) => a.key === ep.key).seen, true);
  assert.equal(again.alerts.find((a) => a.key === book.key).seen, false);

  // Turned off in Settings: nothing.
  setAlertSettings(c, { release: false });
  assert.deepEqual(await releaseAlerts(c, { entries }), { enabled: false, alerts: [] });
});

test('alerts: each one rings once, at 9:00 on the day', async () => {
  const now = new Date(2026, 11, 5, 7, 30); // 7:30 on Dec 5
  const alerts = [
    { key: 'ep:1:s2e3', kind: 'episode', type: 'show', title: 'Severance', detail: 'S2 E3', date: '2026-12-05' },
    { key: 'book:B3', kind: 'book', type: 'audiobook', title: 'Book 3', detail: 'DCC #3 · Audiobook out', date: '2026-12-08' },
    { key: 'ep:2:e1', kind: 'episode', type: 'anime', title: 'Old', detail: 'Episode 1', date: '2026-12-04' },
  ];
  const first = planAlertNotifications(alerts, {}, now);
  assert.equal(first.schedule.length, 2, 'yesterday\'s is skipped');
  assert.equal(first.schedule[0].at.getTime(), new Date(2026, 11, 5, NOTIFY_HOUR).getTime());
  assert.equal(first.schedule[0].title, '📺 NEW: Severance');
  assert.equal(first.schedule[0].body, 'S2 E3 · out today');
  assert.equal(first.schedule[1].at.getTime(), new Date(2026, 11, 8, NOTIFY_HOUR).getTime());
  assert.ok(first.schedule.every((n) => isAlertNotification(n.id)));
  assert.equal(first.schedule[0].id, alertNotificationId('ep:1:s2e3'), 'stable ids');
  assert.ok(first.notified['ep:2:e1'], 'the missed one is used up too');
  // Next plan: nothing again.
  assert.equal(planAlertNotifications(alerts, first.notified, now).schedule.length, 0);
  // Found after 9:00 on the day: rings now.
  const late = planAlertNotifications([alerts[0]], {}, new Date(2026, 11, 5, 18, 0));
  assert.ok(late.schedule[0].at - new Date(2026, 11, 5, 18, 0) < 10_000);

  // alertNotifications only remembers once committed.
  const c = ctx();
  const { entries } = library(c);
  const plan = await alertNotifications(c, { entries });
  assert.equal(plan.schedule.length, 3);
  assert.equal((await alertNotifications(c, { entries })).schedule.length, 3, 'not committed: still to do');
  plan.commit();
  assert.equal((await alertNotifications(c, { entries })).schedule.length, 0);
});

test('ics: all-day events, stable UIDs, kind in the summary', () => {
  const entries = [
    { kind: 'episode', date: '2026-12-09', title: 'Severance', detail: 'S2 E3 · Who Is Alive?', season: 2, number: 3, type: 'show', item_id: 7 },
    { kind: 'episode', date: '2026-12-10', title: 'Frieren', detail: 'Episode 29', number: 29, type: 'anime', item_id: 8 },
    { kind: 'release', date: '2026-12-31', title: 'Book; with, commas', detail: 'Audiobook out', type: 'book', format: 'audiobook', item_id: 9 },
    { kind: 'release', date: null, title: 'TBA game', detail: 'Coming soon', item_id: 10 },
  ];
  assert.equal(entrySummary(entries[0]), '📺 Severance S2 E3');
  assert.equal(entrySummary(entries[1]), '🌸 Frieren E29');
  const ics = upcomingIcs(entries, { now: new Date('2026-12-05T10:00:00Z') });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.equal(ics.match(/BEGIN:VEVENT/g).length, 3, 'no date, no event');
  assert.match(ics, /UID:ep-7-2-3@tracker\.128bit/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261209\r\nDTEND;VALUE=DATE:20261210/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(ics, /SUMMARY:🎧 Book\\; with\\, commas · Audiobook out/);
  assert.match(ics, /DTSTAMP:20261205T100000Z/);
  // Same input, same UIDs: calendars update instead of duplicating.
  assert.equal(upcomingIcs(entries, { now: new Date('2026-12-05T10:00:00Z') }), ics);
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, line);
});

test('api: /alerts, /calendar.ics with a read-only key in the URL, /events/sources', async () => {
  const app = createApp({ db: openDb(':memory:'), fetchImpl: async () => { throw new Error('offline'); }, secret: 't' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const web = { 'x-128bit-client': 'web' };
  try {
    const { entries } = library(app.ctx);
    kvPut(app.ctx, 'cal.cache', { v: 3, sig: '', at: Date.now(), entries });
    const a = await (await fetch(`${base}/api/v1/alerts`, { headers: web })).json();
    assert.equal(a.settings.release, true);
    assert.equal(a.alerts.length, 3);
    const seen = await fetch(`${base}/api/v1/alerts/seen`, { method: 'POST', headers: { ...web, 'content-type': 'application/json' }, body: JSON.stringify({ keys: [a.alerts[0].key] }) });
    assert.equal(seen.status, 200);

    const owner = await fetch(`${base}/api/v1/calendar.ics`, { headers: web });
    assert.equal(owner.status, 200);
    assert.match(owner.headers.get('content-type'), /^text\/calendar/);
    assert.match(await owner.text(), /SUMMARY:📺 Severance S2 E3/);

    assert.equal((await fetch(`${base}/api/v1/calendar.ics`)).status, 401);
    const key = await (await fetch(`${base}/api/v1/keys`, { method: 'POST', headers: { ...web, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'google calendar', scopes: ['read'] }) })).json();
    const sub = await fetch(`${base}/api/v1/calendar.ics?key=${key.key}`);
    assert.equal(sub.status, 200);
    assert.match(await sub.text(), /BEGIN:VEVENT/);
    const ingestOnly = await (await fetch(`${base}/api/v1/keys`, { method: 'POST', headers: { ...web, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', scopes: ['ingest'] }) })).json();
    assert.equal((await fetch(`${base}/api/v1/calendar.ics?key=${ingestOnly.key}`)).status, 403);
    assert.equal((await fetch(`${base}/api/v1/calendar.ics?key=tb128_nope`)).status, 401);

    await fetch(`${base}/api/v1/events`, { method: 'POST', headers: { ...web, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'med.taken', source: '128bitmeds', data: { name: 'Vitamin D' } }) });
    const sources = await (await fetch(`${base}/api/v1/events/sources`, { headers: web })).json();
    assert.ok(sources.some((s) => s.source === '128bitmeds' && s.n === 1));
  } finally {
    app.server.close();
  }
});
