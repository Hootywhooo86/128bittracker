// Release alerts: a new episode of a show / anime you watch airing today or
// soon, or the next book of a series you're reading coming out.
//
//   episodes  from the Upcoming calendar (calendar.js), for shows/anime you're
//             watching, paused or finished (a new season) — not ones only planned
//   books     from each series' Audible list (series.js caches it in kv
//             'aud.series.<asin>'): books releasing after the furthest one you finished
//
// Each alert has a stable key. The phone schedules one notification per key at
// ~9:00 on the day (kv 'alerts.notified'); the web shows a NEW strip on Home until
// dismissed (kv 'alerts.seen'). Both fire once per key. Turned off in Settings
// (kv 'alerts.settings' { release: false }; `finished` is the phone's BOOK DONE notifications). Runs on the server and the phone.
import { upcoming } from './calendar.js';
import { toDay, addDays } from '../domain/dates.js';

const EPISODE_DAYS = 7; // episodes airing within a week get a notification planned
const BOOK_DAYS = 90; // books: further out than this, Audible's date often moves
const SOON_DAYS = 1; // today and tomorrow: the Home strip
export const NOTIFY_HOUR = 9;
const KEEP_DAYS = 120; // forget fired keys after this

const kvGet = (ctx, k) => {
  const v = ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value;
  try { return v ? JSON.parse(v) : null; } catch { return null; }
};
const kvPut = (ctx, k, v) =>
  ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

export function alertSettings(ctx) {
  const s = kvGet(ctx, 'alerts.settings') ?? {};
  return { release: s.release !== false, finished: s.finished !== false };
}

export function setAlertSettings(ctx, input = {}) {
  const s = { ...alertSettings(ctx) };
  if (input.release !== undefined) s.release = !!input.release;
  if (input.finished !== undefined) s.finished = !!input.finished;
  kvPut(ctx, 'alerts.settings', s);
  return s;
}

const WATCHED = new Set(['active', 'on_hold', 'done']);

/** Episodes from the Upcoming calendar → alerts. */
function episodeAlerts(ctx, entries, today) {
  const until = addDays(today, EPISODE_DAYS);
  const status = new Map();
  const statusOf = (id) => {
    if (!status.has(id)) status.set(id, ctx.db.prepare('SELECT status FROM items WHERE id = ?').get(id)?.status ?? null);
    return status.get(id);
  };
  const out = [];
  for (const e of entries ?? []) {
    if (e?.kind !== 'episode' || !e.date || e.date < today || e.date > until) continue;
    if (!e.item_id || !WATCHED.has(statusOf(e.item_id))) continue;
    const ep = e.number != null ? `${e.season != null ? `s${e.season}` : ''}e${e.number}` : e.date;
    out.push({
      key: `ep:${e.item_id}:${ep}`,
      kind: 'episode',
      type: e.type === 'anime' ? 'anime' : 'show',
      title: e.title,
      detail: e.detail ?? '',
      date: e.date,
      item_id: e.item_id,
      cover_url: e.cover_url ?? null,
    });
  }
  return out;
}

/** The next books of series you're reading, from the cached Audible lists. */
function bookAlerts(ctx, today) {
  const until = addDays(today, BOOK_DAYS);
  const rows = ctx.db
    .prepare("SELECT id, title, status, meta FROM items WHERE type = 'book' AND status <> 'planned' AND json_extract(meta, '$.series_asin') IS NOT NULL")
    .all();
  const series = new Map();
  for (const r of rows) {
    let m = {};
    try { m = JSON.parse(r.meta ?? '{}') ?? {}; } catch { /* bad meta */ }
    const s = series.get(m.series_asin) ?? { name: m.series, furthest: null, audio: 0, print: 0, item_id: r.id, mine: new Set() };
    const pos = Number(m.series_position);
    if (r.status === 'done' && Number.isFinite(pos)) s.furthest = Math.max(s.furthest ?? -Infinity, pos);
    if (m.format === 'audiobook') s.audio++; else s.print++;
    if (m.asin) s.mine.add(m.asin);
    s.mine.add(String(r.title).toLowerCase());
    series.set(m.series_asin, s);
  }
  const out = [];
  for (const [asin, s] of series) {
    const books = kvGet(ctx, `aud.series.${asin}`)?.books;
    if (!Array.isArray(books)) continue;
    for (const b of books) {
      const date = /^\d{4}-\d{2}-\d{2}/.test(b?.release_date ?? '') ? b.release_date.slice(0, 10) : null;
      if (!date || date < today || date > until) continue;
      if (s.furthest != null && b.position != null && Number(b.position) <= s.furthest) continue;
      if (s.mine.has(b.asin) || s.mine.has(String(b.title ?? '').toLowerCase())) continue;
      const format = s.audio > s.print ? 'audiobook' : 'book';
      out.push({
        key: `book:${b.asin ?? `${asin}:${b.position}`}`,
        kind: 'book',
        type: format,
        title: b.title ?? 'New book',
        detail: `${s.name ?? 'Series'}${b.position != null ? ` #${b.position}` : ''} · ${format === 'audiobook' ? 'Audiobook out' : 'Book out'}`,
        date,
        item_id: s.item_id,
        cover_url: b.cover_url ?? null,
      });
    }
  }
  return out;
}

