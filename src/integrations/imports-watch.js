// Watch & play history files (docs/WATCH-AND-PLAY.md says where to get each):
//
//   Netflix      ViewingActivity.csv (Account → Download your personal information)
//                or the simpler Viewing activity page CSV (Title, Date)
//                → shows (one item, seasons inside) and movies, with watch time as sessions
//   Prime Video  Amazon "Request your data" → Digital.PrimeVideo.Viewinghistory.csv → the same
//   YouTube      Google Takeout watch-history.json → a summary per day on the timeline,
//                plus the channels you watch most (5+ videos) as Library items
//   GOG Galaxy   the community GOG Galaxy exporter's CSV (title, platforms, time played…) → games
//   Epic         `legendary list --json`, or Heroic's library / play-time files → games
//
// importFile() (imports.js) asks importWatchPlay() first; null means "not one of these".
// Re-importing the same file is safe: sessions and day summaries are keyed.
import { HttpError } from '../api/errors.js';
import { tx } from '../db/tx.js';
import { toDay } from '../domain/dates.js';
import { createItem, updateItem } from '../domain/library.js';
import { addWatchSessions, applyGame, applyMovie, applyShow, recordDayEvent, titleKey } from './watch.js';

export function importWatchPlay(ctx, { text, filename = '', profile = null } = {}) {
  const body = String(text ?? '').replace(/^﻿/, '');
  const trimmed = body.trimStart();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let data;
    try { data = JSON.parse(trimmed); } catch { return null; }
    if (isYouTube(data)) return youtube(ctx, data);
    const epic = epicGames(data);
    if (epic) return applyGames(ctx, epic);
    return null;
  }
  const rows = parseDelimited(body);
  if (rows.length < 1) return null;
  const h = rows[0].map((c) => c.trim().toLowerCase());
  const records = rows.slice(1).filter((r) => r.some((c) => c.trim()))
    .map((r) => Object.fromEntries(h.map((k, i) => [k, (r[i] ?? '').trim()])));
  const has = (...cols) => cols.every((c) => h.includes(c));
  if (has('profile name', 'start time', 'duration', 'title')) return applyWatch(ctx, netflix(records, profile));
  if (h.length === 2 && has('title', 'date')) return applyWatch(ctx, netflixSimple(records));
  if (h.some((c) => c.startsWith('playback start')) || (/prime ?video|primevideo/i.test(filename) && h.some((c) => c.includes('title')))) {
    return applyWatch(ctx, primeVideo(records, h, profile));
  }
  if (h.includes('title') && ['gamemins', 'time played', 'timeplayed', 'platformlist', 'releasekey', 'platforms', 'last played', 'lastplayed'].some((c) => h.includes(c))) {
    return applyGames(ctx, gogGalaxy(records));
  }
  return null;
}

// ---------- shared parsing ----------

/** CSV, or tab- / semicolon-separated (spreadsheet exports): quotes, doubled quotes, newlines in quotes. */
export function parseDelimited(text) {
  const first = text.slice(0, text.search(/\r?\n/) === -1 ? text.length : text.search(/\r?\n/));
  const counts = { ',': first.split(',').length, '\t': first.split('\t').length, ';': first.split(';').length };
  const sep = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** "00:42:10", "42:10", "PT42M10S", "2h 5m", or a number with a unit hint → minutes. */
export function parseMinutes(v, hint = '') {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.\d+)?$/);
  if (m) return +m[1] * 60 + +m[2] + +m[3] / 60;
  m = s.match(/^(\d+):(\d{1,2})$/);
  if (m) return +m[1] + +m[2] / 60;
  m = s.match(/^P(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/i);
  if (m && (m[1] || m[2] || m[3])) return (+m[1] || 0) * 60 + (+m[2] || 0) + (+m[3] || 0) / 60;
  m = s.match(/^(?:([\d.]+)\s*h(?:ours?|rs?)?)?\s*(?:([\d.]+)\s*m(?:in(?:utes?|s)?)?)?$/i);
  if (m && (m[1] || m[2])) return (+m[1] || 0) * 60 + (+m[2] || 0);
  const n = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  if (/\bms\b|millis/i.test(hint)) return n / 60000;
  if (/sec/i.test(hint)) return n / 60;
  if (/min/i.test(hint)) return n;
  if (/hour|hrs/i.test(hint)) return n * 60;
  return n >= 100000 ? n / 60000 : n / 60; // a bare number: seconds (milliseconds when huge)
}

