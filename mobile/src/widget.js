// Android home-screen widget ("CONTINUE"): after changes and syncs, write a
// small JSON snapshot for the native widget (TrackerWidgetPlugin.java stores it
// in SharedPreferences; ContinueWidgetProvider.java draws it) and ask it to redraw.
import { registerPlugin } from '@capacitor/core';
import { listItems } from '../../src/domain/library.js';
import { widgetSnapshot } from './widget-snapshot.js';

const TrackerWidget = registerPlugin('TrackerWidget');

export function createWidget(ctx) {
  let timer = null;
  let last = '';
  async function push() {
    const snap = widgetSnapshot(listItems(ctx, { status: 'active', limit: 200 }));
    const json = JSON.stringify(snap.items);
    if (json === last) return; // nothing new to draw
    await TrackerWidget.update({ json: JSON.stringify(snap) });
    last = json;
  }
  return {
    /** Redraw the widget soon (changes come in bursts). */
    refresh() {
      clearTimeout(timer);
      timer = setTimeout(() => push().catch((e) => console.warn('widget:', e.message)), 1500);
    },
  };
}