/**
 * Every release worth an alert, soonest first: { key, kind, type, title, detail,
 * date, item_id, cover_url, soon, seen }. `soon` = today or tomorrow.
 */
export async function releaseAlerts(ctx, { now = new Date(), entries } = {}) {
  const settings = alertSettings(ctx);
  if (!settings.release) return { enabled: false, alerts: [] };
  const today = toDay(now);
  const cal = entries ?? (await upcoming(ctx).catch(() => []));
  const seen = kvGet(ctx, 'alerts.seen') ?? {};
  const byKey = new Map();
  for (const a of [...episodeAlerts(ctx, cal, today), ...bookAlerts(ctx, today)]) if (!byKey.has(a.key)) byKey.set(a.key, a);
  const soonUntil = addDays(today, SOON_DAYS);
  const alerts = [...byKey.values()]
    .map((a) => ({ ...a, soon: a.date <= soonUntil, seen: !!seen[a.key] }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  return { enabled: true, alerts };
}

const prune = (map, now) => {
  const cutoff = now.getTime() - KEEP_DAYS * 86400_000;
  for (const [k, v] of Object.entries(map)) if (!(Date.parse(v) > cutoff)) delete map[k];
  return map;
};

/** The web's NEW strip: dismissed alerts don't come back. */
export function markAlertsSeen(ctx, keys = [], now = new Date()) {
  const seen = prune(kvGet(ctx, 'alerts.seen') ?? {}, now);
  for (const k of [].concat(keys ?? [])) if (typeof k === 'string' && k.length <= 200) seen[k] = now.toISOString();
  kvPut(ctx, 'alerts.seen', seen);
  return { seen: Object.keys(seen).length };
}

/** Stable 31-bit notification id per key, clear of the habit reminders' ids (tracker id × 10 + day). */
export function alertNotificationId(key) {
  let h = 2166136261;
  for (const ch of String(key)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return 1_000_000_000 + ((h >>> 0) % 1_000_000_000);
}
export const isAlertNotification = (id) => Number(id) >= 1_000_000_000;

const EMOJI = { show: '📺', anime: '🌸', audiobook: '🎧', book: '📚' };

/**
 * Pure: which of these alerts to hand to Android now, each once. An alert gets
 * a notification at NOTIFY_HOUR on its day, or right away when that's already
 * past today. Returns { schedule: [{ id, key, title, body, at }], notified }
 * where `notified` is the updated key → time map to store.
 */
export function planAlertNotifications(alerts, notified = {}, now = new Date()) {
  const next = prune({ ...notified }, now);
  const today = toDay(now);
  const schedule = [];
  for (const a of alerts ?? []) {
    if (next[a.key]) continue;
    if (a.date < today) { next[a.key] = now.toISOString(); continue; } // missed: don't ring late
    const [y, m, d] = a.date.split('-').map(Number);
    let at = new Date(y, m - 1, d, NOTIFY_HOUR, 0, 0, 0);
    if (at <= now) at = new Date(now.getTime() + 3000);
    schedule.push({
      id: alertNotificationId(a.key),
      key: a.key,
      title: `${EMOJI[a.type] ?? '✨'} NEW: ${a.title}`,
      body: a.kind === 'episode' ? `${a.detail ? `${a.detail} · ` : ''}out today` : a.detail,
      at,
    });
    next[a.key] = at.toISOString();
  }
  return { schedule, notified: next };
}

/**
 * For the phone: what to schedule. Call `commit()` once Android took them, so a
 * refused permission doesn't use up the alerts.
 */
export async function alertNotifications(ctx, { now = new Date(), entries } = {}) {
  const { enabled, alerts } = await releaseAlerts(ctx, { now, entries });
  if (!enabled) return { enabled, schedule: [], commit() {} };
  const { schedule, notified } = planAlertNotifications(alerts, kvGet(ctx, 'alerts.notified') ?? {}, now);
  return { enabled, schedule, commit: () => kvPut(ctx, 'alerts.notified', notified) };
}
