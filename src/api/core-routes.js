// Routes shared by the server and the Android app (which runs them
// in-process against its on-device database). No Node-only imports.
import { HttpError } from './errors.js';
import { rawBody } from './router.js';
import * as trackers from '../domain/trackers.js';
import { finishedShelf } from '../domain/finished.js';
import * as library from '../domain/library.js';
import * as stats from '../domain/stats.js';
import { listEvents } from '../domain/events.js';
import { exportAll, importAll } from '../domain/backup.js';
import * as trophies from '../domain/trophies.js';
import * as connectors from '../integrations/connectors/index.js';
import * as services from '../integrations/services.js';
import { searchTitles, showSeasons } from '../integrations/metadata.js';
import { importFile } from '../integrations/imports.js';
import * as family from '../integrations/family-account.js';
import { upcoming } from '../integrations/calendar.js';
import { upcomingIcs } from '../integrations/ics.js';
import { calendarShareSettings, setCalendarShareSettings } from '../integrations/calendar-share.js';
import * as alerts from '../integrations/alerts.js';
import * as hub from '../integrations/hub.js';
import * as health from '../integrations/health.js';
import { localStarterLists } from '../integrations/starter-lists.js';
import { episodeTracker, episodesFor, trackerView } from '../integrations/episodes.js';
import { seriesHistory } from '../integrations/series.js';
import { isShow, setSeasonProgress } from '../domain/seasons.js';
import { fillHltb } from '../integrations/hltb.js';

export const API_VERSION = '1';

const id = (p) => {
  const n = Number(p.id);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'invalid id');
  return n;
};

/** Static facts the UI needs: types, statuses, presets. */
export function metaInfo() {
  return {
    name: '128bit Tracker',
    api_version: API_VERSION,
    item_types: library.ITEM_TYPES,
    statuses: library.STATUSES,
    tracker_kinds: trackers.KINDS,
    presets: trackers.PRESETS,
  };
}

