// Live watch & play connections with mocked fetch: Simkl (PIN sign-in), Spotify
// (through 128bit Connect), ListenBrainz, Last.fm's shared album mapping, and
// HowLongToBeat lookups.
process.env.TZ = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createEventBus, listEvents } from '../src/domain/events.js';
import { createItem, findByExternal, getItem, listItems } from '../src/domain/library.js';
import { FAMILY } from '../src/integrations/family-account.js';
import { configureService } from '../src/integrations/services.js';
import { listConnectors, signInConnector, syncConnector, configureConnector } from '../src/integrations/connectors/index.js';
import { fillHltb, hltbFor, hoursLeft, searchHltb } from '../src/integrations/hltb.js';
import { createApp } from '../src/server.js';

const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

function ctxWith(routes) {
  const db = openDb(':memory:');
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, handler] of routes) if (String(url).includes(match)) return handler(String(url), init);
    return json({ error: 'no route ' + url }, 404);
  };
  return { db, events: createEventBus(db), fetch, calls };
}

test('simkl: needs a client id, PIN sign-in, shows with seasons, anime, movies, ids', async () => {
  let pinTries = 0;
  const ctx = ctxWith([
    ['/oauth/pin/ABC12?', () => (++pinTries < 2 ? json({ result: 'KO', message: 'Authorization pending' }) : json({ result: 'OK', access_token: 'SIMKL-TOKEN' }))],
    ['/oauth/pin?', (url) => {
      assert.equal(new URL(url).searchParams.get('client_id'), 'simkl-cid');
      return json({ result: 'OK', device_code: 'DEVICE', user_code: 'ABC12', verification_url: 'https://simkl.com/pin/', expires_in: 900, interval: 5 });
    }],
    ['/sync/all-items/', (url, init) => {
      const h = new Headers(init.headers);
      assert.equal(h.get('simkl-api-key'), 'simkl-cid');
      assert.equal(h.get('authorization'), 'Bearer SIMKL-TOKEN');
      assert.equal(new URL(url).searchParams.get('extended'), 'full');
      return json({
        shows: [{
          status: 'watching', user_rating: 9, last_watched_at: '2025-11-01T20:00:00Z', watched_episodes_count: 12, total_episodes_count: 26,
          show: { title: 'Severance', year: 2022, poster: '12/abc', ids: { simkl: 1001, slug: 'severance', imdb: 'tt11280740', tmdb: '95396', tvdb: '371980' } },
          seasons: [
            { number: 1, episodes: Array.from({ length: 9 }, (_, i) => ({ number: i + 1, watched_at: '2025-10-01T20:00:00Z' })) },
            { number: 2, episodes: [{ number: 1 }, { number: 2 }, { number: 3 }] },
            { number: 0, episodes: [{ number: 1 }] },
          ],
        }, {
          status: 'plantowatch', show: { title: 'Shogun', year: 2024, ids: { simkl: 1002, imdb: 'tt2788316' } },
        }],
        anime: [{
          status: 'completed', last_watched_at: '2025-09-01T12:00:00Z', watched_episodes_count: 28, total_episodes_count: 28,
          show: { title: 'Frieren', year: 2023, ids: { simkl: 2001, mal: '52991', anilist: '154587', kitsu: '46474' } },
          episodes: Array.from({ length: 28 }, (_, i) => ({ number: i + 1 })),
        }],
        movies: [
          { status: 'completed', user_rating: 8, last_watched_at: '2025-08-01T21:00:00Z', movie: { title: 'Dune: Part Two', year: 2024, ids: { simkl: 3001, imdb: 'tt15239678', tmdb: '693134' } } },
          { status: 'plantowatch', movie: { title: 'Sinners', year: 2025, ids: { simkl: 3002 } } },
        ],
      });
    }],
  ]);

  let view = listConnectors(ctx).find((c) => c.name === 'simkl');
  assert.equal(view.configured, false);
  assert.match(view.needs_setup, /needs a Simkl client id/);
  assert.equal(view.signin, 'pin');
  await assert.rejects(() => syncConnector(ctx, 'simkl'), /needs a Simkl client id/);
  await assert.rejects(() => signInConnector(ctx, 'simkl', { step: 'start' }), /client id/);

  configureService(ctx, 'simkl', { client_id: 'simkl-cid' });
  view = listConnectors(ctx).find((c) => c.name === 'simkl');
  assert.match(view.needs_setup, /sign in with a Simkl code/);

  const pin = await signInConnector(ctx, 'simkl', { step: 'start' });
  assert.equal(pin.user_code, 'ABC12');
  assert.equal(listConnectors(ctx).find((c) => c.name === 'simkl').pin.user_code, 'ABC12');
  assert.equal((await signInConnector(ctx, 'simkl', { step: 'poll' })).ok, false, 'not entered yet');
  assert.equal((await signInConnector(ctx, 'simkl', { step: 'poll' })).ok, true);
  view = listConnectors(ctx).find((c) => c.name === 'simkl');
  assert.equal(view.configured, true);
  assert.equal(view.needs_setup, null);

  const r = await syncConnector(ctx, 'simkl');
  assert.equal(r.items, 5);
  assert.equal(r.added, 5);
  const sev = findByExternal(ctx, 'simkl', 'show:1001');
  assert.equal(sev.type, 'show');
  assert.equal(sev.status, 'active');
  assert.equal(sev.rating, 9);
  assert.equal(sev.meta.seasons['1'].p, 9);
  assert.equal(sev.meta.seasons['2'].p, 3);
  assert.equal(sev.meta.seasons['0'], undefined, 'specials left out');
  assert.equal(sev.meta.season, 2);
  assert.equal(sev.meta.imdb_id, 'tt11280740');
  assert.equal(sev.meta.tmdb_id, 95396);
  assert.equal(sev.cover_url, 'https://simkl.in/posters/12/abc_m.jpg');
  assert.equal(findByExternal(ctx, 'simkl', 'show:1002').status, 'planned');
  const frieren = findByExternal(ctx, 'simkl', 'anime:2001');
  assert.equal(frieren.type, 'anime');
  assert.equal(frieren.status, 'done');
  assert.deepEqual([frieren.meta.mal_id, frieren.meta.anilist_id, frieren.meta.kitsu_id], [52991, 154587, 46474]);
  assert.equal(frieren.finished_at, '2025-09-01T12:00:00Z');
  assert.ok(r.new_trophies.some((t) => t.kind === 'anime'), 'a finished anime earns the golden idol');
  const dune = findByExternal(ctx, 'simkl', 'movie:3001');
  assert.equal(dune.status, 'done');
  assert.equal(dune.rating, 8);
  assert.equal(findByExternal(ctx, 'simkl', 'movie:3002').status, 'planned');

  // Next sync asks only for what changed since.
  await syncConnector(ctx, 'simkl');
  const last = ctx.calls.filter((c) => c.url.includes('/sync/all-items/')).at(-1);
  assert.ok(new URL(last.url).searchParams.get('date_from'));
  assert.equal(listItems(ctx, { type: 'show' }).length, 2, 'no duplicates');
});

