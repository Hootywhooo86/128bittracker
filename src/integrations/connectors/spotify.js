// Spotify: what you play, through 128bit Connect (Spotify sign-in, Authorization
// Code; the client id and secret live on the account server as SPOTIFY_CLIENT_ID /
// SPOTIFY_CLIENT_SECRET, see docs/SUPABASE-SETUP.md).
//   albums → music items with play counts (like Last.fm's)
//   days   → one "🎧 34 tracks" line per day on the timeline
// Spotify only shares your last 50 plays, so it counts from your first sync on:
// sync now and then and nothing is missed.
import { recordDays, tally } from './music.js';

const API = 'https://api.spotify.com';

export const spotify = {
  label: 'Spotify',
  group: 'media',
  icon: '🎵',
  official: true,
  oauth: 'spotify',
  help: 'Tap Connect and sign in to Spotify: the albums you play come in with play counts, plus a listening line on your timeline each day. Spotify only shares your last 50 plays, so it counts from your first sync on.',
  fields: [],

  /** Connect is the only way in: without the 128bit account (or Spotify set up there) it can't work. */
  status(ctx, state, { hub, connected }) {
    if (!hub) return { needs_setup: 'needs setup: sign in to your 128bit account, then tap Connect' };
    if (!connected) return { needs_setup: 'tap Connect to sign in to Spotify' };
    return null;
  },

  async sync(config, { fetch, upsertMedia, recordEvent, remember, state }) {
    const after = Number(state.after) || 0;
    const res = await fetch(`${API}/v1/me/player/recently-played?${new URLSearchParams({ limit: '50', ...(after ? { after: String(after) } : {}) })}`);
    if (res.status === 401 || res.status === 404) throw new Error('connect Spotify first (Connect button)');
    if (res.status === 503) throw new Error('Spotify isn\'t set up on the 128bit account server yet');
    if (!res.ok) throw new Error(`Spotify answered HTTP ${res.status}`);
    const body = await res.json();
    const listens = [];
    let newest = after;
    for (const it of body.items ?? []) {
      const at = Date.parse(it.played_at);
      const t = it.track;
      if (!t || !(at > after)) continue;
      newest = Math.max(newest, at);
      const album = t.album ?? {};
      const artist = (album.artists?.[0] ?? t.artists?.[0])?.name ?? '';
      listens.push({
        at,
        artist: t.artists?.[0]?.name ?? artist,
        track: t.name,
        album: album.name ?? null,
        album_id: album.id ? `album:spotify:${album.id}` : null,
        cover_url: [...(album.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null,
        duration_ms: t.duration_ms,
        album_artist: artist,
      });
    }
    // Albums are credited to the album's artist, not a featured one.
    const { entries, days, plays } = tally(listens.map((l) => ({ ...l, artist: l.album_artist || l.artist })), state.plays ?? {});
    for (const e of entries) upsertMedia(e);
    const daysState = recordDays('spotify', 'Spotify', days, state.days ?? {}, recordEvent);
    remember({ after: newest, plays, days: daysState });
  },
};
