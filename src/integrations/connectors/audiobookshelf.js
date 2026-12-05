// Audiobookshelf: your self-hosted audiobook server. Needs its address and an
// API token (Audiobookshelf → Settings → Users → your user → API token, or
// Settings → API Keys on newer versions).
//
// Pulls listening progress (/api/me mediaProgress) for the books in your
// libraries: finished → done, started → in progress with meta.pct. Optionally
// adds the books you haven't started as planned. Later syncs only touch what
// changed since the last one, and nothing ever moves backwards (a finished
// book stays finished). Books already in the Library (from Audible, by ASIN or
// title + author) are updated rather than added twice.
const PAGE = 100;
const MAX_PAGES = 200;

export const audiobookshelf = {
  label: 'Audiobookshelf',
  group: 'media',
  icon: '🎧',
  official: true,
  help: 'Your Audiobookshelf server: its address (e.g. https://abs.example.com) and an API token from Settings → Users → your account (or Settings → API Keys). Adds the audiobooks you\'ve started or finished, with progress. Type "yes" in the last box to also add books you haven\'t started.',
  fields: [
    { key: 'url', label: 'Server address', required: true },
    { key: 'token', label: 'API token', secret: true, required: true },
    { key: 'include_unstarted', label: 'Also add unstarted books? (yes/no)' },
  ],

  async sync(config, { fetch, upsertBook, remember, state }) {
    const base = serverUrl(config.url);
    const token = String(config.token ?? '').trim();
    const get = async (path) => {
      let res;
      try {
        res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
      } catch (err) {
        throw new Error(`couldn't reach ${base} (${err.message})`);
      }
      if (res.status === 401 || res.status === 403) throw new Error('Audiobookshelf rejected the API token');
      if (!res.ok) throw new Error(`Audiobookshelf answered HTTP ${res.status} for ${path.split('?')[0]}`);
      return res.json();
    };

    const me = await get('/api/me');
    const progress = new Map();
    for (const p of me.mediaProgress ?? []) {
      if (p.episodeId || !p.libraryItemId) continue; // podcast episodes
      progress.set(p.libraryItemId, p);
    }

    const items = new Map();
    const libraries = (await get('/api/libraries')).libraries ?? [];
    for (const lib of libraries) {
      if (lib.mediaType && lib.mediaType !== 'book') continue;
      for (let page = 0; page < MAX_PAGES; page++) {
        const body = await get(`/api/libraries/${encodeURIComponent(lib.id)}/items?limit=${PAGE}&page=${page}`);
        const results = body.results ?? [];
        for (const it of results) items.set(it.id, it);
        if (results.length < PAGE || (body.total != null && (page + 1) * PAGE >= body.total)) break;
      }
    }
    // In-progress books are always fresh here, even ones in a library we can't list.
    const inProgress = await get('/api/me/items-in-progress').catch(() => ({ libraryItems: [] }));
    for (const it of inProgress.libraryItems ?? []) if (!items.has(it.id)) items.set(it.id, it);

    const since = Number(state.last_update_ms) || 0;
    const unstarted = /^(y|yes|true|1|on)$/i.test(String(config.include_unstarted ?? '').trim());
    let newest = since;
    for (const it of items.values()) {
      if (it.mediaType && it.mediaType !== 'book') continue;
      const p = progress.get(it.id);
      const changed = Math.max(Number(it.updatedAt) || 0, Number(p?.lastUpdate) || 0);
      newest = Math.max(newest, changed);
      if (since && changed <= since) continue;
      if (!p && !unstarted) continue;
      const row = toRow(it, p, base, token);
      if (row) upsertBook(row);
    }
    remember({ last_update_ms: newest });
  },
};

function serverUrl(raw) {
  let u = String(raw ?? '').trim();
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  try {
    const url = new URL(u);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    throw new Error(`"${raw}" isn't a server address`);
  }
}

const ms = (v) => (Number(v) > 0 ? new Date(Number(v)).toISOString() : null);

/** One library item (+ its progress) → a book row for the shared merge. */
export function toRow(it, p, base, token) {
  const md = it.media?.metadata ?? {};
  const title = md.title ?? it.media?.metadata?.title;
  if (!title) return null;
  const authors = Array.isArray(md.authors) ? md.authors.map((a) => a.name).filter(Boolean).join(', ') : md.authorName ?? null;
  const narrators = Array.isArray(md.narrators) ? md.narrators.join(', ') : md.narratorName ?? null;
  const series = Array.isArray(md.series) ? md.series[0] : null;
  const seriesName = series?.name ?? (md.seriesName ? md.seriesName.replace(/\s*#\s*[\d.]+$/, '') : null);
  const seriesPos = series?.sequence ?? (md.seriesName?.match(/#\s*([\d.]+)$/)?.[1] ?? null);
  const pct = p ? Math.round((Number(p.progress) || 0) * 100) : 0;
  const status = p?.isFinished ? 'done' : p && (pct > 0 || Number(p.currentTime) > 0) ? 'active' : 'planned';
  const duration = Number(it.media?.duration ?? p?.duration) || 0;
  return {
    title,
    creator: authors ? authors.split(',')[0].trim() : null,
    year: Number(md.publishedYear) > 0 ? Number(md.publishedYear) : null,
    cover_url: it.media?.coverPath ? `${base}/api/items/${encodeURIComponent(it.id)}/cover?token=${encodeURIComponent(token)}` : null,
    external_id: it.id,
    asin: md.asin || null,
    isbn: md.isbn || null,
    audiobook: true,
    status,
    started_at: status !== 'planned' ? ms(p?.startedAt) : null,
    finished_at: status === 'done' ? ms(p?.finishedAt) ?? ms(p?.lastUpdate) : null,
    meta: {
      format: 'audiobook',
      asin: md.asin || null,
      isbn: md.isbn || null,
      narrator: narrators || null,
      runtime_min: duration ? Math.round(duration / 60) : null,
      series: seriesName || null,
      series_position: seriesName && seriesPos != null ? String(seriesPos) : null,
      ...(seriesName ? { series_checked_at: new Date().toISOString() } : {}),
      pct: status === 'active' ? Math.min(99, Math.max(1, pct)) : null,
      position_sec: status === 'active' && Number(p?.currentTime) > 0 ? Math.round(Number(p.currentTime)) : null,
      abs_id: it.id,
    },
  };
}
