// What every 128bit family app posts, as one readable timeline line.
// Shared by the family feed pull (family-account.js) and plain ingest (index.js),
// on the server and the phone. Pure: no database, no Node imports.
//
// The newer apps' data shapes vary, so every field is optional: a missing
// name falls back to the next likely field, then to a plain label. Never throws.
import { sittingMinutes, sittingMins } from '../../public/sitting.js';

/**
 * The family's apps: feed `app` name → Tracker `source`. Feed names starting
 * with "bit" (bitrecipe, bitschool…) drop it: 'bitrecipe' → '128bitrecipe'.
 */
export function familySource(app) {
  const a = String(app ?? 'custom').toLowerCase();
  if (!/^[a-z0-9_.-]+$/.test(a)) return 'custom';
  if (a === 'custom' || a.startsWith('128bit')) return a;
  return `128bit${a.replace(/^bit(?=[a-z])/, '')}`;
}

/** A source stored before the "bit" prefix was dropped ('128bitbitrecipe') → today's ('128bitrecipe'). */
export const canonicalSource = (s) => String(s ?? '').replace(/^128bitbit(?=[a-z])/, '128bit');

// Types the newer family apps post; ingest fills their titles when the sender didn't.
export const FAMILY_TYPES = new Set([
  'xp.earned', 'recipe.scraped', 'recipe.saved', 'badge.unlocked', 'level.up', 'recipe.cooked',
  'reading.session', 'worksheet.done', 'placement.done', 'event.created', 'med.taken',
  'workout.logged',
]);

