// Daily habit reminders as local notifications. Nothing leaves the phone.
//
// Android can't ask the app "is this habit done yet?" when the alarm fires,
// so we schedule one-shot notifications for the next week and skip today
// once a habit is done. The plan is rebuilt after every change and whenever
// the app opens, so it stays accurate as long as the app is used weekly.
//
// Release alerts (src/integrations/alerts.js) ride along: a notification at
// ~9:00 on the day a new episode / book is out, scheduled once per alert.
import { LocalNotifications } from '@capacitor/local-notifications';
import { listTrackers } from '../../src/domain/trackers.js';
import { planReminders, trophyNotification } from './reminder-plan.js';
import { alertNotificationId, alertNotifications, alertSettings, isAlertNotification } from '../../src/integrations/alerts.js';

export function createReminders(ctx, { scheduleSave = () => {}, claim = async (list) => list } = {}) {
  let timer = null;
  let asked = false;
  let alertsAt = 0;

  async function permitted() {
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted' && !asked) {
      asked = true; // ask once per app session, not on every tap
      perm = await LocalNotifications.requestPermissions();
    }
    return perm.display === 'granted';
  }

  const notification = (n) => ({
    id: n.id,
    title: n.title,
    body: n.body,
    schedule: { at: n.at, allowWhileIdle: true },
    smallIcon: 'ic_stat_tracker',
    iconColor: '#ff9f1c',
  });

  async function apply() {
    const plan = planReminders(listTrackers(ctx));
    const pending = await LocalNotifications.getPending();
    // Habit reminders are rebuilt every time; release alerts stay scheduled (each rings once).
    const mine = pending.notifications.filter((n) => !isAlertNotification(n.id));
    if (mine.length) await LocalNotifications.cancel({ notifications: mine.map((n) => ({ id: n.id })) });
    let n = 0;
    if (plan.length && (await permitted())) {
      await LocalNotifications.schedule({ notifications: plan.map(notification) });
      n = plan.length;
    }
    await applyAlerts(pending.notifications.filter((x) => isAlertNotification(x.id))).catch((e) => console.warn('alerts:', e.message));
    return n;
  }

  // New episodes / books: at most every 10 minutes (the Upcoming calendar is cached anyway).
  async function applyAlerts(scheduled) {
    if (Date.now() - alertsAt < 10 * 60_000) return;
    alertsAt = Date.now();
    if (!alertSettings(ctx).release) {
      if (scheduled.length) await LocalNotifications.cancel({ notifications: scheduled.map((x) => ({ id: x.id })) });
      return;
    }
    const { schedule, commit } = await alertNotifications(ctx);
    if (!schedule.length || !(await permitted())) return;
    await LocalNotifications.schedule({ notifications: schedule.map(notification) });
    commit();
    scheduleSave();
  }

  return {
    /** New trophies from a sync ([{ kind, title, season? }]): a notification each, now. */
    async trophies(list) {
      if (!Array.isArray(list) || !list.length || !alertSettings(ctx).finished) return;
      // The background check may have said so already, while Tracker was closed.
      list = await claim(list);
      if (!list.length || !(await permitted())) return;
      const at = new Date(Date.now() + 1000);
      await LocalNotifications.schedule({
        notifications: list.slice(0, 5).map((t) => {
          const n = trophyNotification(t);
          // Alert-range ids: the habit rebuild leaves them alone.
          return notification({ ...n, id: alertNotificationId(n.key), at });
        }),
      });
    },
    /** Rebuild the schedule soon (changes come in bursts). */
    refresh() {
      clearTimeout(timer);
      timer = setTimeout(() => apply().catch((e) => console.warn('reminders:', e.message)), 400);
    },
    /** Look for new releases on the next refresh (after a sync, or alerts switched on). */
    checkAlerts() {
      alertsAt = 0;
      this.refresh();
    },
  };
}
