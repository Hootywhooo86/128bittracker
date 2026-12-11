// The Library: anything you play, watch, read or listen to.
// Games, shows, movies, books, anime, manga, podcasts, music — or your own type.
import { HttpError, notFound } from '../api/errors.js';
import { tx } from '../db/tx.js';
import { checkTrophy } from './trophies.js';
import { finishAll, isShow, setSeasonProgress } from './seasons.js';

export const ITEM_TYPES = {
  game:    { icon: '🎮', unit: '%' },
  movie:   { icon: '🎬', unit: null },
  show:    { icon: '📺', unit: 'episodes' },
  book:    { icon: '📚', unit: 'pages' },
  anime:   { icon: '🌸', unit: 'episodes' },
  manga:   { icon: '🗯️', unit: 'chapters' },
  comic:   { icon: '💥', unit: 'issues' },
  podcast: { icon: '🎙️', unit: 'episodes' },
  music:   { icon: '💿', unit: 'tracks' },
  course:  { icon: '🎓', unit: 'lessons' },
  other:   { icon: '📦', unit: null },
};
export const STATUSES = ['planned', 'active', 'on_hold', 'done', 'dropped'];
const STATUS_EVENT = { active: 'item.started', done: 'item.completed', dropped: 'item.dropped' };

function validate(input, partial) {
  const out = {};
  const str = (k, max) => {
    if (input[k] === undefined) return;
    out[k] = input[k] == null || input[k] === '' ? null : String(input[k]).slice(0, max);
  };
  if (!partial || input.title !== undefined) {
    const title = String(input.title ?? '').trim();
    if (!title || title.length > 200) throw new HttpError(400, 'title is required (max 200 chars)');
    out.title = title;
  }
  if (!partial || input.type !== undefined) {
    const type = String(input.type ?? 'other');
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(type)) throw new HttpError(400, 'type must be a lowercase slug');
    out.type = type;
  }
  if (input.status !== undefined) {
    if (!STATUSES.includes(input.status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
    out.status = input.status;
  }
  if (input.rating !== undefined) {
    const r = input.rating == null ? null : Number(input.rating);
    if (r != null && !(Number.isInteger(r) && r >= 1 && r <= 10)) throw new HttpError(400, 'rating must be an integer 1..10');
    out.rating = r;
  }
  for (const k of ['progress', 'progress_total', 'year']) {
    if (input[k] === undefined) continue;
    const n = input[k] == null || input[k] === '' ? null : Number(input[k]);
    if (n != null && (!Number.isFinite(n) || n < 0)) throw new HttpError(400, `${k} must be a non-negative number`);
    out[k] = k === 'progress' ? n ?? 0 : n;
  }
  str('creator', 120);
  str('cover_url', 1000);
  str('review', 5000);
  if (out.cover_url && !/^https?:\/\//.test(out.cover_url)) throw new HttpError(400, 'cover_url must be http(s)');
  if (input.meta !== undefined) {
    if (typeof input.meta !== 'object' || input.meta == null || Array.isArray(input.meta)) throw new HttpError(400, 'meta must be an object');
    out.meta = JSON.stringify(input.meta);
  }
  return out;
}

export function hydrate(row) {
  if (!row) return row;
  return { ...row, meta: JSON.parse(row.meta), icon: ITEM_TYPES[row.type]?.icon ?? '📦' };
}

function getRow(ctx, id) {
  const row = ctx.db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) throw notFound('item');
  return row;
}

export function getItem(ctx, id) {
  const item = hydrate(getRow(ctx, id));
  item.sessions = ctx.db.prepare('SELECT * FROM sessions WHERE item_id = ? ORDER BY at DESC LIMIT 50').all(id);
  item.minutes_total = ctx.db.prepare('SELECT COALESCE(SUM(minutes),0) AS m FROM sessions WHERE item_id = ?').get(id).m;
  // A show has one per finished season: the newest is its badge.
  item.trophies = ctx.db.prepare('SELECT kind, season, title, earned_at FROM trophies WHERE item_id = ? ORDER BY COALESCE(season, 0)').all(id);
  item.trophy = item.trophies.at(-1) ?? null;
  item.collections = ctx.db
    .prepare('SELECT c.id, c.name FROM collections c JOIN collection_items ci ON ci.collection_id = c.id WHERE ci.item_id = ?')
    .all(id);
  return item;
}

export function findByExternal(ctx, source, externalId) {
  return hydrate(ctx.db.prepare('SELECT * FROM items WHERE source = ? AND external_id = ?').get(source, String(externalId)));
}

export function listItems(ctx, { type, status, q, collection, sort = 'updated', limit = 100, offset = 0 } = {}) {
  const where = [];
  const args = [];
  // "audiobook" is a book with format audiobook; "book" leaves those out.
  if (type === 'audiobook') where.push("i.type = 'book' AND json_extract(i.meta, '$.format') = 'audiobook'");
  else if (type === 'book') where.push("i.type = 'book' AND COALESCE(json_extract(i.meta, '$.format'), '') <> 'audiobook'");
  else if (type) { where.push('i.type = ?'); args.push(type); }
  if (status) { where.push('i.status = ?'); args.push(status); }
  if (q) { where.push('(i.title LIKE ? OR i.creator LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  if (collection) {
    where.push('i.id IN (SELECT item_id FROM collection_items WHERE collection_id = ?)');
    args.push(Number(collection));
  }
  const order = {
    updated: 'i.updated_at DESC',
    title: 'i.title COLLATE NOCASE',
    rating: 'i.rating DESC NULLS LAST, i.title',
    created: 'i.created_at DESC',
    // A list's own order (only with collection=).
    position: collection ? `(SELECT position FROM collection_items WHERE collection_id = ${Number(collection)} AND item_id = i.id), i.title` : null,
  }[sort];
  if (!order) throw new HttpError(400, 'sort must be updated|title|rating|created|position');
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const o = Math.max(Number(offset) || 0, 0);
  return ctx.db
    .prepare(`SELECT i.*, (SELECT kind FROM trophies t WHERE t.item_id = i.id) AS trophy_kind FROM items i ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ${n} OFFSET ${o}`)
    .all(...args)
    .map(hydrate);
}

export function createItem(ctx, input, { source = 'manual', externalId = null, quiet = false } = {}) {
  const v = validate(input, false);
  audiobookDone(v.type, v, v.status);
  const now = new Date().toISOString();
  const status = v.status ?? 'planned';
  const res = ctx.db
    .prepare(
      `INSERT INTO items (type, title, creator, year, cover_url, status, progress, progress_total, rating, review, source, external_id, meta, started_at, finished_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      v.type, v.title, v.creator ?? null, v.year ?? null, v.cover_url ?? null, status, v.progress ?? 0,
      v.progress_total ?? null, v.rating ?? null, v.review ?? null, source, externalId, v.meta ?? '{}',
      status === 'active' || status === 'done' ? now : null, status === 'done' ? now : null, now, now,
    );
  const item = getItem(ctx, Number(res.lastInsertRowid));
  // Bulk imports (a whole Steam library) stay off the timeline; trophies still count.
  if (!quiet) {
    ctx.events.emit('item.added', ref(item), { title: `${item.icon} Added ${item.title}` });
    if (STATUS_EVENT[status]) emitStatus(ctx, item, status);
  }
  return withTrophy(ctx, item);
}

/**
 * A show's progress and "done" are about its seasons (src/domain/seasons.js): progress
 * is the season you're on, and marking it done finishes the seasons out so far (a new
 * season announced keeps it in progress, at that season). Changes that bring their own
 * meta.seasons (the episode tracker, the cloud) go in as they are.
 */
function showInput(item, input) {
  if (!isShow({ type: input.type ?? item.type }) || input.meta?.seasons) return input;
  if (input.status === 'done' && item.status !== 'done') {
    const p = finishAll(item);
    // Not "done" while a later season is out there: in progress, at that season.
    return { ...input, ...p, meta: { ...(input.meta ?? {}), ...p.meta }, status: p.status ?? item.status };
  }
  if (input.progress !== undefined && input.progress !== item.progress) {
    const p = setSeasonProgress(item, item.meta?.season ?? 1, input.progress);
    return { ...input, ...p, meta: { ...(input.meta ?? {}), ...p.meta }, status: input.status ?? p.status };
  }
  return input;
}

/** An audiobook this far in is finished: the last minutes are often credits or an outro. */
export const AUDIOBOOK_DONE_PCT = 98;

/** In progress at 98%+ of an audiobook → done (v.meta is JSON text, as validate() gives it). */
function audiobookDone(type, v, status) {
  if (type !== 'book' || status !== 'active' || v.meta === undefined) return;
  const meta = JSON.parse(v.meta);
  if (meta.format !== 'audiobook' || !(Number(meta.pct ?? meta.listened_pct) >= AUDIOBOOK_DONE_PCT)) return;
  v.status = 'done';
  v.meta = JSON.stringify({ ...meta, pct: 100 });
}

/** Award any trophy the item just earned; flags it as `new_trophy` for the UI. */
function withTrophy(ctx, item) {
  const earned = checkTrophy(ctx, item);
  return earned ? { ...item, trophy: earned, new_trophy: earned } : item;
}

export function updateItem(ctx, id, input) {
  const before = getRow(ctx, id);
  input = showInput(hydrate({ ...before }), input);
  const v = validate(input, true);
  // meta is merged, so one feature (season, 100%, synced achievements) never wipes another's keys.
  if (v.meta !== undefined) {
    const merged = { ...JSON.parse(before.meta), ...JSON.parse(v.meta) };
    for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
    v.meta = JSON.stringify(merged);
    // Only when this change brings the listening position (not a manual "still listening").
    if (input.meta?.pct !== undefined || input.meta?.listened_pct !== undefined) audiobookDone(before.type, v, v.status ?? before.status);
  }
  const now = new Date().toISOString();
  if (v.status && v.status !== before.status) {
    if (v.status === 'active' && !before.started_at) v.started_at = now;
    if (v.status === 'done') {
      v.finished_at = now;
      if (!before.started_at) v.started_at = now;
      if (before.progress_total && v.progress === undefined) v.progress = before.progress_total;
    }
  }
  const keys = Object.keys(v);
  if (keys.length) {
    v.updated_at = now;
    keys.push('updated_at');
    ctx.db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => v[k]), id);
  }
  const item = getItem(ctx, id);
  if (v.status && v.status !== before.status && STATUS_EVENT[v.status]) emitStatus(ctx, item, v.status);
  if (v.rating != null && v.rating !== before.rating) {
    ctx.events.emit('item.rated', { ...ref(item), rating: v.rating }, { title: `⭐ Rated ${item.title} ${v.rating}/10` });
  }
  return withTrophy(ctx, item);
}

export function deleteItem(ctx, id) {
  getRow(ctx, id);
  // The trophy stays on the shelf, detached from the deleted item.
  const { uid } = getRow(ctx, id);
  if (uid) tombstone(ctx, 'item', uid);
  ctx.db.prepare('UPDATE trophies SET item_id = NULL WHERE item_id = ?').run(id);
  ctx.db.prepare('DELETE FROM items WHERE id = ?').run(id);
}

/** Log a play/watch/read session: time spent and/or new progress. */
export function addSession(ctx, id, input = {}, { source = 'manual', at } = {}) {
  const item = getRow(ctx, id);
  const minutes = input.minutes == null ? 0 : Number(input.minutes);
  if (!(minutes >= 0) || minutes > 24 * 60) throw new HttpError(400, 'minutes must be 0..1440');
  const progress = input.progress == null ? null : Number(input.progress);
  if (progress != null && !(progress >= 0)) throw new HttpError(400, 'progress must be >= 0');
  if (minutes === 0 && progress == null) throw new HttpError(400, 'session needs minutes or progress');
  const when = at ?? new Date().toISOString();
  tx(ctx.db, () => {
    ctx.db
      .prepare('INSERT INTO sessions (item_id, minutes, progress, note, at, source) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, minutes, progress, input.note ? String(input.note).slice(0, 500) : null, when, source);
    const patch = { updated_at: new Date().toISOString() };
    if (progress != null && !isShow(item)) patch.progress = progress;
    if (item.status === 'planned' || item.status === 'on_hold') {
      patch.status = 'active';
      patch.started_at = item.started_at ?? when;
    }
    const keys = Object.keys(patch);
    ctx.db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), id);
  });
  // A show's progress is its current season's: put it there too.
  if (isShow(item) && progress != null) updateItem(ctx, id, { progress });
  const updated = getItem(ctx, id);
  const what = minutes ? `${Math.round(minutes)} min` : `progress ${progress}`;
  ctx.events.emit('item.session', { ...ref(updated), minutes, progress }, { title: `${updated.icon} ${updated.title} · ${what}`, occurred_at: when });
  if (item.status !== updated.status) emitStatus(ctx, updated, updated.status);
  return withTrophy(ctx, updated);
}

function ref(item) {
  return { item_id: item.id, type: item.type, title: item.title, source: item.source, external_id: item.external_id };
}

function emitStatus(ctx, item, status) {
  const verb = { active: 'Started', done: 'Finished', dropped: 'Dropped' }[status];
  ctx.events.emit(STATUS_EVENT[status], ref(item), { title: `${item.icon} ${verb} ${item.title}` });
}

// --- lists (collections) ---------------------------------------------------
// Ordered lists of Library items. kind says which 128bitPlay screen a list shows
// on (movie, show, anime, book, game, or mixed for all); show_in_play puts it
// there; is_public lets anyone with its share code see it.

export const LIST_KINDS = ['mixed', 'movie', 'show', 'anime', 'book', 'game', 'music', 'podcast', 'comic', 'manga'];

const listRow = (ctx, id) => {
  const row = ctx.db
    .prepare('SELECT c.*, (SELECT COUNT(*) FROM collection_items ci WHERE ci.collection_id = c.id) AS item_count FROM collections c WHERE c.id = ?')
    .get(id);
  return row ? { ...row, show_in_play: !!row.show_in_play, is_public: !!row.is_public } : null;
};

export function listCollections(ctx) {
  return ctx.db
    .prepare('SELECT c.id FROM collections c ORDER BY c.position, c.name')
    .all()
    .map((r) => listRow(ctx, r.id));
}

export function getCollection(ctx, id) {
  const row = listRow(ctx, id);
  if (!row) throw notFound('list');
  return row;
}

function listFields(input, partial) {
  const out = {};
  if (!partial || input.name !== undefined) {
    const n = String(input.name ?? '').trim();
    if (!n || n.length > 60) throw new HttpError(400, 'name is required (max 60 chars)');
    out.name = n;
  }
  if (input.description !== undefined) out.description = input.description ? String(input.description).slice(0, 500) : null;
  if (input.kind !== undefined) {
    if (!LIST_KINDS.includes(input.kind)) throw new HttpError(400, `kind must be one of ${LIST_KINDS.join(', ')}`);
    out.kind = input.kind;
  }
  if (input.show_in_play !== undefined) out.show_in_play = input.show_in_play ? 1 : 0;
  if (input.is_public !== undefined) out.is_public = input.is_public ? 1 : 0;
  return out;
}

export function createCollection(ctx, input = {}) {
  const v = listFields(input, false);
  const now = new Date().toISOString();
  const position = ctx.db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS p FROM collections').get().p;
  try {
    const res = ctx.db
      .prepare('INSERT INTO collections (name, description, kind, show_in_play, is_public, position, created_at, updated_at, uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(v.name, v.description ?? null, v.kind ?? 'mixed', v.show_in_play ?? 1, v.is_public ?? 0, position, now, now, input.uid ?? null);
    return listRow(ctx, Number(res.lastInsertRowid));
  } catch (err) {
    if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'you already have a list with that name');
    throw err;
  }
}

export function updateCollection(ctx, id, input = {}) {
  getCollection(ctx, id);
  const v = listFields(input, true);
  v.updated_at = new Date().toISOString();
  const keys = Object.keys(v);
  try {
    ctx.db.prepare(`UPDATE collections SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => v[k]), id);
  } catch (err) {
    if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'you already have a list with that name');
    throw err;
  }
  return listRow(ctx, id);
}

