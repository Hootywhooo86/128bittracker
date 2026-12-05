import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db/index.js';
import { createEventBus } from '../src/domain/events.js';
import { createItem, listItems, findByExternal, getItem } from '../src/domain/library.js';
import { importFile } from '../src/integrations/imports.js';
import { runtimeMinutes, toIso } from '../src/integrations/book-imports.js';
import { configureConnector, syncConnector, listConnectors } from '../src/integrations/connectors/index.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function ctx(fetch) {
  const db = openDb(':memory:');
  return { db, events: createEventBus(db), fetch };
}
const one = (c, q) => {
  const found = listItems(c, { q, limit: 500 });
  assert.equal(found.length, 1, `exactly one "${q}"`);
  return getItem(c, found[0].id);
};

test('helpers: runtimes and dates', () => {
  assert.equal(runtimeMinutes('10 hrs and 42 mins'), 642);
  assert.equal(runtimeMinutes('9h 5m'), 545);
  assert.equal(runtimeMinutes('10:42:30'), 643);
  assert.equal(runtimeMinutes(388), 388);
  assert.equal(toIso(1704103200000), '2024-01-01T10:00:00.000Z');
  assert.equal(toIso('2024-03-01T20:00:00Z'), '2024-03-01T20:00:00.000Z');
  assert.equal(toIso('2024/02/10').slice(0, 10), '2024-02-10');
  assert.equal(toIso(''), null);
});

test('audible-cli TSV export → audiobooks with progress, series, ASIN; re-import and dedupe', () => {
  const c = ctx();
  // Already in the Library from a search (ASIN known) and by hand (title + author only).
  createItem(c, { type: 'book', title: 'The Lantern Keeper', creator: 'Mira Okonkwo', status: 'done', meta: { format: 'audiobook', asin: 'B0TESTAA01' } });
  createItem(c, { type: 'book', title: 'Quiet Orbits', creator: 'Sana Ferreira', status: 'active', meta: { format: 'audiobook' } });
  // A paper copy is a different item from the audiobook.
  createItem(c, { type: 'book', title: 'The Ember Road', creator: 'Mira Okonkwo', status: 'done' });

  const events = () => c.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'item.added'").get().n;
  const before = events();
  const r = importFile(c, { text: fixture('audible-cli-library.tsv'), filename: 'library.tsv' });
  assert.equal(r.format, 'Audible');
  assert.equal(r.added, 1);
  assert.equal(r.updated, 2);

  const lantern = one(c, 'Lantern');
  assert.equal(lantern.status, 'done');
  assert.equal(lantern.meta.narrator, 'Paul Esterly');
  assert.equal(lantern.meta.series, 'Emberfall');
  assert.equal(lantern.meta.series_position, '1');
  assert.ok(lantern.meta.series_checked_at, 'series known: no lookup needed');
  assert.equal(lantern.meta.runtime_min, 642);

  const ember = listItems(c, { type: 'audiobook', q: 'Ember Road' })[0];
  assert.equal(ember.source, 'audible');
  assert.equal(ember.external_id, 'B0TESTAA02');
  assert.equal(ember.status, 'active');
  assert.equal(ember.meta.pct, 43);
  assert.equal(ember.meta.series_position, '2');
  assert.equal(ember.creator, 'Mira Okonkwo');
  assert.equal(ember.cover_url, 'https://example.com/covers/ember.jpg');
  assert.equal(ember.year, 2022);
  assert.equal(listItems(c, { type: 'book', q: 'Ember Road' })[0].status, 'done', 'paper copy untouched');

  const orbits = one(c, 'Quiet Orbits');
  assert.equal(orbits.status, 'active', 'never moved back to planned');
  assert.equal(orbits.meta.asin, 'B0TESTAA03');
  assert.equal(orbits.meta.narrator, 'Liv Marsh, Tom Abara');

  const again = importFile(c, { text: fixture('audible-cli-library.tsv') });
  assert.equal(again.added, 0);
  assert.equal(listItems(c, { limit: 500 }).length, 4);
  assert.equal(events(), before, 'bulk import stays off the timeline');
});

