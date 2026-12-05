// Watch & play imports (Netflix, Prime Video, YouTube, GOG Galaxy, Epic/Heroic)
// and the shared helpers behind them. Fixtures are small invented files in test/fixtures.
// Days are local: pin the zone so "one session per day" means the same everywhere.
process.env.TZ = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db/index.js';
import { createEventBus, listEvents } from '../src/domain/events.js';
import { createItem, findByExternal, getItem, listItems } from '../src/domain/library.js';
import { importFile } from '../src/integrations/imports.js';
import { parseMinutes, parseWhen, splitWatchTitle } from '../src/integrations/imports-watch.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
function ctx() {
  const db = openDb(':memory:');
  return { db, events: createEventBus(db), fetch: async () => new Response('{}', { status: 404 }) };
}
const sessions = (c, id) => c.db.prepare('SELECT minutes, at, source FROM sessions WHERE item_id = ? ORDER BY at').all(id);

test('title, duration and date parsing', () => {
  assert.deepEqual(splitWatchTitle('Stranger Things: Season 4: Chapter One: The Hellfire Club'),
    { show: 'Stranger Things', season: 4, episode: 'Chapter One: The Hellfire Club', number: null });
  assert.deepEqual(splitWatchTitle('Dark: Season 1: Episode 5'), { show: 'Dark', season: 1, episode: 'Episode 5', number: 5 });
  assert.deepEqual(splitWatchTitle("The Queen's Gambit: Limited Series: Openings"), { show: "The Queen's Gambit", season: 1, episode: 'Openings', number: null });
  assert.equal(splitWatchTitle('Money Heist: Part 3: Episode 2').season, 3);
  assert.equal(splitWatchTitle('The Boys - Season 1').show, 'The Boys');
  assert.deepEqual(splitWatchTitle('Black Mirror: Bandersnatch'), { movie: 'Black Mirror: Bandersnatch' });
  assert.deepEqual(splitWatchTitle('Glass Onion: A Knives Out Mystery'), { movie: 'Glass Onion: A Knives Out Mystery' });

  assert.equal(Math.round(parseMinutes('00:51:12')), 51);
  assert.equal(parseMinutes('1:02:00'), 62);
  assert.equal(parseMinutes('PT1H5M'), 65);
  assert.equal(parseMinutes('2h 5m'), 125);
  assert.equal(parseMinutes('3600', 'playback duration (seconds)'), 60);
  assert.equal(parseMinutes('90000', 'duration (ms)'), 1.5);
  assert.equal(parseMinutes('95', 'gamemins'), 95);
  assert.equal(parseMinutes(''), null);

  assert.equal(parseWhen('2025-11-02 21:10:04'), '2025-11-02T21:10:04.000Z');
  assert.equal(parseWhen('11/12/25').slice(0, 10), '2025-11-12', 'US month first');
  assert.equal(parseWhen('13/10/25').slice(0, 10), '2025-10-13', 'day first when it has to be');
  assert.equal(parseWhen('2025-11-02T10:00:00.000Z'), '2025-11-02T10:00:00.000Z');
  assert.equal(parseWhen('not a date'), null);
});

