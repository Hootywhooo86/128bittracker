// The 128bit family apps (Recipe, School, Calendar, Meds, Sports, Wallet) in the
// app, release alerts on Home, and the Upcoming calendar as an .ics file.
// Kept apart from app.js: it calls these with one line each.
import { request, platform } from './transport.js';
import { pxIcon } from './pixel-icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`);
const todayStr = () => new Date().toLocaleDateString('en-CA');

async function get(path) {
  const { status, data } = await request('GET', path);
  if (status >= 400) throw new Error(data?.error || `HTTP ${status}`);
  return data;
}

// ---------- the apps: colour + pixel icon ----------
export const FAMILY_APP_COLORS = {
  '128bitrecipe': '#f87171', '128bitschool': '#60a5fa', '128bitcalendar': '#818cf8', '128bitmeds': '#a3e635',
  '128bitsports': '#e879f9', '128bitwallet': '#fbbf24',
};
const APP_ICON = {
  '128bittracker': 'logo', '128bitplay': 'play', '128bitfit': 'dumbbell', '128bitgold': 'coin', '128bitmusic': 'music',
  '128bitfantasy': 'ball', '128bittrip': 'arrow', '128bitlife': 'star', healthconnect: 'fire',
  '128bitrecipe': 'chef', '128bitschool': 'pencil', '128bitcalendar': 'calendar', '128bitmeds': 'pill',
  '128bitsports': 'ball', '128bitwallet': 'coin',
};
/** The app's pixel icon (for chips and cards), '' for apps without one. */
export const appIcon = (source, size = 12, color = 'currentColor') => (APP_ICON[source] ? pxIcon(APP_ICON[source], size, color) : '');

/**
 * Timeline chips: every app that posted something, family apps first in their
 * usual order; the picked one stays even if it has nothing now.
 */
export async function timelineSources(colors, picked = '') {
  let present = [];
  try { present = (await get('/events/sources')).map((r) => r.source); } catch { return Object.keys(colors); }
  const order = Object.keys(colors);
  const list = [...new Set([...present, ...(picked ? [picked] : [])])];
  return list.sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999) || a.localeCompare(b));
}

// ---------- Stats → 128BIT FAMILY ----------
const n = (v) => Number(v ?? 0).toLocaleString();
const FAMILY_CARDS = [
  ['recipe', '128bitrecipe', 'RECIPE', (w) => [[n(w.cooked), 'cooked'], [n(w.saved), 'saved'], ...(w.xp ? [[n(w.xp), 'XP']] : [])]],
  ['school', '128bitschool', 'SCHOOL', (w) => [[n(w.reading), 'reading'], [w.minutes ? fmtMin(w.minutes) : '0m', 'read'], ...(w.worksheets ? [[n(w.worksheets), 'worksheets']] : [])]],
  ['fit', '128bitfit', 'FIT', (w) => [[n(w.workouts), 'workouts'], [w.minutes ? fmtMin(w.minutes) : '0m', 'moving']]],
  ['meds', '128bitmeds', 'MEDS', (w) => [[n(w.taken), 'taken']]],
  ['calendar', '128bitcalendar', 'CALENDAR', (w) => [[n(w.events), 'events']]],
];

/** HTML for the Stats page's 128BIT FAMILY section ('' when no family app posted yet). */
export function familyStatsHtml(family, colors = FAMILY_APP_COLORS) {
  const cards = FAMILY_CARDS.filter(([k]) => family?.[k]).map(([k, source, name, rows]) => {
    const f = family[k];
    const c = colors[source] ?? FAMILY_APP_COLORS[source] ?? 'var(--teal)';
    const col = (label, b) => `<div class="fam-col"><div class="fam-when">${label}</div>${rows(b).map(([v, what]) => `<div class="fam-row"><b>${esc(v)}</b> <span>${esc(what)}</span></div>`).join('')}</div>`;
    const extra = k === 'meds' ? `<div class="fam-extra">${pxIcon('fire', 12, f.streak ? 'var(--orange)' : 'var(--muted)')} ${n(f.streak)}-day streak${f.today ? ' · ✓ today' : ''}</div>`
      : k === 'recipe' && f.level ? `<div class="fam-extra">${pxIcon('star', 12, 'var(--orange)')} level ${n(f.level)}</div>` : '';
    return `<div class="fam-card" style="--c:${c}"><div class="fam-head">${appIcon(source, 24, c)}<span>${name}</span></div>
      <div class="fam-cols">${col('THIS WEEK', f.week)}${col('THIS YEAR', f.year)}</div>${extra}</div>`;
  });
  if (!cards.length) return '';
  return `<h2 class="sec">128BIT FAMILY</h2><div class="fam-cards">${cards.join('')}</div>`;
}