test('audible-cli JSON and Audible Library Extractor CSV', () => {
  const c = ctx();
  const cli = JSON.stringify([
    { asin: 'B0TESTAJ01', title: 'Moth Lantern', authors: 'Carys Penhallow', narrators: 'Ida Fenn', series_title: '', series_sequence: '', runtime_length_min: 300, is_finished: false, percent_complete: 12, purchase_date: '2024-01-02T00:00:00Z', release_date: '2023-05-05' },
  ]);
  const r = importFile(c, { text: cli, filename: 'library.json' });
  assert.equal(r.format, 'Audible');
  const moth = one(c, 'Moth Lantern');
  assert.equal(moth.status, 'active');
  assert.equal(moth.meta.pct, 12);
  assert.equal(moth.meta.format, 'audiobook');
  assert.equal(moth.meta.series, undefined);
  assert.equal(moth.started_at, '2024-01-02T00:00:00.000Z');

  const ale = importFile(c, { text: fixture('audible-library-extractor.csv'), filename: 'audible_library.csv' });
  assert.equal(ale.format, 'Audible');
  assert.equal(ale.added, 2);
  const salt = one(c, 'Saltwater');
  assert.equal(salt.status, 'done');
  assert.equal(salt.rating, 8);
  assert.equal(salt.meta.runtime_min, 570);
  const copper = one(c, 'Copper Sky');
  assert.equal(copper.status, 'active');
  assert.equal(copper.meta.pct, 80, '2 hrs left of 10');
  assert.equal(copper.meta.series, 'The Ledger Cycle');
});

test('libby timeline (JSON): returned → done, borrowed again → reading, holds → planned', () => {
  const c = ctx();
  const r = importFile(c, { text: fixture('libby-timeline.json'), filename: 'libbytimeline-activities.json' });
  assert.equal(r.format, 'Libby');
  assert.equal(r.added, 3);
  const orchard = one(c, 'Glass Orchard');
  assert.equal(orchard.status, 'done');
  assert.equal(orchard.meta.format, undefined, 'an ebook is a book');
  assert.equal(orchard.started_at, '2024-01-01T10:00:00.000Z');
  assert.equal(orchard.finished_at, '2024-01-15T10:00:00.000Z');
  assert.equal(orchard.cover_url, 'https://example.com/libby/1001.jpg');
  assert.equal(orchard.meta.library, 'Riverbend Public Library');
  const north = one(c, 'Northbound');
  assert.equal(north.meta.format, 'audiobook');
  assert.equal(north.status, 'active', 'borrowed again after returning: still going');
  assert.equal(one(c, 'Moss').status, 'planned');
  assert.equal(importFile(c, { text: fixture('libby-timeline.json') }).added, 0);
});

test('libby timeline (CSV) merges into a Goodreads book by title + author', () => {
  const c = ctx();
  createItem(c, { type: 'book', title: 'Paper Lanterns, Vol. 1', creator: 'Teodor Mbeki', status: 'planned' }, { source: 'goodreads', externalId: '77' });
  const r = importFile(c, { text: fixture('libby-timeline.csv'), filename: 'libbytimeline.csv' });
  assert.equal(r.format, 'Libby');
  assert.equal(r.updated, 1);
  const p = one(c, 'Paper Lanterns');
  assert.equal(p.source, 'goodreads');
  assert.equal(p.status, 'done');
  assert.equal(p.finished_at.slice(0, 10), '2024-01-20');
  assert.equal(p.meta.isbn, '9780000004004');
});

