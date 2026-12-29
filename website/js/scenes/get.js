// 11. The end. A giant name with the Mark for its i-dot, a light switch, and then in through the Mark, back to the dark room.
import { split, rise, range, track, ease, lerp, clamp, Spring, fit, E } from '../engine.js';
import { night, AM } from './night.js';
import { LENS } from '../lib/bedroom.js';

const OFF = 0.2; const ZOOM = [0.42, 0.8]; // when the lights go by themselves; the way in
const RING = new Path2D('M50 0a50 50 0 1 0 0 100 50 50 0 0 0 0-100zM48 40a10 10 0 1 1 0 20 10 10 0 0 1 0-20z');
const HALF = [new Path2D('M77.4-14.5 18 112.3H-60V-14.5z'), new Path2D('M82-12.3H160V114.5H22.6z')]; const CUT = [0.4243, -0.9055];
const SLUMP = [-3, 4, -2, 3, 6, 2.500, -4, 3, -5, 7]; // how the letters sag once it is dark

let c; let g; let foot; let sw; let safe; let bed; let words; let made; let side; let d; let G = []; let fs; let dot; let pick = null; let was = false; let ready = false; let lastX = null; let stops;
const lamp = new Spring(1, 900, 42); const tx = new Spring(0, 95, 16); const ty = new Spring(0, 95, 16); const glint = new Spring(0, 90, 14);

const hex = (a, b, k) => `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], k))).join()})`; const PAPER = [251, 252, 250]; const NIGHT = [5, 8, 7];

