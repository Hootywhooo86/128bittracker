// 128bit cover art for titles without a poster: one scene per kind (public/art, true
// 96×128 pixel art). The title picks the scene's direction and a slight shift of its
// colours, so two titles don't look the same and one title always does.
import { typeIconName } from './pixel-icons.js';

const SCENES = { show: 'show', movie: 'movie', anime: 'anime', audiobook: 'audiobook', book: 'book', comic: 'comic', manga: 'comic', controller: 'game' };

/** FNV-1a: a small stable string hash. */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Markup for a title's pixel cover. `kind`: show, anime, movie, audiobook, book, comic, game… */
export function pixelCover(title, kind) {
  const h = hash(`${kind}:${title}`);
  const scene = SCENES[typeIconName(kind)] ?? 'other';
  return `<img class="px-cover" src="/art/${scene}.png" width="96" height="128" alt="" decoding="async" style="--flip:${h & 1 ? -1 : 1};--hue:${((h >>> 1) % 5) * 7 - 14}deg">`;
}
