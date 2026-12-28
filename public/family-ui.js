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
  '128bittracker': 'chart', '128bitplay': 'play', '128bitfit': 'dumbbell', '128bitgold': 'coin', '128bitmusic': 'music',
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
  try { s = (await get('/alerts')).settings; } catch { s = { release: true, finished: true }; }
  if (!el.isConnected) return;
  el.innerHTML = `<label class="alert-toggle"><input type="checkbox" id="al-release"${s.release ? ' checked' : ''}>
    <span><b>Release alerts</b><br><span class="muted">${platform === 'web'
      ? 'A NEW strip on Home when an episode of a show you watch airs, or the next book of a series you read comes out. The Android app also sends a notification at 9:00 on the day.'
      : 'A notification at 9:00 on the day a new episode of a show you watch airs, or the next book of a series you read comes out.'}</span></span></label>
    ${platform === 'web' ? '' : `<label class="alert-toggle" style="margin-top:10px"><input type="checkbox" id="al-finished"${s.finished ? ' checked' : ''}>
    <span><b>Finished alerts</b><br><span class="muted">BOOK DONE!, MOVIE CLEAR! and SEASON CLEAR! when you finish something in 128bitPlay, also while Tracker is closed. It checks about every 15 minutes and needs your 128bit account signed in.</span></span></label>`}`;
  el.querySelector('#al-release').addEventListener('change', async (e) => {
    const { status } = await request('PUT', '/alerts/settings', { release: e.target.checked });
    toast(status < 400 ? (e.target.checked ? 'RELEASE ALERTS ON' : 'RELEASE ALERTS OFF') : 'COULD NOT SAVE', status >= 400);
  });
  el.querySelector('#al-finished')?.addEventListener('change', async (e) => {
    const { status } = await request('PUT', '/alerts/settings', { finished: e.target.checked });
    toast(status < 400 ? (e.target.checked ? 'FINISHED ALERTS ON' : 'FINISHED ALERTS OFF') : 'COULD NOT SAVE', status >= 400);
  });
  const cal = document.createElement('div');
  cal.className = 'cal-connect';
  el.append(cal);
  renderCalendarConnect(cal, { toast });
}