test('simkl: an expired token asks for a new code', async () => {
  const ctx = ctxWith([
    ['/oauth/pin/', () => json({ result: 'OK', access_token: 'T' })],
    ['/oauth/pin?', () => json({ user_code: 'Z9', verification_url: 'https://simkl.com/pin/' })],
    ['/sync/all-items/', () => json({ error: 'user_token_failed' }, 401)],
  ]);
  configureService(ctx, 'simkl', { client_id: 'cid' });
  await signInConnector(ctx, 'simkl', { step: 'start' });
  await signInConnector(ctx, 'simkl', { step: 'poll' });
  await assert.rejects(() => syncConnector(ctx, 'simkl'), /get a new code/);
  assert.match(listConnectors(ctx).find((c) => c.name === 'simkl').needs_setup, /sign in/);
});

/** Signed in to a 128bit account; Connect's /api answers as the person. */
function signedIn({ connected = [], onApi = () => json({}) } = {}) {
  const db = openDb(':memory:');
  const put = (k, v) => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
  put('family.account', { url: FAMILY.url, key: FAMILY.key, access: 'AT', refresh: 'RT', expires: Date.now() / 1000 + 3600, user_id: 'u1' });
  put('hub.connections', connected.map((service) => ({ service })));
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, body: init.body ? JSON.parse(init.body) : null });
    if (u === `${FAMILY.url}/functions/v1/connect/api`) return onApi(JSON.parse(init.body));
    return json({ error: 'direct ' + u }, 599);
  };
  return { db, events: createEventBus(db), fetch, calls };
}

const track = (album, artist, at, { id = album.toLowerCase().replace(/\W/g, ''), name = 'Song', ms = 200000 } = {}) => ({
  played_at: at,
  track: { name, duration_ms: ms, artists: [{ name: artist }], album: { id, name: album, artists: [{ name: artist }], images: [{ url: `https://i.scdn.co/${id}-64`, width: 64 }, { url: `https://i.scdn.co/${id}-640`, width: 640 }] } },
});

