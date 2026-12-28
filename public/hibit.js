// 128bit pixel art drawn at run time: the Home skyline (it follows the time of day)
// and Tape the mascot. One art pixel is one CSS pixel. Shapes are lit from the upper
// left, then snapped to a short hue-shifted colour ramp with ordered dithering:
// cool shadows, warm highlights, no smooth gradients.
const B=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5].map(v=>(v+.5)/16-.5);
const h2r=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
const ramp=(...c)=>c.map(h2r);
// A seeded PRNG, 0 ≤ n < 1.
function rng(s){let a=2166136261;for(const c of s)a=Math.imul(a^c.charCodeAt(0),16777619);return()=>{a=(a+0x6d2b79f5)|0;let t=Math.imul(a^a>>>15,1|a);t=(t+Math.imul(t^t>>>7,61|t))^t;return((t^t>>>14)>>>0)/4294967296}}
const cl=v=>v<0?0:v>1?1:v;
// A tiny pixel canvas: every shape is shaded 0…1 and dithered onto a colour ramp.
function Cv(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d');const im=x.createImageData(w,h);
 const o={c,w,h,set(X,Y,rgb){X|=0;Y|=0;if(X<0||Y<0||X>=w||Y>=h)return;const i=(Y*w+X)*4;im.data[i]=rgb[0];im.data[i+1]=rgb[1];im.data[i+2]=rgb[2];im.data[i+3]=255},
 sh(X,Y,r,v,d=1){const n=r.length-1;const q=Math.round(cl(v+B[(Y&3)*4+(X&3)]*d/n)*n);o.set(X,Y,r[q])},
 fill(x0,y0,x1,y1,r,f,m){for(let Y=y0|0;Y<y1;Y++)for(let X=x0|0;X<x1;X++)if(!m||m(X,Y))o.sh(X,Y,r,typeof f=='function'?f(X,Y):f)},
 disc(cx,cy,R,r,lx=-.5,ly=-.6,amb=.15){o.fill(cx-R,cy-R,cx+R+1,cy+R+1,r,(X,Y)=>{const nx=(X-cx)/R,ny=(Y-cy)/R,nz=Math.sqrt(Math.max(0,1-nx*nx-ny*ny));return amb+(1-amb)*cl(nx*lx+ny*ly+nz*.62)},(X,Y)=>(X-cx)**2+(Y-cy)**2<=R*R)},
 done(){x.putImageData(im,0,0);return c}};return o}
const R={
 night:ramp('#07061a','#0f0c2e','#1b1450','#2f1d72','#51308f','#8a4aa6','#d4709f','#ffb38a'),
 dusk:ramp('#120a24','#2b1038','#561a45','#8f2d45','#cf4f35','#f58a3c','#ffc766','#fff0b8'),
 teal:ramp('#040c1c','#07203a','#0b3c58','#0f6675','#1d9c93','#45d6b5','#a8f7d2','#f0fff4'),
 pink:ramp('#1a0826','#3a0f45','#6b1f66','#a83a82','#e0659c','#ff9dbb','#ffd2d6','#fff6ee'),
 red:ramp('#0c0618','#220a28','#4a1030','#84192f','#c92f36','#f8643f','#ffb067','#fff0c0'),
 gold:ramp('#0c0a18','#231a24','#4a3222','#82591f','#c08a22','#f2c12e','#ffe57a','#fffbe0'),
 metal:ramp('#11101f','#26253f','#454466','#6f6f94','#a3a6c2','#dcdff0','#ffffff'),
 wood:ramp('#140b16','#2c1620','#4e2826','#7c432c','#ab6838','#dc9a55'),
 ink:ramp('#05050f','#0b0b1c','#14142e','#1f2046')};

/** The sky for an hour of the day. */
export const skyFor = (h) => (h < 5 || h >= 20 ? 'night' : h < 8 ? 'dawn' : h < 17 ? 'day' : 'dusk');
const SKY = { night: R.night, dusk: R.dusk, dawn: R.pink, day: ramp('#10214f', '#1b3c7c', '#2a63a8', '#3f8fcb', '#6bb8df', '#a3dbe8', '#d8f2ea', '#fff8dc') };

