// Pure reminder planning (kept separate so it's testable without Capacitor).

const DAYS_AHEAD = 7;

/** Pure: which notifications should exist right now. */
export function planReminders(trackers, now = new Date()) {
  const plan = [];
  for (const t of trackers) {
    if (!t.remind_at || t.archived) continue;
    const [h, m] = t.remind_at.split(':').map(Number);
    for (let d = 0; d < DAYS_AHEAD; d++) {
      const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, h, m, 0, 0);
      if (at <= now) continue;
      if (d === 0 && t.today.done) continue;
      const streak = d === 0 ? t.streak.current : 0;
      plan.push({
        id: t.id * 10 + d,
        title: `${t.icon} ${t.name}`,
        body: streak > 0 ? `Keep your ${streak}-day streak alive 🔥` : "Two taps and it's on the record.",
        at,
      });
    }
  }
  return plan;
}

// A trophy just earned (a sync brought it in): "BOOK DONE!" right away, like Play's EPISODE CLEAR.
const TROPHY_HEADLINE = {
  cd: '🏆 BOOK DONE!',
  vhs: '🏆 MOVIE CLEAR!',
  tv: '🏆 SEASON CLEAR!',
  anime: '🏆 SERIES CLEAR!',
  controller: '🏆 100% COMPLETE!',
};
const TROPHY_NAME = { cd: 'Golden CD', vhs: 'Golden VHS', tv: 'Golden TV', anime: 'Golden Idol', controller: 'Golden Controller' };

/** { key, title, body } for one new trophy ({ kind, title, season? }). */
export function trophyNotification(t) {
  // A season's trophy usually already names it ("Severance · Season 2").
  const what = t.kind === 'tv' && t.season && !/ · Season \d+$/.test(t.title) ? `${t.title} · Season ${t.season}` : t.title;
  return {
    key: `trophy:${t.kind}:${t.title}:${t.season ?? ''}`,
    title: TROPHY_HEADLINE[t.kind] ?? '🏆 TROPHY!',
    body: `${what} — ${TROPHY_NAME[t.kind] ?? 'trophy'} earned`,
  };
}
