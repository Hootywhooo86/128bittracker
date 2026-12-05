// What you watched and played elsewhere → the Library. Shared by the watch &
// play file imports (Netflix, Prime Video, YouTube, GOG, Epic) and the live
// connectors that bring whole shows (Simkl).
//
//   applyShow    one item per show, seasons inside (src/domain/seasons.js);
//                progress only ever moves forward, so re-importing is safe
//   applyMovie   one item per movie; a finished movie stays finished
//   applyGame    one item per game; play time is a running total, increases
//                become sessions (like the Steam / Xbox connectors)
//   addWatchSessions  time spent, one session per item per day, never twice
//   recordDayEvent    a per-day summary on the timeline, replaced when it grows
//
// A title already in the Library (added by hand or by another service) is
// reused instead of added twice. Runs on the server and the phone.
import { addSession, createItem, findByExternal, getItem, updateItem } from '../domain/library.js';
import { seasonPatch, seasonsOf } from '../domain/seasons.js';
import { normalizeEnvelope } from '../domain/events.js';

/** A comparable form of a title: "The Office (U.S.)" ≈ "the office u s". */
export const titleKey = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** An item of one of these types with the same title, from any source. */
export function findByTitle(ctx, types, title) {
  const key = titleKey(title);
  if (!key) return null;
  const rows = ctx.db.prepare(`SELECT id, title FROM items WHERE type IN (${types.map(() => '?').join(',')}) ORDER BY id`).all(...types);
  const hit = rows.find((r) => titleKey(r.title) === key);
  return hit ? getItem(ctx, hit.id) : null;
}

const clean = (o = {}) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));
const rating = (r) => (Number(r) > 0 ? Math.min(10, Math.max(1, Math.round(Number(r)))) : null);

function setFinished(ctx, item, when) {
  if (when && item.status === 'done') ctx.db.prepare('UPDATE items SET finished_at = ? WHERE id = ?').run(when, item.id);
}

/**
 * entry = { id, type?: 'show'|'anime', title, year?, cover_url?, status?, rating?,
 *           seasons?: { [n]: { p, n? } }, meta?, finished_at? }
 * status is the service's word for it: on_hold / dropped / planned are kept,
 * done finishes the seasons you watched (when their length isn't known).
 */
export function applyShow(ctx, source, entry, { matchTitle = true } = {}) {
  const type = entry.type === 'anime' ? 'anime' : 'show';
  let item = findByExternal(ctx, source, entry.id) ?? (matchTitle ? findByTitle(ctx, ['show', 'anime'], entry.title) : null);
  let added = false;
  if (!item) {
    const created = createItem(ctx, { type, title: String(entry.title).slice(0, 200), year: entry.year ?? null, cover_url: entry.cover_url ?? null, status: 'planned', meta: clean(entry.meta) },
      { source, externalId: String(entry.id), quiet: true });
    item = getItem(ctx, created.id);
    added = true;
  }
  const seasons = seasonsOf(item);
  for (const [k, v] of Object.entries(entry.seasons ?? {})) {
    const s = Number(k);
    if (!Number.isInteger(s) || s < 0) continue;
    const x = (seasons[s] ??= { p: 0 });
    x.p = Math.max(x.p, Math.floor(Number(v?.p) || 0));
    if (Number(v?.n) > 0 && !x.n) x.n = Number(v.n);
  }
  if (entry.status === 'done') for (const x of Object.values(seasons)) if (x.p > 0 && !x.n) x.n = x.p;
  const patch = Object.keys(seasons).length ? seasonPatch(item, seasons) : {};
  const input = { ...patch, meta: { ...clean(entry.meta), ...(patch.meta ?? {}) } };
  if (entry.status === 'on_hold' || entry.status === 'dropped') input.status = entry.status;
  const r = rating(entry.rating);
  if (r && r !== item.rating) input.rating = r;
  if (!item.cover_url && entry.cover_url) input.cover_url = entry.cover_url;
  if (!item.year && entry.year) input.year = entry.year;
  const updated = updateItem(ctx, item.id, input);
  setFinished(ctx, updated, entry.finished_at);
  return { item: updated, added };
}