export function addCoreRoutes(r, ctx) {
  const { db } = ctx;
  // First run, not signed in: Movies, Shows, Anime, Audiobooks, Comics lists (once).
  // Signed in, the cloud library makes them on the first sync (cloud.js).
  try { localStarterLists(ctx, { signedIn: family.familySignedIn(ctx) }); } catch (err) { console.warn('starter lists:', err.message); }

  // --- habit trackers ---------------------------------------------------------
  r.get('/api/v1/trackers', 'read', ({ query }) => trackers.listTrackers(ctx, { includeArchived: query.archived === 'true' }));
  r.post('/api/v1/trackers', 'write', ({ body }) => [201, trackers.createTracker(ctx, body ?? {})]);
  r.get('/api/v1/trackers/:id', 'read', ({ params }) => trackers.getTracker(ctx, id(params)));
  r.patch('/api/v1/trackers/:id', 'write', ({ params, body }) => trackers.updateTracker(ctx, id(params), body ?? {}));
  r.delete('/api/v1/trackers/:id', 'write', ({ params }) => (trackers.deleteTracker(ctx, id(params)), [204]));
  r.post('/api/v1/trackers/:id/log', 'write', ({ params, body }) => [201, trackers.logTracker(ctx, id(params), body ?? {})]);
  r.post('/api/v1/trackers/:id/undo', 'write', ({ params, body }) => trackers.undoLastLog(ctx, id(params), body?.day));
  r.post('/api/v1/trackers/:id/freeze', 'write', ({ params, body }) => trackers.freezeDay(ctx, id(params), body?.day));
  r.get('/api/v1/trackers/:id/logs', 'read', ({ params, query }) => trackers.listLogs(ctx, id(params), query));

  // --- library ----------------------------------------------------------------
  r.get('/api/v1/items', 'read', ({ query }) => library.listItems(ctx, query));
  r.post('/api/v1/items', 'write', ({ body }) => [201, library.createItem(ctx, body ?? {})]);
  r.get('/api/v1/items/:id', 'read', ({ params }) => library.getItem(ctx, id(params)));
  r.patch('/api/v1/items/:id', 'write', ({ params, body }) => library.updateItem(ctx, id(params), body ?? {}));
  r.delete('/api/v1/items/:id', 'write', ({ params }) => (library.deleteItem(ctx, id(params)), [204]));
  r.post('/api/v1/items/:id/sessions', 'write', ({ params, body }) => [201, library.addSession(ctx, id(params), body ?? {})]);
  // A show's seasons and episodes (TVmaze / TMDB / AniList) with what you've watched;
  // POST { season, upto } ticks that season up to that episode (0 = none).
  // HowLongToBeat for one game: { hltb: { main, extra, completionist }, hours_left }. Never fails.
  r.post('/api/v1/items/:id/hltb', 'write', ({ params }) => fillHltb(ctx, id(params)));
  r.get('/api/v1/items/:id/episodes', 'read', ({ params, query }) => episodeTracker(ctx, id(params), { refresh: query.refresh === '1' }));
  r.post('/api/v1/items/:id/episodes', 'write', async ({ params, body }) => {
    const item = library.getItem(ctx, id(params));
    if (!isShow(item)) throw new HttpError(400, 'episodes are for shows and anime');
    const season = Number(body?.season), upto = Number(body?.upto);
    if (!Number.isInteger(season) || season < 1 || !Number.isInteger(upto) || upto < 0 || upto > 5000) throw new HttpError(400, 'send { season, upto }');
    const updated = library.updateItem(ctx, item.id, setSeasonProgress(item, season, upto));
    return { ...trackerView(updated, await episodesFor(ctx, updated).catch(() => null)), new_trophy: updated.new_trophy ?? null };
  });
  r.get('/api/v1/lookup/:source/:externalId', 'read', ({ params }) => {
    const item = library.findByExternal(ctx, params.source, params.externalId);
    if (!item) throw new HttpError(404, 'item not found');
    return library.getItem(ctx, item.id);
  });

  r.get('/api/v1/collections', 'read', () => library.listCollections(ctx));
  r.post('/api/v1/collections', 'write', ({ body }) => [201, library.createCollection(ctx, body ?? {})]);
  r.get('/api/v1/collections/:id', 'read', ({ params }) => ({
    ...library.getCollection(ctx, id(params)),
    items: library.listItems(ctx, { collection: id(params), sort: 'position', limit: 500 }),
  }));
  r.patch('/api/v1/collections/:id', 'write', ({ params, body }) => library.updateCollection(ctx, id(params), body ?? {}));
  r.post('/api/v1/collections/:id/order', 'write', ({ params, body }) => library.reorderCollection(ctx, id(params), body?.item_ids));
  r.delete('/api/v1/collections/:id', 'write', ({ params }) => (library.deleteCollection(ctx, id(params)), [204]));
  r.put('/api/v1/collections/:id/items/:itemId', 'write', ({ params }) => {
    library.setCollectionMembership(ctx, id(params), id({ id: params.itemId }), true);
    return [204];
  });
  r.delete('/api/v1/collections/:id/items/:itemId', 'write', ({ params }) => {
    library.setCollectionMembership(ctx, id(params), id({ id: params.itemId }), false);
    return [204];
  });

  // --- timeline (read) ------------------------------------------------------------
  r.get('/api/v1/events', 'read', ({ query }) => listEvents(db, query));
  // Which apps have posted, for the timeline's app chips.
  r.get('/api/v1/events/sources', 'read', () => db.prepare('SELECT source, COUNT(*) AS n FROM events GROUP BY source ORDER BY n DESC').all());

  // --- Health Connect (the Android app reads it, any client may post) ---------------
  r.get('/api/v1/health', 'read', () => health.healthStatus(ctx));
  r.put('/api/v1/health', 'write', ({ body }) => health.setHealthEnabled(ctx, body?.enabled));
  r.post('/api/v1/health/sync', 'write', ({ body }) => health.applyHealth(ctx, body ?? {}));

  // --- stats + export -------------------------------------------------------------
  r.get('/api/v1/stats', 'read', () => stats.overview(ctx));
  // Everything of one kind you've watched / read / listened to, by series (books), collection (movies) or show.
  r.get('/api/v1/stats/history/:kind', 'read', ({ params, query }) => {
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(params.kind)) throw new HttpError(400, 'invalid kind');
    return seriesHistory(ctx, params.kind, { lookup: query.lookup !== '0' });
  });
  // Everything finished, newest first, with how long each took.
  r.get('/api/v1/stats/finished', 'read', () => finishedShelf(ctx));
  r.get('/api/v1/stats/year/:year', 'read', ({ params }) => {
    const y = Number(params.year);
    if (!Number.isInteger(y) || y < 1970 || y > 2999) throw new HttpError(400, 'invalid year');
    return stats.yearInPixels(ctx, y);
  });
  r.get('/api/v1/connectors', 'read', () => connectors.listConnectors(ctx));
  r.put('/api/v1/connectors/:name', 'write', ({ params, body }) => connectors.configureConnector(ctx, params.name, body ?? {}));
  r.delete('/api/v1/connectors/:name', 'write', ({ params }) => (connectors.removeConnector(ctx, params.name), [204]));
  r.post('/api/v1/connectors/:name/sync', 'write', ({ params }) => connectors.syncConnector(ctx, params.name));
  r.post('/api/v1/connectors/:name/signin', 'write', ({ params, body }) => connectors.signInConnector(ctx, params.name, body ?? {}));
  r.get('/api/v1/services', 'read', () => services.listServices(ctx));
  r.put('/api/v1/services/:name', 'write', ({ params, body }) => services.configureService(ctx, params.name, body ?? {}));
  r.get('/api/v1/search', 'read', ({ query }) => searchTitles(ctx, query));
  r.get('/api/v1/search/seasons', 'read', ({ query }) => showSeasons(ctx, query));
  r.post('/api/v1/imports', 'write', ({ body }) => importFile(ctx, body ?? {}));
  r.get('/api/v1/family', 'read', () => family.familyStatus(ctx));
  r.post('/api/v1/family/signin', 'write', ({ body }) => family.familySignIn(ctx, body ?? {}));
  r.post('/api/v1/family/signup', 'write', ({ body }) => family.familySignUp(ctx, body ?? {}));
  r.post('/api/v1/family/signout', 'write', () => family.familySignOut(ctx));
  r.post('/api/v1/family/sync', 'write', () => family.familySync(ctx));
  r.post('/api/v1/family/oauth/start', 'write', ({ body }) => family.familyOAuthStart(ctx, body ?? {}));
  r.post('/api/v1/family/oauth/finish', 'write', ({ body }) => family.familyOAuthFinish(ctx, body ?? {}));
  r.post('/api/v1/family/profile', 'write', ({ body }) => family.familyProfile(ctx, body ?? {}));
  r.get('/api/v1/upnext', 'read', ({ query }) => library.upNext(ctx, { limit: Math.min(Math.max(Number(query.limit) || 30, 1), 200) }));
  r.get('/api/v1/connect', 'read', () => hub.hubStatus(ctx));
  r.post('/api/v1/connect/start', 'write', ({ body }) => hub.connectStart(ctx, body ?? {}));
  r.post('/api/v1/connect/disconnect', 'write', ({ body }) => hub.connectRemove(ctx, body ?? {}));
  r.get('/api/v1/calendar', 'read', ({ query }) => upcoming(ctx, { refresh: query.refresh === '1' }));
  // The Upcoming calendar for Google Calendar & co (all-day events, stable UIDs).
  // On the server, a read-only API key also works as ?key= (routes.js) so calendars can subscribe.
  // Upcoming → 128bit Calendar (on by default once signed in to a 128bit account).
  r.get('/api/v1/calendar/share', 'read', () => calendarShareSettings(ctx));
  r.put('/api/v1/calendar/share', 'write', ({ body }) => setCalendarShareSettings(ctx, body ?? {}));
  r.get('/api/v1/calendar.ics', 'read', async () => rawBody(upcomingIcs(await upcoming(ctx, { withCalendar: false })), 'text/calendar; charset=utf-8', '128bit-tracker-upcoming.ics'));
  // Release alerts: new episodes of what you watch, next books of series you read.
  r.get('/api/v1/alerts', 'read', async () => ({ settings: alerts.alertSettings(ctx), ...(await alerts.releaseAlerts(ctx)) }));
  r.post('/api/v1/alerts/seen', 'write', ({ body }) => alerts.markAlertsSeen(ctx, body?.keys ?? []));
  r.put('/api/v1/alerts/settings', 'write', ({ body }) => alerts.setAlertSettings(ctx, body ?? {}));
  r.get('/api/v1/trophies', 'read', () => ({ trophies: trophies.listTrophies(ctx), counts: trophies.trophyCounts(ctx), kinds: trophies.TROPHIES }));
  r.get('/api/v1/export', 'read', () => exportAll(db));
  r.post('/api/v1/import', 'write', ({ body }) => importAll(db, body));
}
