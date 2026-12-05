// The home-screen widget's data: the top 3 things you're into, most recent
// first, with a progress %. Pure (no Capacitor) so it's testable in Node; the
// native ContinueWidgetProvider reads it as JSON from SharedPreferences.

const EPISODIC = new Set(['show', 'anime', 'podcast']);
const KIND_LABEL = { show: 'TV', anime: 'ANIME', movie: 'MOVIE', book: 'BOOK', audiobook: 'AUDIOBOOK', game: 'GAME', comic: 'COMIC', manga: 'MANGA', podcast: 'PODCAST' };

const kindOf = (i) => (i.type === 'book' && i.meta?.format === 'audiobook' ? 'audiobook' : i.type);

/** Same rule as the app's progress bars (public/app.js progressOf), without the labels. */
export function progressPct(i) {
  const m = i.meta ?? {};
  const now = m.now && typeof m.now === 'object' ? m.now : null;
  if (i.status === 'done') return 100;
  const counted = i.progress_total ? ((Number(i.progress) || 0) + (now?.episode === (Number(i.progress) || 0) + 1 ? (Number(now.pct) || 0) / 100 : 0)) / i.progress_total * 100 : null;
  let pct = EPISODIC.has(i.type) && counted != null ? counted : m.pct != null && Number.isFinite(Number(m.pct)) ? Number(m.pct) : counted;
  if (pct == null && now?.duration_s > 0 && now.position_s != null) pct = (now.position_s / now.duration_s) * 100;
  return pct == null ? null : Math.max(0, Math.min(100, Math.round(pct)));
}

function subtitle(i) {
  const k = kindOf(i);
  const m = i.meta ?? {};
  if (EPISODIC.has(i.type) && i.type !== 'podcast') {
    const next = Math.floor(Number(i.progress) || 0) + 1;
    return `${KIND_LABEL[k]} · S${m.season ?? 1} E${next}`;
  }
  return KIND_LABEL[k] ?? String(k).toUpperCase();
}

/** Active items → { updated_at, items: [{ id, title, pct, kind, sub }] } (max 3). */
export function widgetSnapshot(activeItems, { now = new Date(), limit = 3 } = {}) {
  const recent = (i) => String(i.meta?.now?.at ?? i.updated_at ?? '');
  const items = (activeItems ?? [])
    .filter((i) => i.status === 'active')
    .filter((i) => (progressPct(i) ?? 0) < 100)
    .sort((a, b) => recent(b).localeCompare(recent(a)))
    .slice(0, limit)
    .map((i) => ({ id: i.id, title: String(i.title ?? '').slice(0, 80), pct: progressPct(i), kind: kindOf(i), sub: subtitle(i) }));
  return { updated_at: now.toISOString(), items };
}
