// Shared by the music connectors (Last.fm, ListenBrainz, Spotify): an album as
// a Library item with its play count, and listening history as one timeline
// line per day ("🎧 34 tracks · mostly Radiohead").
import { toDay } from '../../domain/dates.js';

/** The same id Last.fm has always used: the MusicBrainz id, else artist|album. */
export const albumId = ({ artist = '', album = '', mbid = null }) => `album:${mbid || `${artist}|${album}`.toLowerCase()}`;

/** An upsertMedia entry for one album. */
export function albumEntry({ id, artist, album, mbid, cover_url, plays, url, meta = {} }) {
  return {
    id: id ?? albumId({ artist, album, mbid }),
    type: 'music',
    title: album,
    creator: artist,
    cover_url: cover_url || null,
    status: 'done',
    meta: { plays: Number(plays) || 0, ...(url ? { url } : {}), ...meta },
  };
}

/**
 * listens = [{ at (ms), artist, track, album?, album_id?, mbid?, cover_url?, duration_ms? }]
 * plays   = { [album id]: plays so far } (kept by the connector between syncs)
 * Returns the albums whose counts moved (as upsertMedia entries) and the days touched.
 */
export function tally(listens, plays = {}) {
  const albums = new Map();
  const days = new Map();
  for (const l of listens) {
    if (!l.artist || !l.track) continue;
    if (l.album) {
      const id = l.album_id ?? albumId({ artist: l.artist, album: l.album, mbid: l.mbid });
      const a = albums.get(id) ?? { id, artist: l.artist, album: l.album, mbid: l.mbid ?? null, cover_url: l.cover_url ?? null, added: 0 };
      a.added++;
      if (!a.cover_url && l.cover_url) a.cover_url = l.cover_url;
      albums.set(id, a);
    }
    const day = toDay(new Date(l.at));
    const d = days.get(day) ?? { count: 0, minutes: 0, last: l.at, artists: new Map() };
    d.count++;
    d.minutes += (Number(l.duration_ms) || 0) / 60000;
    d.last = Math.max(d.last, l.at);
    d.artists.set(l.artist, (d.artists.get(l.artist) ?? 0) + 1);
    days.set(day, d);
  }
  const next = { ...plays };
  const entries = [];
  for (const a of albums.values()) {
    next[a.id] = (next[a.id] ?? 0) + a.added;
    entries.push(albumEntry({ ...a, plays: next[a.id] }));
  }
  return { entries, days, plays: next };
}

/**
 * The day's line on the timeline. `before` = what earlier syncs counted that
 * day, so a day that fills up over several syncs shows its whole total.
 */
export function listeningDay(source, label, day, d, before = null) {
  const count = d.count + (before?.count ?? 0);
  const minutes = Math.round(d.minutes + (before?.minutes ?? 0));
  const artists = new Map(before?.artists ?? []);
  for (const [a, n] of d.artists) artists.set(a, (artists.get(a) ?? 0) + n);
  const top = [...artists].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return {
    event: {
      id: `${source}:listens:${day}`,
      type: 'music.listened',
      source,
      occurred_at: new Date(Math.max(d.last, before?.last ?? 0)).toISOString(),
      title: `🎧 ${count} track${count === 1 ? '' : 's'} on ${label}${top[0] ? ` · mostly ${top[0][0]}` : ''}`,
      data: { day, count, minutes: minutes || null, artists: top.map(([name, n]) => ({ name, count: n })) },
    },
    state: { count, minutes, last: Math.max(d.last, before?.last ?? 0), artists: top },
  };
}

/** Record the days on the timeline; returns the per-day state to remember (last 14 days only). */
export function recordDays(source, label, days, before = {}, record) {
  const out = { ...before };
  for (const [day, d] of days) {
    const { event, state } = listeningDay(source, label, day, d, before[day]);
    record(event);
    out[day] = state;
  }
  const keep = Object.keys(out).sort().slice(-14);
  return Object.fromEntries(keep.map((k) => [k, out[k]]));
}
