// Upcoming → your calendars, and your 128bit Calendar → Upcoming.
//
//   128bit Calendar  Each Upcoming episode / release goes out on the 128bit family
//                    feed as a `calendar.entry` event (app 'tracker'), one per
//                    episode or release, with a stable id, so 128bit Calendar can
//                    show it on its day. Changed entries are sent again (same id
//                    replaces), and ones no longer coming (you dropped the show,
//                    the date moved) are deleted from the feed.
//                    Events made in 128bit Calendar (`event.created` from
//                    bitcalendar) come back the other way onto Tracker's Upcoming.
//   Phone calendar   mobile/src/phone-calendar.js writes the same entries
//                    (phoneCalendarEvents) into a calendar on the phone.
//
// Pure apart from the kv table; shared by the server and the phone.
import { entryKind, entrySummary, entryUid } from './ics.js';
import { toDay } from '../domain/dates.js';

export const CAL_TYPE = 'calendar.entry';
const FEED_PREFIX = 'tracker-cal:';
const MAX_PER_SYNC = 500; // family_insert takes at most 500 at a time

const kvGet = (ctx, k) => {
  const v = ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value;
  return v ? JSON.parse(v) : null;
};
const kvPut = (ctx, k, v) =>
  ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

export function calendarShareSettings(ctx) {
  const s = kvGet(ctx, 'calshare.settings') ?? {};
  return { family: s.family !== false };
}

export function setCalendarShareSettings(ctx, input = {}) {
  const s = calendarShareSettings(ctx);
  if (input.family !== undefined) s.family = !!input.family;
  kvPut(ctx, 'calshare.settings', s);
  return s;
}

const KIND_LABEL = { show: 'TV', anime: 'Anime', movie: 'Movie', book: 'Book', audiobook: 'Audiobook', game: 'Game' };

/** Tracker's own dated Upcoming entries as calendar events: { uid, title, date, description, kind, item_id }. */
export function shareableEntries(entries) {
  const out = new Map();
  for (const e of entries ?? []) {
    if (!e?.date || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) || e.kind === 'event') continue; // 128bit Calendar's own come back as 'event'
    const kind = entryKind(e);
    const uid = entryUid(e);
    out.set(uid, {
      uid,
      title: entrySummary(e),
      date: e.date,
      description: [KIND_LABEL[kind] ?? kind, e.detail, '128bit Tracker'].filter(Boolean).join(' · '),
      kind,
      item_id: e.item_id ?? null,
    });
  }
  return [...out.values()];
}

/** For the phone calendar plugin: the same events, one per uid. */
export const phoneCalendarEvents = shareableEntries;

const sig = (e) => `${e.title}|${e.date}|${e.description}`;

/**
 * Send Upcoming to the 128bit family feed (for 128bit Calendar). `rpc(fn, args)` is
 * the signed-in family RPC. Only what changed goes out; what's gone is deleted.
 * → { sent, removed }
 */
export async function publishToFamily(ctx, { rpc, entries }) {
  if (!calendarShareSettings(ctx).family) return unpublishAll(ctx, { rpc });
  const now = Date.now();
  const today = toDay();
  const sent = kvGet(ctx, 'calshare.family') ?? {}; // uid → { s: signature, d: date }
  const list = shareableEntries(entries);
  const changed = list.filter((e) => sent[e.uid]?.s !== sig(e)).slice(0, MAX_PER_SYNC);
  if (changed.length) {
    await rpc('log_events', {
      events: changed.map((e) => ({
        id: FEED_PREFIX + e.uid,
        app: 'tracker',
        type: CAL_TYPE,
        at: now,
        data: { title: e.title, date: e.date, all_day: true, detail: e.description, kind: e.kind, item_id: e.item_id, uid: e.uid },
      })),
    });
    for (const e of changed) sent[e.uid] = { s: sig(e), d: e.date };
  }
  // No longer coming (and not just in the past: those stay as history).
  const live = new Set(list.map((e) => e.uid));
  let removed = 0;
  for (const [uid, v] of Object.entries(sent)) {
    if (live.has(uid)) continue;
    if (v.d < today) { delete sent[uid]; continue; }
    await rpc('delete_event', { event_id: FEED_PREFIX + uid });
    delete sent[uid];
    removed++;
  }
  kvPut(ctx, 'calshare.family', sent);
  return { sent: changed.length, removed };
}

/** Turned off: take Tracker's entries back out of the feed. */
async function unpublishAll(ctx, { rpc }) {
  const sent = kvGet(ctx, 'calshare.family') ?? {};
  let removed = 0;
  for (const uid of Object.keys(sent)) {
    await rpc('delete_event', { event_id: FEED_PREFIX + uid });
    delete sent[uid];
    removed++;
    kvPut(ctx, 'calshare.family', sent); // a failure part-way keeps what's left to remove
  }
  return { sent: 0, removed };
}

/** "2026-12-14T19:30:00Z" / "2026-12-14" / ms → { date, time } in this device's day. */
function when(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return { date: v, time: null };
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return { date: toDay(d), time: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
}

/** Events made in 128bit Calendar, from today on, as Upcoming entries ({ kind: 'event' }). */
export function familyCalendarEntries(ctx, { today = toDay() } = {}) {
  const rows = ctx.db
    .prepare("SELECT id, title, payload FROM events WHERE source = '128bitcalendar' AND type IN ('event.created', 'event.updated') ORDER BY occurred_at DESC LIMIT 500")
    .all();
  const deleted = new Set(ctx.db
    .prepare("SELECT json_extract(payload, '$.event_id') AS id FROM events WHERE source = '128bitcalendar' AND type = 'event.deleted'")
    .all().map((r) => String(r.id)));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    let d = {};
    try { d = JSON.parse(r.payload) ?? {}; } catch { /* keep {} */ }
    const key = String(d.event_id ?? d.id ?? r.id);
    if (seen.has(key) || deleted.has(key)) continue; // newest version of each event only
    seen.add(key);
    const w = when(d.start ?? d.date ?? d.starts_at ?? d.at);
    if (!w || w.date < today) continue;
    const title = String(d.title ?? d.name ?? r.title ?? 'Event').slice(0, 200);
    out.push({
      kind: 'event',
      type: 'event',
      date: w.date,
      title,
      detail: [d.all_day || !w.time ? 'All day' : w.time, d.location].filter(Boolean).join(' · '),
      source: '128bitcalendar',
      item_id: null,
      cover_url: null,
    });
  }
  return out;
}