/** A city seen from Tape's rooftop. */
export function skyline(sky = 'night', W = 393, H = 128) {
  const o = Cv(W, H), rd = rng('tracker-city'), r = SKY[sky] ?? SKY.night, dark = sky === 'night' || sky === 'dusk';
  o.fill(0, 0, W, H, r, (X, Y) => (sky === 'day' ? 0.22 : 0.04) + Math.pow(Y / 98, sky === 'day' ? 1 : 1.5) * (sky === 'day' ? 0.6 : 0.86));
  if (dark) for (let i = 0; i < W / 4; i++) {
    const v = rd(), x = rd() * W, y = rd() * 52, c = R.metal[v > 0.8 ? 6 : 3];
    o.set(x, y, c);
    if (v > 0.95) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) o.set(x + dx, y + dy, R.metal[4]);
  }
  const mx = W * 0.76;
  if (sky === 'night') {
    o.disc(mx, 34, 17, R.metal, -0.6, -0.5, 0.3);
    for (const [x, y, q] of [[-7, 31, 3], [5, 40, 4], [2, 27, 2]]) o.disc(mx + x, y, q, R.metal, 0.5, 0.6, 0.35);
  } else o.disc(mx, sky === 'day' ? 26 : 66, sky === 'day' ? 12 : 20, sky === 'day' ? R.gold : r, 0, -0.4, 0.85);
  for (let c = 0; c < W / 44; c++) {
    const y = 40 + rd() * 36, x = rd() * W, s = 26 + rd() * 46;
    o.fill(x - s, y - 4, x + s, y + 4, r, (X, Y) => (sky === 'day' ? 0.97 : 0.76) - (Y - y) * 0.05, (X, Y) => Math.hypot((X - x) / s, (Y - y) / 3.2) < 1);
  }
  const city = (base, min, max, tone, lit) => {
    for (let x = -4; x < W;) {
      const w = (11 + rd() * 17) | 0, y = base - ((min + rd() * max) | 0);
      o.fill(x, y, x + w, H, r, (X, Y) => tone + (X - x < 2 ? 0.12 : 0) + (Y - y < 1 ? 0.16 : 0) - ((X - x) / w) * 0.07);
      if (rd() > 0.7) o.fill(x + w / 2, y - 7, x + w / 2 + 1, y, r, tone + 0.1);
      if (lit) for (let wy = y + 4; wy < H - 8; wy += 5) for (let wx = x + 3; wx < x + w - 3; wx += 4) {
        if (rd() < 0.55) continue;
        const p = rd();
        const q = !dark ? r[4] : p > 0.85 ? R.teal[5] : p > 0.7 ? R.pink[4] : R.gold[5], q2 = dark ? R.gold[3] : r[3];
        o.set(wx, wy, q); o.set(wx + 1, wy, q); o.set(wx, wy + 1, q2); o.set(wx + 1, wy + 1, q2);
      }
      x += w + ((rd() * 3) | 0);
    }
  };
  city(100, 14, 34, 0.4, false);
  city(112, 8, 36, 0.17, true);
  o.fill(0, 112, W, H, r, (X, Y) => (Y < 114 ? 0.52 : Y < 116 ? 0.3 : 0.1 + ((X + (((Y / 5) | 0) & 1) * 9) % 18 < 1 || Y % 5 === 0 ? -0.05 : 0.03)));
  return o.done();
}

const ORANGE = ramp('#3a1404', '#7a3206', '#b85a08', '#ef8a17', '#ffb23e', '#ffdb82', '#fff6d0');
const box = (x0, y0, x1, y1, q) => (X, Y) => {
  const dx = Math.max(x0 + q - X, 0, X - (x1 - 1 - q)), dy = Math.max(y0 + q - Y, 0, Y - (y1 - 1 - q));
  return dx * dx + dy * dy <= q * q + 0.5;
};

