// 3. A room seen from above: one wall, three things on it, and you walking past with a torch.
// Nothing here is posed. Every ray is traced: it leaves your torch, meets a curved screw head, a flat pane or a lens, and goes
// where it has to go. Under your path hangs what you saw from each step, so in the end the three rows prove the point.
import { split, light, rise, range, hole, fit, ease, clamp, lerp, stagger, Spring, E } from '../engine.js';
import { night } from './night.js';

const INK = '#04240F'; const WHITE = '#FFFFFF'; const GREEN = '#2EE592'; const ORANGE = '#FF6B47'; const MINT = '#7DEBB9';
const TAU = Math.PI * 2; const STEPS = [-2, -1, 0, 1, 2];
// progress: the title leaves, then per thing [walk from, walk to], then the proof, then night
const T0 = 0.1; const ACTS = [[0.15, 0.32], [0.365, 0.535], [0.58, 0.75]]; const PROOF = [0.765, 0.86]; const OUT = [0.9, 0.985]; // OUT: the same numbers as data-hole

let sheet; let c2; let g = null; let title; let acts; let end; let dpr = 1; let stop; let dot = null;
const pops = Array.from({ length: 15 }, () => new Spring(0, 260, 17)); const lamp = new Spring(0, 120, 17); const home = new Spring(0, 150, 15);

/* ---------- the plan: sizes in px, x along the wall, y away from it. The wall's surface is y = 0 ---------- */
function plan(w, h, figure) {
  const flat = h < 520 && w > h; const wide = w / h > 0.9 && !flat;
  const top = figure ? 16 : 82; // free for the pill
  const d = figure ? h * 0.42 : wide ? clamp(h * 0.335, 180, 440) : flat ? h * 0.36 : clamp(Math.min(h * 0.345, h - 492), 140, 420); // you to the wall
  const z = d / 324; const di = figure ? h * 0.15 : wide ? clamp(h * 0.115, 60, 150) : flat ? 40 : clamp(h * 0.088, 48, 90);
  const step = figure ? w * 0.17 : wide ? 142 * z : flat ? 72 : Math.min(w * 0.175, 120); const reach = step * 2.5;
  const r = figure ? w * 0.072 : wide ? 40 * z : flat ? 17 : step * 0.4;
  const G = { w, h, wide, flat, figure, d, z, di, step, reach, r, wall: top + di + 12, cx: flat ? w * 0.7 : w / 2, gap: Math.max(w * (flat ? 0.75 : 1.02), reach * 2 + 160 * z) };
  G.dome = { half: 88 * z, high: 44 * z }; G.dome.R = (G.dome.half ** 2 + G.dome.high ** 2) / (2 * G.dome.high); G.dome.y = G.dome.high - G.dome.R; // centre of the curve, behind the surface
  G.slot = { half: 10 * z, y: G.dome.high - 19 * z };
  G.pane = { half: Math.min(92 * z, step * 0.7), y: 12 * z }; G.lens = { half: 70 * z }; G.beam = 104 * z;
  G.rays = figure || !wide ? 11 : 15; G.lim = [step * 1.32, step * 1.62]; // it faces a little to the left: past here its light no longer lands on the sensor
  return G;
}

