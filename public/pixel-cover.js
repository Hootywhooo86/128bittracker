// 8-bit cover art for titles without a poster: a deterministic pixel "box art"
// made from the title and kind. Same title + kind → the same cover, everywhere.
//
//   kind colour palette · a blocky mirrored pattern seeded by the title's hash
//   · the kind's pixel icon · the title in the pixel font
import { pxIconRects, typeIconName } from './pixel-icons.js';

const W = 48;
const H = 64;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** FNV-1a: a small stable string hash. */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** mulberry32: a seeded PRNG, 0 ≤ n < 1. */
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#9a97b8');
const mix = (a, b, f) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - f) + parseInt(b.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('');

/** The title broken into at most 3 lines of 9 characters (the last one cut with …). */
function lines(title) {
  const words = String(title).toUpperCase().replace(/[^\x20-\x7e]/g, '').split(/\s+/).filter(Boolean);
  const out = [];
  let cur = '';
  for (const w of words) {
    for (let piece = w; piece;) {
      const room = 9 - (cur ? cur.length + 1 : 0);
      if (piece.length <= room) { cur = cur ? `${cur} ${piece}` : piece; piece = ''; break; }
      if (cur) { out.push(cur); cur = ''; continue; }
      out.push(piece.slice(0, 9)); piece = piece.slice(9);
    }
  }
  if (cur) out.push(cur);
  if (out.length > 3) { out.length = 3; out[2] = out[2].slice(0, 8) + '…'; }
  return out.length ? out : ['?'];
}

const memo = new Map();

/**
 * SVG markup for a title's pixel cover. `kind` picks the icon (show, anime, movie,
 * audiobook, book, comic, game…), `color` the palette (the kind's colour).
 */
export function pixelCover(title, kind, color) {
  const key = `${title}|${kind}|${color}`;
  if (memo.has(key)) return memo.get(key);
  const c = hex(color);
  const rand = rng(hash(`${kind}:${title}`));
  const dark = mix('#0b0b16', c, 0.16);
  const mid = mix('#0b0b16', c, 0.38);
  const lite = mix(c, '#f4f1ff', 0.35);
  const parts = [`<rect width="${W}" height="${H}" fill="${dark}"/>`];
  // A mirrored blocky pattern over the top part, 4-unit blocks (12 × 9).
  const shades = [mid, c, lite];
  const style = Math.floor(rand() * 3); // 0 scattered, 1 bands, 2 diamonds
  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < 6; x++) {
      let on;
      if (style === 1) on = (y + Math.floor(rand() * 2)) % 3 === 0;
      else if (style === 2) on = (Math.abs(5.5 - x) + Math.abs(4 - y) + rand() * 2) % 4 < 1.4;
      else on = rand() < 0.34;
      if (!on) continue;
      const fill = shades[Math.floor(rand() * (y < 3 ? 2 : 3))];
      const op = (0.35 + rand() * 0.4).toFixed(2);
      for (const bx of [x, 11 - x]) parts.push(`<rect x="${bx * 4}" y="${y * 4}" width="4" height="4" fill="${fill}" fill-opacity="${op}"/>`);
    }
  }
  // The kind's icon, big, on a plate in the middle.
  const { grid, body } = pxIconRects(typeIconName(kind), c);
  const s = 24 / grid;
  parts.push(`<rect x="10" y="7" width="28" height="28" fill="${dark}" fill-opacity=".72"/>`);
  parts.push(`<g transform="translate(12 9) scale(${s})">${body}</g>`);
  // Title band.
  const ls = lines(title);
  parts.push(`<rect x="0" y="38" width="${W}" height="26" fill="#0b0b16" fill-opacity=".82"/><rect x="0" y="38" width="${W}" height="2" fill="${c}"/>`);
  const y0 = 46 + (3 - ls.length) * 3;
  parts.push(`<g font-family="'Press Start 2P',monospace" font-size="5" fill="#f4f1ff" text-anchor="middle">${ls.map((l, i) => `<text x="24" y="${y0 + i * 7}">${esc(l)}</text>`).join('')}</g>`);
  // A stepped frame in the kind's colour.
  parts.push(`<path d="M2 0h44v2h2v60h-2v2H2v-2H0V2h2z" fill="none" stroke="${c}" stroke-opacity=".55" stroke-width="2"/>`);
  const svg = `<svg class="px-cover" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges" aria-hidden="true">${parts.join('')}</svg>`;
  if (memo.size > 800) memo.clear();
  memo.set(key, svg);
  return svg;
}