export function deleteCollection(ctx, id) {
  const row = ctx.db.prepare('SELECT uid FROM collections WHERE id = ?').get(id);
  if (!row) throw notFound('list');
  if (row.uid) tombstone(ctx, 'list', row.uid);
  ctx.db.prepare('DELETE FROM collections WHERE id = ?').run(id);
}

export function setCollectionMembership(ctx, collectionId, itemId, member) {
  const list = ctx.db.prepare('SELECT uid FROM collections WHERE id = ?').get(collectionId);
  if (!list) throw notFound('list');
  const item = getRow(ctx, itemId);
  const now = new Date().toISOString();
  if (member) {
    const position = ctx.db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS p FROM collection_items WHERE collection_id = ?').get(collectionId).p;
    ctx.db.prepare('INSERT OR IGNORE INTO collection_items (collection_id, item_id, position, updated_at) VALUES (?, ?, ?, ?)').run(collectionId, itemId, position, now);
  } else {
    const res = ctx.db.prepare('DELETE FROM collection_items WHERE collection_id = ? AND item_id = ?').run(collectionId, itemId);
    if (res.changes && list.uid && item.uid) tombstone(ctx, 'list_item', `${list.uid}|${item.uid}`);
  }
  ctx.db.prepare('UPDATE collections SET updated_at = ? WHERE id = ?').run(now, collectionId);
}

