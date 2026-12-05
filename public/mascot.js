// "Tape": a tiny cassette robot that lives in the header. 16×16 pixels, two
// frames per pose. Idle (reels spin), cheer (arms up: a trophy, a finished
// season or series), hype (a flame: the streak grew), sleepy (nothing logged today).
const PAL = {
  k: '#0b0b16', b: '#ff9f1c', B: '#a05e00', l: '#f4f1ff', r: '#26264a', w: '#2dd4bf',
  p: '#ff5d8f', y: '#ffc72c', f: '#ff5d1c', z: '#7dd3fc',
};

const BASE = [
  '................',
  '................',
  '.......yy.......',
  '.......kk.......',
  '..kkkkkkkkkkkk..',
  '.kbbbbbbbbbbbbk.',
  '.kbllllllllllbk.',
  '.kblrrrllrrrlbk.',
  '.kblrwrllrwrlbk.',
  '.kblrrrllrrrlbk.',
  '.kblpllkkllplbk.',
  '.kbbbbbbbbbbbbk.',
  '.kbBkkkkkkkkBbk.',
  '..kkkkkkkkkkkk..',
  '...kk......kk...',
  '..kkk......kkk..',
];

/** BASE with [x, y, colour] pixels painted over it. */
function paint(...sets) {
  const g = BASE.map((r) => r.split(''));
  for (const [x, y, c] of sets.flat()) if (g[y]?.[x] !== undefined) g[y][x] = c;
  return g;
}
const reelSpin = [[5, 7, 'w'], [4, 8, 'w'], [6, 8, 'w'], [5, 9, 'w'], [5, 8, 'r'], [10, 7, 'w'], [9, 8, 'w'], [11, 8, 'w'], [10, 9, 'w'], [10, 8, 'r']];
const closedEyes = [4, 5, 6, 9, 10, 11].flatMap((x) => [[x, 7, 'l'], [x, 8, 'k'], [x, 9, 'l']]);
const happyEyes = [[4, 7, 'l'], [5, 7, 'k'], [6, 7, 'l'], [4, 8, 'k'], [5, 8, 'l'], [6, 8, 'k'], [4, 9, 'l'], [5, 9, 'l'], [6, 9, 'l'],
  [9, 7, 'l'], [10, 7, 'k'], [11, 7, 'l'], [9, 8, 'k'], [10, 8, 'l'], [11, 8, 'k'], [9, 9, 'l'], [10, 9, 'l'], [11, 9, 'l']];
const openMouth = [[7, 10, 'k'], [8, 10, 'k'], [6, 10, 'k'], [9, 10, 'k']];
const armsUp = [[0, 2, 'y'], [0, 3, 'k'], [0, 4, 'k'], [1, 4, 'k'], [15, 2, 'y'], [15, 3, 'k'], [15, 4, 'k'], [14, 4, 'k']];
const armsOut = [[0, 7, 'k'], [0, 8, 'y'], [15, 7, 'k'], [15, 8, 'y']];
const brows = [[4, 6, 'k'], [5, 6, 'k'], [10, 6, 'k'], [11, 6, 'k']];
const flameA = [[7, 0, 'f'], [8, 1, 'f'], [7, 1, 'y'], [6, 1, 'f'], [6, 2, 'f'], [9, 2, 'f'], [7, 2, 'y'], [8, 2, 'y']];
const flameB = [[8, 0, 'f'], [7, 1, 'f'], [8, 1, 'y'], [9, 1, 'f'], [6, 2, 'f'], [9, 2, 'f'], [7, 2, 'y'], [8, 2, 'y']];
const zA = [[12, 0, 'z'], [13, 0, 'z'], [14, 0, 'z'], [13, 1, 'z'], [12, 2, 'z'], [13, 2, 'z'], [14, 2, 'z']];
const zB = [[13, 1, 'z'], [14, 1, 'z'], [15, 1, 'z'], [14, 2, 'z'], [13, 3, 'z'], [14, 3, 'z'], [15, 3, 'z']];

const POSES = {
  idle: [paint(), paint(reelSpin)],
  cheer: [paint(happyEyes, openMouth, armsUp), paint(happyEyes, openMouth, armsOut)],
  hype: [paint(brows, flameA), paint(brows, reelSpin, flameB)],
  sleepy: [paint(closedEyes, zA), paint(closedEyes, zB)],
};
const SAY = { cheer: 'GG!', hype: 'HYPE!', sleepy: 'ZZZ', idle: '' };

function frameSvg(g) {
  let out = '';
  g.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const t = row[x];
      let w = 1;
      while (row[x + w] === t) w++;
      if (t !== '.') out += `<rect x="${x}" y="${y}" width="${w}" height="1" fill="${PAL[t]}"/>`;
      x += w;
    }
  });
  return out;
}
const svgCache = {};
function poseSvg(pose) {
  return (svgCache[pose] ??= `<svg class="mascot-svg" viewBox="0 0 16 16" width="32" height="32" shape-rendering="crispEdges" aria-hidden="true">
    <g class="mf1">${frameSvg(POSES[pose][0])}</g><g class="mf2">${frameSvg(POSES[pose][1])}</g></svg>`);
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
  el.innerHTML = `${poseSvg(pose)}${SAY[pose] ? `<span class="mascot-say px">${SAY[pose]}</span>` : ''}`;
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
