// ListenBrainz: your scrobbles (listens), like Last.fm's, from the open
// MusicBrainz project. Needs your user token (listenbrainz.org/settings).
//   albums  → music items with play counts (same shape as Last.fm's)
//   days    → one "🎧 34 tracks" line per day on the timeline
// The first sync reads your latest listens (up to 10,000); later ones only what's new.
import { recordDays, tally } from './music.js';

const API = 'https://api.listenbrainz.org';
const PAGE = 1000;
const PAGES_PER_SYNC = 10;

export const listenbrainz = {
  label: 'ListenBrainz',
  group: 'media',
  icon: '🧠',
  official: true,
  help: 'Paste your user token from listenbrainz.org/settings (and your username if the token is someone else\'s). Your listens come in as albums with play counts, plus a listening line on your timeline each day.',
  fields: [
    { key: 'token', label: 'ListenBrainz user token', secret: true, required: true },
    { key: 'username', label: 'ListenBrainz username (optional)' },
  ],

  async sync(config, { fetch, upsertMedia, recordEvent, remember, state }) {
    const headers = { Authorization: `Token ${String(config.token ?? '').trim()}`, Accept: 'application/json' };
    const get = async (path) => {
      const res = await fetch(`${API}${path}`, { headers });
      if (res.status === 401) throw new Error('ListenBrainz rejected the token');
      if (res.status === 404) throw new Error(`no ListenBrainz user "${config.username}"`);
      if (!res.ok) throw new Error(`ListenBrainz answered HTTP ${res.status}`);
      return res.json();
    };
    const check = await get('/1/validate-token');
    if (!check?.valid) throw new Error('ListenBrainz rejected the token');
    const user = String(config.username || check.user_name || '').trim();
    if (!user) throw new Error('ListenBrainz: add your username');

    // Newest first, walking back (max_ts; the API takes max_ts or min_ts, not both) until
    // what earlier syncs already counted.
    const since = Number(state.last_ts) || 0;
    const listens = [];
    let maxTs = null;
    let newest = since;
    for (let page = 0; page < PAGES_PER_SYNC; page++) {
      const q = new URLSearchParams({ count: String(PAGE), ...(maxTs ? { max_ts: String(maxTs) } : {}) });
      const body = await get(`/1/user/${encodeURIComponent(user)}/listens?${q}`);
      const batch = body?.payload?.listens ?? [];
      for (const l of batch) {
        const ts = Number(l.listened_at);
        if (!(ts > since)) continue;
        newest = Math.max(newest, ts);
        listens.push(fromListen(l));
      }
      const oldest = Math.min(...batch.map((l) => Number(l.listened_at)).filter(Number.isFinite));
      if (batch.length < PAGE || !Number.isFinite(oldest) || oldest <= since) break;
      maxTs = oldest;
    }

    const { entries, days, plays } = tally(listens, state.plays ?? {});
    for (const e of entries) upsertMedia(e);
    const daysState = recordDays('listenbrainz', 'ListenBrainz', days, state.days ?? {}, recordEvent);
    remember({ last_ts: newest, plays, days: daysState, user });
  },
};

function fromListen(l) {
  const m = l.track_metadata ?? {};
  const info = m.additional_info ?? {};
  const map = m.mbid_mapping ?? {};
  const release = map.release_mbid ?? info.release_mbid ?? null;
  const caa = map.caa_release_mbid ?? release;
  return {
    at: Number(l.listened_at) * 1000,
    artist: m.artist_name,
    track: m.track_name,
    album: m.release_name ?? null,
    mbid: release,
    cover_url: caa ? `https://coverartarchive.org/release/${caa}/front-250` : null,
    duration_ms: info.duration_ms ?? (info.duration ? info.duration * 1000 : null),
  };
}