// ---------- Upcoming → your calendars ----------
/** 128bit Calendar (through the 128bit account) and, on the phone, a calendar on the phone. */
async function renderCalendarConnect(el, { toast, phoneOnly = false }) {
  const [share, fam, phone] = await Promise.all([
    get('/calendar/share').catch(() => ({ family: true })),
    get('/family').catch(() => ({})),
    platform === 'web' ? null : get('/phone-calendar').catch(() => null),
  ]);
  if (!el.isConnected) return;
  const signedIn = !!(fam.signed_in ?? fam.linked ?? fam.email);
  if (phoneOnly && !phone) return;
  el.innerHTML = `${phoneOnly ? '' : `<h3 class="sub">${pxIcon('calendar', 12)} CALENDARS</h3>
    <label class="alert-toggle"><input type="checkbox" id="cal-family"${share.family ? ' checked' : ''}>
      <span><b>128bit Calendar</b><br><span class="muted">${signedIn
        ? 'Every coming episode and release goes to your 128bit Calendar, kept up to date on each sync. Events you make in 128bit Calendar show on Upcoming here.'
        : 'Sign in to your 128bit account (above) to send Upcoming to your 128bit Calendar.'}</span></span></label>`}
    ${phone ? `<div class="alert-toggle cal-phone">${pxIcon('calendar', 12, 'var(--teal)')}
      <span style="flex:1;min-width:0"><b>Phone calendar</b><br><span class="muted" id="cal-phone-state">${phone.calendar_id
        ? `Writing Upcoming into <b style="color:var(--ink)">${esc(phone.calendar_name ?? 'your calendar')}</b>${phone.count != null ? ` · ${phone.count} events` : ''}${phone.last_error ? ` · ⚠ ${esc(phone.last_error)}` : ''}. A Google account's calendar shows them in Google Calendar everywhere.`
        : 'Write coming episodes and releases straight into a calendar on this phone. Pick your Google account\'s calendar and they show in Google Calendar too.'}</span>
        <span class="row" style="margin-top:10px" id="cal-phone-actions">
          <button type="button" class="btn teal small" id="cal-phone-pick">${phone.calendar_id ? 'CHANGE CALENDAR' : 'CONNECT GOOGLE CALENDAR'}</button>
          ${phone.calendar_id ? '<button type="button" class="btn ghost small" id="cal-phone-sync">⟳ UPDATE NOW</button><button type="button" class="btn ghost small" id="cal-phone-off">DISCONNECT</button>' : ''}
        </span><span id="cal-phone-list"></span></span></div>` : ''}`;
  el.querySelector('#cal-family')?.addEventListener('change', async (e) => {
    const { status } = await request('PUT', '/calendar/share', { family: e.target.checked });
    if (status < 400 && signedIn) request('POST', '/family/sync', {}).catch(() => {});
    toast(status < 400 ? (e.target.checked ? '128BIT CALENDAR ON' : '128BIT CALENDAR OFF') : 'COULD NOT SAVE', status >= 400);
  });
  if (!phone) return;
  const busy = async (btn, fn) => {
    btn.disabled = true;
    try { await fn(); } finally { if (btn.isConnected) btn.disabled = false; }
  };
  el.querySelector('#cal-phone-pick').addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const { status, data } = await request('GET', '/phone-calendar/calendars');
    if (status >= 400) return toast(String(data?.error ?? 'NO CALENDAR ACCESS').toUpperCase(), true);
    const list = (data.calendars ?? []).sort((a, b) => (b.google - a.google) || (b.primary - a.primary));
    const box = el.querySelector('#cal-phone-list');
    if (!list.length) { box.innerHTML = '<p class="muted" style="margin-top:10px">No calendars on this phone you can add to. Add a Google account in Android Settings → Accounts.</p>'; return; }
    box.innerHTML = `<span class="cal-pick">${list.map((c) => `<button type="button" class="cal-pick-row" data-id="${esc(c.id)}" data-name="${esc(c.name)}">
      <i style="background:${esc(c.color)}"></i><span><b>${esc(c.name)}</b><br><span class="muted">${esc(c.account ?? '')}${c.google ? ' · Google' : ' · this phone only'}</span></span></button>`).join('')}</span>`;
    box.querySelectorAll('.cal-pick-row').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
      const r = await request('PUT', '/phone-calendar', { calendar_id: Number(b.dataset.id), calendar_name: b.dataset.name });
      if (r.status >= 400) return toast(String(r.data?.error ?? 'COULD NOT CONNECT').toUpperCase(), true);
      const n = r.data?.result?.added ?? 0;
      toast(`CALENDAR CONNECTED · ${n} ADDED`);
      renderCalendarConnect(el, { toast, phoneOnly });
    })));
  }));
  el.querySelector('#cal-phone-sync')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const r = await request('POST', '/phone-calendar/sync', {});
    if (r.status >= 400) return toast(String(r.data?.error ?? 'COULD NOT UPDATE').toUpperCase(), true);
    const x = r.data?.result ?? {};
    toast(`CALENDAR UPDATED · ${x.added ?? 0} NEW · ${x.removed ?? 0} REMOVED`);
    renderCalendarConnect(el, { toast, phoneOnly });
  }));
  el.querySelector('#cal-phone-off')?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!confirm('Disconnect the phone calendar? Tracker takes its coming events back out.')) return;
    await request('PUT', '/phone-calendar', { calendar_id: null });
    toast('PHONE CALENDAR DISCONNECTED');
    renderCalendarConnect(el, { toast, phoneOnly });
  }));
}

// ---------- Upcoming → your calendar (.ics) ----------
const ICS_NAME = () => `128bit-upcoming-${todayStr()}.ics`;
/** Adds "ADD TO GOOGLE CALENDAR / OTHER CALENDAR" under the Upcoming calendar. */
export function addCalendarExport(el, { toast = () => {} } = {}) {
  if (!el || el.querySelector('.ics-row')) return;
  const row = document.createElement('div');
  row.className = 'ics-row';
  if (platform !== 'web') {
    // On the phone: write Upcoming straight into Google Calendar (or another calendar on the phone).
    const live = document.createElement('div');
    live.className = 'cal-connect cal-connect-home';
    el.append(live);
    renderCalendarConnect(live, { toast, phoneOnly: true });
  }
  row.innerHTML = `<button class="btn ghost small" type="button">${pxIcon('calendar', 12)} ${platform === 'web' ? 'ADD TO GOOGLE CALENDAR / OTHER CALENDAR' : 'SHARE AS A CALENDAR FILE (.ICS)'}</button>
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
