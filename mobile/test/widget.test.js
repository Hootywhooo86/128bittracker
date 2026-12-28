// The home-screen widget's snapshot (what ContinueWidgetProvider.java draws).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { widgetSnapshot, progressPct } from '../src/widget-snapshot.js';

test('widget: top 3 things you are into, most recent first, with progress', () => {
  const items = [
    { id: 1, type: 'show', title: 'Severance', status: 'active', progress: 2, progress_total: 10, updated_at: '2026-12-01T10:00:00Z', meta: { season: 2 } },
    { id: 2, type: 'book', title: 'Vengeance', status: 'active', progress: 0, updated_at: '2026-12-02T10:00:00Z', meta: { format: 'audiobook', pct: 41.6 } },
    { id: 3, type: 'movie', title: 'Dune', status: 'active', progress: 0, updated_at: '2026-11-01T10:00:00Z', meta: { now: { at: '2026-12-04T20:00:00Z', duration_s: 6000, position_s: 1500 } } },
    { id: 4, type: 'game', title: 'Old game', status: 'active', progress: 0, updated_at: '2026-01-01T10:00:00Z', meta: {} },
    { id: 5, type: 'anime', title: 'Done anime', status: 'done', progress: 12, progress_total: 12, updated_at: '2026-12-05T10:00:00Z', meta: {} },
    { id: 6, type: 'book', title: 'Finished but active', status: 'active', progress: 0, updated_at: '2026-12-05T11:00:00Z', meta: { pct: 100 } },
  ];
  const s = widgetSnapshot(items, { now: new Date('2026-12-05T12:00:00Z') });
  assert.equal(s.updated_at, '2026-12-05T12:00:00.000Z');
  assert.deepEqual(s.items.map((i) => [i.id, i.pct, i.kind, i.sub]), [
    [3, 25, 'movie', 'MOVIE'],
    [2, 42, 'audiobook', 'AUDIOBOOK'],
    [1, 20, 'show', 'TV · S2 E3'],
  ]);
  assert.equal(progressPct({ type: 'game', status: 'active', meta: {} }), null);
  assert.deepEqual(widgetSnapshot([]).items, []);
});

test('phone calendar: each kind gets its colour, your own colours win', async () => {
  const { withColors } = await import('../src/phone-calendar.js');
  const evs = [{ uid: 'a', kind: 'show' }, { uid: 'b', kind: 'movie' }, { uid: 'c', kind: 'event' }];
  assert.deepEqual(withColors(evs, { show: '#facc15', movie: '#123456' }).map((e) => e.color), ['#facc15', '#123456', '#9a97b8']);
  assert.equal(withColors([{ uid: 'd', kind: 'show' }], { show: 'red' })[0].color, '#9a97b8');
});

test('trophy notifications: BOOK DONE for a Golden CD, season named for a TV', async () => {
  const { trophyNotification } = await import('../src/reminder-plan.js');
  const n = trophyNotification({ kind: 'cd', title: 'Project Hail Mary' });
  assert.equal(n.title, '🏆 BOOK DONE!');
  assert.equal(n.body, 'Project Hail Mary — Golden CD earned');
  assert.match(trophyNotification({ kind: 'tv', title: 'Severance', season: 2 }).body, /Severance · Season 2/);
  assert.notEqual(n.key, trophyNotification({ kind: 'cd', title: 'Dune' }).key);
});

test('finished while closed: the job gets the server time and what this library knows', async () => {
  const { notifyPlan } = await import('../src/notify-plan.js');
  const { trophyNotification } = await import('../src/reminder-plan.js');
  const k = { key: 'tn_x', at: '2026-12-28T10:00:00+00:00', url: 'https://x', anon: 'a', user_id: 'u' };
  const known = [{ kind: 'tv', title: 'Severance · Season 2' }];
  assert.deepEqual(notifyPlan(k, null, known), { url: 'https://x', anon: 'a', key: 'tn_x', since: k.at, known: ['tv|Severance · Season 2'] });
  assert.equal(notifyPlan(k, '2026-12-28T11:00:00+00:00', []).since, '2026-12-28T11:00:00+00:00');
  assert.equal(trophyNotification({ kind: 'tv', title: 'Severance · Season 2', season: 2 }).body, 'Severance · Season 2 — Golden TV earned');
});
