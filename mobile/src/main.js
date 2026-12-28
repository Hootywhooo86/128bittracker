// Android entry: boots the shared app UI plus native glue.
import { App } from '@capacitor/app';
import { device } from './transport.js';
import '../../public/app.js';

// Hardware back: close a dialog, else go back a tab, else leave the app.
App.addListener('backButton', ({ canGoBack }) => {
  const modal = document.getElementById('modal-root');
  if (modal?.firstChild) modal.innerHTML = '';
  else if (canGoBack && location.pathname !== '/') history.back();
  else App.exitApp();
});

// Back from Google / Apple sign-in: app.bit128.tracker://auth?code=…
App.addListener('appUrlOpen', async ({ url }) => {
  const u = new URL(url);
  const where = u.host || u.pathname.replace(/^\/+/, '').split('/')[0];
  if (where === 'connect') {
    // Back from AniList / Trakt / MAL (128bit Connect).
    const { Browser } = await import('@capacitor/browser');
    Browser.close().catch(() => {});
    const { request } = await import('./transport.js');
    const service = u.searchParams.get('service');
    if (!u.searchParams.get('ok')) return alert(`Couldn't connect: ${u.searchParams.get('error') ?? 'cancelled'}`);
    await request('GET', '/connect');
    if (service) await request('POST', `/connectors/${service}/sync`, {});
    window.dispatchEvent(new CustomEvent('tracker:synced'));
    return;
  }
  if (where === 'item' || where === 'finished') return openItemUrl(url);
  if (where !== 'auth') return;
  const { Browser } = await import('@capacitor/browser');
  Browser.close().catch(() => {});
  const { request } = await import('./transport.js');
  const code = u.searchParams.get('code');
  const error = u.searchParams.get('error_description');
  if (!code) {
    if (error) alert(error);
    return;
  }
  const { status, data } = await request('POST', '/family/oauth/finish', { code });
  if (status === 409 && data?.code === 'other_account') {
    const who = data.account?.email ?? 'that account';
    if (confirm(`Switch to ${who}'s own library on this phone? The library here stays for when its owner signs back in.`)) {
      await request('POST', '/device/switch-account', { account: data.account });
    }
    return;
  }
  if (status >= 400) return alert(data?.error ?? 'Sign-in failed');
  await request('POST', '/family/sync', {});
  window.dispatchEvent(new CustomEvent('tracker:synced'));
});

// A row of the home-screen widget: app.bit128.tracker://item/<id> opens that item.
let lastItemUrl = '';
function openItemUrl(url) {
  if (url === lastItemUrl) return; // the launch URL can arrive twice (getLaunchUrl + appUrlOpen)
  lastItemUrl = url;
  setTimeout(() => { if (lastItemUrl === url) lastItemUrl = ''; }, 3000);
  const u = new URL(url);
  // A "BOOK DONE!" notification: the finished shelf.
  if (/^app\.bit128\.tracker:\/\/finished/.test(url)) return void window.dispatchEvent(new CustomEvent('tracker:open-finished'));
  const id = Number(u.pathname.replace(/^\/+/, '').split('/')[u.host ? 0 : 1]);
  if (Number.isInteger(id) && id > 0) window.dispatchEvent(new CustomEvent('tracker:open-item', { detail: { id } }));
}
App.getLaunchUrl().then((r) => { if (r?.url && /^app\.bit128\.tracker:\/\/(item\/|finished)/.test(r.url)) openItemUrl(r.url); }).catch(() => {});

// For the emulator test (androidTest/PhoneCalendarAppTest): the app's own API, in-process.
window.__trackerRequest = async (...a) => (await import('./transport.js')).request(...a);

device().then(({ store, sync, reminders, updates, widget, phoneCalendar, notify }) => {
  // The home-screen widget and the phone calendar: fresh on open, resume and after every sync.
  widget.refresh();
  phoneCalendar.refresh();
  // BOOK DONE while Tracker is closed: the background check knows what this library has.
  notify.refresh();
  App.addListener('resume', () => { widget.refresh(); phoneCalendar.refresh(); });
  window.addEventListener('tracker:synced', () => { widget.refresh(); phoneCalendar.refresh(); });
  updates.startAuto((info) => window.dispatchEvent(new CustomEvent('tracker:update', { detail: info })));
  // Never lose a tap: write the database out as soon as we go to the background.
  App.addListener('pause', () => store.flush());
  trophiesEarned = (list) => reminders.trophies(list).catch((e) => console.warn('trophies:', e.message));
  // Re-plan reminders on open/resume (today may be done, or a new day).
  reminders.refresh();
  App.addListener('resume', () => reminders.refresh());
  autoSyncPlatforms();
  familyTick();
  setInterval(familyTick, 5 * 60_000);
  App.addListener('resume', familyTick);
  App.addListener('resume', autoSyncPlatforms);
  healthTick();
  setInterval(healthCheck, 15 * 60_000);
  App.addListener('resume', healthTick);
  // Pulled down in the app: everything at once, now.
  window.trackerSyncAll = async () => {
    await Promise.allSettled([familyTick(), sync.run(), autoSyncPlatforms({ force: true }), healthTick()]);
  };
  sync.startAuto({
    onSynced: () => {
      reminders.refresh();
      window.dispatchEvent(new CustomEvent('tracker:synced'));
    },
  });
});

// Game platforms: refresh play time + achievements at most twice a day.
async function autoSyncPlatforms({ force = false } = {}) {
  const { request } = await import('./transport.js');
  const { data: list } = await request('GET', '/connectors');
  for (const c of list ?? []) {
    if (!c.configured || c.last_error) continue;
    if (!force && c.last_sync_at && Date.now() - Date.parse(c.last_sync_at) < 12 * 3600_000) continue;
    const { status, data } = await request('POST', `/connectors/${c.name}/sync`, {});
    if (status === 200 && (data.added || data.minutes || data.new_trophies?.length)) {
      window.dispatchEvent(new CustomEvent('tracker:synced'));
    }
  }
}

// 128bit family feed: pull what Play/Fit posted, share Tracker's wins.
async function familyTick() {
  const { request } = await import('./transport.js');
  const { data } = await request('POST', '/family/sync', {});
  if (data?.pulled) window.dispatchEvent(new CustomEvent('tracker:synced'));
  // Play finished a book / movie / season: "BOOK DONE!" on the phone.
  if (data?.new_trophies?.length) trophiesEarned(data.new_trophies);
}

let trophiesEarned = () => {};

// Health Connect: new workouts and the last 7 days' steps, on open and resume,
// every 30 minutes while on screen, and every 3 hours while the app is still
// running in the background (Android may pause it sooner; Health Connect keeps
// the history, so the next open catches up). Nothing runs once Android has
// closed the app: that would need a native background job (docs/SUNDAY.md, item 3).
const HEALTH_ON_SCREEN = 30 * 60_000;
const HEALTH_BACKGROUND = 3 * 3600_000;
let healthAt = 0;
function healthCheck() {
  const every = document.visibilityState === 'visible' ? HEALTH_ON_SCREEN : HEALTH_BACKGROUND;
  if (Date.now() - healthAt >= every) healthTick();
}

async function healthTick() {
  healthAt = Date.now();
  const { request } = await import('./transport.js');
  const { data } = await request('GET', '/health');
  if (!data?.enabled) return;
  try {
    const { status, data: res } = await request('POST', '/health/pull', {});
    if (status === 200 && (res.workouts_added || res.days)) window.dispatchEvent(new CustomEvent('tracker:synced'));
  } catch (err) {
    console.warn('health:', err.message);
  }
}
