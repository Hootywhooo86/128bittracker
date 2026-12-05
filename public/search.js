// Global search: one pixel search box for the library, lists, series and the
// timeline. Opens from the header (or "/"), results grouped by kind, arrow keys /
// D-pad move between results, Enter opens.
import { pxIcon, typeIconName } from './pixel-icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND_ORDER = ['show', 'anime', 'movie', 'audiobook', 'book', 'comic', 'game'];
const KIND_HEAD = { show: 'TV', anime: 'ANIME', movie: 'MOVIES', audiobook: 'AUDIOBOOKS', book: 'BOOKS', comic: 'COMICS', game: 'GAMES', other: 'MORE' };
const SERIES_KINDS = ['audiobook', 'book', 'show', 'anime', 'movie', 'comic', 'game'];

/**
 * deps: { api, kindOf(item), color(kind), cover(item), openItem(id), openList(id),
 *         openSeries(kind, name), openTimeline(q) }
 */
export function initSearch(deps) {
  let layer = null;
  let seq = 0;
  let timer;
  let lastFocus = null;

  const close = () => {
    if (!layer) return;
    layer.remove();
    layer = null;
    document.removeEventListener('keydown', onKey, true);
    lastFocus?.focus?.();
  };

  const results = () => [...(layer?.querySelectorAll('.sres') ?? [])];
  function onKey(e) {
    if (!layer) return;
    const input = layer.querySelector('#gs-q');
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = [input, ...results()];
    const at = list.indexOf(document.activeElement);
    const next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { e.preventDefault(); next.focus(); next.scrollIntoView?.({ block: 'nearest' }); }
  }

  function open(initial = '') {
    if (layer) { layer.querySelector('#gs-q').focus(); return; }
    lastFocus = document.activeElement;
    layer = document.createElement('div');
    layer.className = 'search-layer';
    layer.innerHTML = `<div class="search-panel" role="dialog" aria-modal="true" aria-label="Search">
      <div class="search-bar">${pxIcon('search', 12, 'var(--teal)')}
        <input id="gs-q" class="search-input" type="search" placeholder="Search library, lists, series, timeline" aria-label="Search everything" autocomplete="off" enterkeyhint="search" value="${esc(initial)}">
        <button class="btn ghost small" data-gs-close aria-label="Close search">ESC</button></div>
      <div class="search-results" id="gs-results" aria-live="polite"><p class="search-hint muted">Type to search everything you track.</p></div></div>`;
    document.body.append(layer);
    document.addEventListener('keydown', onKey, true);
    layer.addEventListener('click', (e) => { if (e.target === layer || e.target.closest('[data-gs-close]')) close(); });
    const input = layer.querySelector('#gs-q');
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => run(input.value), 180); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); results()[0]?.click(); } });
    layer.querySelector('#gs-results').addEventListener('click', (e) => {
      const b = e.target.closest('.sres');
      if (!b) return;
      const { kind, id, name } = b.dataset;
      const q = input.value.trim();
      close();
      if (kind === 'item') deps.openItem(Number(id));
      else if (kind === 'list') deps.openList(Number(id));
      else if (kind === 'series') deps.openSeries(id, name);
      else if (kind === 'event') deps.openTimeline(q);
    });
    input.focus();
    if (initial) run(initial);
  }

  async function run(raw) {
    const q = raw.trim();
    const my = ++seq;
    const box = layer?.querySelector('#gs-results');
    if (!box) return;
    if (q.length < 2) { box.innerHTML = '<p class="search-hint muted">Type to search everything you track.</p>'; return; }
    const lower = q.toLowerCase();
    const found = { items: null, lists: null, series: null, events: null };
    const draw = () => { if (my === seq && layer) box.innerHTML = render(found, q); };
    box.innerHTML = '<p class="search-hint muted"><span class="px-loading">SEARCHING<i class="dots"></i><i class="cursor"></i></span></p>';
    const jobs = [
      deps.api('GET', `/items?${new URLSearchParams({ q, limit: '40' })}`).then((r) => { found.items = r; }),
      deps.api('GET', '/collections').then((r) => { found.lists = r.filter((l) => l.name.toLowerCase().includes(lower)); }),
      deps.api('GET', `/events?${new URLSearchParams({ q, limit: '8' })}`).then((r) => { found.events = r; }),
    ].map((p) => p.catch(() => {}).then(draw));
    // Series: from the kinds you have (the history lookups are cached for a while).
    if (q.length >= 3) {
      jobs.push(deps.api('GET', '/stats').then(async (s) => {
        const kinds = SERIES_KINDS.filter((k) => s.library?.[k]?.total);
        const hs = await Promise.all(kinds.map((k) => deps.api('GET', `/stats/history/${k}`).then((h) => [k, h]).catch(() => [k, null])));
        found.series = hs.flatMap(([k, h]) => (h?.groups ?? [])
          .filter((g) => g.name?.toLowerCase().includes(lower) || g.by?.toLowerCase().includes(lower) || g.items?.some((e) => e.title?.toLowerCase().includes(lower)))
          .slice(0, 6).map((g) => ({ kind: k, name: g.name, by: g.by, n: g.items?.length ?? 0, done: g.items?.filter((e) => e.status === 'done').length ?? 0 })));
      }).catch(() => { found.series = []; }).then(draw));
    } else found.series = [];
    await Promise.all(jobs);
  }

  function render(found, q) {
    const out = [];
    const byKind = new Map();
    for (const i of found.items ?? []) {
      const k = KIND_ORDER.includes(deps.kindOf(i)) ? deps.kindOf(i) : 'other';
      (byKind.get(k) ?? byKind.set(k, []).get(k)).push(i);
    }
    for (const k of [...KIND_ORDER, 'other']) {
      const list = byKind.get(k);
      if (!list) continue;
      out.push(group(KIND_HEAD[k], deps.color(k), typeIconName(k), list.slice(0, 8).map((i) => `<button class="sres" data-kind="item" data-id="${i.id}">
        <span class="sres-cover">${deps.cover(i)}</span><span class="sres-main"><b>${esc(i.title)}</b>
        <span class="muted">${esc([i.meta?.season ? `S${i.meta.season}` : null, i.creator, i.year, (i.status ?? '').replace('_', ' ')].filter(Boolean).join(' · '))}</span></span></button>`)));
    }
    if (found.lists?.length) {
      out.push(group('LISTS', 'var(--teal)', 'list', found.lists.slice(0, 6).map((l) => `<button class="sres" data-kind="list" data-id="${l.id}">
        <span class="sres-cover ico">${pxIcon('list', 24, 'var(--teal)')}</span><span class="sres-main"><b>${esc(l.name)}</b><span class="muted">${l.item_count} ${l.item_count === 1 ? 'item' : 'items'}</span></span></button>`)));
    }
    if (found.series?.length) {
      out.push(group('SERIES', 'var(--orange)', 'star', found.series.slice(0, 8).map((s) => `<button class="sres" data-kind="series" data-id="${esc(s.kind)}" data-name="${esc(s.name)}">
        <span class="sres-cover ico">${pxIcon(typeIconName(s.kind), 24, deps.color(s.kind))}</span><span class="sres-main"><b>${esc(s.name)}</b>
        <span class="muted">${esc([s.by, `${s.done} of ${s.n} finished`].filter(Boolean).join(' · '))}</span></span></button>`)));
    }
    if (found.events?.length) {
      out.push(group('TIMELINE', 'var(--muted)', 'calendar', found.events.slice(0, 6).map((e) => `<button class="sres" data-kind="event" data-id="${esc(e.id)}">
        <span class="sres-cover ico">${pxIcon('calendar', 24, 'var(--muted)')}</span><span class="sres-main"><b>${esc(e.title ?? e.type)}</b>
        <span class="muted">${esc(e.source.replace('128bit', ''))} · ${esc(new Date(e.occurred_at).toLocaleDateString())}</span></span></button>`)));
    }
    const pending = Object.values(found).some((v) => v === null);
    if (!out.length) return pending ? '<p class="search-hint muted"><span class="px-loading">SEARCHING<i class="dots"></i><i class="cursor"></i></span></p>' : `<div class="empty"><span class="px">NO MATCH</span>Nothing called “${esc(q)}” yet.</div>`;
    return out.join('');
  }

  const group = (head, color, icon, rows) => `<section class="sres-group" style="--c:${color}"><h3 class="sub kind">${pxIcon(icon, 12, color)} ${esc(head)}</h3>${rows.join('')}</section>`;

  // "/" opens it from anywhere that isn't a text box.
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-bg')) return;
    e.preventDefault();
    open();
  });
  return { open, close };
}