/** "2024-03-02 21:15:03" (UTC), ISO, "3/2/24", "02/03/2024 9:15 PM" → ISO, or null. */
export function parseWhen(v, { utc = true } = {}) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i);
  if (m) {
    const [, y, mo, d, hh = '12', mi = '00', ss = '00', zone] = m;
    const base = `${y}-${mo}-${d}T${hh.padStart(2, '0')}:${mi}:${ss}`;
    const z = zone && !/^utc$/i.test(zone) ? zone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') : utc || m[4] == null ? 'Z' : '';
    const t = Date.parse(base + z);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i);
  if (m) {
    let [a, b, y] = [+m[1], +m[2], +m[3]];
    if (y < 100) y += 2000;
    // Day first when it has to be (13/2/24); else month first, as Netflix's US page writes it.
    const [mo, d] = a > 12 ? [b, a] : [a, b];
    let hh = m[4] == null ? 12 : +m[4];
    if (m[7]) hh = (hh % 12) + (/pm/i.test(m[7]) ? 12 : 0);
    const t = Date.UTC(y, mo - 1, d, hh, +(m[5] ?? 0), +(m[6] ?? 0));
    return Number.isNaN(t) || mo > 12 ? null : new Date(t).toISOString();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

const SEASON_RE = /^(.+?)\s*[:\-–]\s*(?:Season|Series|Part|Volume|Vol\.|Book|Temporada|Staffel|Saison|Stagione|Seizoen)\s+(\d+)(?:\s*[:\-–]\s*(.*))?$/i;
const LIMITED_RE = /^(.+?)\s*:\s*(?:Limited Series|Miniseries|Mini-Series|Collection)(?:\s*:\s*(.*))?$/i;
const EPISODE_RE = /^(?:Episode|Ep\.?|Chapter|Folge|Episodio|Épisode)\s*(\d+)\b/i;

/**
 * "Stranger Things: Season 4: Chapter One: The Hellfire Club"
 *   → { show: 'Stranger Things', season: 4, episode: 'Chapter One: The Hellfire Club', number: null }
 * "Dark: Season 1: Episode 5" → number 5. Anything else → { movie: title }.
 */
export function splitWatchTitle(title) {
  const t = String(title ?? '').trim();
  let m = t.match(SEASON_RE);
  if (m) return episodeOf(m[1], Number(m[2]), m[3]);
  m = t.match(LIMITED_RE);
  if (m) return episodeOf(m[1], 1, m[2]);
  return { movie: t };
}

function episodeOf(show, season, rest) {
  const episode = String(rest ?? '').trim() || null;
  const n = episode?.match(EPISODE_RE);
  return { show: show.trim(), season, episode, number: n ? Number(n[1]) : null };
}

const col = (r, ...names) => {
  for (const n of names) if (r[n] != null && r[n] !== '') return r[n];
  return '';
};

/** Same profile check for every service: several profiles and none picked → ask. */
function pickProfile(records, key, profile, format) {
  const profiles = [...new Set(records.map((r) => r[key]).filter(Boolean))];
  if (profile) {
    const want = String(profile).trim().toLowerCase();
    const mine = records.filter((r) => String(r[key] ?? '').toLowerCase() === want);
    if (!mine.length) throw new HttpError(400, `no profile "${profile}" in this ${format} file`, { code: 'pick_profile', profiles });
    return { rows: mine, profile: profiles.find((p) => p.toLowerCase() === want) };
  }
  if (profiles.length > 1) throw new HttpError(400, `this ${format} file has ${profiles.length} profiles: pick yours`, { code: 'pick_profile', profiles });
  return { rows: records, profile: profiles[0] ?? null };
}

// ---------- Netflix ----------

function netflix(records, profile) {
  const picked = pickProfile(records, 'profile name', profile, 'Netflix');
  const views = [];
  let skipped = 0;
  for (const r of picked.rows) {
    // Trailers, previews ("HOOK"), recaps: not something you watched.
    if (r['supplemental video type']) { skipped++; continue; }
    const minutes = parseMinutes(r.duration);
    if (minutes != null && minutes < 1) { skipped++; continue; }
    const at = parseWhen(r['start time']);
    if (!r.title || !at) { skipped++; continue; }
    views.push({ ...splitWatchTitle(r.title), at, minutes });
  }
  return { format: 'Netflix', source: 'netflix', profile: picked.profile, views, skipped, durations: true };
}

function netflixSimple(records) {
  const views = [];
  let skipped = 0;
  for (const r of records) {
    const at = parseWhen(r.date);
    if (!r.title || !at) { skipped++; continue; }
    views.push({ ...splitWatchTitle(r.title), at, minutes: null });
  }
  return { format: 'Netflix', source: 'netflix', profile: null, views, skipped, durations: false };
}

// ---------- Prime Video ----------

function primeVideo(records, header, profile) {
  const profileKey = ['profile name', 'profile'].find((k) => header.includes(k));
  const picked = profileKey ? pickProfile(records, profileKey, profile, 'Prime Video') : { rows: records, profile: null };
  const durKey = header.find((c) => /duration|time watched|watch time/.test(c)) ?? '';
  const views = [];
  let skipped = 0;
  for (const r of picked.rows) {
    const title = col(r, 'title', 'title name', 'video title', 'program title', 'series title', 'content title', 'name');
    const at = parseWhen(col(r, 'playback start datetime (utc)', 'playback start datetime', 'playback start time', 'start time', 'start date', 'viewing date', 'date watched', 'watched date', 'date'));
    if (!title || !at) { skipped++; continue; }
    if (/trailer|preview|bonus|extra/i.test(col(r, 'content type', 'video type', 'media type', 'playback type', 'type'))) { skipped++; continue; }
    let minutes = durKey ? parseMinutes(r[durKey], durKey) : null;
    const end = parseWhen(col(r, 'playback end datetime (utc)', 'playback end datetime', 'playback end time', 'end time'));
    if (minutes == null && end) minutes = (Date.parse(end) - Date.parse(at)) / 60000;
    if (minutes != null && minutes < 1) { skipped++; continue; }
    const kind = col(r, 'content type', 'video type', 'media type', 'type').toLowerCase();
    const epTitle = col(r, 'episode title', 'episode name');
    const seasonCol = Number(col(r, 'season', 'season number', 'season #')) || null;
    const numberCol = Number(col(r, 'episode number', 'episode #', 'episode no', 'episode')) || null;
    // "The Boys - Season 1", "The Boys: Season 1: The Name of the Game", or plain "The Boys".
    const split = splitWatchTitle(epTitle && !SEASON_RE.test(title) ? `${title}: Season ${seasonCol ?? 1}: ${epTitle}` : title);
    const series = split.show || seasonCol || numberCol || epTitle || /episode|tv|series|show/.test(kind);
    if (series) {
      const show = split.show ?? split.movie;
      const episode = split.episode ?? (epTitle || null);
      views.push({ show, season: seasonCol ?? split.season ?? 1, episode, number: numberCol ?? split.number ?? null, at, minutes });
    } else views.push({ movie: split.movie, at, minutes });
  }
  return { format: 'Prime Video', source: 'primevideo', profile: picked.profile, views, skipped, durations: !!durKey || header.some((c) => c.startsWith('playback end')) };
}

// ---------- apply shows + movies ----------

function applyWatch(ctx, parsed) {
  const shows = new Map();
  const movies = new Map();
  for (const v of parsed.views) {
    const day = toDay(new Date(v.at));
    if (v.show) {
      const k = titleKey(v.show);
      const s = shows.get(k) ?? { title: v.show, seasons: {}, days: new Map(), last: v.at };
      const season = (s.seasons[v.season] ??= { max: 0, eps: new Set() });
      if (v.number) season.max = Math.max(season.max, v.number);
      if (v.episode) season.eps.add(v.episode.toLowerCase());
      else if (!v.number) season.max = Math.max(season.max, 1);
      addDay(s.days, day, v);
      if (v.at > s.last) s.last = v.at;
      shows.set(k, s);
    } else if (v.movie) {
      const k = titleKey(v.movie);
      const m = movies.get(k) ?? { title: v.movie, days: new Map(), minutes: 0, last: v.at };
      addDay(m.days, day, v);
      m.minutes += v.minutes ?? 0;
      if (v.at > m.last) m.last = v.at;
      movies.set(k, m);
    }
  }

  const result = { format: parsed.format, added: 0, updated: 0, skipped: parsed.skipped, trophies: 0, shows: shows.size, movies: movies.size, minutes: 0 };
  if (parsed.profile) result.profile = parsed.profile;
  tx(ctx.db, () => {
    for (const [k, s] of shows) {
      const seasons = Object.fromEntries(Object.entries(s.seasons).map(([n, x]) => [n, { p: Math.max(x.max, x.eps.size) }]));
      const { item, added } = applyShow(ctx, parsed.source, { id: `show:${k}`, title: s.title, seasons, meta: { last_watched: s.last } });
      count(result, item, added);
      result.minutes += addWatchSessions(ctx, item.id, parsed.source, sessionsOf(s.days, parsed.format));
    }
    for (const [k, m] of movies) {
      // Without durations (the simple CSV) a listed movie was watched; with them, most of one.
      const done = !parsed.durations || m.minutes >= 45;
      const { item, added } = applyMovie(ctx, parsed.source, { id: `movie:${k}`, title: m.title, status: done ? 'done' : 'active', finished_at: done ? m.last : null, meta: { last_watched: m.last } });
      count(result, item, added);
      result.minutes += addWatchSessions(ctx, item.id, parsed.source, sessionsOf(m.days, parsed.format));
    }
  });
  result.minutes = Math.round(result.minutes);
  return result;
}

function addDay(days, day, v) {
  const d = days.get(day) ?? { at: v.at, minutes: 0 };
  if (v.at < d.at) d.at = v.at;
  d.minutes += v.minutes ?? 0;
  days.set(day, d);
}

const sessionsOf = (days, format) => [...days.values()].filter((d) => d.minutes >= 1).map((d) => ({ at: d.at, minutes: d.minutes, note: `${format} history` }));

function count(result, item, added) {
  if (added) result.added++;
  else result.updated++;
  if (item.new_trophy) result.trophies++;
}

// ---------- YouTube (Google Takeout) ----------

function isYouTube(data) {
  return Array.isArray(data) && data.length > 0 && data.slice(0, 20).some((e) => e && typeof e === 'object'
    && (/^YouTube/.test(e.header ?? '') || /youtube\.com|youtu\.be/.test(e.titleUrl ?? '')) && e.time);
}

export const YT_CHANNEL_MIN = 5; // videos before a channel gets its own Library item
const YT_CHANNELS_MAX = 50;

/**
 * Hundreds of videos aren't hundreds of Library items: each day you watched
 * gets one timeline line ("12 YouTube videos · mostly Kurzgesagt"), and only
 * the channels you keep coming back to (5+ videos) become items, with a count.
 */
function youtube(ctx, entries) {
  const days = new Map();
  const channels = new Map();
  let skipped = 0;
  let videos = 0;
  for (const e of entries) {
    if (!e || typeof e !== 'object' || !e.time) { skipped++; continue; }
    // Ads you "watched", YouTube Music plays, posts and searches aren't videos you chose.
    if ((e.details ?? []).some((d) => /ads/i.test(d?.name ?? '')) || e.header === 'YouTube Music' || (e.titleUrl && !/watch\?v=|youtu\.be|\/shorts\//.test(e.titleUrl))) { skipped++; continue; }
    const at = parseWhen(e.time);
    if (!at) { skipped++; continue; }
    videos++;
    const channel = e.subtitles?.[0]?.name?.trim() || null;
    const day = toDay(new Date(at));
    const d = days.get(day) ?? { count: 0, last: at, channels: new Map() };
    d.count++;
    if (at > d.last) d.last = at;
    if (channel) d.channels.set(channel, (d.channels.get(channel) ?? 0) + 1);
    days.set(day, d);
    if (channel) {
      const c = channels.get(channel) ?? { count: 0, url: e.subtitles[0].url ?? null, last: at };
      c.count++;
      if (at > c.last) c.last = at;
      channels.set(channel, c);
    }
  }
  const result = { format: 'YouTube', added: 0, updated: 0, skipped, trophies: 0, videos, days: days.size, channels: 0 };
  tx(ctx.db, () => {
    for (const [day, d] of days) {
      const top = [...d.channels].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => ({ name, count: n }));
      recordDayEvent(ctx, {
        id: `youtube:day:${day}`,
        type: 'videos.watched',
        source: 'youtube',
        occurred_at: d.last,
        title: `▶ ${d.count} YouTube video${d.count === 1 ? '' : 's'}${top[0] ? ` · mostly ${top[0].name}` : ''}`,
        data: { day, count: d.count, channels: top },
      });
    }
    const regulars = [...channels].filter(([, c]) => c.count >= YT_CHANNEL_MIN).sort((a, b) => b[1].count - a[1].count).slice(0, YT_CHANNELS_MAX);
    for (const [name, c] of regulars) {
      const { item, added } = applyChannel(ctx, name, c);
      count(result, item, added);
      result.channels++;
    }
  });
  return result;
}

function applyChannel(ctx, name, c) {
  const id = `channel:${c.url ? c.url.replace(/^https?:\/\/(www\.)?youtube\.com\//, '') : titleKey(name)}`;
  const meta = { platform: 'youtube', videos: c.count, last_watched: c.last, ...(c.url ? { url: c.url } : {}) };
  const existing = ctx.db.prepare("SELECT id FROM items WHERE source = 'youtube' AND external_id = ?").get(id);
  if (existing) return { item: updateItem(ctx, existing.id, { meta }), added: false };
  return { item: createItem(ctx, { type: 'other', title: name, creator: 'YouTube', status: 'active', meta }, { source: 'youtube', externalId: id, quiet: true }), added: true };
}

// ---------- games: GOG Galaxy, Epic (Legendary / Heroic) ----------

function applyGames(ctx, parsed) {
  const result = { format: parsed.format, added: 0, updated: 0, skipped: parsed.skipped ?? 0, trophies: 0, games: 0, minutes: 0 };
  tx(ctx.db, () => {
    for (const g of parsed.games) {
      if (!g.title || !g.id) { result.skipped++; continue; }
      let source = g.source ?? parsed.source;
      if (g.playtimeOnly) {
        // Heroic's play-time file: only for games already imported (from Epic or GOG).
        const has = (s) => ctx.db.prepare('SELECT 1 FROM items WHERE source = ? AND external_id = ?').get(s, String(g.id));
        source = ['epic', 'gog', 'amazongames'].find(has);
        if (!source) { result.skipped++; continue; }
        delete g.platform;
      }
      const { item, added, minutes } = applyGame(ctx, source, g);
      result.games++;
      result.minutes += minutes;
      count(result, item, added);
    }
  });
  return result;
}

/** GOG Galaxy 2 exporter CSV. Minutes in gameMins / time played; platforms like "['gog', 'steam']". */
function gogGalaxy(records) {
  const games = [];
  let skipped = 0;
  for (const r of records) {
    const title = col(r, 'title', 'name');
    if (!title || /^(true|1|yes)$/i.test(col(r, 'ishidden', 'hidden'))) { skipped++; continue; }
    const platforms = list(col(r, 'platformlist', 'platforms', 'platform'));
    const timeKey = ['gamemins', 'time played', 'timeplayed', 'playtime', 'play time', 'minutes played'].find((k) => r[k] != null && r[k] !== '');
    const minutes = timeKey ? parseMinutes(r[timeKey], 'min') : null;
    const last = parseWhen(col(r, 'lastplayed', 'last played'));
    const tags = list(col(r, 'tags'));
    games.push({
      id: col(r, 'releasekey', 'release key', 'gameid', 'id') || `title:${titleKey(title)}`,
      title,
      platform: platforms[0] ? `${platforms[0] === 'gog' ? 'GOG' : platforms[0]}` : 'GOG',
      playtime_minutes: minutes,
      last_played: last,
      meta: { ...(tags.length ? { tags } : {}), ...(platforms.length > 1 ? { platforms } : {}) },
    });
  }
  return { format: 'GOG Galaxy', source: 'gog', games, skipped };
}

/** "['gog', 'steam']", "gog, steam", "gog;steam" → ['gog', 'steam']. */
function list(v) {
  return String(v ?? '').replace(/^\[|\]$/g, '').split(/[,;|]/).map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

/**
 * Legendary: `legendary list --json` → [{ app_name, app_title, metadata: { keyImages } }]
 * Heroic:    store_cache/legendary_library.json (or gog_library.json) → { library: [{ app_name, title, art_square, runner }] }
 *            store/timestamp.json → { [app_name]: { totalPlayed, lastPlayed } }  (play time for games already imported)
 */
function epicGames(data) {
  const lib = Array.isArray(data) ? data : Array.isArray(data?.library) ? data.library : Array.isArray(data?.games) ? data.games : null;
  if (lib && lib.some((g) => g && (g.app_name || g.appName) && (g.app_title || g.title || g.metadata))) {
    const games = [];
    let skipped = 0;
    for (const g of lib) {
      const id = g.app_name ?? g.appName;
      const title = g.app_title ?? g.title ?? g.metadata?.title;
      if (!id || !title || g.is_dlc || g.install?.is_dlc || g.metadata?.mainGameItem) { skipped++; continue; }
      const runner = g.runner ?? 'legendary';
      const minutes = num(g.timePlayed ?? g.time_played ?? g.totalPlayed ?? g.playtime);
      const images = g.metadata?.keyImages ?? [];
      const cover = g.art_square ?? g.art_cover ?? images.find((i) => i.type === 'DieselGameBoxTall')?.url ?? images.find((i) => i.type === 'DieselGameBox')?.url ?? null;
      games.push({
        id, title, source: runner === 'gog' ? 'gog' : runner === 'nile' ? 'amazongames' : 'epic',
        platform: runner === 'gog' ? 'GOG' : runner === 'nile' ? 'Amazon Games' : 'Epic',
        playtime_minutes: minutes,
        last_played: parseWhen(g.lastPlayed ?? g.last_played),
        cover_url: /^https?:\/\//.test(cover ?? '') ? cover : null,
        status: minutes ? 'active' : 'planned',
      });
    }
    return { format: 'Epic Games', source: 'epic', games, skipped };
  }
  // Heroic's play-time file: an object of app_name → { totalPlayed (minutes), lastPlayed }.
  if (data && !Array.isArray(data) && typeof data === 'object') {
    const entries = Object.entries(data).filter(([, v]) => v && typeof v === 'object' && (v.totalPlayed != null || v.timePlayed != null));
    if (!entries.length || entries.length < Object.keys(data).length / 2) return null;
    const games = [];
    for (const [id, v] of entries) {
      const minutes = num(v.totalPlayed ?? v.timePlayed);
      const last = parseWhen(v.lastPlayed);
      games.push({ id, title: id, playtime_minutes: minutes, last_played: last, playtimeOnly: true });
    }
    return { format: 'Heroic play time', source: 'epic', games, skipped: 0 };
  }
  return null;
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