// ---------- Home → NEW (release alerts) ----------
const KIND_ICON = { show: 'show', anime: 'anime', audiobook: 'audiobook', book: 'book' };
/**
 * The NEW strip on Home: episodes airing today / tomorrow of what you watch, and
 * the next book of a series you read. ✕ dismisses one for good.
 */
export async function renderReleaseStrip(el, { onOpen } = {}) {
  if (!el) return;
  let res;
  try { res = await get('/alerts'); } catch { el.innerHTML = ''; return; }
  if (!el.isConnected) return;
  const list = (res.alerts ?? []).filter((a) => a.soon && !a.seen);
  if (!res.enabled || !list.length) { el.innerHTML = ''; return; }
  const today = todayStr();
  el.innerHTML = `<div class="new-strip" role="region" aria-label="New releases">
    <span class="new-tag px">NEW</span>
    <div class="new-list">${list.map((a) => `<div class="new-item" data-key="${esc(a.key)}">
      <button class="new-open" data-item="${a.item_id ?? ''}">${pxIcon(KIND_ICON[a.type] ?? 'star', 12, 'var(--orange)')}
        <span><b>${esc(a.title)}</b> <span class="muted">${esc(a.detail)} · ${a.date === today ? 'TODAY' : 'TOMORROW'}</span></span></button>
      <button class="new-x" data-dismiss="${esc(a.key)}" aria-label="Dismiss">✕</button></div>`).join('')}</div></div>`;
  el.querySelectorAll('[data-dismiss]').forEach((b) => b.addEventListener('click', async () => {
    b.closest('.new-item').remove();
    if (!el.querySelector('.new-item')) el.innerHTML = '';
    await request('POST', '/alerts/seen', { keys: [b.dataset.dismiss] }).catch(() => {});
  }));
  el.querySelectorAll('.new-open[data-item]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.item && onOpen) onOpen(Number(b.dataset.item)); }));
}

// ---------- Settings → release alerts ----------
export async function renderAlertSettings(el, { toast = () => {} } = {}) {
  if (!el) return;
  let s;
  try { s = (await get('/alerts')).settings; } catch { s = { release: true }; }
  if (!el.isConnected) return;
  el.innerHTML = `<label class="alert-toggle"><input type="checkbox" id="al-release"${s.release ? ' checked' : ''}>
    <span><b>Release alerts</b><br><span class="muted">${platform === 'web'
      ? 'A NEW strip on Home when an episode of a show you watch airs, or the next book of a series you read comes out. The Android app also sends a notification at 9:00 on the day.'
      : 'A notification at 9:00 on the day a new episode of a show you watch airs, or the next book of a series you read comes out.'}</span></span></label>`;
  el.querySelector('#al-release').addEventListener('change', async (e) => {
    const { status } = await request('PUT', '/alerts/settings', { release: e.target.checked });
    toast(status < 400 ? (e.target.checked ? 'RELEASE ALERTS ON' : 'RELEASE ALERTS OFF') : 'COULD NOT SAVE', status >= 400);
  });
}

// ---------- Upcoming → your calendar (.ics) ----------
const ICS_NAME = () => `128bit-upcoming-${todayStr()}.ics`;
/** Adds "ADD TO GOOGLE CALENDAR / OTHER CALENDAR" under the Upcoming calendar. */
export function addCalendarExport(el, { toast = () => {} } = {}) {
  if (!el || el.querySelector('.ics-row')) return;
  const row = document.createElement('div');
  row.className = 'ics-row';
  row.innerHTML = `<button class="btn ghost small" type="button">${pxIcon('calendar', 12)} ADD TO GOOGLE CALENDAR / OTHER CALENDAR</button>
    <p class="muted ics-help">${platform === 'web'
      ? `Downloads an .ics file: Google Calendar → Settings → Import. To keep it updated instead, subscribe (Other calendars → From URL) to <code>${esc(location.origin)}/api/v1/calendar.ics?key=</code> plus a read-only API key from Connect (the server must be reachable from the internet).`
      : 'Shares an .ics file: open it with Google Calendar or any calendar app.'}</p>`;
  el.append(row);
  row.querySelector('button').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      if (platform === 'web') {
        const res = await fetch('/api/v1/calendar.ics', { headers: { 'x-128bit-client': 'web' }, credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/calendar' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: ICS_NAME() });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } else {
        const ics = await get('/calendar.ics');
        const { status } = await request('POST', '/share-file', { name: ICS_NAME(), text: ics?.__raw?.body ?? '', title: 'Add to your calendar' });
        if (status >= 400) throw new Error('could not share');
      }
    } catch (err) {
      toast(`CALENDAR: ${String(err.message).toUpperCase()}`, true);
    } finally {
      b.disabled = false;
    }
  });
}