/** entry = { id, title, year?, cover_url?, status?, rating?, finished_at?, meta? } */
export function applyMovie(ctx, source, entry, { matchTitle = true } = {}) {
  let item = findByExternal(ctx, source, entry.id) ?? (matchTitle ? findByTitle(ctx, ['movie'], entry.title) : null);
  if (!item) {
    const created = createItem(ctx, { type: 'movie', title: String(entry.title).slice(0, 200), year: entry.year ?? null, cover_url: entry.cover_url ?? null,
      status: entry.status ?? 'planned', rating: rating(entry.rating), meta: clean(entry.meta) }, { source, externalId: String(entry.id), quiet: true });
    setFinished(ctx, created, entry.finished_at);
    return { item: created, added: true };
  }
  const input = { meta: clean(entry.meta) };
  // Finished stays finished: a later partial re-watch doesn't undo it.
  if (entry.status && entry.status !== item.status && !(item.status === 'done' && entry.status !== 'dropped')) input.status = entry.status;
  const r = rating(entry.rating);
  if (r && r !== item.rating) input.rating = r;
  if (!item.cover_url && entry.cover_url) input.cover_url = entry.cover_url;
  if (!item.year && entry.year) input.year = entry.year;
  const updated = updateItem(ctx, item.id, input);
  if (input.status === 'done') setFinished(ctx, updated, entry.finished_at);
  return { item: updated, added: false };
}

/**
 * game = { id, title, platform, playtime_minutes?, last_played?, cover_url?, status?, meta? }
 * The same game from another source (Steam, a manual entry) is reused: its
 * play time only grows, and only its own source adds sessions for it.
 */
export function applyGame(ctx, source, game) {
  const own = findByExternal(ctx, source, game.id);
  const item = own ?? findByTitle(ctx, ['game'], game.title);
  const minutes = game.playtime_minutes == null ? null : Math.max(0, Math.round(game.playtime_minutes));
  const meta = clean({ ...game.meta, platform: game.platform ?? (item ? undefined : source), playtime_minutes: minutes, last_played: game.last_played });
  if (!item) {
    const created = createItem(ctx, { type: 'game', title: String(game.title).slice(0, 200), cover_url: game.cover_url ?? null,
      status: game.status ?? (minutes ? 'active' : 'planned'), meta }, { source, externalId: String(game.id), quiet: true });
    return { item: created, added: true, minutes: 0 };
  }
  const before = item.meta?.playtime_minutes ?? null;
  let delta = 0;
  if (own) {
    delta = minutes != null && before != null ? minutes - before : 0;
    if (delta > 0) addSession(ctx, item.id, { minutes: Math.min(delta, 1440), note: `${source} import` }, { source, at: game.last_played ?? undefined });
  } else {
    // Someone else's item: keep its platform, only let the total grow.
    delete meta.platform;
    if (minutes == null || (before != null && minutes <= before)) delete meta.playtime_minutes;
  }
  const patch = { meta };
  if (!item.cover_url && game.cover_url) patch.cover_url = game.cover_url;
  const updated = updateItem(ctx, item.id, patch);
  return { item: updated, added: false, minutes: Math.max(0, delta) };
}

/** sessions = [{ at (ISO), minutes, note? }]; one per (item, at) ever. Returns minutes added. */
export function addWatchSessions(ctx, itemId, source, sessions) {
  let total = 0;
  const seen = ctx.db.prepare('SELECT 1 FROM sessions WHERE item_id = ? AND at = ? AND source = ?');
  for (const s of sessions) {
    const minutes = Math.min(1440, Math.round(s.minutes));
    if (!(minutes > 0) || !s.at || seen.get(itemId, s.at, source)) continue;
    addSession(ctx, itemId, { minutes, note: s.note ?? `${source} history` }, { source, at: s.at });
    total += minutes;
  }
  return total;
}

/** One summary event per day (YouTube videos, music listened): replaced as the day fills up. */
export function recordDayEvent(ctx, ev) {
  const e = normalizeEnvelope(ev);
  ctx.db.prepare('DELETE FROM events WHERE id = ?').run(e.id);
  ctx.events.record(e);
  return e;
}
