// Book and audiobook imports that need more than "one row = one item keyed by
// the service's id": Audible library exports, Libby's reading journey and
// Amazon's Kindle data export. Detected by their headers / JSON shape.
//
//   Audible   audible-cli `library export` (TSV/CSV/JSON), OpenAudible CSV,
//             Audible Library Extractor CSV          → audiobooks
//   Libby     Reading Journey → Export (JSON or CSV) → books / audiobooks
//   Kindle    "Request your data" → Kindle reading sessions CSV and the
//             ownership / digital items CSV (or JSON)  → books + reading time
//
// Rows from these formats go through mergeBook(): it matches what's already in
// the Library (same source id, then ASIN / ISBN, then title + author), never
// moves an item backwards (done stays done), and fills in what's missing.
// The Audiobookshelf connector uses the same merge.
import { createItem, findByExternal, getItem, hydrate, updateItem } from '../domain/library.js';
import { parseCsv } from './imports.js';

/** Detects one of the formats above; returns { format, source, rows, merge: true } or null. */
export function detectBookImport(text, filename = '') {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    let data;
    try { data = JSON.parse(t); } catch { return null; }
    return fromJson(data, filename);
  }
  const first = t.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows = parseCsv(t, sep);
  if (rows.length < 1) return null;
  const h = rows[0].map(key);
  const records = rows.slice(1).filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(h.map((k, i) => [k, (r[i] ?? '').trim()])));
  return fromRecords(h, records, filename);
}

/** Header / JSON key → letters and digits only: "Product Name", "product_name", "ProductName" → "productname". */
const key = (s) => String(s).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const flatKeys = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [key(k), v]));

function fromJson(data, filename) {
  // Libby: { version, timeline: [...] }
  if (Array.isArray(data?.timeline)) return libby(data.timeline.map(flatKeys));
  const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.library) ? data.library : [data];
  const records = list.filter((x) => x && typeof x === 'object').map((x) => flatKeys(x.resource ?? x));
  if (!records.length) return null;
  const h = [...new Set(records.flatMap((r) => Object.keys(r)))];
  return fromRecords(h, records, filename);
}

function fromRecords(h, records, filename) {
  const has = (...cols) => cols.every((c) => h.includes(c));
  const any = (...cols) => cols.some((c) => h.includes(c));
  if (has('activity', 'title') && any('timestamp', 'date')) return libby(records);
  if (has('asin') && any('totalreadingmillis', 'totalreadingmilliseconds', 'readingmillis')) return kindleSessions(records);
  if (has('asin') && any('productname') && !any('narrators', 'narratedby', 'narrator')) return kindleOwned(records, filename);
  if (has('asin', 'title') && any('authors', 'author', 'narrators', 'narratedby', 'seriestitle', 'percentcomplete', 'isfinished')) return audible(records, h);
  return null;
}

// ---------- shared helpers ----------
const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
const yes = (v) => v === true || /^(true|yes|1|y|finished|read)$/i.test(String(v ?? '').trim());
const first = (r, ...keys) => { for (const k of keys) if (r[k] != null && r[k] !== '') return r[k]; return null; };
const firstName = (s) => (s ? String(Array.isArray(s) ? s.map((x) => x?.name ?? x).join(', ') : s).split(/,|;| & /)[0].trim() || null : null);
const names = (s) => (s ? String(Array.isArray(s) ? s.map((x) => x?.name ?? x).join(', ') : s).trim() || null : null);

/** ISO string from a date, ISO timestamp, epoch ms/seconds or "January 5, 2023 10:32". */
export function toIso(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v))) {
    const n = Number(v);
    const d = new Date(n < 1e11 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = String(v).trim();
  const m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    if (m[1] === '0000') return null;
    const hasTime = m[4] != null;
    const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(s);
    if (hasTime && zoned) { const d = new Date(s.replace(' ', 'T')); if (!Number.isNaN(d.getTime())) return d.toISOString(); }
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], hasTime ? +m[4] : 12, hasTime ? +m[5] : 0, hasTime ? +(m[6] ?? 0) : 0)).toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Minutes from 642, "10 hrs and 42 mins", "10h 42m", "10:42:00". */
export function runtimeMinutes(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v).trim())) return Math.round(Number(v));
  const s = String(v).toLowerCase();
  const hms = s.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (hms) return +hms[1] * 60 + +hms[2] + Math.round(+(hms[3] ?? 0) / 60);
  const h = s.match(/(\d+)\s*h/);
  const m = s.match(/(\d+)\s*m/);
  return h || m ? (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0) : null;
}

