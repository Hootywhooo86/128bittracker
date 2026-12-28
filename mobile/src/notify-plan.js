// What the background job is told (pure, so it's testable without Capacitor).

/** One finished thing, the same here, on the account server and in FinishedCheck.java. */
export const trophyKey = (t) => `${t.kind}|${t.title}`;

/** `known`: trophies already in this library, so finishing something here never rings later. */
export function notifyPlan(k, pulledAt, known) {
  return { url: k.url, anon: k.anon, key: k.key, since: pulledAt ?? k.at, known: known.map(trophyKey) };
}
