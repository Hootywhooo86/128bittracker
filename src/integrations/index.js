// Ingest: every 128bit app (and anything else holding an API key) POSTs
// envelopes here. Everything lands on the timeline; known types also update
// the Library or habit trackers so the record stays in sync on its own.
import { normalizeEnvelope } from '../domain/events.js';
import { applyPlayEvent, MEDIA_EVENTS } from './play.js';
import { applyFamilyEvent } from './family.js';
import { tx } from '../db/tx.js';
import { FAMILY_TYPES, titleFor } from './family-titles.js';

export function ingest(ctx, raw, { defaultSource, applyMedia = true } = {}) {
  const ev = normalizeEnvelope(raw, { defaultSource });
  // The family apps' events read well on the timeline even when sent without a title.
  if (ev.title == null && FAMILY_TYPES.has(ev.type)) ev.title = titleFor(ev.type, ev.data, ev.occurred_at)?.slice(0, 280) ?? null;
  if (ev.source === '128bittracker') {
    // Tracker's own events are emitted internally, never accepted from outside.
    return { id: ev.id, status: 'rejected', reason: 'source 128bittracker is reserved' };
  }
  // Atomic: if a side effect fails, the event isn't stored, so a corrected
  // retry with the same id still goes through.
  return tx(ctx.db, () => {
    if (!ctx.events.record(ev)) return { id: ev.id, status: 'duplicate' };
    const effects = [
      ...((ev.source === '128bitplay' || MEDIA_EVENTS.has(ev.type)) && (applyMedia || !MEDIA_EVENTS.has(ev.type)) ? applyPlayEvent(ctx, ev) : []),
      ...applyFamilyEvent(ctx, ev),
    ];
    return { id: ev.id, status: 'accepted', effects };
  });
}

export function ingestBatch(ctx, list, opts) {
  return list.map((raw) => {
    try {
      return ingest(ctx, raw, opts);
    } catch (err) {
      return { id: raw?.id ?? null, status: 'error', error: err.message };
    }
  });
}
