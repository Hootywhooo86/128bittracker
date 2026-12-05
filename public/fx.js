// Screen furniture: pixel skeletons while a view loads for the first time, and
// the blocky screen wipe between tabs.
const sk = (cls = '', style = '') => `<i class="sk ${cls}"${style ? ` style="${style}"` : ''}></i>`;
const lines = (n, w = [80, 55, 35]) => Array.from({ length: n }, (_, i) => sk('line', `width:${w[i % w.length]}%`)).join('');

const nowCard = () => `<div class="sk-card now-sk">${sk('cover')}<div class="sk-body">${sk('line tiny', 'width:30%')}${lines(2)}${sk('bar')}${sk('btn')}</div></div>`;
const tileSk = () => `<div class="sk-tile">${sk('cover')}<div class="sk-body">${lines(2, [85, 50])}</div></div>`;
const rowSk = (n) => `<div class="sk-row">${sk('dot')}<div class="sk-body">${lines(2, [n % 2 ? 70 : 55, 30])}</div></div>`;
const title = (w = 30) => `<div class="sk-title">${sk('line big', `width:${w}%`)}</div>`;
const chips = (n = 5) => `<div class="sk-chips">${Array.from({ length: n }, (_, i) => sk('chip', `width:${50 + ((i * 37) % 40)}px`)).join('')}</div>`;

const SKELETONS = {
  today: () => `${title(28)}<div class="sk-sec">${sk('line tiny', 'width:12%')}</div><div class="now-grid">${nowCard()}${nowCard()}${nowCard()}</div>
    <div class="sk-sec">${sk('line tiny', 'width:16%')}</div><div class="sk-block" style="height:260px;max-width:520px"></div>`,
  library: () => `${title(24)}${sk('line', 'width:60%')}<div class="sk-chips">${sk('btn')}${sk('btn')}${sk('input')}</div>${chips(4)}${chips(8)}
    <div class="lib">${Array.from({ length: 8 }, tileSk).join('')}</div>`,
  timeline: () => `${title(30)}${sk('line', 'width:50%')}${chips(9)}<div class="sk-sec">${sk('line tiny', 'width:14%')}</div>
    <div class="sk-list">${Array.from({ length: 7 }, (_, i) => rowSk(i)).join('')}</div>`,
  stats: () => `${title(20)}<div class="sk-block" style="height:130px"></div><div class="sk-sec">${sk('line tiny', 'width:18%')}</div>
    <div class="kpis">${Array.from({ length: 6 }, () => `<div class="sk-card kpi-sk">${lines(3, [40, 60, 70])}</div>`).join('')}</div>
    <div class="sk-sec">${sk('line tiny', 'width:18%')}</div><div class="sk-block" style="height:110px"></div>`,
  sync: () => `${title(18)}${sk('line', 'width:55%')}${Array.from({ length: 3 }, () => `<div class="sk-sec">${sk('line tiny', 'width:22%')}</div><div class="sk-block" style="height:120px"></div>`).join('')}`,
};

/** Just the NOW cards' placeholders (Home draws its header first). */
export const skeletonNow = () => `<div class="skeleton" role="status" aria-label="Loading"><div class="sk-sec">${sk('line tiny', 'width:12%')}</div><div class="now-grid">${nowCard()}${nowCard()}</div></div>`;

/** Blocky shimmer placeholders shaped like the view that's loading. */
export function skeleton(name) {
  return `<div class="skeleton" role="status" aria-label="Loading">${(SKELETONS[name] ?? SKELETONS.sync)()}</div>`;
}

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The pixel screen wipe: columns of blocks sweep off the screen in steps
 * (~250ms). Transform only; skipped for reduced motion.
 */
export function screenWipe(dir = 1) {
  if (reduced()) return;
  document.querySelector('.wipe')?.remove();
  const cols = 10;
  const w = document.createElement('div');
  w.className = 'wipe';
  w.setAttribute('aria-hidden', 'true');
  w.innerHTML = Array.from({ length: cols }, (_, i) => `<i style="--i:${dir > 0 ? i : cols - 1 - i}"></i>`).join('');
  document.body.append(w);
  setTimeout(() => w.remove(), 340);
}
