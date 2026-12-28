// "Tape": a tiny cassette robot. On Home it stands on the rooftop, elsewhere in the
// header. 48×48 pixels (drawn in hibit.js), two frames per pose. Idle (reels spin),
// cheer (arms up: a trophy, a finished season or series), hype (a flame: the streak
// grew), sleepy (nothing logged today).
import { tape } from './hibit.js';

const POSES = { idle: 1, cheer: 1, hype: 1, sleepy: 1 };
const SAY = { cheer: 'GG!', hype: 'HYPE!', sleepy: 'ZZZ', idle: '' };

const cache = {};
/** A pose's two frames as images (drawn once). */
function poseHtml(pose) {
  return (cache[pose] ??= `<span class="mascot-art" aria-hidden="true">${[0, 1].map((f) => `<img class="mf${f + 1}" src="${tape(pose, f).toDataURL()}" width="48" height="48" alt="">`).join('')}</span>`);
}

const KEY = 'tracker.mascot';
export const mascotOn = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
export function setMascotOn(on) {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* no storage */ }
  mascot.mount(el);
}

let el = null;
let mood = 'idle';
let reacting = null;
let timer;
function draw(pose) {
  if (!el) return;
  el.hidden = !mascotOn();
  el.dataset.pose = pose;
  el.innerHTML = `${poseHtml(pose)}${SAY[pose] ? `<span class="mascot-say px">${SAY[pose]}</span>` : ''}`;
  el.setAttribute('aria-label', `Tape the mascot: ${pose}`);
}

export const mascot = {
  mount(node) {
    el = node;
    if (!el) return;
    el.onclick = () => mascot.react('cheer', 1400);
    draw(reacting ?? mood);
  },
  /** The resting pose: 'idle' or 'sleepy'. */
  mood(m) {
    mood = POSES[m] ? m : 'idle';
    if (!reacting) draw(mood);
  },
  /** A short reaction ('cheer', 'hype'), then back to the resting pose. */
  react(pose, ms = 2600) {
    if (!POSES[pose]) return;
    reacting = pose;
    draw(pose);
    clearTimeout(timer);
    timer = setTimeout(() => { reacting = null; draw(mood); }, ms);
  },
};