const yearOf = (v) => { const y = Number(String(v ?? '').match(/\d{4}/)?.[0]); return y > 0 ? y : null; };
const statusFromPct = (pct, finished) => (finished || pct >= 100 ? 'done' : pct >= 1 ? 'active' : 'planned');

// ---------- Audible ----------
// audible-cli: asin, title, subtitle, authors, narrators, series_title, series_sequence,
//   runtime_length_min, is_finished, percent_complete, purchase_date, release_date, cover_url…
// OpenAudible: ASIN, Title, Author, Narrated By, Series Name, Series Sequence, Duration, Purchase Date…
// Audible Library Extractor: ASIN, Title, Authors, Narrators, Series, Book number, Length, Progress…
function audible(records, h) {
  const hasSeries = ['seriestitle', 'seriesname', 'series'].some((c) => h.includes(c));
  const checked = new Date().toISOString();
  return {
    format: 'Audible',
    source: 'audible',
    merge: true,
    rows: records.map((r) => {
      const asin = first(r, 'asin', 'productid');
      const runtime = runtimeMinutes(first(r, 'runtimelengthmin', 'length', 'duration', 'runtime'));
      let pct = num(first(r, 'percentcomplete', 'percent', 'pct'));
      const prog = first(r, 'progress');
      let finished = yes(first(r, 'isfinished', 'finished'));
      if (prog != null && pct == null) {
        if (/finish/i.test(prog)) finished = true;
        else if (/%/.test(prog)) pct = num(prog.replace('%', ''));
        else if (/left/i.test(prog) && runtime) {
          const left = runtimeMinutes(prog);
          if (left != null) pct = Math.max(0, Math.min(99, Math.round((100 * (runtime - left)) / runtime)));
        }
      }
      const status = statusFromPct(pct ?? 0, finished);
      const series = first(r, 'seriestitle', 'seriesname', 'series');
      const position = first(r, 'seriessequence', 'booknumber', 'seriesposition');
      const rating = num(first(r, 'myrating', 'userrating'));
      const purchased = toIso(first(r, 'purchasedate', 'dateadded', 'added'));
      return {
        title: first(r, 'title', 'shorttitle'),
        creator: firstName(first(r, 'authors', 'author')),
        year: yearOf(first(r, 'releasedate', 'released')),
        cover_url: httpUrl(first(r, 'coverurl', 'cover', 'imageurl')),
        rating: rating && rating > 0 ? Math.min(10, Math.max(1, Math.round(rating * 2))) : null,
        external_id: asin,
        asin,
        audiobook: true,
        status,
        started_at: status !== 'planned' ? purchased : null,
        meta: {
          format: 'audiobook',
          asin,
          narrator: names(first(r, 'narrators', 'narratedby', 'narrator')),
          runtime_min: runtime,
          series: series || null,
          series_position: series && position != null ? String(position).replace(/^book\s*/i, '') : null,
          ...(hasSeries ? { series_checked_at: checked } : {}),
          pct: status === 'active' ? Math.round(pct) : null,
          purchased_at: purchased,
          subtitle: first(r, 'subtitle') || null,
        },
      };
    }),
  };
}

