// The Mark: one small living eye that rides along the page. It is only ever moved, turned, scaled, recoloured,
// or has its halves slid along the cut. Scenes ask for it every frame with ctx.mark({...}):
//   el       element (or selector inside the scene) to sit on, with ax/ay (0..1 inside it, default the middle), dx/dy in px
//   x, y     or a point in the window, px
//   size     diameter in px (default: 48, or the element's height with el and size:'fit')
//   turn     degrees. 0 is the logo as drawn; 65 lays the cut flat, like a closed eye
//   open     0..1, halves slid apart along the cut
//   color    any CSS colour
//   mood     'awake' looks at the pointer and blinks · 'calm' only sits there · 'sleep' cut flat, slow breath
//   k        stiffness of the way there (default 120; 400 = nearly glued) · snap: true = be there at once
//   hide     true: shrink away on the spot. Asking for nothing sends it home, into the pill.
import { Spring, clamp } from './engine.js';

const BASE = 240; // the element's own size, so that it stays sharp when large
const CUT = [0.4243, -0.9055]; // unit vector along the cut, in the logo's own space
export class Mark {
  constructor(el, E, stageTop) {
    this.el = el; this.E = E; this.stageTop = stageTop; this.a = el.querySelector('.a'); this.b = el.querySelector('.b');
    this.x = new Spring(E.vw / 2, 120, 19); this.y = new Spring(0, 120, 19); this.s = new Spring(0, 150, 17); this.r = new Spring(0, 110, 15); this.o = new Spring(0, 210, 17);
    this.lx = new Spring(0, 120, 17); this.ly = new Spring(0, 120, 17);
    this.blinkAt = 3; this.color = ''; this.cache = new Map(); this.home = [0, 0]; this.last = null;
  }
  forget() {
    this.cache.clear(); const b = document.querySelector('.pill-mark').getBoundingClientRect(); this.home = [b.left + b.width / 2, Math.max(42, b.top + b.height / 2)]; this.E.wake?.();
  }
  /** where an element is inside its scene; measured once, then followed by arithmetic */
  place(el, s) {
    let m = this.cache.get(el);
    if (!m) {
      const b = el.getBoundingClientRect(); const o = (s.pinned ? s.ctx.stage : s.el).getBoundingClientRect();
      m = { x: b.left, y: b.top - o.top, w: b.width, h: b.height }; this.cache.set(el, m);
    }
    return m;
  }
  /** now: where it is drawn (for scenes that take over from it) */
  get at() { return { x: this.x.x, y: this.y.x, size: this.s.x * BASE, turn: this.r.x, open: this.o.x }; }
  blink() { this.o.v += 5.2; }
  step(dt, s) {
    const E = this.E; const P = E.pointer; const q = s?.ask; let x; let y; let size; let turn = 0; let open = 0; let mood = 'awake'; let k = 120; let color = '#fff';
    if (q) {
      if (q.el) {
        const el = typeof q.el === 'string' ? s.ctx.$(q.el) : q.el; const m = this.place(el, s);
        x = m.x + m.w * (q.ax ?? 0.5) + (q.dx || 0); y = this.stageTop(s) + m.y + m.h * (q.ay ?? 0.5) + (q.dy || 0); size = q.size === 'fit' ? m.h : q.size ?? 48;
      } else { ({ x, y } = q); size = q.size ?? 48; }
      if (q.hide) size = 0; turn = q.turn ?? 0; open = q.open ?? 0; mood = q.mood ?? 'awake'; k = q.k ?? 120; color = q.color ?? '#fff';
      if (mood === 'sleep') turn = q.turn ?? 65;
    } else { [x, y] = this.home; size = 0; }
    if (color !== this.color) { this.color = color; this.el.style.color = color; }
    if (!this.last && q) { this.x.set(x); this.y.set(y); }
    this.last = q || this.last;
    if (q && s.under && s.come < 1 && E.open && Math.hypot(x - E.open.x, y - E.open.y) + size * 0.5 > E.open.r) size = 0; // its place is still behind the scene before
    // a long way: it makes itself small, so it slips past the words instead of lying on them, and grows again where it lands
    if (q && !q.snap) size *= 1 - 0.8 * clamp((Math.hypot(this.x.x - x, this.y.x - y) - size * 0.7 - 24) / 120);
    // looking: lean and shift a little towards the pointer
    let lx = 0; let ly = 0;
    if (mood === 'awake' && size) { const dx = P.x - x; const dy = P.y - y; const d = Math.hypot(dx, dy) || 1; const n = clamp(d / 260); lx = (dx / d) * n; ly = (dy / d) * n; turn += lx * 16 * (dy > 0 ? 0.6 : 1); }
    if (mood === 'awake' && size && E.t > this.blinkAt) { if (E.t - this.blinkAt < 0.6) this.blink(); this.blinkAt = E.t + 2.2 + Math.random() * 4.5; }
    if (mood === 'sleep') { size *= 1 + 0.035 * Math.sin(E.t * 1.5); }
    const c = 2 * Math.sqrt(k) * 0.86; let go = false;
    for (const S of [this.x, this.y]) { S.k = k; S.c = c; }
    if (q?.snap) { this.x.set(x); this.y.set(y); this.s.set(size / BASE); this.r.set(turn); this.o.set(open); go = true; } else {
      go = this.x.step(dt, x) | go; go = this.y.step(dt, y) | go; go = this.s.step(dt, size / BASE) | go; go = this.r.step(dt, turn) | go; go = this.o.step(dt, open) | go;
    }
    go = this.lx.step(dt, lx) | go; go = this.ly.step(dt, ly) | go;
    const z = Math.max(0, this.s.x); const j = z * BASE * 0.07;
    this.el.style.transform = `translate3d(${(this.x.x + this.lx.x * j).toFixed(2)}px,${(this.y.x + this.ly.x * j).toFixed(2)}px,0) rotate(${this.r.x.toFixed(2)}deg) scale(${z.toFixed(4)})`;
    this.el.style.visibility = z < 0.002 ? 'hidden' : 'visible';
    const o = this.o.x * 24; const ax = `translate(${(CUT[0] * o).toFixed(2)} ${(CUT[1] * o).toFixed(2)})`;
    if (ax !== this.ax) { this.ax = ax; this.a.setAttribute('transform', ax); this.b.setAttribute('transform', `translate(${(-CUT[0] * o).toFixed(2)} ${(-CUT[1] * o).toFixed(2)})`); }
    if (mood === 'sleep' && size) return true;
    if (mood === 'awake' && size && !go) { clearTimeout(this.tm); this.tm = setTimeout(() => { this.blinkAt = E.t; E.wake?.(); }, 1800 + Math.random() * 3200); }
    return !!go;
  }
}