/* ---------- light ---------- */
/** One ray from (sx, d) to the wall point tx (both relative to the thing). Returns its corners and how it ends. */
function trace(G, kind, sx, tx) {
  const pts = [[sx, G.d]]; let dx = tx - sx; let dy = -G.d; let n = Math.hypot(dx, dy); dx /= n; dy /= n; let x = sx; let y = G.d;
  if (kind === 2) {
    if (Math.abs(tx) > G.lens.half) { pts.push([tx, 0]); return { pts, end: 'wall' }; }
    pts.push([tx, 0], [(-sx * G.di) / G.d, -G.di]); return { pts, end: sx > G.lim[1] ? 'in' : 'home' }; // a thin lens: everything from you meets in one point, and goes back the same way
  }
  for (let bounce = 0; bounce < 4; bounce++) {
    let t = 1e9; let nx = 0; let ny = 1; const hit = (s, a, b) => { if (s > 0.01 && s < t) { t = s; nx = a; ny = b; } };
    if (dy < 0) { const s = -y / dy; const X = x + dx * s; if (Math.abs(X) >= (kind ? G.pane.half : G.dome.half)) hit(s, 9, 9); }
    if (kind === 1) { const s = (G.pane.y - y) / dy; if (dy < 0 && Math.abs(x + dx * s) <= G.pane.half) hit(s, 0, 1); }
    if (kind === 0) {
      const D = G.dome; const S = G.slot; const oy = y - D.y; const b = x * dx + oy * dy; const q = b * b - (x * x + oy * oy - D.R ** 2);
      if (q > 0) { const s = -b - Math.sqrt(q); const X = x + dx * s; const Y = y + dy * s; if (Y >= 0 && Math.abs(X) > S.half) hit(s, X / D.R, (Y - D.y) / D.R); }
      if (dy < 0) { const s = (S.y - y) / dy; if (Math.abs(x + dx * s) <= S.half) hit(s, 0, 1); }
      if (y < D.high && Math.abs(x) < S.half + 1 || y >= D.high) for (const e of [-1, 1]) { const s = (e * S.half - x) / dx; const Y = y + dy * s; if (dx * e > 0 && Y > S.y && Y < Math.sqrt(D.R ** 2 - S.half ** 2) + D.y) hit(s, -e, 0); }
    }
    if (t > 1e8) { if (bounce) break; pts.push([x + (dx * -y) / dy, 0]); return { pts, end: 'wall' }; }
    x += dx * t; y += dy * t; pts.push([x, y]); if (nx === 9) return { pts, end: 'wall' };
    const k = 2 * (dx * nx + dy * ny); dx -= k * nx; dy -= k * ny; x += dx * 0.02; y += dy * 0.02;
  }
  const L = G.d * 0.72; pts.push([x + dx * L, y + dy * L]); return { pts, end: 'lost' };
}
/** The one place where the thing shines at you: on the curve the point that faces you, on the pane the point right in front of you. */
function shine(G, kind, sx) {
  if (kind === 0) { const D = G.dome; const a = Math.atan2(sx, G.d - D.y); const x = Math.sin(a) * D.R; return Math.abs(x) <= D.half ? { x, y: D.y + Math.cos(a) * D.R, k: 1 } : null; }
  if (kind === 1) return { x: sx, y: G.pane.y, k: 1 - range(Math.abs(sx), G.pane.half * 0.86, G.pane.half, ease.linear) };
  return { x: 0, y: 0, k: 1 - range(sx, ...G.lim, ease.linear) };
}

/* ---------- drawing ---------- */
const path = (c, pts) => { c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); };
function glint(c, x, y, r) { // the shine: a round white point and its ring. No star: a lens doesn't make one
  if (r <= 0.2) return; c.beginPath(); c.arc(x, y, r * 0.54, 0, TAU); c.fill(); c.strokeStyle = WHITE; c.lineWidth = Math.max(1, r * 0.13); c.beginPath(); c.arc(x, y, r * 0.92, 0, TAU); c.stroke();
}
/** a line that stops after len px; draws dots that travel along it, before and after the bounce */
function ray(c, pts, len, phase, gap, dots) {
  let s = 0; c.beginPath(); c.moveTo(...pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]]; const n = Math.hypot(b[0] - a[0], b[1] - a[1]); const k = clamp((len - s) / n); if (k <= 0) break;
    c.lineTo(lerp(a[0], b[0], k), lerp(a[1], b[1], k));
    for (let q = ((phase - s) % gap + gap) % gap; q < n * k; q += gap) dots.push(lerp(a[0], b[0], q / n), lerp(a[1], b[1], q / n), i);
    s += n;
  }
  c.stroke(); return s;
}