test('spotify: needs setup without the 128bit account; through Connect, albums with plays and a line per day', async () => {
  const plain = ctxWith([]);
  const v0 = listConnectors(plain).find((c) => c.name === 'spotify');
  assert.equal(v0.configured, false);
  assert.match(v0.needs_setup, /needs setup/);
  assert.equal(v0.oauth, 'spotify');

  let page = [
    track('In Rainbows', 'Radiohead', '2025-11-02T10:00:00.000Z'),
    track('In Rainbows', 'Radiohead', '2025-11-02T10:04:00.000Z'),
    track('Blue Rev', 'Alvvays', '2025-11-03T08:00:00.000Z'),
  ];
  const ctx = signedIn({ connected: ['spotify'], onApi: (b) => {
    assert.equal(b.service, 'spotify');
    assert.match(b.path, /^\/v1\/me\/player\/recently-played\?limit=50/);
    return json({ items: page });
  } });
  const v = listConnectors(ctx).find((c) => c.name === 'spotify');
  assert.equal(v.connected, true);
  assert.equal(v.configured, true);
  const r = await syncConnector(ctx, 'spotify');
  assert.equal(r.added, 2);
  const ir = findByExternal(ctx, 'spotify', 'album:spotify:inrainbows');
  assert.equal(ir.type, 'music');
  assert.equal(ir.creator, 'Radiohead');
  assert.equal(ir.meta.plays, 2);
  assert.equal(ir.cover_url, 'https://i.scdn.co/inrainbows-640');
  const days = listEvents(ctx.db, { source: 'spotify' });
  assert.equal(days.length, 2);
  const nov2 = days.find((e) => e.data.day === '2025-11-02');
  assert.equal(nov2.type, 'music.listened');
  assert.equal(nov2.data.count, 2);
  assert.match(nov2.title, /2 tracks on Spotify · mostly Radiohead/);

  // Later: only plays after the last one count, and the day's line grows.
  page = [track('In Rainbows', 'Radiohead', '2025-11-03T09:00:00.000Z'), ...page];
  await syncConnector(ctx, 'spotify');
  assert.match(ctx.calls.at(-1).body.path, /after=\d+/);
  assert.equal(findByExternal(ctx, 'spotify', 'album:spotify:inrainbows').meta.plays, 3);
  const nov3 = listEvents(ctx.db, { source: 'spotify' }).filter((e) => e.data.day === '2025-11-03');
  assert.equal(nov3.length, 1);
  assert.equal(nov3[0].data.count, 2);
});

test('listenbrainz: token check, paged listens, albums like Last.fm, incremental', async () => {
  const L = (ts, track, album, artist, mbid = null) => ({ listened_at: ts, track_metadata: { artist_name: artist, track_name: track, release_name: album, additional_info: { release_mbid: mbid, duration_ms: 240000 } } });
  let listens = [
    L(1762077600, 'Reckoner', 'In Rainbows', 'Radiohead', 'mbid-ir'),
    L(1762077300, 'Nude', 'In Rainbows', 'Radiohead', 'mbid-ir'),
    L(1761991200, 'Pharmacist', 'Blue Rev', 'Alvvays'),
  ];
  const ctx = ctxWith([
    ['/1/validate-token', (url, init) => {
      const tok = new Headers(init.headers).get('authorization');
      return json(tok === 'Token GOOD' ? { code: 200, valid: true, user_name: 'pixelfan' } : { code: 200, valid: false });
    }],
    ['/1/user/pixelfan/listens', (url) => {
      const max = Number(new URL(url).searchParams.get('max_ts')) || Infinity;
      const page = listens.filter((l) => l.listened_at < max);
      return json({ payload: { count: page.length, listens: page } });
    }],
  ]);
  configureConnector(ctx, 'listenbrainz', { token: 'BAD' });
  await assert.rejects(() => syncConnector(ctx, 'listenbrainz'), /rejected the token/);
  configureConnector(ctx, 'listenbrainz', { token: 'GOOD' });
  const r = await syncConnector(ctx, 'listenbrainz');
  assert.equal(r.added, 2);
  const ir = findByExternal(ctx, 'listenbrainz', 'album:mbid-ir');
  assert.equal(ir.meta.plays, 2);
  assert.equal(ir.cover_url, 'https://coverartarchive.org/release/mbid-ir/front-250');
  assert.equal(findByExternal(ctx, 'listenbrainz', 'album:alvvays|blue rev').creator, 'Alvvays');
  const day = listEvents(ctx.db, { source: 'listenbrainz' }).find((e) => e.data.day === '2025-11-02');
  assert.equal(day.data.count, 2);
  assert.equal(day.data.minutes, 8);

  listens = [L(1762081200, 'Videotape', 'In Rainbows', 'Radiohead', 'mbid-ir'), ...listens];
  await syncConnector(ctx, 'listenbrainz');
  assert.equal(findByExternal(ctx, 'listenbrainz', 'album:mbid-ir').meta.plays, 3, 'only the new listen counted');
  assert.equal(listEvents(ctx.db, { source: 'listenbrainz' }).find((e) => e.data.day === '2025-11-02').data.count, 3);
});

