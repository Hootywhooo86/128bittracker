// Upcoming → a calendar on this phone (TrackerCalendarPlugin.java). Pick one of
// your Google account's calendars and the episodes and releases show up in
// Google Calendar everywhere too. Kept up to date on open, resume and after
// every sync; only what changed is written.
import { registerPlugin } from '@capacitor/core';
import { upcoming } from '../../src/integrations/calendar.js';
import { phoneCalendarEvents } from '../../src/integrations/calendar-share.js';

const TrackerCalendar = registerPlugin('TrackerCalendar');
const KEY = 'phonecal.settings';

const kvGet = (ctx, k) => {
  const v = ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(k)?.value;
  return v ? JSON.parse(v) : null;
};
const kvPut = (ctx, k, v) =>
  ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

export function createPhoneCalendar(ctx, { scheduleSave = () => {} } = {}) {
  let timer = null;
  let running = null;
  const settings = () => ({ calendar_id: null, calendar_name: null, last_sync_at: null, last_error: null, sig: null, ...(kvGet(ctx, KEY) ?? {}) });
  const save = (patch) => {
    kvPut(ctx, KEY, { ...settings(), ...patch });
    scheduleSave();
  };

  async function run({ force = false } = {}) {
    const s = settings();
    if (!s.calendar_id) return { skipped: true };
    const events = phoneCalendarEvents(await upcoming(ctx, { withCalendar: false }));
    const sig = JSON.stringify([s.calendar_id, events]);
    if (!force && sig === s.sig) return { unchanged: true };
    try {
      const r = await TrackerCalendar.sync({ calendarId: Number(s.calendar_id), events });
      save({ sig, last_sync_at: new Date().toISOString(), last_error: null, count: events.length });
      return r;
    } catch (err) {
      save({ last_error: err.message ?? String(err) });
      throw err;
    }
  }

  return {
    settings,
    /** Your phone's calendars (asks for calendar access the first time). */
    async calendars() {
      const { calendars } = await TrackerCalendar.calendars();
      return calendars ?? [];
    },
    /** Use this calendar from now on, and fill it straight away. */
    async choose({ calendar_id, calendar_name }) {
      save({ calendar_id: Number(calendar_id), calendar_name: calendar_name ?? null, sig: null });
      return run({ force: true });
    },
    /** Stop, and take Tracker's events back out. */
    async off() {
      save({ calendar_id: null, calendar_name: null, sig: null, count: 0 });
      await TrackerCalendar.clear().catch(() => {});
      return settings();
    },
    run: (opts) => {
      running ??= run(opts).finally(() => { running = null; });
      return running;
    },
    /** Soon (changes come in bursts). */
    refresh() {
      clearTimeout(timer);
      timer = setTimeout(() => this.run().catch((e) => console.warn('phone calendar:', e.message)), 4000);
    },
  };
}
