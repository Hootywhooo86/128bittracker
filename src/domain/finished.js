// The finished shelf: everything you've completed and how long it took.
//
// One entry per finished item, and for shows and anime one per finished season
// (the seasons live inside the one show, src/domain/seasons.js).
//
//   minutes  time actually spent: sessions logged here + sittings from 128bitPlay
//            (a game's platform play time when that is more)
//   days     calendar days from the first sign of you starting it to finishing it,
//            both counted (started and finished the same day = 1)
//
// Both are null when nothing recorded them (added as already finished, imported
// without dates): the shelf says so instead of guessing.
import { isShow, seasonsOf } from './seasons.js';
import { sittingMinutes } from '../../public/sitting.js';
import { toDay } from './dates.js';

const EVENTS = ['watch.session', 'listen.session', 'read.session', 'episode.watched', 'chapter.read'];
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const kindOf = (i) => (i.type === 'book' && i.meta.format === 'audiobook' ? 'audiobook' : i.type);

/** Which kinds of item an event can be about ("Dune" the film isn't "Dune" the audiobook). */
function eventKinds(type, d) {
  if (type === 'listen.session') return ['audiobook', 'podcast'];
  if (type === 'read.session' || type === 'chapter.read') return ['comic', 'manga', 'book'];
  return d.kind === 'movie' ? ['movie'] : ['show', 'anime'];
}

const seasonOf = (d) => {
  const n = Number(d.season ?? String(d.episode ?? '').match(/s(\d+)/i)?.[1]);
  return Number.isInteger(n) ? n : null;
};

/** Sittings by "kind|title": [{ from, to, minutes, season }]. */
function sittings(ctx) {
  const by = new Map();
  const rows = ctx.db.prepare(`SELECT type, occurred_at, payload FROM events WHERE type IN (${EVENTS.map(() => '?').join(',')})`).all(...EVENTS);
  for (const r of rows) {
    let d;
    try { d = JSON.parse(r.payload ?? '{}'); } catch { continue; }
    const title = norm(d.show ?? d.title ?? d.comic);
    if (!title) continue;
    const minutes = r.type === 'read.session' ? Number(d.minutes) || 0 : r.type.endsWith('.session') ? sittingMinutes(d, r.occurred_at) : 0;
    const start = Date.parse(d.started_at ?? '');
    const s = { from: Number.isFinite(start) ? new Date(start).toISOString() : r.occurred_at, to: r.occurred_at, minutes, season: seasonOf(d) };
    for (const k of eventKinds(r.type, d)) {
      const key = `${k}|${title}`;
      if (!by.has(key)) by.set(key, []);
      by.get(key).push(s);
    }
  }
  return by;
}

/** Days from start to finish, both counted; null when there's no real start. */
function daysBetween(start, end) {
  if (!start || !end || start > end) return null;
  const at = (iso) => Date.parse(`${toDay(new Date(iso))}T00:00:00Z`);
  return Math.round((at(end) - at(start)) / 86400_000) + 1;
}

/** An item's own started_at, unless it was only stamped when it was marked done. */
const realStart = (i, end) => (i.started_at && end && Date.parse(end) - Date.parse(i.started_at) > 60_000 ? i.started_at : null);
const earliest = (list) => list.filter(Boolean).sort()[0] ?? null;

export function finishedShelf(ctx) {
  const items = ctx.db.prepare("SELECT * FROM items WHERE status = 'done' OR type IN ('show', 'anime')").all().map((r) => ({ ...r, meta: JSON.parse(r.meta) }));
  const logged = new Map();
  for (const s of ctx.db.prepare('SELECT item_id, minutes, at FROM sessions').all()) {
    if (!logged.has(s.item_id)) logged.set(s.item_id, []);
    logged.get(s.item_id).push({ from: s.at, to: s.at, minutes: s.minutes, season: null });
  }
  const played = sittings(ctx);
  const out = [];

  const add = (i, kind, all, end, { season = null, fallbackStart = null } = {}) => {
    // A sitting that began after the finish is a re-watch, not part of getting there.
    // (An hour's slack: Play can report the finish just before the sitting that did it.)
    const limit = end ? new Date(Date.parse(end) + 3600_000).toISOString() : null;
    const mine = all.filter((s) => !limit || s.from <= limit);
    let minutes = mine.reduce((a, s) => a + s.minutes, 0);
    if (kind === 'game') minutes = Math.max(minutes, Number(i.meta.playtime_minutes) || 0);
    const started = earliest([fallbackStart, ...mine.map((s) => s.from)]);
    out.push({
      item_id: i.id, kind, title: i.title, creator: i.creator, cover_url: i.cover_url, rating: i.rating, season,
      started_at: started && end && started <= end ? started : null, finished_at: end,
      minutes: minutes > 0 ? Math.round(minutes) : null, days: daysBetween(started, end),
    });
  };

  for (const i of items) {
    const kind = kindOf(i);
    const all = [...(logged.get(i.id) ?? []), ...(played.get(`${kind}|${norm(i.title)}`) ?? [])];
    if (!isShow(i)) { add(i, kind, all, i.finished_at, { fallbackStart: realStart(i, i.finished_at) }); continue; }
    const seasons = Object.entries(seasonsOf(i)).filter(([s, x]) => Number(s) > 0 && x.done);
    const only = Object.keys(seasonsOf(i)).filter((s) => Number(s) > 0).length === 1;
    for (const [s, x] of seasons) {
      const n = Number(s);
      // Sessions without a season count when there's only one it could be.
      const mine = all.filter((e) => e.season === n || (e.season == null && only));
      add(i, kind, mine, x.done, { season: n, fallbackStart: only ? realStart(i, x.done) : null });
    }
  }
  out.sort((a, b) => String(b.finished_at ?? '').localeCompare(String(a.finished_at ?? '')) || a.title.localeCompare(b.title));
  return { total: out.length, minutes: out.reduce((a, e) => a + (e.minutes ?? 0), 0), items: out };
}