test('storygraph export: audio → audiobook, did-not-finish → dropped, dates read', () => {
  const c = ctx();
  const r = importFile(c, { text: fixture('storygraph-export.csv'), filename: 'storygraph.csv' });
  assert.equal(r.format, 'StoryGraph');
  assert.equal(r.added, 4);
  const lantern = one(c, 'Lantern Keeper');
  assert.equal(lantern.meta.format, 'audiobook');
  assert.equal(lantern.rating, 9);
  assert.equal(lantern.status, 'done');
  assert.equal(lantern.started_at.slice(0, 10), '2023-02-12');
  assert.equal(lantern.finished_at.slice(0, 10), '2023-03-04');
  assert.equal(lantern.review, 'Warm, slow-burn fantasy.');
  assert.equal(one(c, 'Gravel').status, 'active');
  const tide = one(c, 'Long Tide');
  assert.equal(tide.status, 'dropped');
  assert.equal(tide.rating, 3);
  assert.equal(tide.meta.format, 'ebook');
  assert.equal(one(c, 'Maps of Nowhere').status, 'planned');
  assert.equal(listItems(c, { type: 'audiobook' }).length, 1);
});

test('kindle: reading sessions become reading time; the ownership file names them and adds the rest', () => {
  const c = ctx();
  const s = importFile(c, { text: fixture('kindle-reading-sessions.csv'), filename: 'Kindle.Devices.ReadingSession.csv' });
  assert.equal(s.format, 'Kindle reading sessions');
  assert.equal(s.added, 2);
  const kd1 = findByExternal(c, 'kindle', 'B0TESTKD01');
  assert.equal(kd1.title, 'Kindle book B0TESTKD01');
  assert.equal(kd1.status, 'active');
  assert.equal(kd1.started_at, '2024-03-01T20:00:00.000Z');
  assert.equal(kd1.meta.reading_minutes, 90);
  const sessions = getItem(c, kd1.id).sessions;
  assert.deepEqual(sessions.map((x) => [x.at.slice(0, 10), x.minutes, x.source]), [['2024-03-02', 30, 'kindle'], ['2024-03-01', 60, 'kindle']]);

  // Same file again: no doubled reading time.
  importFile(c, { text: fixture('kindle-reading-sessions.csv') });
  assert.equal(getItem(c, kd1.id).minutes_total, 90);

  const o = importFile(c, { text: fixture('kindle-digital-items.csv'), filename: 'Digital Items.csv' });
  assert.equal(o.format, 'Kindle library');
  assert.equal(o.added, 1, 'the app is skipped');
  assert.equal(o.updated, 1);
  const named = getItem(c, kd1.id);
  assert.equal(named.title, 'Harbor of Small Hours');
  assert.equal(named.creator, 'Lena Marchetti');
  assert.equal(named.status, 'active', 'owning it does not move it back to planned');
  assert.equal(named.meta.title_placeholder, undefined);
  assert.equal(one(c, 'Grammar of Clouds').status, 'planned');
  assert.equal(listItems(c, { q: 'Puzzle' }).length, 0);

  // Finished per the export (Is Finished column) → done.
  const fin = importFile(c, { text: 'ASIN,Product Name,start_timestamp,end_timestamp,total_reading_millis,Is Finished\nB0TESTKD03,A Grammar of Clouds,2024-06-01T10:00:00Z,2024-06-01T11:00:00Z,3600000,true\n' });
  assert.equal(fin.updated, 1);
  const clouds = one(c, 'Grammar of Clouds');
  assert.equal(clouds.status, 'done');
  assert.equal(clouds.finished_at, '2024-06-01T11:00:00.000Z');
});

test('the error lists the new formats', () => {
  assert.throws(() => importFile(ctx(), { text: 'foo,bar\n1,2\n' }), /Audible, Libby or Kindle/);
});

