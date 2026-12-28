// Scenes 1 and 2 are one shot: the same dark room, the same torch. This file is that shot; top.js and walk.js give it their part.
import { Bedroom, LENS } from '../lib/bedroom.js';
import { Spring, E, clamp, lerp, range, track, ease } from '../engine.js';

/** progress of the walk at which the torch goes off, and on again */
export const DARK = 0.475; export const LIT = 0.635;
/** how much of the moonlight reaches the eye */
export const AM = 0.4;
const host = document.getElementById('bedroom');
export const night = {
  room: null, all: null, found: false, near: 0, forced: false, idle: 0, drawn: -1, ready: null, open: 1,
  tx: new Spring(0, 95, 16), ty: new Spring(0, 95, 16), lamp: new Spring(1, 320, 26), ring: new Spring(0, 200, 11), glint: new Spring(0, 90, 14), sx: new Spring(0, 40, 12), sz: new Spring(0, 40, 12),

  mount() {
    if (this.room) return this.ready; this.room = new Bedroom(host);
    this.ready = this.room.want(0).then(() => { host.classList.add('lit'); }); this.ready.catch((e) => { console.warn('no room', e); document.documentElement.classList.add('no-gl'); });
    return this.ready;
  },
  /** the rest of the walk, from the moment somebody scrolls: first small pictures of every step, then the files of the sharp ones */
  rest() {
    const R = this.room; if (!R?.ok) return Promise.reject(Error('no WebGL2'));
    return (this.all ??= (async () => { await this.ready; R.moving = true; for (const i of [1, 2, 3, 4, 5, 6, 7]) await R.want(i); await R.want('photo'); await R.want('macro'); for (const i of [0, 1, 2, 3, 4, 5, 6, 7]) await R.ahead(i); })().catch((e) => { this.all = null; throw e; }));
  },
  resize() { this.room.resize(E.vw, E.lvh, E.vh); this.wide = E.vw / E.vh > 0.9; const x = E.vw * (this.wide ? 0.62 : 0.6); if (!this.tx.x) { this.tx.set(x); this.ty.set(E.vh * 0.3); } },

  /** the light's own idea of where to go, until somebody takes it: window, lamp, pictures, and in the end the clock */
  drift(lens) {
    const t = (this.idle += E.dt); const w = this.wide;
    const x = track(t, [[0, w ? 0.80 : 0.86], [2.4, w ? 0.9 : 0.9], [5.2, w ? 0.62 : 0.72], [8.2, w ? 0.52 : 0.5], [10.5, lens.x / E.vw]]);
    const y = track(t, [[0, 0.24], [2.4, 0.3], [5.2, w ? 0.36 : 0.38], [8.2, 0.2], [10.5, lens.y / E.vh]]);
    return { x: x * E.vw, y: y * E.vh, busy: t < 12 };
  },

  /** h: how far the first screen has been scrolled away, 0..1. p: progress of the walk, 0..1 */
  frame(h, p) {
    if (this.drawn === E.t || !this.room?.ok) return false; this.drawn = E.t;
    const R = this.room; const v = R.v; const dt = E.dt; const W = this.wide; let go = false;

    // --- the walk
    const steps = range(p, 0.015, 0.44, (t) => t); const walk = 7 * lerp(steps, ease.inOut(steps), 0.5);
    const dark = p > DARK && p < LIT; const inPhoto = p > DARK;
    const come = range(p, 0, 0.2);
    v.ax = lerp(W ? 0.27 : 0.38, 0.5, come); v.ay = lerp(lerp(W ? 0.4 : E.vh < 700 ? 0.27 : 0.34, W ? 0.44 : 0.4, come), E.vh < 520 ? 0.56 : W ? 0.5 : 0.42, range(p, 0.38, 0.5)); v.fov = lerp(W ? 63 : 76, W ? 54 : 60, range(p, 0, 0.44));
    const F = E.vh / 2 / Math.tan((v.fov * Math.PI) / 360); const D = Math.min(E.vw * 0.72, 600, E.vh * (E.vh < 520 ? 0.5 : 0.64)); const far = 0.6385; // metres left at step 7
    const last = clamp(1 - (F * 0.258) / D / far, 0, 0.75); v.w = walk + last * range(p, 0.38, 0.535);
    // steps: a little rise and fall, only while walking
    const bob = Math.sin(steps * Math.PI * 9) * 0.012 * Math.sin(steps * Math.PI);

    const P = E.pointer; const eye = P.on && P.type === 'mouse' ? 1 - range(p, 0, 0.5) : 0;
    go = this.sx.step(dt, P.nx * 0.06 * eye) | go; go = this.sz.step(dt, -P.ny * 0.035 * eye) | go;
    v.sx = this.sx.x; v.sz = this.sz.x + bob; R.aim(); const lens = R.project(LENS);

    // --- the torch: follows the hand, then is drawn to the clock by the scroll
    let aim = lens; const pull = range(h, 0.02, 0.45);
    if (pull < 1 && !this.forced) {
      const free = P.on ? { x: P.tx, y: P.ty } : this.drift(lens); if (free.busy) go = true;
      aim = { x: lerp(free.x, lens.x, pull), y: lerp(free.y, lens.y, pull) };
    }
    if (h > 0.45) { // walking: the hand is not quite still
      const s = Math.sin(steps * Math.PI) * 26; aim = { x: lens.x + Math.sin(steps * 21) * s, y: lens.y + Math.cos(steps * 17) * s * 0.6 };
    }
    const k = h > 0.45 ? 300 : 95; for (const [S, a] of [[this.tx, aim.x], [this.ty, aim.y]]) { S.k = k; S.c = 2 * Math.sqrt(k) * 0.82; go = S.step(dt, a) | go; }
    v.tx = this.tx.x; v.ty = this.ty.x; v.tr = lerp(W ? 17.5 : 19, W ? 25 : 27, range(p, 0.05, 0.42)); v.gain = lerp(1, 0.8, range(p, 0.08, 0.4)); const pool = R.F * Math.tan((v.tr * Math.PI) / 180);
    const off = Math.hypot(v.tx - lens.x, v.ty - lens.y); this.near = 1 - clamp((off - pool * 0.22) / (pool * 0.42));
    if (this.near > 0.55 && this.open > 0.9) this.found = true;

    // --- torch off, torch on: what is left tells you what it was
    go = this.lamp.step(dt, dark ? 0 : 1) | go; const on = clamp(this.lamp.x, 0, 1.15);
    v.ti = on * lerp(0.2, 1, clamp(this.open * 1.4)); v.am = AM * lerp(1, 0.4, range(p, 0.42, 0.5)); v.lit = on;
    go = this.glint.step(dt, this.near * (dark ? 0 : 1)) | go; go = this.ring.step(dt, this.found && p < DARK ? 1 : 0) | go;

    // --- close enough: the photo of the clock takes over from the room, then the lens itself
    const match = R.matchScale(); v.photo = range(p, 0.372, 0.402, ease.inOut); v.em = 1 - v.photo; v.turn = range(p, 0.385, 0.47);
    const dive = range(p, 0.665, 0.845, ease.in); const zoom = Math.max(match, 0.9);
    const s1 = Math.max(4.2, zoom * 2.4); v.ps = Math.exp(lerp(Math.log(match), Math.log(s1), dive)) * lerp(1, 1.12, range(p, 0.58, 0.7, ease.linear));
    const m = range(p, 0.785, 0.84); v.macro = m; const mz = range(p, 0.775, 0.93, ease.out); v.ms = lerp(0.62, W ? 2.5 : 2.1, mz);
    v.glint = this.glint.x * (inPhoto ? lerp(0.55, 1.35, range(p, 0.7, 0.81)) * lerp(1, 0.42, range(p, 0.83, 0.88)) : 0.95);
    v.gz = inPhoto ? lerp(1.5, 5.2, range(p, 0.68, 0.82)) * lerp(1, 0.62, range(p, 0.83, 0.88)) : lerp(0.8, 1.5, range(p, 0, 0.44));
    const rr = Math.max(W ? 46 : 38, ((R.F * 0.258) / R.dist) * 0.68); v.ringR = Math.max(1, rr * lerp(2.2, 1, this.ring.x)); v.ring = clamp(this.ring.x) * (1 - range(p, 0.41, 0.465)); v.ringO = 1.14;
    v.sb = lerp(W ? 0.72 : 0.9, 0.72, come) * (1 - range(p, 0.76, 0.82));

    // --- and through it
    const z = range(p, 0.875, 0.95, ease.linear); const full = Math.hypot(E.vw, E.lvh);
    v.mark = p > 0.875 ? Math.exp(lerp(Math.log(this.iris0()), Math.log(full * 2.4), ease.inOut(z))) : 0; v.markTurn = 0 - 75 * ease.inOut(z); v.markOpen = 0;
    v.iris = z <= 0 ? 0 : full * 0.62 * range(z, 0.3, 1, ease.in);
    this.lens = lens; this.ringR = v.ringR; this.dark = dark;
    R.draw(); return !!go;
  },
  /** no WebGL: the still room, then the photo of the clock, then green */
  fallback(p) { host.classList.toggle('unlit', p > DARK && p < LIT); host.style.setProperty('--clock', range(p, 0.42, 0.5).toFixed(3)); host.style.setProperty('--in', range(p, 0.86, 0.98, ease.in).toFixed(4)); },
  iris0: () => Math.min(170, E.vw * 0.34),
  show(on) {
    host.style.visibility = on ? '' : 'hidden'; const R = this.room; if (!R?.ok) return; if (!on) { R.free(); this.gone = !!this.all; return; }
    if (this.gone) { this.gone = false; (async () => { await this.all; for (const i of [7, 6, 5, 4, 3, 2, 1]) await R.want(i); })().catch((e) => { if (R.ok) console.warn('walk pictures', e); }); } // back from below: the photo of the clock comes first, so there is time
  },
};