/** Tape, 48×48. pose: idle | cheer | hype | sleepy; f: frame 0 or 1. */
export function tape(pose = 'idle', f = 0) {
  const o = Cv(48, 48);
  const K = R.ink[0];
  const block = (x, y, w, h, c) => { for (let Y = y; Y < y + h; Y++) for (let X = x; X < x + w; X++) o.set(X, Y, c); };
  // feet, then arms (behind the body)
  o.fill(12, 38, 19, 46, ORANGE, (X, Y) => 0.5 - (Y - 38) * 0.05);
  o.fill(29, 38, 36, 46, ORANGE, (X, Y) => 0.4 - (Y - 38) * 0.05);
  if (pose === 'cheer') for (const s of [-1, 1]) {
    const x = s < 0 ? 1 : 44, y = f ? 18 : 3;
    o.fill(x, y + 3, x + 3, 24, ORANGE, 0.4);
    o.disc(x + 1, y + 2, 2.5, R.gold, -0.5, -0.6, 0.35);
  }
  // body, label
  o.fill(3, 11, 45, 40, R.ink, 0.05, box(3, 11, 45, 40, 5));
  o.fill(4, 12, 44, 39, ORANGE, (X, Y) => 0.88 - ((Y - 12) / 27) * 0.55 - ((X - 4) / 40) * 0.2 + (Y < 14 ? 0.15 : 0), box(4, 12, 44, 39, 4));
  o.fill(8, 16, 40, 31, R.ink, 0.05, box(8, 16, 40, 31, 3));
  o.fill(9, 17, 39, 30, R.metal, (X, Y) => 1 - (Y - 17) * 0.03 - (X - 9) * 0.006, box(9, 17, 39, 30, 2));
  // reels are the eyes
  for (const cx of [16, 32]) {
    if (pose === 'sleepy') { block(cx - 4, 23, 9, 1, K); block(cx - 3, 24, 7, 1, K); continue; }
    if (pose === 'cheer') { for (let i = -4; i <= 4; i++) block(cx + i, 20 + Math.abs(i), 1, 2, K); continue; }
    o.disc(cx, 23, 5, R.ink, -0.3, -0.3, 0.35);
    o.disc(cx, 23, 3.4, pose === 'hype' ? R.gold : R.teal, -0.5, -0.6, 0.4);
    if (f) { block(cx, 20, 1, 7, K); } else { block(cx - 3, 23, 7, 1, K); }
    block(cx - 2, 21, 2, 1, [255, 255, 255]);
    if (pose === 'hype') for (let i = -4; i <= 4; i++) o.set(cx + i, 18 + (cx < 24 ? (i + 4) / 4 : (4 - i) / 4), K);
  }
  if (pose === 'cheer' || pose === 'hype') { o.fill(21, 25, 27, 29, R.red, 0.45); block(20, 25, 8, 1, K); } else { block(22, 27, 4, 1, K); block(21, 26, 1, 1, K); block(26, 26, 1, 1, K); }
  o.fill(10, 27, 13, 29, R.pink, 0.62); o.fill(35, 27, 38, 29, R.pink, 0.62);
  // the tape window and its screws
  o.fill(13, 33, 35, 39, R.ink, 0.4, (X, Y) => X > 13 + (39 - Y) * 0.4 && X < 35 - (39 - Y) * 0.4);
  o.disc(18, 36, 1.2, R.metal); o.disc(30, 36, 1.2, R.metal);
  if (pose === 'hype') {
    const w = f ? 1.5 : -1.5;
    o.fill(14, 0, 34, 12, R.dusk, (X, Y) => 0.45 + Y / 22, (X, Y) => Math.abs(X - 24 - w * (1 - Y / 12)) < 1 + Y * 0.62 + (((X + f) % 3) === 0 ? 1 : 0));
    o.fill(20, 5, 28, 12, R.gold, 0.95, (X, Y) => Math.abs(X - 24) < (Y - 4) * 0.5);
  } else {
    o.fill(23, 5, 25, 12, R.metal, 0.6);
    o.disc(24, 4, 3, pose === 'sleepy' ? R.night : R.gold, -0.5, -0.6, 0.35);
  }
  if (pose === 'sleepy') for (const [x, y, n] of f ? [[33, 5, 4], [40, 0, 5]] : [[35, 6, 3], [40, 2, 4]]) {
    block(x, y, n, 1, R.teal[6]); block(x, y + n, n, 1, R.teal[6]);
    for (let i = 0; i < n; i++) o.set(x + n - 1 - i, y + i, R.teal[6]);
  }
  return o.done();
}