test('audiobookshelf: progress → audiobooks, merges with Audible by ASIN, incremental, never backwards', async () => {
  const me = JSON.parse(fixture('audiobookshelf/me.json'));
  const items = JSON.parse(fixture('audiobookshelf/library-items.json'));
  let auth = 'ok';
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (auth !== 'ok' || init.headers?.Authorization !== 'Bearer TOKEN123') return json({ error: 'Unauthorized' }, 401);
    if (u === 'https://abs.example.test/api/me') return json(me);
    if (u === 'https://abs.example.test/api/libraries') return json(JSON.parse(fixture('audiobookshelf/libraries.json')));
    if (u.startsWith('https://abs.example.test/api/libraries/lib_books/items')) return json(items);
    if (u === 'https://abs.example.test/api/me/items-in-progress') return json(JSON.parse(fixture('audiobookshelf/items-in-progress.json')));
    return json({}, 404);
  };
  const c = ctx(fetch);
  importFile(c, { text: fixture('audible-cli-library.tsv') });
  assert.equal(listItems(c, { type: 'audiobook' }).length, 3);

  const listed = listConnectors(c).find((x) => x.name === 'audiobookshelf');
  assert.equal(listed.group, 'media');
  await assert.rejects(() => syncConnector(c, 'audiobookshelf'), /set Server address, API token/);
  configureConnector(c, 'audiobookshelf', { url: 'https://abs.example.test/', token: 'TOKEN123' });

  const first = await syncConnector(c, 'audiobookshelf');
  assert.equal(first.items, 2, 'unstarted books and podcast episodes are left out');
  assert.equal(first.added, 0, 'both matched the Audible import by ASIN');
  assert.ok(!calls.some((u) => u.includes('lib_pods')), 'podcast libraries are skipped');
  const ember = listItems(c, { type: 'audiobook', q: 'Ember Road' });
  assert.equal(ember.length, 1);
  assert.equal(ember[0].status, 'active');
  assert.equal(ember[0].meta.pct, 43, 'Audible said 43%, Audiobookshelf 37%: further along wins across sources');
  assert.equal(ember[0].meta.position_sec, 15613);
  const lantern = one(c, 'Lantern Keeper');
  assert.equal(lantern.status, 'done');

  // Nothing changed: nothing touched.
  const second = await syncConnector(c, 'audiobookshelf');
  assert.equal(second.items, 0);

  // Lantern is restarted on the server (not finished any more) and a new book shows up with unstarted on.
  me.mediaProgress[0] = { ...me.mediaProgress[0], isFinished: false, progress: 0.05, currentTime: 1900, lastUpdate: 1719000000000 };
  items.results[2].updatedAt = 1719000000000;
  configureConnector(c, 'audiobookshelf', { include_unstarted: 'yes' });
  const third = await syncConnector(c, 'audiobookshelf');
  assert.equal(third.added, 1);
  assert.equal(one(c, 'Lantern Keeper').status, 'done', 'never moved backwards');
  const hollow = findByExternal(c, 'audiobookshelf', 'li_unstarted');
  assert.equal(hollow.status, 'planned');
  assert.equal(hollow.meta.format, 'audiobook');
  assert.equal(hollow.cover_url, null);

  // A fresh library: covers come from the server, with the token.
  me.mediaProgress[0] = JSON.parse(fixture('audiobookshelf/me.json')).mediaProgress[0];
  const c2 = ctx(fetch);
  configureConnector(c2, 'audiobookshelf', { url: 'abs.example.test', token: 'TOKEN123' });
  await assert.rejects(() => syncConnector(c2, 'audiobookshelf'), /HTTP 404|couldn't reach/);
  configureConnector(c2, 'audiobookshelf', { url: 'https://abs.example.test', token: 'TOKEN123' });
  const fresh = await syncConnector(c2, 'audiobookshelf');
  assert.equal(fresh.added, 2);
  const e2 = findByExternal(c2, 'audiobookshelf', 'li_ember');
  assert.equal(e2.cover_url, 'https://abs.example.test/api/items/li_ember/cover?token=TOKEN123');
  assert.equal(e2.meta.series, 'Emberfall');
  assert.equal(e2.meta.series_position, '2');
  assert.equal(e2.meta.pct, 37);
  assert.equal(e2.meta.runtime_min, 701);
  const l2 = findByExternal(c2, 'audiobookshelf', 'li_lantern');
  assert.equal(l2.status, 'done');
  assert.equal(l2.finished_at, new Date(1717200000000).toISOString());
  assert.equal(l2.started_at, new Date(1714000000000).toISOString());

  auth = 'bad';
  await assert.rejects(() => syncConnector(c2, 'audiobookshelf'), /rejected the API token/);
  assert.match(listConnectors(c2).find((x) => x.name === 'audiobookshelf').last_error, /rejected/);
});