const httpUrl = (u) => (u && /^https?:\/\//.test(String(u)) ? String(u) : null);

// ---------- Libby ----------
// Each row is one event: { cover, title, author, publisher, isbn, timestamp, activity, details, library, format? }.
// The JSON export nests some of them: title { text, titleId }, cover { url, format }, library { text }.
function libby(records) {
  const books = new Map();
  for (const r of records) {
    const titleObj = typeof r.title === 'object' && r.title ? flatKeys(r.title) : null;
    const coverObj = typeof r.cover === 'object' && r.cover ? flatKeys(r.cover) : null;
    const title = titleObj ? titleObj.text : r.title;
    if (!title) continue;
    const author = names(r.author ?? r.authors ?? r.creator);
    const titleId = titleObj?.titleid ?? r.titleid ?? null;
    const id = titleId ? `title:${titleId}` : r.isbn ? `isbn:${r.isbn}` : `${String(title).toLowerCase()}|${String(author ?? '').toLowerCase()}`;
    const fmt = String(r.format ?? coverObj?.format ?? r.mediatype ?? '').toLowerCase();
    const audio = /audio/.test(fmt) || /audiobook/i.test(String(r.details ?? ''));
    const at = toIso(r.timestamp ?? r.date);
    const b = books.get(id) ?? { id, title, author, isbn: r.isbn || null, audio: false, cover: null, library: null, events: [] };
    b.audio ||= audio;
    b.cover ||= httpUrl(coverObj?.url ?? r.cover);
    b.library ||= (typeof r.library === 'object' ? flatKeys(r.library).text : r.library) || null;
    b.events.push({ at, what: String(r.activity ?? '').toLowerCase() });
    books.set(id, b);
  }
  const rows = [];
  for (const b of books.values()) {
    const ev = b.events.filter((e) => e.at).sort((x, y) => x.at.localeCompare(y.at));
    const borrows = ev.filter((e) => /borrow/.test(e.what));
    const returns = ev.filter((e) => /return/.test(e.what));
    const lastBorrow = borrows.at(-1)?.at ?? null;
    const lastReturn = returns.at(-1)?.at ?? null;
    let status = 'planned';
    let started = borrows[0]?.at ?? null;
    let finished = null;
    if (lastReturn && (!lastBorrow || lastReturn >= lastBorrow)) { status = 'done'; finished = lastReturn; started ??= lastReturn; }
    else if (lastBorrow) status = 'active';
    rows.push({
      title: b.title,
      creator: firstName(b.author),
      cover_url: b.cover,
      external_id: b.id,
      isbn: b.isbn,
      audiobook: b.audio,
      status,
      started_at: status === 'planned' ? null : started,
      finished_at: finished,
      meta: { ...(b.audio ? { format: 'audiobook' } : {}), isbn: b.isbn, library: b.library },
    });
  }
  return { format: 'Libby', source: 'libby', merge: true, rows };
}

// ---------- Kindle ----------
// Kindle.Devices.ReadingSession: start_timestamp, end_timestamp, ASIN, total_reading_millis, …
// (optionally a title / Product Name and a finished or percent column).
function kindleSessions(records) {
  const byAsin = new Map();
  for (const r of records) {
    const asin = first(r, 'asin');
    if (!asin) continue;
    const startAt = toIso(first(r, 'starttimestamp', 'starttime', 'start'));
    const endAt = toIso(first(r, 'endtimestamp', 'endtime', 'end')) ?? startAt;
    const ms = num(first(r, 'totalreadingmillis', 'totalreadingmilliseconds', 'readingmillis')) ?? 0;
    const b = byAsin.get(asin) ?? { asin, title: null, author: null, days: new Map(), total: 0, firstAt: null, lastAt: null, pct: null, finished: false };
    b.title ||= first(r, 'productname', 'title');
    b.author ||= first(r, 'author', 'authors');
    const pct = num(first(r, 'percentread', 'percentcomplete', 'percentage', 'furthestpercent', 'readingprogress'));
    if (pct != null) b.pct = Math.max(b.pct ?? 0, pct <= 1 && pct > 0 ? pct * 100 : pct);
    if (yes(first(r, 'isfinished', 'finished', 'markedasread', 'markasread', 'completed'))) b.finished = true;
    if (startAt) {
      const day = startAt.slice(0, 10);
      const d = b.days.get(day) ?? { at: startAt, ms: 0 };
      if (startAt < d.at) d.at = startAt;
      d.ms += ms;
      b.days.set(day, d);
      if (!b.firstAt || startAt < b.firstAt) b.firstAt = startAt;
      if (!b.lastAt || endAt > b.lastAt) b.lastAt = endAt;
    }
    b.total += ms;
    byAsin.set(asin, b);
  }
  const rows = [];
  for (const b of byAsin.values()) {
    const minutes = Math.round(b.total / 60000);
    const done = b.finished || (b.pct ?? 0) >= 95;
    const status = done ? 'done' : minutes > 0 ? 'active' : 'planned';
    rows.push({
      title: b.title || `Kindle book ${b.asin}`,
      placeholder: !b.title,
      creator: firstName(b.author),
      external_id: b.asin,
      asin: b.asin,
      audiobook: false,
      status,
      started_at: status === 'planned' ? null : b.firstAt,
      finished_at: done ? b.lastAt : null,
      meta: { format: 'ebook', asin: b.asin, reading_minutes: minutes || null, pct: status === 'active' && b.pct ? Math.round(b.pct) : null },
      sessions: [...b.days.values()]
        .map((d) => ({ at: d.at, minutes: Math.min(1440, Math.round(d.ms / 60000)) }))
        .filter((s) => s.minutes > 0),
    });
  }
  return { format: 'Kindle reading sessions', source: 'kindle', merge: true, rows };
}

// Ownership / digital items: ASIN + Product Name (+ authors, content type, order date…).
function kindleOwned(records) {
  const rows = [];
  for (const r of records) {
    const asin = first(r, 'asin');
    const type = String(first(r, 'contenttype', 'producttype', 'resourcetype', 'origintype') ?? '');
    if (!asin || /app|music|video|game|subscription|periodical|magazine|newspaper/i.test(type)) continue;
    const audio = /audible|audiobook/i.test(type);
    rows.push({
      title: first(r, 'productname', 'title'),
      creator: firstName(first(r, 'author', 'authors', 'contributor')),
      external_id: asin,
      asin,
      audiobook: audio,
      status: yes(first(r, 'isfinished', 'markedasread', 'finished')) ? 'done' : 'planned',
      meta: { format: audio ? 'audiobook' : 'ebook', asin, purchased_at: toIso(first(r, 'orderdate', 'acquireddate', 'purchasedate', 'fulfilleddate')) },
    });
  }
  return { format: 'Kindle library', source: 'kindle', merge: true, rows };
}

// ---------- merging into the Library ----------
const RANK = { planned: 0, on_hold: 1, dropped: 1, active: 2, done: 3 };
const normTitle = (t) => String(t ?? '').toLowerCase().replace(/\s*[:(\[].*$/, '').replace(/\b(unabridged|abridged)\b/g, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]/g, '');
const normAuthor = (a) => String(firstName(a) ?? '').toLowerCase().replace(/[^a-z]/g, '');
const isAudio = (item) => item.meta?.format === 'audiobook';

/**
 * A merge function for one import run / connector sync: merge(row) → { item, created }.
 * row = { title, creator?, year?, cover_url?, status, rating?, review?, external_id?, asin?, isbn?,
 *         audiobook (bool), started_at?, finished_at?, meta?, sessions?: [{ at, minutes }], placeholder? }
 */
export function bookMerger(ctx, source) {
  let index = null;
  const indexKey = (title, creator, audio) => `${audio ? 'a' : 'b'}|${normTitle(title)}`;
  const buildIndex = () => {
    index = new Map();
    for (const row of ctx.db.prepare("SELECT * FROM items WHERE type = 'book'").all()) add(hydrate(row));
  };
  const add = (item) => {
    const k = indexKey(item.title, item.creator, isAudio(item));
    index.set(k, [...(index.get(k) ?? []), item.id]);
  };
  const byMeta = (field, value) => {
    if (!value) return null;
    const r = ctx.db.prepare(`SELECT * FROM items WHERE type = 'book' AND json_extract(meta, '$.${field}') = ? ORDER BY id LIMIT 1`).get(String(value));
    return r ? hydrate(r) : null;
  };
  const find = (row) => {
    if (row.external_id) { const e = findByExternal(ctx, source, row.external_id); if (e) return e; }
    const m = byMeta('asin', row.asin) ?? byMeta('isbn', row.isbn);
    if (m && isAudio(m) === !!row.audiobook) return m;
    if (row.placeholder) return null;
    if (!index) buildIndex();
    const author = normAuthor(row.creator);
    for (const id of index.get(indexKey(row.title, row.creator, !!row.audiobook)) ?? []) {
      const r = ctx.db.prepare('SELECT * FROM items WHERE id = ?').get(id);
      if (!r) continue;
      const it = hydrate(r);
      const a = normAuthor(it.creator);
      if (!a || !author || a === author) return it;
    }
    return null;
  };

  return function merge(row) {
    if (!row?.title) return null;
    const meta = Object.fromEntries(Object.entries(row.meta ?? {}).filter(([, v]) => v != null && v !== ''));
    const existing = find(row);
    let item;
    let created = false;
    if (!existing) {
      if (row.placeholder) meta.title_placeholder = true;
      item = createItem(ctx, {
        type: 'book', title: String(row.title).slice(0, 200), creator: row.creator ?? null, year: row.year ?? null,
        cover_url: row.cover_url ?? null, status: row.status ?? 'planned', rating: row.rating ?? null, review: row.review ?? null, meta,
      }, { source, externalId: row.external_id ? String(row.external_id) : null, quiet: true });
      created = true;
      if (index) add(item);
      setDates(ctx, item, row, true);
    } else {
      const same = existing.source === source;
      const patch = {};
      if (RANK[row.status] > RANK[existing.status]) patch.status = row.status;
      if (existing.meta?.title_placeholder && !row.placeholder) {
        patch.title = String(row.title).slice(0, 200);
        meta.title_placeholder = null;
      }
      for (const k of ['creator', 'year', 'cover_url', 'rating', 'review']) {
        if (row[k] != null && row[k] !== '' && (existing[k] == null || existing[k] === '' || (k === 'creator' && patch.title))) patch[k] = row[k];
      }
      const done = (patch.status ?? existing.status) === 'done';
      const metaPatch = {};
      for (const [k, v] of Object.entries(meta)) {
        if (k === 'pct') {
          if (done) continue;
          if (same || v > (Number(existing.meta?.pct) || 0)) metaPatch.pct = v;
        } else if (k === 'format') {
          if (existing.meta?.format == null) metaPatch.format = v;
        } else if (v === null || same || existing.meta?.[k] == null) metaPatch[k] = v;
      }
      if (done && existing.meta?.pct != null) metaPatch.pct = null;
      if (Object.entries(metaPatch).some(([k, v]) => JSON.stringify(existing.meta?.[k] ?? null) !== JSON.stringify(v ?? null))) patch.meta = metaPatch;
      item = Object.keys(patch).length ? updateItem(ctx, existing.id, patch) : existing;
      setDates(ctx, item, row, !!patch.status || same, existing);
    }
    for (const s of row.sessions ?? []) {
      if (!s.at || !(s.minutes > 0)) continue;
      const dup = ctx.db.prepare('SELECT 1 FROM sessions WHERE item_id = ? AND source = ? AND at = ?').get(item.id, source, s.at);
      if (!dup) ctx.db.prepare('INSERT INTO sessions (item_id, minutes, progress, note, at, source) VALUES (?, ?, NULL, ?, ?, ?)').run(item.id, s.minutes, `${source} import`, s.at, source);
    }
    return { item, created };
  };
}

function setDates(ctx, item, row, authoritative, existing = null) {
  const fresh = ctx.db.prepare('SELECT status, started_at, finished_at FROM items WHERE id = ?').get(item.id);
  if (row.started_at && fresh.status !== 'planned' && (authoritative || !existing?.started_at || row.started_at < fresh.started_at)) {
    ctx.db.prepare('UPDATE items SET started_at = ? WHERE id = ?').run(row.started_at, item.id);
  }
  if (row.finished_at && fresh.status === 'done' && (authoritative || !existing?.finished_at)) {
    ctx.db.prepare('UPDATE items SET finished_at = ? WHERE id = ?').run(row.finished_at, item.id);
  }
}

/** For connectors: an upsert that counts into the sync summary. */
export function bookUpserter(ctx, source, summary) {
  let merge = null;
  return (row) => {
    merge ??= bookMerger(ctx, source);
    const r = merge(row);
    if (!r) return null;
    summary.items++;
    if (r.created) summary.added++; else summary.updated++;
    if (r.item.new_trophy) summary.new_trophies.push(r.item.new_trophy);
    return getItem(ctx, r.item.id);
  };
}
