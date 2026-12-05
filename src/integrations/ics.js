// The Upcoming calendar as an iCalendar (.ics) feed: one all-day event per
// episode / release, so Google Calendar (or any calendar app) shows what's
// coming. UIDs are stable per episode / release, so re-importing or a
// subscription refresh updates events instead of duplicating them.
// Pure: no database, runs on the server and the phone.

const EMOJI = { show: '📺', anime: '🌸', movie: '🎬', book: '📚', audiobook: '🎧', game: '🎮' };

const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const ymd = (day) => day.replace(/-/g, '');
const nextDay = (day) => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const stamp = (now) => now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

/** Lines longer than 75 octets fold onto continuation lines (RFC 5545 3.1), never inside a character. */
function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** What kind of thing an Upcoming entry is: show, anime, movie, book, audiobook or game. */
export function entryKind(e) {
  if (e.type === 'book') return e.format === 'audiobook' ? 'audiobook' : 'book';
  if (e.type) return e.type;
  return e.kind === 'episode' ? 'show' : 'game';
}

/** "📺 Severance S2 E3", "🌸 Frieren E12", "🎬 Dune: Part Three · In cinemas". */
export function entrySummary(e) {
  const k = entryKind(e);
  let what;
  if (e.kind === 'episode') {
    what = e.number != null ? `${e.season != null ? `S${e.season} ` : ''}E${e.number}` : String(e.detail ?? '').split(' · ')[0];
  } else what = e.detail ? `· ${e.detail}` : '';
  return `${EMOJI[k] ?? '✨'} ${e.title}${what ? ` ${what}` : ''}`;
}

export function entryUid(e) {
  const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const who = e.item_id ?? slug(e.title);
  if (e.kind === 'episode') return `ep-${who}-${e.season ?? 0}-${e.number ?? ymd(e.date)}@tracker.128bit`;
  return `release-${entryKind(e)}-${who}@tracker.128bit`;
}

/** Upcoming entries → an .ics file (text). Entries without a date are left out. */
export function upcomingIcs(entries, { now = new Date(), name = '128bit Tracker · Upcoming' } = {}) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//128bit//Tracker Upcoming//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`,
    'X-PUBLISHED-TTL:PT6H',
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
  ];
  const seen = new Set();
  for (const e of entries ?? []) {
    if (!e?.title || !/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '')) continue;
    const uid = entryUid(e);
    if (seen.has(uid)) continue;
    seen.add(uid);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${ymd(e.date)}`,
      `DTEND;VALUE=DATE:${ymd(nextDay(e.date))}`,
      `SUMMARY:${esc(entrySummary(e))}`,
      ...(e.detail ? [`DESCRIPTION:${esc(e.detail)}`] : []),
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