/** the thing itself, cut open, at x = 0 */
function thing(c, G, kind, lit) {
  const z = G.z; c.lineJoin = c.lineCap = 'round';
  if (kind === 0) {
    const D = G.dome; const S = G.slot; const L = Math.min(G.di * 0.98, 110 * z); const w = 25 * z; c.strokeStyle = MINT; c.lineWidth = 2; const n = 6;
    path(c, [[-w, 0], ...Array.from({ length: n }, (_, i) => [[-w - 7 * z, -((i + 0.35) * L) / n], [-w, -((i + 0.8) * L) / n]]).flat(), [0, -L - 6 * z], ...Array.from({ length: n }, (_, i) => [[w, -((n - i - 0.35) * L) / n], [w + 7 * z, -((n - i - 0.8) * L) / n]]).flat(), [w, 0]]); c.stroke();
    const a = Math.asin(D.half / D.R); const b = Math.asin(S.half / D.R); c.beginPath(); c.arc(0, D.y, D.R, Math.PI / 2 + a, Math.PI / 2 + b, true); c.lineTo(-S.half, S.y); c.lineTo(S.half, S.y); c.arc(0, D.y, D.R, Math.PI / 2 - b, Math.PI / 2 - a, true); c.closePath(); c.fillStyle = INK; c.fill();
  } else if (kind === 1) {
    const P = G.pane; c.fillStyle = INK; const b = 15 * z; for (const s of [-1, 1]) { c.beginPath(); c.rect(s > 0 ? P.half : -P.half - b, -1, b, P.y + 9 * z); c.fill(); }
    c.fillStyle = MINT; c.fillRect(-P.half, P.y - 5 * z, P.half * 2, 5 * z); c.strokeStyle = MINT; c.lineWidth = 2; path(c, [[-P.half - b, -10 * z], [P.half + b, -10 * z]]); c.stroke();
  } else {
    const H = G.lens.half; const S = (G.reach * G.di) / G.d + 8 * z; c.strokeStyle = MINT; c.lineWidth = 2; c.beginPath(); c.moveTo(-H - 5 * z, 0); c.lineTo(-S - 10 * z, -G.di * 0.5); c.lineTo(-S - 10 * z, -G.di - 9 * z); c.lineTo(S + 10 * z, -G.di - 9 * z); c.lineTo(S + 10 * z, -G.di * 0.5); c.lineTo(H + 5 * z, 0); c.stroke();
    c.lineWidth = 5 * z; path(c, [[(-G.lim[0] * 1.06 * G.di) / G.d, -G.di - 2 * z], [S, -G.di - 2 * z]]); c.stroke(); // the sensor
    const b = 15 * z; c.beginPath(); c.moveTo(-H, 0); c.quadraticCurveTo(0, b * 2, H, 0); c.quadraticCurveTo(0, -b * 2, -H, 0); c.closePath(); c.fillStyle = lit ? WHITE : MINT; c.fill(); c.lineWidth = 3; c.strokeStyle = INK; c.stroke();
  }
}