test('hltb: defensive search, cached 30 days, hours left on a game; never throws', async () => {
  const hit = { game_id: 10270, game_name: 'The Witcher 3: Wild Hunt', comp_main: 51.5 * 3600, comp_plus: 103 * 3600, comp_100: 173 * 3600 };
  let searches = 0;
  const ctx = ctxWith([
    ['howlongtobeat.com/_next/static/chunks/pages/_app-abc.js', () => new Response('x=fetch("/api/seek/".concat("1a2b").concat("3c4d"),{method:"POST"})')],
    ['/api/search/init', () => json({ token: 'TOK' })],
    ['/api/seek/1a2b3c4d', (url, init) => {
      searches++;
      assert.equal(new Headers(init.headers).get('x-auth-token'), 'TOK');
      const body = JSON.parse(init.body);
      assert.deepEqual(body.searchTerms, ['The', 'Witcher', '3:', 'Wild', 'Hunt']);
      return json({ data: [{ ...hit, game_name: 'The Witcher 3: Wild Hunt - Complete Edition', comp_main: 1 }, hit] });
    }],
    ['howlongtobeat.com', () => new Response('<script src="/_next/static/chunks/pages/_app-abc.js"></script>')],
  ]);
  const game = createItem(ctx, { type: 'game', title: 'The Witcher 3: Wild Hunt', status: 'active', meta: { playtime_minutes: 20 * 60 } });
  const r = await fillHltb(ctx, game.id);
  assert.deepEqual([r.hltb.main, r.hltb.extra, r.hltb.completionist], [51.5, 103, 173], 'the exact title, not the first hit');
  assert.equal(r.hours_left, 31.5);
  assert.equal(getItem(ctx, game.id).meta.hltb.main, 51.5);
  await fillHltb(ctx, game.id);
  await hltbFor(ctx, 'the witcher 3 wild hunt');
  assert.equal(searches, 1, 'cached');
  assert.equal(hoursLeft({ meta: { hltb: { main: 10 }, playtime_minutes: 900 } }), 0);
  assert.equal(hoursLeft({ meta: {} }), null);

  // Every path gone: undefined (failed), and the item is left alone.
  const broken = ctxWith([['howlongtobeat.com', () => { throw new Error('offline'); }]]);
  assert.equal(await searchHltb(broken.fetch, 'Hades'), undefined);
  const g2 = createItem(broken, { type: 'game', title: 'Hades' });
  assert.deepEqual(await fillHltb(broken, g2.id), { hltb: null, hours_left: null });
  assert.deepEqual(await fillHltb(broken, 99999), { hltb: null, hours_left: null });
  // HLTB doesn't know it: null, cached as a miss.
  const empty = ctxWith([['/api/search', () => json({ data: [] })], ['howlongtobeat.com', () => new Response('')]]);
  assert.equal(await hltbFor(empty, 'Nothing Like It'), null);
});

test('routes: connector sign-in and HLTB go through the shared API', async () => {
  const app = createApp({ db: openDb(':memory:'), fetchImpl: async () => { throw new Error('offline'); }, secret: 't' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/v1`;
  const web = { 'x-128bit-client': 'web', 'Content-Type': 'application/json' };
  try {
    const list = await (await fetch(`${base}/connectors`, { headers: web })).json();
    for (const name of ['simkl', 'spotify', 'listenbrainz']) assert.ok(list.some((c) => c.name === name), name);
    const s = await fetch(`${base}/connectors/simkl/signin`, { method: 'POST', headers: web, body: '{"step":"start"}' });
    assert.equal(s.status, 502);
    assert.match((await s.json()).error, /client id/);
    const item = await (await fetch(`${base}/items`, { method: 'POST', headers: web, body: JSON.stringify({ type: 'game', title: 'Hades' }) })).json();
    const h = await fetch(`${base}/items/${item.id}/hltb`, { method: 'POST', headers: web, body: '{}' });
    assert.equal(h.status, 200);
    assert.deepEqual(await h.json(), { hltb: null, hours_left: null });
  } finally {
    app.server.close();
  }
});