test('netflix ViewingActivity.csv: pick a profile, shows with seasons, movies, watch time', () => {
  const c = ctx();
  const text = fixture('netflix-ViewingActivity.csv');
  // Two profiles: the importer asks which one is yours.
  assert.throws(() => importFile(c, { text, filename: 'ViewingActivity.csv' }), (err) => {
    assert.equal(err.status, 400);
    assert.equal(err.extra.code, 'pick_profile');
    assert.deepEqual(err.extra.profiles, ['Alex', 'Kids']);
    return true;
  });
  assert.throws(() => importFile(c, { text, profile: 'Nobody' }), /no profile "Nobody"/);

  const r = importFile(c, { text, filename: 'ViewingActivity.csv', profile: 'alex' });
  assert.equal(r.format, 'Netflix');
  assert.equal(r.profile, 'Alex');
  assert.equal(r.shows, 3, 'Stranger Things, Dark, The Queen\'s Gambit');
  assert.equal(r.movies, 2, 'Glass Onion, The Irishman (Bandersnatch was 20 seconds)');
  assert.equal(r.skipped, 3, 'trailer, hook and a 20-second play');
  assert.equal(r.added, 5);
  assert.ok(r.minutes > 400);
  assert.equal(listItems(c, { q: 'Bluey' }).length, 0, 'the Kids profile stays out');

  const st = findByExternal(c, 'netflix', 'show:stranger things');
  assert.equal(st.type, 'show');
  assert.equal(st.status, 'active');
  assert.deepEqual(st.meta.seasons['4'], { p: 2 });
  assert.equal(st.meta.season, 4);
  assert.equal(st.progress, 2);
  // Two episodes the same evening: one session for the day.
  const ss = sessions(c, st.id);
  assert.equal(ss.length, 1);
  assert.equal(ss[0].minutes, 126);
  assert.equal(ss[0].at, '2025-11-02T21:10:04.000Z');

  const dark = findByExternal(c, 'netflix', 'show:dark');
  assert.equal(dark.meta.seasons['1'].p, 6, '"Episode 6" → up to episode 6');
  assert.equal(sessions(c, dark.id).length, 2);

  const glass = listItems(c, { type: 'movie', q: 'Glass Onion' })[0];
  assert.equal(glass.status, 'done');
  assert.equal(glass.finished_at, '2025-11-06T18:00:00.000Z');
  assert.equal(listItems(c, { type: 'movie', q: 'Irishman' })[0].status, 'active', '20 minutes of a movie: started, not finished');
  assert.equal(listItems(c, { q: 'Bandersnatch' }).length, 0);

  // Same file again: nothing doubles.
  const again = importFile(c, { text, profile: 'Alex' });
  assert.equal(again.added, 0);
  assert.equal(again.updated, 5);
  assert.equal(again.minutes, 0);
  assert.equal(sessions(c, st.id).length, 1);
  assert.equal(listItems(c, { type: 'show' }).length, 3);
});

test('netflix simple viewing history CSV joins what is already there', () => {
  const c = ctx();
  // Already in the Library by hand: the import moves it on instead of adding a second one.
  createItem(c, { type: 'show', title: 'Stranger Things', status: 'active', meta: { seasons: { 4: { p: 2, n: 9 } }, season: 4 } });
  const r = importFile(c, { text: fixture('netflix-NetflixViewingHistory.csv'), filename: 'NetflixViewingHistory.csv' });
  assert.equal(r.format, 'Netflix');
  assert.equal(r.shows, 3);
  assert.equal(r.movies, 1);
  const st = listItems(c, { type: 'show', q: 'Stranger' });
  assert.equal(st.length, 1);
  assert.equal(st[0].meta.seasons['4'].p, 2, 'two titled episodes: no episode numbers, so it counts them (never goes back)');
  assert.equal(st[0].meta.seasons['4'].n, 9, 'known length kept');
  const heist = listItems(c, { q: 'Money Heist' })[0];
  assert.deepEqual(heist.meta.seasons['3'], { p: 2 });
  assert.equal(listItems(c, { q: 'Glass Onion' })[0].status, 'done', 'listed movie = watched');
  assert.equal(c.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0, 'no durations, no sessions');
});

test('prime video viewing history', () => {
  const c = ctx();
  const r = importFile(c, { text: fixture('prime-video-viewinghistory.csv'), filename: 'Digital.PrimeVideo.Viewinghistory.csv' });
  assert.equal(r.format, 'Prime Video');
  assert.equal(r.shows, 2);
  assert.equal(r.movies, 1);
  assert.equal(r.skipped, 1, 'the trailer');
  const boys = listItems(c, { type: 'show', q: 'The Boys' })[0];
  assert.equal(boys.meta.seasons['1'].p, 3);
  assert.equal(sessions(c, boys.id).length, 2, 'two days');
  assert.equal(sessions(c, boys.id)[1].minutes, 123);
  const fallout = listItems(c, { type: 'show', q: 'Fallout' })[0];
  assert.equal(fallout.title, 'Fallout', '"Fallout - Season 1" → the show');
  assert.equal(listItems(c, { type: 'movie', q: 'Tomorrow War' })[0].status, 'done');
});