/** your torch on one thing. sx: where you stand, aim: where the torch points (both relative to the thing), k: how far the light has got */
function lightOn(c, G, kind, sx, aim, k, phase) {
  const back = []; const lost = []; const near = Math.abs(sx) < G.reach * 1.02;
  for (let i = 0; i < G.rays; i++) { const t = trace(G, kind, sx, aim + ((i / (G.rays - 1)) * 2 - 1) * G.beam); (t.end === 'home' ? back : lost).push(t); }
  const all = back.concat(lost); const S = [sx, G.d]; const len = k * G.d * 2.1;
  // the beam is one flat sheet of light, as far as the first thing it meets
  c.fillStyle = '#ffffff59'; const front = all.map((t) => t.pts[1]).sort((a, b) => a[0] - b[0]); const q = clamp(len / G.d); c.globalAlpha = 1;
  path(c, [S, ...front.map((f) => [lerp(S[0], f[0], q), lerp(S[1], f[1], q)])]); c.closePath(); c.fill();
  const out = []; const gone = []; const ret = []; c.lineCap = 'round';
  for (const t of lost) {
    const n = Math.hypot(t.pts[1][0] - S[0], t.pts[1][1] - S[1]); if (t.end === 'wall' && t.pts.length < 3) { c.strokeStyle = '#ffffff70'; c.lineWidth = 1.25; ray(c, t.pts, len, phase, 78 * G.z, out); continue; }
    c.strokeStyle = '#ffffff70'; c.lineWidth = 1.25; ray(c, t.pts.slice(0, 2), len, phase, 78 * G.z, out);
    if (len > n) {
      c.strokeStyle = INK; c.lineWidth = 2.25; ray(c, t.pts.slice(1), len - n, phase - n, 78 * G.z, []);
      const e = t.pts.at(-1); const b = t.pts.at(-2); const a = Math.atan2(e[1] - b[1], e[0] - b[0]); const l = Math.hypot(e[0] - b[0], e[1] - b[1]); const u = clamp((len - n - l * 0.55) / (l * 0.45)); const h = 9 * Math.max(0.75, G.z) * u; // arrow head
      if (h > 0.5) { path(c, [[e[0] - Math.cos(a - 0.5) * h, e[1] - Math.sin(a - 0.5) * h], e, [e[0] - Math.cos(a + 0.5) * h, e[1] - Math.sin(a + 0.5) * h]]); c.stroke(); }
    }
  }
  const s = shine(G, kind, sx); const hits = s && (kind === 2 ? back.length : Math.abs(s.x - aim) < G.beam) ? s.k : 0; const come = clamp((len - G.d) / (G.d * 0.9)) * hits;
  if (kind === 2 && back.length) {
    const hs = back.map((t) => t.pts[1][0]); const lo = Math.min(...hs); const hi = Math.max(...hs); const I = back[0].pts[2];
    c.fillStyle = '#ffffff'; c.globalAlpha = clamp((len - G.d) / (G.di * 2)); path(c, [[lo, 0], I, [hi, 0]]); c.closePath(); c.fill(); c.globalAlpha = 1; // inside: down to one point on the sensor
    if (come > 0) { const f = come; c.fillStyle = WHITE; path(c, [[lo, 0], [hi, 0], [lerp(hi, sx, f), lerp(0, G.d, f)], [lerp(lo, sx, f), lerp(0, G.d, f)]]); c.closePath(); c.fill(); }
    c.fillStyle = INK; for (const t of back) { const [a, b] = [t.pts[1], S]; const n = Math.hypot(b[0] - a[0], b[1] - a[1]); for (let o = ((phase % (66 * G.z)) + 66 * G.z) % (66 * G.z); o < n * come; o += 66 * G.z) { const u = o / n; if (u < 0.86) { c.beginPath(); c.arc(lerp(a[0], b[0], u), lerp(a[1], b[1], u), 2.3 * Math.max(0.8, G.z) * (1 - u * 0.6), 0, TAU); c.fill(); } } }
  } else if (come > 0 && near) {
    c.strokeStyle = WHITE; c.lineWidth = 6 * Math.max(0.7, G.z) * clamp(hits * 1.4); path(c, [[s.x, s.y], [lerp(s.x, sx, come), lerp(s.y, G.d, come)]]); c.stroke();
  }
  c.fillStyle = WHITE; for (let i = 0; i < out.length; i += 3) { c.beginPath(); c.arc(out[i], out[i + 1], 2.4 * Math.max(0.8, G.z), 0, TAU); c.fill(); }
  thing(c, G, kind, come > 0);
  if (kind === 2 && back.length) { c.fillStyle = INK; c.beginPath(); c.arc(back[0].pts[2][0], -G.di, 5.5 * G.z, 0, TAU); c.fill(); c.fillStyle = WHITE; c.beginPath(); c.arc(back[0].pts[2][0], -G.di, 3.6 * G.z, 0, TAU); c.fill(); }
  if (s && hits > 0 && len > G.d) { const q = (kind === 2 ? 40 : 28) * G.z * hits; if (kind === 2) { c.fillStyle = INK; c.beginPath(); c.arc(s.x, s.y, q * 1.16, 0, TAU); c.fill(); } c.fillStyle = WHITE; glint(c, s.x, s.y, q); }
  return come;
}