export default {
  setup(ctx) {
    stops = ctx.$$('.stop'); if (ctx.still) { stops.forEach((s) => s.classList.add('on')); ctx.el.dataset.word = 'Good night'; return; }
    c = ctx.$('canvas'); g = c.getContext('2d'); foot = ctx.$('.foot'); sw = ctx.$('.sw'); safe = ctx.safe; bed = ctx.$('.bed'); side = ctx.$('.bed-side'); words = split(ctx.$('#get-h'), { mask: true }); made = split(ctx.$('.who h2'), { mask: true });
    sw.addEventListener('click', () => { pick = !this.on; ctx.wake(); });
    night.mount().then(() => { ready = this.fresh = true; ctx.wake(); return Promise.all([1, 2, 3].map((i) => night.room.want(i))); }).then(() => { this.fresh = true; ctx.wake(); }).catch(() => { ready = true; ctx.wake(); });
    G = [...'GlıntGuard'].map((t, i) => ({ t, i, y: new Spring(0, 190, 11), r: new Spring(0, 120, 8), x: 0, w: 0 }));
    return document.fonts.load('900 100px "Red Hat Display"', 'Glıntuard').catch(() => {});
  },
  resize(ctx) {
    if (ctx.still) return; night.resize(); this.fresh = true; d = fit(c, ctx.vw, ctx.lvh, 2); const tall = ctx.vw / ctx.vh < 1; const m = parseFloat(getComputedStyle(foot).left) || 20;
    const lines = tall ? [G.slice(0, 5), G.slice(5)] : [G]; g.font = '900 100px "Red Hat Display"'; const T = -5.5; // tracking, for 100 px
    const lay = (l) => { let x = 0; l.forEach((o, i) => { const pair = i ? g.measureText(l[i - 1].t + o.t).width - g.measureText(l[i - 1].t).width - g.measureText(o.t).width : 0; x += pair; o.x0 = x; o.w0 = g.measureText(o.t).width; x += o.w0 + T; }); return x - T; };
    const w = Math.max(...lines.map(lay)); fs = ((ctx.vw - 2 * m) / (w - 9)) * 100; if (tall) fs = Math.min(fs, ctx.vh * (ctx.vh < 700 ? 0.18 : 0.24)); const base = ctx.vh - (tall ? ctx.vh * 0.03 : clamp(ctx.vh * 0.05, 14, 58));
    // never up into the small print above it, whatever the shape of the screen: the dot of the i stands highest, 0.8 of the size over its line
    fs = Math.max(36, Math.min(fs, (base - foot.offsetTop - foot.offsetHeight - 14) / ((lines.length - 1) * 0.8 + 0.8))); const s = fs / 100;
    lines.forEach((l, n) => l.forEach((o) => { o.x = m + (o.x0 - 5) * s; o.w = o.w0 * s; o.b = base - (lines.length - 1 - n) * fs * 0.8; })); const i = G[2]; dot = { x: i.x + i.w / 2, y: i.b - fs * 0.664, s: fs * 0.232 };
    this.pool = Math.max(150, Math.min(ctx.vw, ctx.vh) * 0.3); if (!tx.x) { tx.set(ctx.vw * 0.8); ty.set(ctx.vh * 0.5); }
  },
  enter() { this.fresh = true; night.show(true); },
  leave() { document.querySelector('.pill .btn').href = '#get'; this.dl = false; if (!E.scenes[0].on && !E.scenes[1].on) night.show(false); },
  update(p, ctx) {
    const { vw, vh, lvh, dt } = ctx; const top = ctx.stageTop(); let go = false; const { come } = ctx; const P = ctx.pointer;
    // --- the switch: yours, until the scroll passes its own moment to turn it off
    const auto = p > OFF; if (auto !== was) { was = auto; pick = null; } const on = pick ?? !auto; const z = range(p, ZOOM[0], ZOOM[1], ease.linear); const dark = !on || z > 0;
    if (this.on !== on || this.dark !== dark) { this.on = on; this.dark = dark; sw.setAttribute('aria-checked', on); safe.classList.toggle('dark', dark); G.forEach((o) => { o.r.v += (Math.random() - 0.5) * 60; }); }
    go = lamp.step(dt, dark ? 0 : 1) | go; const day = clamp(lamp.x);

    // --- the light in your hand
    const home = { x: vw * track(p, [[OFF, 0.9], [0.33, 0.45], [0.42, dot.x / vw]]), y: lerp(vh * 0.6, dot.y, range(p, OFF, 0.38)) };
    const aim = z > 0 && z < 0.9 ? { x: vw / 2, y: vh / 2 } : P.on ? { x: P.tx, y: P.ty } : z >= 0.9 && this.L ? (this.idle < 9 ? { x: vw * (0.6 + 0.15 * Math.sin(this.idle * 0.9)), y: vh * (0.34 + 0.1 * Math.sin(this.idle * 1.4)) } : this.L) : home;
    this.idle = z >= 0.9 ? (this.idle || 0) + dt : 0; if (this.idle && this.idle < 9 && !P.on) go = true; // nobody there: it looks around, finds the clock again and rests
    const move = tx.step(dt, aim.x) | ty.step(dt, aim.y); go = move | go;

    if (!night.room?.ok) night.fallback(0); // no WebGL: the walk left its green on that layer
    // --- the room behind, once there is a hole to see it through
    if (z > 0 && ready && night.room?.ok) {
      const R = night.room; const v = R.v; const W = vw / vh > 0.9; const k = ease.out(z);
      Object.assign(v, { w: lerp(2.6, 0.35, k), ax: lerp(0.5, W ? 0.5 : 0.6, k), ay: W ? 0.4 : 0.33, fov: W ? 62 : 74, sx: P.on && P.type === 'mouse' ? P.nx * 0.06 : 0, sz: 0, tx: tx.x, ty: ty.x, tr: W ? 17 : 19, gain: 1.1, ti: 1, am: AM, lit: 1, photo: 0, em: 1, macro: 0, ring: 0, mark: 0, iris: 0, gz: 1.1, sb: W ? 0.72 : 0.95 });
      R.aim(); const L = this.L = R.project(LENS); const near = 1 - clamp((Math.hypot(tx.x - L.x, ty.x - L.y) - 26) / (this.pool * 0.5)); const shine = glint.step(dt, z > 0.9 ? near : 0); go = shine | go; v.glint = glint.x; this.near = near; if (move || shine || z !== this.z || v.sx !== this.sx || this.fresh || R.fresh) R.draw(); this.z = z; this.sx = v.sx; this.fresh = false; // no redraw while only the Mark breathes
    }

    // --- wall, letters, the Mark, and the way through it
    if (z < 1) {
      c.style.visibility = ''; g.setTransform(d, 0, 0, d, 0, 0); g.globalCompositeOperation = 'source-over'; g.fillStyle = hex(NIGHT, PAPER, day); g.fillRect(0, 0, vw, lvh);
      const e = z ** 1.25; const far = Math.hypot(vw, lvh) * 0.56; const big = Math.exp(Math.log(far / (dot.s * 0.1)) * e); const fx = lerp(dot.x, vw / 2, ease.inOut(clamp(z * 1.5))); const fy = lerp(dot.y, vh / 2, ease.inOut(clamp(z * 1.5)));
      if (day < 0.5 && z < 0.2) { const w = g.createRadialGradient(tx.x, ty.x - top, 0, tx.x, ty.x - top, this.pool * 1.3); w.addColorStop(0, '#1a231f'); w.addColorStop(0.5, '#111815'); w.addColorStop(1, '#05080700'); g.globalAlpha = 1 - z * 5; g.fillStyle = w; g.fillRect(0, 0, vw, lvh); g.globalAlpha = 1; }
      if (big < 14) {
        g.save(); g.translate(fx, fy); g.scale(big, big); g.translate(-dot.x, -dot.y); g.font = `900 ${fs}px "Red Hat Display"`; g.textBaseline = 'alphabetic';
        let lit = null; if (day < 0.5) { const X = dot.x + (tx.x - fx) / big; const Y = dot.y + (ty.x - top - fy) / big; lit = (x, y) => { const l = g.createRadialGradient(X - x, Y - y, 0, X - x, Y - y, this.pool * 1.25 / big); l.addColorStop(0, '#fff'); l.addColorStop(0.4, '#e4ebe7'); l.addColorStop(1, '#222d27'); return l; }; } else g.fillStyle = '#121916';
        g.globalAlpha = 1 - clamp((big - 5) / 8);
        // letters come up with the page, jump when you brush them, and sag in the dark
        const moved = lastX === null ? 0 : P.tx - lastX; lastX = P.tx;
        G.forEach((o, i) => {
          const up = range(come, 0.42 + i * 0.035, 0.86 + i * 0.035, ease.out); const x = P.tx; const y = P.ty - top;
          if (P.type === 'mouse' && P.on && !z && x > o.x && x < o.x + o.w && y > o.b - fs * 0.72 && y < o.b + 8 && Math.abs(moved) > 1) { o.y.v -= clamp(Math.abs(moved) * 34, 0, fs * 5); o.r.v += clamp(moved * 6, -190, 190); }
          go = o.y.step(dt, 0) | go; go = o.r.step(dt, dark ? SLUMP[i] * 0.55 : 0) | go; o.y.x = Math.min(o.y.x, fs * 0.05);
          g.save(); g.translate(o.x + o.w / 2, o.b + o.y.x + (1 - up) * fs * 1.1); g.rotate(((o.r.x + (1 - up) * 14 * (i % 2 ? 1 : -1)) * Math.PI) / 180); if (lit) g.fillStyle = lit(o.x + o.w / 2, o.b + o.y.x); g.fillText(o.t, -o.w / 2, 0); g.restore();
        });
        g.restore();
      }
      if (z > 0) { // the Mark, big: see js/scenes/night.js for the way out of the clock, this is the same way back
        const u = (dot.s * big) / 100; const a = (-75 * ease.inOut(z) * Math.PI) / 180; const o = Math.sin(clamp(z / 0.55) * Math.PI) * 13;
        g.save(); g.translate(fx, fy); g.rotate(a); g.scale(u, u); g.translate(lerp(-50, -48, clamp(z * 3)), -50); g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.arc(50, 50, 49.500, 0, 7); g.fill(); g.globalCompositeOperation = 'source-over'; g.fillStyle = '#2EE592';
        HALF.forEach((h, i) => { const s = i ? -o : o; g.save(); g.translate(CUT[0] * s, CUT[1] * s); g.clip(RING, 'evenodd'); g.fill(h); g.restore(); }); g.restore();
      }
    } else c.style.visibility = 'hidden';

    // --- words
    const t1 = range(come, 0.35, 0.85, ease.linear); if (t1 !== this.t1) { this.t1 = t1; rise(made, t1); }
    const f = 1 - range(p, 0.37, 0.43); const hid = f <= 0; foot.style.opacity = f.toFixed(3); sw.style.opacity = f.toFixed(3); foot.style.visibility = sw.style.visibility = hid ? 'hidden' : '';
    const t2 = range(p, 0.8, 0.93, ease.linear); if (t2 !== this.t2) { this.t2 = t2; rise(words, t2); bed.style.visibility = t2 > 0 ? 'visible' : 'hidden'; const s = range(t2, 0.5, 1); side.style.opacity = s.toFixed(3); side.style.transform = `translate3d(0,${((1 - s) * 24).toFixed(1)}px,0)`; }

    // --- the Mark, small: the dot on the i, wide awake in the dark. In the end it sleeps
    let m = 1; const dy = G[2].y.x;
    if (z <= 0) { if (come > 0.9) ctx.mark({ x: dot.x, y: dot.y + top + dy, size: dot.s, color: dark ? 'var(--green)' : '#121916', k: 260 }); } else if (t2 < 0.55) { ctx.mark({ x: lerp(dot.x, vw / 2, clamp(z * 1.5)), y: lerp(dot.y, vh / 2, clamp(z * 1.5)) + top, size: 0, snap: true, color: 'var(--green)', mood: 'calm' }); } else { m = 0; ctx.mark({ el: stops[1], size: 'fit', color: '#8b9a93', mood: 'sleep', k: 120 }); }
    stops[0].classList.toggle('on', true); stops[1].classList.toggle('on', m === 1 && t2 > 0.9);
    const still = t2 > 0.6 && this.near > 0.45; const dl = t2 > 0.6; if (dl !== this.dl) { this.dl = dl; document.querySelector('.pill .btn').href = dl ? ctx.$('.get-go .btn').href : '#get'; } // here the button can keep its promise: the line about the version is on the screen
    ctx.word(z >= 1 || t2 > 0 ? (still ? 'Still there' : 'Asleep') : z > 0 ? 'Going in' : dark ? 'Lights out' : null, still ? 'var(--orange)' : ''); return !!go;
  },
};
