// "BOOK DONE!" while Tracker is closed. A native job (FinishedWorker.java) asks the
// account server every ~15 minutes what was finished, with a key that can do only that
// (supabase/tracker.sql, tracker_finished). Here: get that key, tell the job what this
// library already knows, and take the key back on sign-out or when it's switched off.
import { registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { alertSettings } from '../../src/integrations/alerts.js';
import { familyRpc, familySignedIn } from '../../src/integrations/family-account.js';
import { cloudPulledAt } from '../../src/integrations/cloud.js';
import { trophyKey, notifyPlan } from './notify-plan.js';

const TrackerNotify = registerPlugin('TrackerNotify');

export function createNotify(ctx, { scheduleSave = () => {} } = {}) {
  let timer = null;
  let last = '';
  let failedAt = 0;
  const get = (k) => JSON.parse(ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value ?? 'null');
  const put = (k, v) => {
    ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
    scheduleSave();
  };

  async function off() {
    if (last !== 'off') await TrackerNotify.disable();
    last = 'off';
    const k = get('notify.key');
    if (!k) return;
    put('notify.key', null);
    await ctx.fetch(`${k.url}/rest/v1/rpc/tracker_notify_forget`, {
      method: 'POST',
      headers: { apikey: k.anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ notify_key: k.key }),
    }).catch(() => {});
  }

  async function newKey(a) {
    const res = await familyRpc(ctx, 'tracker_notify_key', {});
    if (!res?.key) throw new Error('no key');
    const k = { key: res.key, at: res.at, url: a.url, anon: a.key, user_id: a.user_id };
    put('notify.key', k);
    return k;
  }

  async function run() {
    if (!familySignedIn(ctx) || !alertSettings(ctx).finished) return off();
    if (Date.now() - failedAt < 10 * 60_000) return;
    try {
      const a = get('family.account');
      let k = get('notify.key');
      if (!k || k.user_id !== a.user_id || k.url !== a.url) k = await newKey(a);
      // Android has to allow notifications before the first one, not after: asked once.
      if (!get('notify.asked')) {
        put('notify.asked', true);
        if ((await LocalNotifications.checkPermissions()).display !== 'granted') await LocalNotifications.requestPermissions();
      }
      const known = ctx.db.prepare('SELECT kind, title FROM trophies ORDER BY earned_at DESC, id DESC LIMIT 200').all();
      const plan = notifyPlan(k, cloudPulledAt(ctx), known);
      const json = JSON.stringify(plan);
      if (json === last) return;
      const { renew } = await TrackerNotify.update(plan);
      last = json;
      // The server doesn't know this key any more: a new one next time round.
      if (renew) { put('notify.key', null); this_.refresh(); }
    } catch (err) {
      failedAt = Date.now(); // offline, or the server isn't set up for it yet: later
      throw err;
    }
  }

  const this_ = {
    /** Bring the background job up to date soon (changes come in bursts). */
    refresh() {
      clearTimeout(timer);
      timer = setTimeout(() => run().catch((e) => console.warn('notify:', e.message)), 2000);
    },
    /** Of these new trophies, the ones the background job hasn't told you about. */
    async claim(list) {
      try {
        const { keys } = await TrackerNotify.claim({ keys: list.map(trophyKey) });
        const mine = new Set(keys);
        return list.filter((t) => mine.has(trophyKey(t)));
      } catch {
        return list;
      }
    },
  };
  return this_;
}
