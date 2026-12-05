// HowLongToBeat: how long a game takes (main story / main + extras /
// completionist, in hours), for "≈ 12 h left" on game items.
//
// HLTB has no public API. Its site searches with a POST whose path changes now
// and then (/api/search, /api/search/<key>, /api/seek/<key>, /api/find/<key>…),
// sometimes behind a token from /api/search/init. So: try the path the site's
// own script uses, then the known ones, and give up quietly. Answers (and
// misses) are cached per title for 30 days; a failed lookup is retried after a
// day. Never throws.
import { getItem, updateItem } from '../domain/library.js';
import { titleKey } from './watch.js';

const SITE = 'https://howlongtobeat.com';
const TTL = 30 * 86400_000;
const RETRY = 86400_000;
const CACHE = 'hltb.cache';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const kvGet = (ctx, k) => {
  const v = ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value;
  return v ? JSON.parse(v) : null;
};
const kvPut = (ctx, k, v) =>
  ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

const hours = (seconds) => (Number(seconds) > 0 ? Math.round((Number(seconds) / 3600) * 2) / 2 : null);

/** { main, extra, completionist (hours), id, title } from one HLTB search hit. */
export function fromHit(h) {
  return { id: h.game_id ?? null, title: h.game_name ?? null, main: hours(h.comp_main), extra: hours(h.comp_plus), completionist: hours(h.comp_100) };
}

function searchBody(title) {
  return {
    searchType: 'games',
    searchTerms: String(title).split(/\s+/).filter(Boolean),
    searchPage: 1,
    size: 20,
    searchOptions: {
      games: { userId: 0, platform: '', sortCategory: 'popular', rangeCategory: 'main', rangeTime: { min: null, max: null },
        gameplay: { perspective: '', flow: '', genre: '', difficulty: '' }, rangeYear: { min: '', max: '' }, modifier: '' },
      users: { sortCategory: 'postcount' },
      lists: { sortCategory: 'follows' },
      filter: '', sort: 0, randomizer: 0,
    },
    useCache: true,
  };
}

const headers = (extra = {}) => ({ 'Content-Type': 'application/json', Accept: '*/*', Referer: `${SITE}/`, Origin: SITE, 'User-Agent': UA, ...extra });

/** The search path the site's own script uses today, if we can find it. */
async function discoverPaths(fetch) {
  const out = [];
  try {
    const page = await (await fetch(SITE, { headers: { 'User-Agent': UA } })).text();
    const scripts = [...page.matchAll(/src="([^"]*\/_next\/static\/chunks\/pages\/_app-[^"]+\.js)"/g)].map((m) => m[1]);
    for (const src of scripts.slice(0, 2)) {
      const js = await (await fetch(src.startsWith('http') ? src : SITE + src, { headers: { 'User-Agent': UA } })).text();
      // fetch("/api/seek/".concat("abc").concat("def"), …) or fetch("/api/search/abcdef", …)
      for (const m of js.matchAll(/["'`]\/api\/(\w+)\/["'`]\s*\.concat\(\s*["'`](\w+)["'`]\s*\)(?:\s*\.concat\(\s*["'`](\w+)["'`]\s*\))?/g)) out.push(`/api/${m[1]}/${m[2]}${m[3] ?? ''}`);
      for (const m of js.matchAll(/["'`]\/api\/(search|seek|find|lookup|s)\/(\w{6,})["'`]/g)) out.push(`/api/${m[1]}/${m[2]}`);
    }
  } catch { /* the site moved: fall back to the known paths */ }
  return out;
}

/** An auth token some versions of the site want with each search (x-auth-token). */
async function initToken(fetch) {
  try {
    const res = await fetch(`${SITE}/api/search/init?t=${Date.now()}`, { headers: headers() });
    if (!res.ok) return null;
    return (await res.json())?.token ?? null;
  } catch {
    return null;
  }
}

/**
 * Search HLTB. Returns the best hit's times, null when HLTB doesn't know the
 * game, or undefined when the lookup itself failed (offline, path changed).
 */
export async function searchHltb(fetch, title, { paths } = {}) {
  const want = titleKey(title);
  const candidates = [...new Set([...(paths ?? await discoverPaths(fetch)), '/api/search', '/api/seek', '/api/find'])];
  const token = await initToken(fetch);
  for (const path of candidates) {
    try {
      const res = await fetch(SITE + path, { method: 'POST', headers: headers(token ? { 'x-auth-token': token } : {}), body: JSON.stringify(searchBody(title)) });
      if (!res.ok) continue;
      const data = (await res.json().catch(() => null))?.data;
      if (!Array.isArray(data)) continue;
      if (!data.length) return null;
      const hit = data.find((h) => titleKey(h.game_name) === want) ?? data.find((h) => h.game_alias && titleKey(h.game_alias) === want) ?? data[0];
      return fromHit(hit);
    } catch { /* next path */ }
  }
  return undefined;
}

/** Cached per title: { main, extra, completionist, id, title } or null. */
export async function hltbFor(ctx, title, { fetch = ctx.fetch ?? globalThis.fetch, now = Date.now() } = {}) {
  try {
    const key = titleKey(title);
    if (!key) return null;
    const cache = kvGet(ctx, CACHE) ?? {};
    const hit = cache[key];
    if (hit && now - hit.at < (hit.failed ? RETRY : TTL)) return hit.data ?? null;
    const found = await searchHltb(fetch, title);
    cache[key] = found === undefined ? { at: now, failed: true, data: hit?.data ?? null } : { at: now, data: found };
    // Keep the cache small: the 2,000 most recent titles.
    const keys = Object.keys(cache);
    if (keys.length > 2000) for (const k of keys.sort((a, b) => cache[a].at - cache[b].at).slice(0, keys.length - 2000)) delete cache[k];
    kvPut(ctx, CACHE, cache);
    return cache[key].data ?? null;
  } catch {
    return null;
  }
}

/** Hours left on the main story, from HLTB and your play time. null when unknown. */
export function hoursLeft(item) {
  const main = item?.meta?.hltb?.main;
  if (!(main > 0)) return null;
  const played = (Number(item.meta?.playtime_minutes) || 0) / 60;
  return Math.max(0, Math.round((main - played) * 2) / 2);
}

/** Fill meta.hltb on one game item (when missing or older than 30 days). Never throws. */
export async function fillHltb(ctx, id) {
  try {
    const item = getItem(ctx, id);
    if (item.type !== 'game') return { hltb: null, hours_left: null };
    const fresh = item.meta?.hltb?.checked_at && Date.now() - Date.parse(item.meta.hltb.checked_at) < TTL;
    if (fresh) return { hltb: item.meta.hltb, hours_left: hoursLeft(item) };
    const data = await hltbFor(ctx, item.title);
    if (!data) return { hltb: item.meta?.hltb ?? null, hours_left: hoursLeft(item) };
    const hltb = { main: data.main, extra: data.extra, completionist: data.completionist, id: data.id, checked_at: new Date().toISOString() };
    const updated = updateItem(ctx, id, { meta: { hltb } });
    return { hltb, hours_left: hoursLeft(updated) };
  } catch {
    return { hltb: null, hours_left: null };
  }
}