/** New order for a list: item ids, first to last. Items not named keep their place after them. */
export function reorderCollection(ctx, collectionId, itemIds = []) {
  getCollection(ctx, collectionId);
  if (!Array.isArray(itemIds)) throw new HttpError(400, 'send item_ids as an array');
  const now = new Date().toISOString();
  const current = ctx.db.prepare('SELECT item_id FROM collection_items WHERE collection_id = ? ORDER BY position, rowid').all(collectionId).map((r) => r.item_id);
  const wanted = itemIds.map(Number).filter((id) => current.includes(id));
  const order = [...new Set([...wanted, ...current])];
  tx(ctx.db, () => {
    order.forEach((itemId, i) => {
      ctx.db.prepare('UPDATE collection_items SET position = ?, updated_at = ? WHERE collection_id = ? AND item_id = ?').run(i, now, collectionId, itemId);
    });
  });
  return listItems(ctx, { collection: collectionId, sort: 'position', limit: 500 });
}

/** Remember a delete so it reaches the cloud (and so 128bitPlay stops showing it). */
export function tombstone(ctx, kind, uid) {
  ctx.db.prepare('INSERT OR REPLACE INTO tombstones (kind, uid, at) VALUES (?, ?, ?)').run(kind, uid, new Date().toISOString());
}

/** Continue watching: shows and anime in progress with the next episode, most recent first. */
export function upNext(ctx, { limit = 30 } = {}) {
  return ctx.db
    .prepare(`SELECT * FROM items WHERE type IN ('show','anime') AND status = 'active'
               AND (progress_total IS NULL OR progress < progress_total) ORDER BY updated_at DESC LIMIT ?`)
    .all(limit)
    .map(hydrate)
    .map((i) => ({ ...i, next: { season: i.meta.season ?? 1, number: Math.floor(i.progress) + 1 } }));
}