const str = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'object' && !Array.isArray(v)) return str(v.title ?? v.name ?? v.label ?? null);
  return null;
};
/** The first field that has something to show. */
const pick = (d, ...keys) => {
  for (const k of keys) {
    const v = str(d?.[k]);
    if (v) return v;
  }
  return null;
};
const num = (v) => {
  const n = Number(v);
  return v != null && v !== '' && Number.isFinite(n) ? n : null;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Minutes in a family event, whichever way the app sent them. */
export function eventMinutes(d = {}) {
  const m = num(d.minutes) ?? num(d.duration_min) ?? num(d.durationMinutes);
  if (m != null) return Math.max(0, m);
  const s = num(d.seconds) ?? num(d.duration_s) ?? num(d.durationSeconds);
  return s != null ? Math.max(0, s / 60) : 0;
}

const recipeName = (d) => pick(d, 'recipe', 'title', 'name', 'recipe_title', 'recipeTitle', 'recipeName');
const who = (d) => pick(d, 'child', 'student', 'kid', 'learner', 'member', 'profile', 'who');
const forWho = (d) => (who(d) ? ` (${who(d)})` : '');

const mins = sittingMins;
// " · 23 min · 12% → 37%" or " · 41 min · ✓ finished". Minutes from the start/stop
// positions when Play's tick count is short (screen off), see public/sitting.js.
const sitting = (d, endAt) => `${sittingMinutes(d, endAt) ? ` · ${mins(sittingMinutes(d, endAt))}` : ''}${d.finished ? ' · ✓ finished' : d.to_pct != null ? ` · ${d.from_pct != null && d.from_pct !== d.to_pct ? `${d.from_pct}% → ` : ''}${d.to_pct}%` : ''}`;

export function titleFor(type, data, endAt = null) {
  const d = data && typeof data === 'object' ? data : {};
  try {
    switch (type) {
      // 128bitPlay
      case 'book.finished': return `📚 Finished ${d.title}${d.author ? ` by ${d.author}` : ''}`;
      case 'movie.watched': return `🎬 Watched ${d.title}`;
      case 'episode.watched': return `📺 ${d.show}${d.episode ? ` · ${d.episode}` : ''}`;
      case 'chapter.read': return `💥 Read ${d.comic}`;
      case 'watch.session': return `${d.kind === 'movie' ? '🎬' : '▶'} ${d.kind === 'movie' ? d.title : `${d.show}${d.episode ? ` · ${d.episode}` : ''}`}${sitting(d, endAt)}`;
      case 'listen.session': return `🎧 ${d.title}${sitting(d, endAt)}`;
      case 'read.session': return `💥 ${d.comic}${d.chapter ? ` · ${d.chapter}` : ''}${d.minutes ? ` · ${mins(d.minutes)}` : ''}${d.chapters ? ` · ${d.chapters} chapter${d.chapters === 1 ? '' : 's'} read` : ''}`;
      // 128bitfit
      case 'workout.logged': return `💪 ${d.name ?? 'Workout'}${d.minutes ? ` · ${d.minutes} min` : ''}`;
      case 'health.day': return `❤️ ${d.steps != null ? `${Number(d.steps).toLocaleString()} steps` : 'Health'}${d.sleepMinutes != null ? ` · ${Math.round(d.sleepMinutes / 6) / 10}h sleep` : ''}`;
      // 128bitrecipe
      case 'recipe.cooked': return `🍳 Cooked ${recipeName(d) ?? 'a recipe'}${num(d.servings) ? ` · serves ${num(d.servings)}` : ''}`;
      case 'recipe.saved': return `🔖 Saved ${recipeName(d) ?? 'a recipe'}`;
      case 'recipe.scraped': {
        const site = pick(d, 'site', 'source', 'host', 'domain');
        return `🔗 Clipped ${recipeName(d) ?? 'a recipe'}${site ? ` from ${site}` : ''}`;
      }
      case 'xp.earned': {
        const xp = num(d.xp) ?? num(d.amount) ?? num(d.points) ?? num(d.value);
        const why = pick(d, 'reason', 'for', 'action') ?? recipeName(d);
        return `⭐ ${xp != null ? `+${xp} XP` : 'XP earned'}${why ? ` · ${why}` : ''}`;
      }
      case 'badge.unlocked': return `🏅 Badge: ${pick(d, 'badge', 'title', 'name', 'id') ?? 'unlocked'}`;
      case 'level.up': {
        const lvl = num(d.level) ?? num(d.to) ?? num(d.new_level) ?? num(d.value);
        return `⬆️ ${lvl != null ? `Level ${lvl}` : 'Level up'}${pick(d, 'title', 'rank') ? ` · ${pick(d, 'title', 'rank')}` : ''}`;
      }
      // 128bitschool
      case 'reading.session': {
        const book = pick(d, 'book', 'title', 'name', 'story');
        const m = eventMinutes(d);
        const pages = num(d.pages);
        return `📖 ${book ? `Read ${book}` : 'Reading'}${forWho(d)}${m ? ` · ${mins(m)}` : ''}${pages ? ` · ${plural(pages, 'page')}` : ''}`;
      }
      case 'worksheet.done': {
        const what = pick(d, 'title', 'name', 'worksheet', 'subject', 'topic');
        const score = num(d.score) ?? num(d.percent) ?? num(d.pct);
        const of = num(d.total) ?? num(d.out_of);
        return `✏️ ${what ? `Worksheet: ${what}` : 'Worksheet done'}${forWho(d)}${score != null ? ` · ${of ? `${score}/${of}` : `${score}%`}` : ''}`;
      }
      case 'placement.done': {
        const subject = pick(d, 'subject', 'title', 'name', 'test');
        const level = pick(d, 'level', 'grade', 'result', 'placement');
        return `🎯 Placement${subject ? `: ${subject}` : ' done'}${forWho(d)}${level ? ` · ${level}` : ''}`;
      }
      // 128bitcalendar
      case 'event.created': {
        const what = pick(d, 'title', 'name', 'summary', 'text') ?? 'New event';
        const when = pick(d, 'date', 'start', 'starts_at', 'day');
        const day = when && /^\d{4}-\d{2}-\d{2}/.test(when) ? when.slice(0, 10) : when;
        return `📅 ${what}${day ? ` · ${day}` : ''}`;
      }
      // 128bitmeds
      case 'med.taken': {
        const med = pick(d, 'med', 'name', 'medication', 'medicine', 'title', 'drug');
        const dose = pick(d, 'dose', 'dosage', 'amount');
        return `💊 ${med ? `Took ${med}` : 'Meds taken'}${dose ? ` · ${dose}` : ''}`;
      }
      default: return pick(d, 'title', 'name', 'text');
    }
  } catch {
    return pick(d, 'title', 'name', 'text');
  }
}