test('youtube takeout: a line per day, items only for the channels you keep watching', () => {
  const c = ctx();
  const r = importFile(c, { text: fixture('youtube-watch-history.json'), filename: 'watch-history.json' });
  assert.equal(r.format, 'YouTube');
  assert.equal(r.videos, 8, 'the ad and the YouTube Music play are left out');
  assert.equal(r.skipped, 2);
  assert.equal(r.channels, 1, 'only Sky Lab has 5+ videos');
  const days = listEvents(c.db, { source: 'youtube' });
  assert.equal(days.length, 3);
  const nov2 = days.find((e) => e.data.day === '2025-11-02');
  assert.equal(nov2.type, 'videos.watched');
  assert.equal(nov2.data.count, 4);
  assert.equal(nov2.data.channels[0].name, 'Sky Lab');
  assert.match(nov2.title, /4 YouTube videos · mostly Sky Lab/);
  const sky = listItems(c, { q: 'Sky Lab' })[0];
  assert.equal(sky.type, 'other');
  assert.equal(sky.meta.videos, 6);
  assert.equal(sky.meta.platform, 'youtube');
  assert.equal(listItems(c, { q: 'Fast Kitchen' }).length, 0);
  // Again: same days, same item.
  importFile(c, { text: fixture('youtube-watch-history.json') });
  assert.equal(listEvents(c.db, { source: 'youtube' }).length, 3);
  assert.equal(listItems(c, { q: 'Sky Lab' }).length, 1);
});

test('gog galaxy export (tab separated): games with play time, tags; Steam games aren\'t doubled', () => {
  const c = ctx();
  // Portal 2 already came from Steam with less play time recorded.
  createItem(c, { type: 'game', title: 'Portal 2', status: 'active', meta: { platform: 'steam', playtime_minutes: 300 } }, { source: 'steam', externalId: '620' });
  const r = importFile(c, { text: fixture('gog-galaxy-gameDB.csv'), filename: 'gameDB.csv' });
  assert.equal(r.format, 'GOG Galaxy');
  assert.equal(r.games, 3);
  assert.equal(r.added, 2);
  const w3 = findByExternal(c, 'gog', 'gog_1207658924');
  assert.equal(w3.meta.playtime_minutes, 5432);
  assert.equal(w3.status, 'active');
  assert.deepEqual(w3.meta.tags, ['RPG', 'Favourite']);
  assert.equal(w3.meta.last_played, '2025-10-30T21:15:00.000Z');
  assert.equal(findByExternal(c, 'gog', 'gog_1495134320').status, 'planned');
  const portal = listItems(c, { type: 'game', q: 'Portal 2' });
  assert.equal(portal.length, 1);
  assert.equal(portal[0].meta.playtime_minutes, 610, 'the bigger total wins');
  assert.equal(portal[0].meta.platform, 'steam');

  // Played more since: the increase becomes a session.
  const more = fixture('gog-galaxy-gameDB.csv').replace('\t5432\t', '\t5492\t');
  const r2 = importFile(c, { text: more });
  assert.equal(r2.minutes, 60);
  assert.equal(sessions(c, w3.id).length, 1);
});

test('epic: legendary list, heroic library and heroic play time', () => {
  const c = ctx();
  const r = importFile(c, { text: fixture('legendary-list.json'), filename: 'legendary.json' });
  assert.equal(r.format, 'Epic Games');
  assert.equal(r.games, 2);
  assert.equal(r.skipped, 1, 'the DLC');
  const control = findByExternal(c, 'epic', 'Sugar');
  assert.equal(control.title, 'Control');
  assert.equal(control.status, 'planned');
  assert.equal(control.cover_url, 'https://cdn1.epicgames.com/control-wide.jpg');
  assert.equal(findByExternal(c, 'epic', 'Fortnite').cover_url, 'https://cdn1.epicgames.com/fortnite-tall.jpg');

  const h = importFile(c, { text: fixture('heroic-legendary_library.json') });
  assert.equal(h.games, 3);
  assert.equal(findByExternal(c, 'epic', 'Sugar').meta.playtime_minutes, 95);
  assert.equal(findByExternal(c, 'epic', 'Kinglet').title, 'Hades');
  const homm = findByExternal(c, 'gog', '1207664663');
  assert.equal(homm.meta.platform, 'GOG', 'Heroic\'s GOG games go to GOG');

  const t = importFile(c, { text: fixture('heroic-timestamp.json') });
  assert.equal(t.format, 'Heroic play time');
  assert.equal(t.games, 1);
  assert.equal(t.skipped, 1, 'not imported yet');
  const after = getItem(c, control.id);
  assert.equal(after.meta.playtime_minutes, 215);
  assert.equal(after.meta.platform, 'Epic');
  assert.equal(after.sessions[0].minutes, 120);
});

test('files that aren\'t watch or play history still go to the other importers', () => {
  const c = ctx();
  assert.throws(() => importFile(c, { text: '{"hello": "world"}' }), /not a/);
  assert.throws(() => importFile(c, { text: 'a,b\n1,2\n' }), /not a/);
});
