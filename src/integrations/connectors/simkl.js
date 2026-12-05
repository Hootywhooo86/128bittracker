// Simkl: your shows, anime and movies, with every watched episode.
//
// Needs a Simkl client id (simkl.com/settings/developer → New app): set it under
// Connect → Advanced: your own API keys → Simkl, or in SIMKL_CLIENT_ID below.
// You sign in with a code (PIN flow): Tracker asks Simkl for a code, you enter
// it at simkl.com/pin, Tracker picks up the token. No password ever passes here.
//
//   shows / anime  one item each, seasons inside (src/domain/seasons.js)
//   movies         completed → done (golden VHS), plan to watch → planned
//   status         watching → in progress, plantowatch → planned, completed → done,
//                  hold → on hold, dropped / notinteresting → dropped
//   ids            imdb_id, tmdb_id, tvdb_id, mal_id, anilist_id, kitsu_id, simkl_id in meta
import { serviceConfig } from '../services.js';

const API = 'https://api.simkl.com';
/** Built-in client id for this build of Tracker (empty: set one in Connect → Advanced). */
export const SIMKL_CLIENT_ID = '';

const STATUS = { watching: 'active', plantowatch: 'planned', completed: 'done', hold: 'on_hold', dropped: 'dropped', notinteresting: 'dropped' };

export const simklClientId = (ctx) => serviceConfig(ctx, 'simkl').client_id || SIMKL_CLIENT_ID || null;

export const simkl = {
  label: 'Simkl',
  group: 'media',
  icon: '📺',
  official: true,
  signin: 'pin',
  help: 'Tap GET A CODE, enter it at simkl.com/pin, then tap I ENTERED IT: your shows, anime and movies come in, every watched episode included.',
  fields: [],

  status(ctx, state) {
    if (!simklClientId(ctx)) return { needs_setup: 'needs a Simkl client id (Advanced: your own API keys → Simkl)' };
    if (!state.auth?.access_token) {
      const pin = state.pin && Date.parse(state.pin.expires_at) > Date.now() ? { user_code: state.pin.user_code, verification_url: state.pin.verification_url } : null;
      return { needs_setup: pin ? `enter ${pin.user_code} at simkl.com/pin` : 'sign in with a Simkl code', pin };
    }
    return { configured: true };
  },

  /** step "start": a code to enter at simkl.com/pin; step "poll": did they? */
  async signIn(ctx, state, { step } = {}, { fetch, remember }) {
    const id = simklClientId(ctx);
    if (!id) throw new Error('needs a Simkl client id first');
    if (step === 'start') {
      const res = await fetch(`${API}/oauth/pin?${new URLSearchParams({ client_id: id })}`, { headers: { 'Content-Type': 'application/json' } });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.user_code) throw new Error(j?.message ?? `Simkl answered HTTP ${res.status}`);
      const pin = {
        user_code: j.user_code,
        verification_url: j.verification_url || 'https://simkl.com/pin/',
        expires_at: new Date(Date.now() + (Number(j.expires_in) || 900) * 1000).toISOString(),
        interval: Number(j.interval) || 5,
      };
      remember({ pin });
      return { step: 'start', ...pin };
    }
    if (step === 'poll') {
      const code = state.pin?.user_code;
      if (!code) throw new Error('tap GET A CODE first');
      const res = await fetch(`${API}/oauth/pin/${encodeURIComponent(code)}?${new URLSearchParams({ client_id: id })}`, { headers: { 'Content-Type': 'application/json' } });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.access_token) {
        remember({ auth: { access_token: j.access_token }, pin: null, synced_at: null });
        return { step: 'poll', ok: true };
      }
      return { step: 'poll', ok: false, message: j?.message ?? 'not entered yet' };
    }
    throw new Error('step is start or poll');
  },

  async sync(config, { fetch, upsertShow, upsertMedia, remember, state, ctx }) {
    const id = simklClientId(ctx);
    const token = state.auth?.access_token;
    const headers = { 'Content-Type': 'application/json', 'simkl-api-key': id, Authorization: `Bearer ${token}` };
    const started = new Date().toISOString();
    // After the first sync, only what changed since the last one.
    const q = new URLSearchParams({ extended: 'full', episode_watched_at: 'yes', ...(state.synced_at ? { date_from: state.synced_at } : {}) });
    const res = await fetch(`${API}/sync/all-items/?${q}`, { headers });
    if (res.status === 401) {
      remember({ auth: null });
      throw new Error('Simkl signed you out: get a new code');
    }
    if (!res.ok) throw new Error(`Simkl answered HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) ?? {};

    for (const kind of ['shows', 'anime']) {
      for (const e of body[kind] ?? []) {
        const s = e.show ?? e.anime ?? {};
        const ids = s.ids ?? {};
        if (!ids.simkl || !s.title) continue;
        upsertShow({
          id: `${kind === 'anime' ? 'anime' : 'show'}:${ids.simkl}`,
          type: kind === 'anime' ? 'anime' : 'show',
          title: s.title,
          year: Number(s.year) || null,
          cover_url: poster(s.poster),
          status: STATUS[e.status] ?? null,
          rating: e.user_rating ?? null,
          seasons: seasonsOf(e, kind),
          finished_at: e.status === 'completed' ? e.last_watched_at ?? null : null,
          meta: idsMeta(ids),
        });
      }
    }
    for (const e of body.movies ?? []) {
      const m = e.movie ?? {};
      const ids = m.ids ?? {};
      if (!ids.simkl || !m.title) continue;
      upsertMedia({
        id: `movie:${ids.simkl}`,
        type: 'movie',
        title: m.title,
        year: Number(m.year) || null,
        cover_url: poster(m.poster),
        status: STATUS[e.status] ?? 'planned',
        rating: e.user_rating ?? null,
        finished_at: e.status === 'completed' ? e.last_watched_at ?? null : null,
        meta: idsMeta(ids),
      });
    }
    remember({ synced_at: started });
  },
};

/** Watched episodes → { [season]: { p: highest episode watched } }. */
function seasonsOf(e, kind) {
  const out = {};
  for (const season of e.seasons ?? []) {
    const n = Number(season.number);
    if (!(n > 0)) continue; // specials
    const eps = (season.episodes ?? []).map((x) => Number(x.number)).filter((x) => x > 0);
    if (eps.length) out[n] = { p: Math.max(...eps) };
  }
  // Anime often comes as one long run of episodes, without seasons.
  if (!Object.keys(out).length) {
    const eps = (e.episodes ?? []).map((x) => Number(x.number)).filter((x) => x > 0);
    const p = eps.length ? Math.max(...eps) : Number(e.watched_episodes_count) || 0;
    if (p > 0) out[1] = { p, ...(kind === 'anime' && Number(e.total_episodes_count) > 0 ? { n: Number(e.total_episodes_count) } : {}) };
  }
  return out;
}

function idsMeta(ids) {
  const m = { simkl_id: ids.simkl, imdb_id: ids.imdb, tmdb_id: num(ids.tmdb), tvdb_id: num(ids.tvdb), mal_id: num(ids.mal), anilist_id: num(ids.anilist), kitsu_id: num(ids.kitsu) };
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v != null && v !== ''));
}

const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : v);
const poster = (p) => (p ? `https://simkl.in/posters/${p}_m.jpg` : null);