/** what you saw from one step: the same thing from the front, and where its shine was */
function seen(c, G, kind, step, x, y, r, k, ring) {
  if (k <= 0.01) return; c.save(); c.translate(x, y); c.scale(k * (r / 40), k * (r / 40)); c.fillStyle = INK; c.beginPath(); c.arc(0, 0, 40, 0, TAU); c.fill();
  const sx = step * G.step; const a = Math.atan2(sx, G.d); c.save(); c.scale(Math.cos(a), 1); c.strokeStyle = MINT; c.lineWidth = 2; c.lineJoin = 'round';
  const s = shine(G, kind, sx); let X = 0; let R = 0;
  if (kind === 0) { c.beginPath(); c.arc(0, 0, 25, 0, TAU); c.stroke(); path(c, [[-3, -13], [3, -13], [3, -3], [13, -3], [13, 3], [3, 3], [3, 13], [-3, 13], [-3, 3], [-13, 3], [-13, -3], [-3, -3]]); c.closePath(); c.stroke(); X = ((s?.x ?? 0) / G.dome.half) * 25; R = s ? 13 : 0; } else if (kind === 1) { c.strokeRect(-20, -26, 40, 52); c.strokeRect(-14, -20, 28, 40); X = 0; R = s.k * 15; } else { for (const q of [26, 17, 8]) { c.beginPath(); c.arc(0, 0, q, 0, TAU); c.stroke(); } R = 15 * s.k; }
  c.restore(); c.fillStyle = WHITE; glint(c, X * Math.cos(a), kind === 0 ? -6 : 0, R);
  if (ring * s?.k > 0) { c.strokeStyle = ORANGE; c.lineWidth = 5; c.beginPath(); c.arc(0, 0, 46, -Math.PI / 2, -Math.PI / 2 + TAU * ring); c.stroke(); }
  c.restore();
}

/* ---------- where you are ---------- */
/** walking: across each thing slowly, then on to the next one. All in px along the wall, 0 = the screw */
function where(p) {
  const a = g.reach; let i = 0; while (i < 2 && p > ACTS[i][1]) i++; const [f, t] = ACTS[i];
  if (p >= f || i === 0) { const x = lerp(-a, a, range(p, f, t, ease.linear)); return { act: i, cam: i * g.gap, me: i * g.gap + x, aim: i * g.gap }; }
  const k = range(p, ACTS[i - 1][1], f); return { act: i - (k < 0.5), cam: lerp(i - 1, i, k) * g.gap, me: lerp((i - 1) * g.gap + a, i * g.gap - a, k), aim: lerp(i - 1, i, k) * g.gap };
}
/** the contact sheet of the ending: three rows of five */
function grid(n) {
  const row = (n / 5) | 0; const col = n % 5; const { w, h } = g;
  if (g.flat) { const s = Math.min(w * 0.098, h * 0.27); return { x: w * 0.53 + col * s, y: h * 0.32 + row * s, r: s * 0.36 }; }
  if (g.wide) { const s = Math.min(w * 0.093, h * 0.185); return { x: w - (w * 0.055) - (4.45 - col) * s, y: h * 0.545 + (row - 1) * s * 1.28, r: s * 0.38 }; }
  const s = Math.min((w - 40) / 4.92, h * 0.098); return { x: w / 2 + (col - 2) * s, y: 118 + s * 0.5 + row * s * (h > 700 ? 1.5 : 1.4), r: s * 0.39 };
}

/** letters lie dim, then light up word by word, then leave upwards */
function say(b, show, lit, gone) {
  const key = `${show.toFixed(3)}|${lit.toFixed(3)}|${gone.toFixed(3)}`; if (b.key === key) return; b.key = key;
  b.el.style.visibility = show <= 0 || gone >= 1 ? 'hidden' : '';
  const n = b.i.length;
  stagger(b.i, gone > 0 ? gone : show, (el, k, i) => {
    const y = gone > 0 ? -k * 1.05 : (1 - k) * 1.05; const l = 0.2 + 0.8 * clamp(lit * n - i * 0.92);
    el.style.transform = `translate3d(0,${(y * 100).toFixed(2)}%,0)`; el.style.opacity = (l * clamp((gone > 0 ? 1 - k : k) * 1.8)).toFixed(3);
  }, 0.5);
  if (b.p) { const o = range(lit, 0.45, 0.95) * (1 - range(gone, 0, 0.5)); b.p.style.opacity = o.toFixed(3); b.p.style.transform = `translate3d(0,${((1 - range(lit, 0.45, 0.95, ease.out)) * 18).toFixed(1)}px,0)`; }
}

export default {
  setup(ctx) {
    sheet = ctx.$('.sheet'); if (ctx.still) return; c2 = sheet.getContext('2d');
    title = split(ctx.$('h2'), { mask: true });
    acts = ctx.$$('.acts li').map((el) => ({ el, i: split(el.querySelector('h3'), { mask: true }), p: el.querySelector('p') }));
    end = ctx.$('.how-end'); end = { el: end, i: split(end.querySelector('h3'), { mask: true }), p: end.querySelector('p') };
    stop = end.el.querySelector('.stop'); rise(title, 0); ctx.stage.style.visibility = 'hidden';
  },
  resize(ctx) {
    if (ctx.still) return; g = plan(E.vw, E.vh, false); dpr = fit(sheet, E.vw, E.lvh, 2);
    const a = stop.getBoundingClientRect(); const b = ctx.stage.getBoundingClientRect(); dot = { x: a.left - b.left + a.width / 2, y: a.top - b.top + a.height / 2, r: a.height / 2 };
  },
  leave(ctx) { if (ctx.come <= 0) { ctx.stage.style.visibility = 'hidden'; ctx.stage.hole = null; } },
  update(p, ctx) {
    const { come } = ctx; // the green that opens out of the lens at the end of the walk is this scene already
    if (come < 1) { const v = night.room?.ok ? night.room.v : null; const st = ctx.stage; st.hole = null; E.open = { x: v ? night.lens.x : E.vw / 2, y: v ? night.lens.y : E.vh * 0.45, r: v ? v.iris : come * Math.hypot(E.vw, E.lvh) }; st.style.visibility = ''; st.style.clipPath = `circle(${E.open.r.toFixed(1)}px at ${E.open.x.toFixed(1)}px ${E.open.y.toFixed(1)}px)`; }
    let busy = false; const dt = E.dt;

    // --- words
    const t = range(come, 0.6, 1, ease.linear) * (p > 0 ? 1 : 0.999) + range(p, T0 - 0.035, T0 + 0.025, ease.linear); if (this.t !== t) { this.t = t; rise(title, t); }
    ACTS.forEach(([a, b], i) => say(acts[i], range(p, a - 0.035, a + 0.02, ease.linear), range(p, a - 0.01, a + 0.075, ease.linear), range(p, b + 0.004, b + 0.03, ease.linear)));
    say(end, range(p, PROOF[0] + 0.03, PROOF[0] + 0.07, ease.linear), range(p, PROOF[0] + 0.04, PROOF[1] + 0.01, ease.linear), 0);

    // --- the wall comes down, you walk, the wall goes again
    const at = where(p); const open = range(p, T0 - 0.01, T0 + 0.045, ease.out) * (1 - range(p, PROOF[0] - 0.005, PROOF[0] + 0.035, ease.in)); const on = p > T0 + 0.03 && p < PROOF[0] - 0.012 ? 1 : 0;
    busy = lamp.step(dt, on) || busy; const k = range(p, PROOF[0], PROOF[1], ease.linear);
    const c = c2; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, E.vw, E.lvh);
    const X = (x) => g.cx + x - at.cam; const wall = lerp(-60, g.wall, open);
    let got = 0; const rel = at.me - at.act * g.gap;
    if (open > 0) {
      c.fillStyle = INK; c.fillRect(0, -200, E.vw, 200 + wall);
      for (let i = 0; i < 3; i++) {
        const x = X(i * g.gap); if (x < -g.gap * 0.6 || x > E.vw + g.gap * 0.6) continue; c.save(); c.translate(x, wall);
        if (i === at.act && lamp.x > 0.01) got = lightOn(c, g, i, rel, at.aim - i * g.gap, clamp(lamp.x, 0, 1), at.me * 0.9); else thing(c, g, i, false);
        c.restore();
      }
    }
    // --- what you saw, step by step; and in the end the three rows
    const py = g.wall + g.d + g.r + (g.wide ? 48 * g.z + 12 : g.flat ? 22 : 48);
    for (let n = 0; n < 15; n++) {
      const row = (n / 5) | 0; const col = n % 5; const [a, b] = ACTS[row]; const s = STEPS[col]; const there = lerp(a, b, (s * g.step + g.reach) / (2 * g.reach));
      busy = pops[n].step(dt, p > there ? 1 : 0) || busy; if (pops[n].x < 0.01) continue;
      const q = grid(n); const m = clamp((k - (0.05 * (2 - row) + 0.045 * col)) / 0.62); const e = ease.back(m) * (m > 0); const x0 = X(row * g.gap + s * g.step);
      const x = lerp(x0, q.x, e); const y = lerp(py, q.y, e) - Math.sin(m * Math.PI) * g.h * 0.03; if (x < -80 || x > E.vw + 80 || (g.flat && m <= 0 && Math.abs(x - g.cx) > g.reach)) continue;
      seen(c, g, row, s, x, y, lerp(g.r, q.r, ease.inOut(m)), pops[n].x, row === 2 ? range(k, 0.72 + col * 0.045, 0.82 + col * 0.045, ease.inOut) : 0);
    }

    if (k > 0.5) { // whose row is whose
      c.fillStyle = INK; c.globalAlpha = range(k, 0.6, 0.85); const q = grid(0).r; c.font = `600 ${g.wide ? 16 : 13}px "Red Hat Text", sans-serif`;
      ['The screw', 'The glass', 'The lens'].forEach((w, i) => { const o = grid(i * 5); c.fillText(w, o.x - q, o.y - q * 1.18 - (g.wide ? 11 : g.flat ? 1 : 6)); }); c.globalAlpha = 1;
    }
    // --- the Mark: the full stop, then you with your torch, then the ring on the find, and in the end the hole you go through
    const z = range(p, OUT[0], OUT[1], ease.in); if (come >= 1) hole(ctx, z, dot.x, dot.y, dot.r);
    busy = home.step(dt, got > 0.9 ? 1 : 0) || busy; const size = (g.wide ? 58 : g.flat ? 30 : 46) * (1 + 0.12 * home.x);
    if (p < T0 - 0.02) ctx.mark({ el: '.stop', size: 'fit', color: INK, k: 110 });
    else if (p < PROOF[0] + 0.01) {
      const look = (Math.atan2(at.aim - at.me, g.d) * 180) / Math.PI; const bob = Math.abs(Math.sin((at.me / g.step) * Math.PI)) * 5 * g.z;
      ctx.mark({ x: X(at.me), y: ctx.stageTop() + g.wall + g.d + size * 0.3 - bob, size, turn: look - 25, color: INK, mood: 'calm', open: 0.08 + 0.2 * clamp(home.x), k: 420 });
    } else ctx.mark({ el: stop, size: p > OUT[0] ? 0 : 'fit', color: k > 0.72 ? ORANGE : INK, k: 130, snap: p > OUT[0] });
    const s = p < T0 ? null : p < PROOF[0] ? [at.act === 0 ? 'Nope' : 0, got > 0.5 ? 'Oh?' : 'Nope', got > 0.5 ? 'Hello you' : rel > 0 ? 'Too far' : 'Hm'][at.act] : k > 0.8 ? 'Got it' : null; ctx.word(s);
    return busy;
  },
  /** no movement: three finished drawings, one per thing */
  still(ctx) {
    ctx.$$('.fig').forEach((cv, i) => {
      const b = cv.getBoundingClientRect(); if (!b.width) return; const d = fit(cv, b.width, b.height, 2); const G = plan(b.width, b.height, true); const c = cv.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, b.width, b.height);
      const G2 = G; c.fillStyle = INK; c.fillRect(0, 0, b.width, G2.wall); c.save(); c.translate(b.width / 2, G2.wall); const sx = -1.25 * G2.step; lightOn(c, G2, i, sx, 0, 1, 20);
      c.fillStyle = INK; c.beginPath(); c.arc(sx, G2.d + 6, 13, 0, TAU); c.fill(); c.restore(); STEPS.forEach((s) => seen(c, G2, i, s, b.width / 2 + s * b.width * 0.19, b.height - b.width * 0.09, b.width * 0.074, 1, i === 2 ? 1 : 0));
    });
  },
};
