// 7. The ways to look: six worlds, each with one small act. The next world always comes in behind the Mark's own cut.
import { split, rise, range, track, ease, lerp, clamp, hump, Spring, wakeImages, E } from '../engine.js';

const TAN = Math.tan((25.1 * Math.PI) / 180);
const IN = 0.62; const WIPE = 0.52; // in screens: the opening words, and one change of world
const ACT = [0.95, 0.8, 1, 0.85, 1.05, 1.4];
const STARTS = []; let len = IN; for (const a of ACT) { STARTS.push(len); len += WIPE + a; }
const px = (n) => n.toFixed(1);

let P; let intro; let dusk; let introStop; let door; let halves; let W; let H; let vh; let S; let wide;
const list = (n, k, c, x = 0) => Array.from({ length: n }, () => new Spring(x, k, c));

/** a layer whose left side is the slanted edge: its middle stands at X. shift moves what is inside */
function slab(out, inn, X, shift = 0) {
  const x = X + S; const flat = x <= 0.05;
  out.style.transform = flat ? 'none' : `translate3d(${px(x)}px,0,0) skewX(-25.1deg)`;
  inn.style.transform = flat ? (shift ? `translate3d(${px(shift)}px,0,0)` : 'none') : `skewX(25.1deg) translate3d(${px(shift - x)}px,0,0)`;
}
/** the same for a layer that comes from below, leaning a little: upright phones */
function shelf(out, inn, Y, L) {
  const y = Y + L; const flat = y <= 0.05;
  out.style.transform = flat ? 'none' : `translate3d(0,${px(y)}px,0) skewY(-9deg)`;
  inn.style.transform = flat ? 'none' : `skewY(9deg) translate3d(0,${px(-y)}px,0)`;
}

/* ---------- the six acts. a: 0..1 over the panel's own time (it begins while the edge still crosses). They return true while springs move ---------- */
const object = {
  pick: new Spring(0, 95, 15), tags: list(3, 300, 20), look: new Spring(1, 260, 15),
  init(p) { this.it = p.$$('.it'); this.tag = p.$$('.tag'); this.sh = p.$$('.shine'); this.hit = p.$('.hit'); this.c = p.$$('.c'); },
  size() { this.s = this.reel.offsetWidth; },
  draw(a, dt, still) {
    const n = still ? 2 : a > 0.66 ? 2 : a > 0.36 ? 1 : 0; const at = [0.2, 0.47, 0.79]; let go = false;
    if (still) { this.pick.set(2); this.tags.forEach((t, i) => t.set(i === 2 ? 1 : 0)); this.look.set(1); } else {
      go = this.pick.step(dt, n) | go; const ok = this.tags.map((t, i) => { const on = n === i && a > at[i]; go = t.step(dt, on ? 1 : 0) | go; return on; }).some(Boolean);
      go = this.look.step(dt, ok ? 1 : 1.13) | go;
    }
    const sway = Math.sin(a * 34) * 0.05 * (still ? 0 : 1); // your small steps
    this.it.forEach((el, i) => {
      const d = i - this.pick.x; el.style.visibility = Math.abs(d) > 0.98 ? 'hidden' : '';
      el.style.transform = `translate3d(${px((d * 1.75 + sway) * this.s)}px,${px(Math.abs(d) * 0.18 * this.s)}px,0) rotate(${(d * 38 + sway * 40).toFixed(2)}deg) scale(${(1 - Math.abs(d) * 0.25).toFixed(3)})`;
    });
    const slide = Math.sin(a * 34 + 0.5); // a plain shine runs across the thing as you move
    this.sh[0].style.transform = `translate3d(${px(slide * this.s * 0.4)}px,${px(this.s * (-0.31 + 0.07 * slide * slide))}px,0)`;
    this.sh[1].style.transform = `translate3d(${px((slide * 0.17 - 0.02) * this.s)}px,${px(slide * -0.3 * this.s)}px,0)`;
    this.hit.style.transform = `scale(${lerp(2.2, 1, this.tags[2].x).toFixed(3)})`; this.hit.style.opacity = clamp(this.tags[2].x * 1.5);
    this.c.forEach((c, i) => { const k = (this.look.x - 1) * this.s * 0.5; c.style.translate = `${px(i === 0 || i === 3 ? -k : k)}px ${px(i < 2 ? -k : k)}px`; });
    this.tag.forEach((el, i) => { const k = this.tags[i].x; el.style.visibility = k < 0.02 ? 'hidden' : ''; el.style.transform = `scale(${Math.max(0, k).toFixed(3)}) rotate(${((1 - k) * -14).toFixed(2)}deg)`; });
    return go;
  },
};

const room = {
  init(p) { this.sl = p.$$('.sl').map((o) => ({ o, i: o.firstElementChild, img: o.querySelector('img'), p: o.querySelector('p') })); },
  size() {
    this.L = (W * Math.tan(Math.PI / 20)) / 2; const e = wide ? [-S, W * 0.35, W * 0.66, W + S] : [-this.L, vh * 0.29, vh * 0.47, vh * 0.75]; this.e = e;
    this.sl.forEach((s, n) => {
      const ar = [1580 / 1041, 1620 / 1008, 1080 / 1008][n];
      if (wide) {
        Object.assign(s.o.style, { left: `${-S}px`, top: 0, width: `${W + 2 * S}px`, height: '100%' }); Object.assign(s.i.style, { left: `${S}px`, top: 0, width: `${W}px`, height: '100%' });
        const need = n === 1 ? W - e[1] + S : n ? e[3] - e[2] + S : W; const w = Math.max(need * 1.12, H * 1.06 * ar); s.w = w; s.over = w - need; s.x = n ? e[n] - S : 0; s.y = (H - w / ar) * 0.3;
        s.img.style.width = `${w}px`; const ty = vh * 0.2; s.p.style.transform = `translate3d(${px(n ? e[n] + (H / 2 - ty) * TAN + 34 : parseFloat(getComputedStyle(s.o.closest('.ft').querySelector('.ft-txt')).left))}px,${px(ty)}px,0)`;
      } else {
        Object.assign(s.o.style, { left: 0, top: `${-this.L}px`, width: '100%', height: `${H + 2 * this.L}px` }); Object.assign(s.i.style, { left: 0, top: `${this.L}px`, width: '100%', height: `${H}px` });
        // a strip shows the part of the picture that matters: its middle sits at focus[n] of the picture's height
        const row = [[0.1, 0.29], [0.29, 0.47], [0.47, 0.66]][n]; const w = n ? Math.max(W * 1.3, vh * (n === 1 ? 0.54 : 0.66) * ar) : vh * 1.12 * ar; const h = w / ar; s.w = w; s.over = w - W; s.x = 0;
        s.y1 = ((row[0] + row[1]) / 2) * vh - h * [0.43, 0.76, 0.55][n]; s.y = n ? s.y1 : 0; if (n) s.y1 = s.y = Math.min(s.y, (e[n] - this.L * 2 + 2));
        s.img.style.width = `${w}px`; s.p.style.transform = `translate3d(20px,${px(n ? e[n] + this.L + 14 : vh * 0.125)}px,0)`;
      }
    });
  },
  draw(a, dt, still) {
    this.sl.forEach((s, n) => {
      const k = still ? 1 : n ? range(a, wide && n === 2 ? 0.5 : 0.24, wide && n === 1 ? 0.5 : 0.76, ease.inOut) : 1;
      if (n) { if (wide) slab(s.o, s.i, lerp(W + S + 4, this.e[n], k)); else shelf(s.o, s.i, lerp(vh * (n === 2 ? 1.2 : 1.02) + this.L, this.e[n], k), this.L); s.o.style.visibility = k <= 0 ? 'hidden' : ''; }
      s.img.style.transform = `translate3d(${px(s.x - s.over * lerp(0.08, 0.92, n === 1 ? 1 - a : wide ? a : a * 0.3))}px,${px(!wide && !n ? lerp(s.y, s.y1, still ? 1 : range(a, 0.05, 0.6)) : s.y)}px,0)`;
    });
    return false;
  },
};

const dark = {
  glow: new Spring(0, 260, 22), cam: new Spring(0, 60, 14), msg: new Spring(0, 170, 24), held: false,
  init(p, ctx) {
    this.ph = p.$('.phone'); this.see = p.$('.see'); this.ir = p.$('.ir'); this.irs = p.$('.irs'); this.dots = p.$$('.irs i'); this.btn = p.$('.press'); this.words = p.$$('.msg span'); this.clk = p.$$('.clk'); this.rem = p.$$('.rem');
    const set = (v) => { this.held = v; ctx.wake(); if (E.still) this.draw(1, 0.016, true); };
    this.btn.addEventListener('pointerdown', () => set(true)); for (const n of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) this.btn.addEventListener(n, () => { if (this.held) setTimeout(() => set(false), 260); });
    this.btn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { set(true); setTimeout(() => set(false), 900); } });
  },
  size() {
    const top = vh; const cw = wide ? Math.min(W * 0.62, vh * 1.05) : Math.min(W * 1.25, vh * 0.68); const ch = cw * 833 / 900;
    const L = wide ? [W * 0.37, top * 0.42] : [W * 0.36, top * 0.29]; const cx = L[0] - cw * 0.5007; const cy = L[1] - ch * 0.51;
    this.clk.forEach((c) => { c.style.width = `${cw}px`; c.style.left = `${cx}px`; c.style.top = `${cy}px`; });
    const rw = wide ? Math.min(W * 0.085, vh * 0.15) : Math.min(W * 0.2, vh * 0.11); const rh = rw * 430 / 120; const R = wide ? [W * 0.66, top * 0.24] : [W * 0.57, top * 0.3]; const rot = wide ? -32 : -38; const r = (rot * Math.PI) / 180;
    this.rem.forEach((s) => Object.assign(s.style, { width: `${rw}px`, height: `${rh}px`, left: `${R[0] - rw / 2}px`, top: `${R[1]}px`, transform: `rotate(${rot}deg)` }));
    const g = rw * 1.5; Object.assign(this.ir.style, { width: `${g}px`, height: `${g}px`, left: `${R[0] - g / 2}px`, top: `${R[1] - g / 2 + rw * 0.05}px` });
    const bw = Math.max(44, rw * 0.62); const d = rw * (314 / 120); this.btn.style.cssText = `width:${bw}px;height:${bw}px;left:${px(R[0] - Math.sin(r) * d - bw / 2)}px;top:${px(R[1] + Math.cos(r) * d - bw / 2)}px`;
    const q = cw * 0.036; Object.assign(this.irs.style, { left: `${L[0]}px`, top: `${L[1]}px` }); this.dots.forEach((o, i) => { const t = (i / 6) * 6.283 + 0.3; Object.assign(o.style, { width: `${q * 1.9}px`, height: `${q * 1.9}px`, left: `${Math.cos(t) * q * 1.06 - q * 0.95}px`, top: `${Math.sin(t) * q * 1.06 - q * 0.95}px` }); });
    this.w = this.ph.offsetWidth; this.h = this.ph.offsetHeight; this.R = R; this.L = L; this.pad = this.w * 0.0196;
  },
  draw(a, dt, still) {
    const { w, h, R, L } = this; const A = still ? 1 : a;
    const x = track(A, [[0.02, W + w], [0.24, R[0] + w * 0.02], [0.5, R[0] - w * 0.02], [0.78, L[0] + w * 0.03], [1, L[0] - w * 0.02]]) - w / 2;
    const y = track(A, [[0.02, R[1] + h * 0.3], [0.24, R[1] + h * 0.06], [0.5, R[1] + h * 0.03], [0.78, L[1] - h * 0.02], [1, L[1]]]) - h / 2; const top = Math.max(y, 84);
    const rot = track(A, [[0.02, 16], [0.26, 4], [0.5, 3], [0.64, -7], [0.8, -2.5], [1, -2]]);
    this.ph.style.transform = `translate3d(${px(x)}px,${px(top)}px,0) rotate(${rot.toFixed(3)}deg)`;
    const cx = w / 2; const cy = h / 2; // the view inside stands still in the room, while the phone moves over it
    this.see.style.transform = `translate3d(${px(cx - this.pad)}px,${px(cy - this.pad)}px,0) rotate(${(-rot).toFixed(3)}deg) translate3d(${px(-cx - x)}px,${px(-cy - top)}px,0)`;
    const auto = !still && a > 0.27 && a < 0.53; const fire = auto || this.held; const near = still || a > 0.68; const n = near ? 2 : fire ? 1 : 0; let go = false;
    this.btn.classList.toggle('in', auto); this.ir.classList.toggle('fire', fire);
    if (still) { this.glow.set(fire ? 1 : 0); this.cam.set(1); this.msg.set(2); } else { go = this.glow.step(dt, fire ? 1 : 0) | go; go = this.cam.step(dt, near ? 1 : 0) | go; go = this.msg.step(dt, n) | go; }
    this.ir.style.opacity = clamp(this.glow.x).toFixed(3); this.irs.style.opacity = clamp(this.cam.x).toFixed(3); this.irs.style.transform = `scale(${lerp(0.6, 1, this.cam.x).toFixed(3)})`;
    this.words.forEach((s, i) => { const d = i - this.msg.x; s.style.transform = `translate3d(0,${px(d * 100)}%,0)`; s.style.opacity = clamp(1 - Math.abs(d) * 1.3).toFixed(3); });
    return go;
  },
};

const wifi = {
  init(p) { this.dev = p.$$('.dev').map((el) => ({ el, s: new Spring(0, 330, 13), mute: el.classList.contains('mute'), find: el.classList.contains('find') })); this.rings = p.$$('.rings circle'); this.no = p.$('.mute small'); this.nope = new Spring(0, 300, 15); this.num = p.$('.num'); this.named = p.$('.named'); this.stop = p.stopEl; },
  size(p) { for (const d of this.dev) { const x = d.el.offsetLeft + d.el.offsetWidth / 2; const y = d.el.offsetTop + d.el.offsetHeight / 2; d.r = Math.hypot(x - p.stop.x, y - p.stop.y); d.a = Math.atan2(y - p.stop.y, x - p.stop.x); } const far = Math.max(...this.dev.map((d) => d.r)); this.far = far * 1.08; for (const d of this.dev) d.at = d.find ? 0.86 : lerp(0.2, 0.74, d.r / far); },
  draw(a, dt, still, p) {
    let go = false; let n = 0;
    for (const d of this.dev) {
      const on = still || a > d.at; if (on && !d.mute) n++; if (still) d.s.set(1); else go = d.s.step(dt, on ? 1 : 0) | go; const k = d.s.x; const push = (1 - k) * 0;
      if (d.mute) { const n2 = still || a > d.at + 0.1; if (still) this.nope.set(1); else go = this.nope.step(dt, n2 ? 1 : 0) | go; this.no.style.transform = `scale(${Math.max(0, this.nope.x).toFixed(3)}) rotate(-3deg)`; d.el.style.color = `rgb(4 36 15/${lerp(0.2, 1, clamp(this.nope.x)).toFixed(3)})`; continue; }
      d.el.style.opacity = (d.find ? clamp(k * 1.4) : lerp(0.16, 1, clamp(k))).toFixed(3);
      d.el.style.transform = `translate3d(${px(Math.cos(d.a) * ((k - 1) * 34 + push))}px,${px(Math.sin(d.a) * (k - 1) * 26)}px,0) scale(${(d.find ? 0.4 + 0.6 * k : 0.88 + 0.12 * k).toFixed(3)}) rotate(${(d.find ? -4 * k : (k - 1) * 3).toFixed(2)}deg)`;
    }
    this.rings.forEach((r, i) => { const t = still ? 0.35 + i * 0.27 : a > 0.8 ? range(a, 0.8 + i * 0.03, 1.02 + i * 0.03, ease.linear) : clamp(((a - 0.17) / 0.61) * 1 - i * 0.13); r.setAttribute('cx', px(p.stop.x)); r.setAttribute('cy', px(p.stop.y)); r.setAttribute('r', px(Math.max(0, t * this.far * 1.05))); r.style.opacity = (still ? 1 : hump(t, 0, 0.06, 0.8, 1, ease.linear)).toFixed(3); });
    if (n !== this.n) { this.n = n; this.num.textContent = n; } this.named.style.opacity = clamp(this.dev.find((d) => d.find).s.x).toFixed(3);
    return go;
  },
};

const hand = {
  init(p, ctx) {
    this.tip = p.$('.tip'); this.first = this.tip.textContent;
    this.ob = p.$$('.ob').map((el, i) => ({ el, i, ok: el.querySelector('.ok'), k: new Spring(0, 330, 15), x: new Spring(0, 120, 9.5), y: new Spring(0, 120, 9.5), r: new Spring(0, 130, 8), in: new Spring(1, 110, 13), done: false, drag: null, tip: el.dataset.tip }));
    for (const o of this.ob) {
      const pick = () => { o.done = true; this.said = o; this.tip.textContent = o.tip; o.r.v += (o.i % 2 ? -1 : 1) * 170; if (E.still) this.draw(1, 0, true); ctx.wake(); };
      o.el.addEventListener('click', pick);
      o.el.addEventListener('focus', () => { if (o.el.matches(':focus-visible')) this.tip.textContent = o.tip; });
      if (E.still) continue;
      o.el.addEventListener('pointerdown', (e) => { if (e.button) return; o.drag = { x: e.clientX - o.x.x, y: e.clientY - o.y.x, lx: e.clientX, ly: e.clientY, t: e.timeStamp }; o.el.setPointerCapture(e.pointerId); o.el.style.zIndex = 5; ctx.wake(); });
      o.el.addEventListener('pointermove', (e) => { const d = o.drag; if (!d) return; const t = Math.max(8, e.timeStamp - d.t) / 1000; const vx = (e.clientX - d.lx) / t; const vy = (e.clientY - d.ly) / t; o.x.set(e.clientX - d.x); o.y.set(e.clientY - d.y); o.vx = vx; o.vy = vy; o.r.to = clamp(vx / 60, -16, 16); Object.assign(d, { lx: e.clientX, ly: e.clientY, t: e.timeStamp }); ctx.wake(); });
      const drop = () => { if (!o.drag) return; o.drag = null; o.x.v = clamp(o.vx || 0, -2600, 2600); o.y.v = clamp(o.vy || 0, -2600, 2600); o.vx = o.vy = 0; o.el.style.zIndex = ''; ctx.wake(); };
      o.el.addEventListener('pointerup', drop); o.el.addEventListener('pointercancel', drop);
    }
  },
  size() { for (const o of this.ob) { const [ax, ay] = getComputedStyle(o.el).getPropertyValue('--at').split(' ').map((v) => parseFloat(v) / 100); o.w = o.el.offsetWidth; o.h = o.el.offsetHeight; o.bx = o.el.offsetLeft + o.w * ax; o.by = o.el.offsetTop + o.h * ay; o.ox = o.w * ax; o.oy = o.h * ay; } },
  at: [0.2, 0.8, 0.32, 0.44, 0.56, 0.68], // the clock comes last
  draw(a, dt, still) {
    let go = false; let last = null;
    for (const o of this.ob) {
      const on = still || a > this.at[o.i] || o.done; if (a > this.at[o.i] && (!last || this.at[o.i] > this.at[last.i])) last = o;
      if (still) { o.k.set(1); o.r.set(0); } else {
        const was = o.k.to; go = o.k.step(dt, on ? 1 : 0) | go; if (was !== o.k.to && !o.done) o.r.v += (o.i % 2 ? -1 : 1) * 90;
        if (!o.drag) { go = o.x.step(dt, 0) | go; go = o.y.step(dt, 0) | go; o.r.to = 0; } go = o.r.step(dt, o.r.to) | go; if (o.drag) go = true;
      }
      const from = still ? 0 : 1 - range(a, 0.0 + o.i * 0.018, 0.13 + o.i * 0.018, ease.out);
      o.el.style.transform = `translate3d(${px(o.x.x + from * W * 0.35)}px,${px(o.y.x - from * 40)}px,0) rotate(${(o.r.x + from * 24).toFixed(2)}deg)`;
      o.ok.style.transform = `translate3d(${px(o.ox)}px,${px(o.oy)}px,0) scale(${Math.max(0, o.k.x).toFixed(3)})`; o.ok.style.visibility = o.k.x < 0.02 ? 'hidden' : '';
    }
    const said = last && last !== this.last && !still ? last : null; if (last !== this.last) { this.last = last; if (!this.said) this.tip.textContent = last ? last.tip : this.first; if (said) this.said = null; }
    return go;
  },
  mark(a) { // it goes from thing to thing, and stamps what it has looked at. That is all the stamp says
    let o = null; for (const b of this.ob) if (a < this.at[b.i] && (!o || this.at[b.i] < this.at[o.i])) o = b; if (a < 0.12 || !o) return null;
    return { x: o.bx + o.x.x, y: o.by + o.y.x, size: 48, k: 210, color: '#121916' };
  },
};

/** two tests, one after the other. a: 0 to .5 the infrared that reacts, then the two lights */
const maybe = {
  ir: new Spring(0, 170, 25), torch: new Spring(1, 420, 32), two: new Spring(0, 90, 19), near: new Spring(1, 300, 26), st: new Spring(0, 420, 21),
  init(p) { this.A = p.$('.t-a'); this.B = p.$('.t-b'); this.lit = p.$('.lit'); this.irs = p.$('.t-a .irs'); this.sws = p.$$('.sws span'); this.t = p.$('.t-b .t'); this.l = p.$('.t-b .l'); this.g = p.$$('.t-b .gl'); this.stamp = p.$('.stamp'); },
  draw(a, dt, still) {
    const on = still || a < 0.16 || (a > 0.25 && a < 0.34) || a > 0.43; const two = a > 0.52; const near = still || a < 0.68 || (a > 0.78 && a < 0.88); let go = false;
    if (still) { this.ir.set(1); this.torch.set(0); this.two.set(0); this.near.set(1); this.st.set(1); } else { go = this.torch.step(dt, on ? 1 : 0) | go; go = this.ir.step(dt, on ? 0 : 1) | go; go = this.two.step(dt, two ? 1 : 0) | go; go = this.near.step(dt, near ? 1 : 0) | go; go = this.st.step(dt, a > 0.1 ? 1 : 0) | go; }
    const t = clamp(this.torch.x); this.lit.style.opacity = lerp(0.22, 1, t).toFixed(3); this.irs.style.opacity = clamp(this.ir.x).toFixed(3); this.irs.style.transform = `scale(${lerp(0.5, 1, this.ir.x).toFixed(3)})`;
    this.sws.forEach((s, i) => { const k = i ? 1 - t : t; s.style.opacity = k.toFixed(3); s.style.transform = `translate3d(0,${px((1 - k) * (i ? 60 : -60))}%,0)`; });
    if (!still) { const k = this.two.x; const o = clamp(k); for (const [el, v, d] of [[this.A, 1 - clamp(o * 2), -k], [this.B, clamp(o * 2 - 1), 1 - k]]) { el.style.visibility = v > 0.004 ? '' : 'hidden'; el.style.opacity = v.toFixed(3); el.style.transform = `translate3d(${px(d * W * 0.1)}px,0,0)`; } }
    const n = clamp(this.near.x); this.t.style.opacity = lerp(0.05, 1, n).toFixed(3); this.l.style.opacity = lerp(1, 0.05, n).toFixed(3);
    [n, n, 1 - n].forEach((v, i) => { this.g[i].style.transform = `scale(${v.toFixed(3)})`; });
    const s = this.st.x; this.stamp.style.visibility = s < 0.02 ? 'hidden' : ''; this.stamp.style.opacity = clamp(s * 2); this.stamp.style.transform = `scale(${lerp(2.4, 1, s).toFixed(3)})`;
    return go;
  },
};
const ACTS = [object, room, dark, wifi, hand, maybe];
const FAR = [0.5, 0, 0, 0.32, 0, 0.12]; // how much further than the edge the act travels
const TONE = ['#2E1D00', '#fff', '#2EE592', '#04240F', '#121916', '#FFC24A'];

export default {
  setup(ctx) {
    intro = split(ctx.$('h2'), { mask: true }); dusk = ctx.$$('.dusk img').map((el) => ({ el, s: new Spring(0, 130, 18), x: 0, y: 0 })); introStop = { el: ctx.$('.ft-intro .stop'), x: 0, y: 0, h: 0 }; door = ctx.$('.door'); halves = [...door.children];
    P = ctx.$$('.ft').map((el, i) => {
      const p = { el, i, inn: el.firstElementChild, act: el.querySelector('.act'), txt: el.querySelector('.ft-txt'), stopEl: el.querySelector('.stop'), stop: { x: 0, y: 0, h: 0 }, $: (c) => el.querySelector(c), $$: (c) => [...el.querySelectorAll(c)], do: ACTS[i], shown: null };
      p.word = split(p.$('h3'), { by: 'letter', mask: true }); p.lead = p.txt.lastElementChild; if (i === 0) object.reel = p.$('.reel'); p.do.init(p, ctx); return p;
    });
    wakeImages(ctx.el);
  },
  resize(ctx) {
    W = ctx.vw; H = E.still ? P[0].el.offsetHeight : ctx.lvh; vh = E.still ? H : ctx.vh; S = H * TAN / 2; wide = !matchMedia('(max-width:900px) and (max-aspect-ratio:13/10),(max-aspect-ratio:1/1)').matches;
    ctx.el.style.setProperty('--w', `${W}px`);
    // everything at rest, so that the full stops can be measured
    for (const p of P) { p.el.style.transform = p.inn.style.transform = p.txt.style.transform = 'none'; const b = p.stopEl.getBoundingClientRect(); const o = p.inn.getBoundingClientRect(); p.stop = { x: b.left - o.left + b.width / 2, y: b.top - o.top + b.height / 2, h: b.height }; p.do.size?.(p); }
    const o = ctx.stage.getBoundingClientRect(); const it = ctx.$('.ft-intro'); it.style.transform = 'none'; for (const q of dusk) { const r = q.el.getBoundingClientRect(); q.x = r.left - o.left + r.width / 2; q.y = r.bottom - o.top + Math.min(30, vh * 0.034); }
    const b = introStop.el.getBoundingClientRect(); Object.assign(introStop, { x: b.left - o.left + b.width / 2, y: b.top - o.top + b.height / 2, h: b.height });
  },
  update(prog, ctx) {
    const u = prog * len; let busy = false; let cur = -1; let edge = 0; let k = 0; const top = ctx.stageTop();
    // the opening: the usual suspects in the dark, and the Mark shines its torch on one after the other. Then it sits down as the full stop
    const { come } = ctx; const w0 = range(come, 0.35, 1, ease.linear); if (w0 !== this.w0) { this.w0 = w0; rise(intro, w0); }
    const tour = come * 1.4 + (u / IN) * 5.2; const lamp = Math.floor(tour); if (u < STARTS[0] + WIPE) dusk.forEach((q, i) => { busy = q.s.step(ctx.dt, lamp === i ? 1 : lamp > i ? 0.34 : 0.07) || busy; const k = clamp(q.s.x); if (q.k !== k) { q.k = k; q.el.style.opacity = k.toFixed(3); } });
    P.forEach((p, i) => { const w = range(u, STARTS[i], STARTS[i] + WIPE, ease.linear); if (w > 0) { cur = i; k = w; } });
    const z = ease.inOut(k); edge = lerp(W + S + 2, -S, z);
    P.forEach((p, i) => {
      const on = i === cur || (i === cur - 1 && k < 1); if (p.on !== on) { p.on = on; p.el.style.visibility = on ? 'visible' : 'hidden'; } if (!on) return;
      const mine = i === cur; const a = clamp((u - STARTS[i] - WIPE * 0.55) / (ACT[i] + WIPE * 0.45)); const out = mine ? 0 : z;
      slab(p.el, p.inn, mine ? edge : -S, 0);
      p.act.style.transform = `translate3d(${px(mine ? (1 - z) * W * FAR[i] : -out * W * (i === 1 ? 0 : 0.3))}px,0,0)`; p.txt.style.transform = `translate3d(${px(mine ? (1 - z) * W * 0.3 : -out * W * 0.18)}px,0,0)`;
      const said = mine ? range(k, 0.5, 1.0, ease.linear) : 1; if (said !== p.said) { p.said = said; rise(p.word, said); p.lead.style.opacity = range(said, 0.45, 1).toFixed(3); }
      if (p.do.draw(a, ctx.dt, false, p)) busy = true; p.a = a;
    });
    const iw = cur === 0 && k < 1 ? -z * W * 0.18 : cur < 0 ? 0 : null; if (iw !== null && iw !== this.iw) { this.iw = iw; ctx.$('.ft-intro').style.transform = `translate3d(${px(iw)}px,0,0)`; }

    // the Mark: big, in the edge, while the worlds change; the full stop of the word in between
    const big = hump(k, 0.02, 0.4, 0.62, 0.98); const go = cur >= 0 && k > 0 && k < 1; door.style.visibility = go ? 'visible' : 'hidden';
    if (go) {
      const y = lerp(vh * 0.86, vh * 0.3, z); const size = Math.min(W * 0.52, vh * 0.34) * big; const slide = hump(k, 0.2, 0.5, 0.5, 0.82) * 16;
      door.style.transform = `translate3d(${px(edge + (H / 2 - y) * TAN)}px,${px(y)}px,0) scale(${(size / 320).toFixed(4)})`;
      const old = cur ? BG[cur - 1] : BG[6]; if (this.pair !== cur) { this.pair = cur; halves[0].style.color = BG[cur] === old ? '#2EE592' : BG[cur]; halves[1].style.color = old; }
      halves[0].setAttribute('transform', `translate(${(0.4243 * slide).toFixed(2)} ${(-0.9055 * slide).toFixed(2)})`); halves[1].setAttribute('transform', `translate(${(-0.4243 * slide).toFixed(2)} ${(0.9055 * slide).toFixed(2)})`);
    }
    const from = cur < 0 || k < 0.12 ? (cur <= 0 ? null : P[cur - 1]) : P[cur]; const settled = cur < 0 || k < 0.12 || k > 0.88;
    if (cur < 0 || (cur === 0 && k < 0.12)) { const q = dusk[lamp]; introStop.el.classList.toggle('on', !!q); if (q) ctx.mark({ x: q.x, y: q.y + top, size: 30, color: 'var(--green)', k: 200, mood: 'calm', turn: -25 }); else ctx.mark({ x: introStop.x, y: introStop.y + top, size: introStop.h, color: 'var(--green)', k: 170 }); }
    else if (!settled) ctx.mark({ x: P[cur].stop.x, y: P[cur].stop.y + top, size: 0, color: TONE[cur], k: 400 });
    else { const p = from; const m = p.i === 4 && p === P[cur] ? hand.mark(p.a) : null; p.stopEl.classList.toggle('on', !!m); if (m) ctx.mark({ ...m, y: m.y + top }); else ctx.mark({ x: p.stop.x, y: p.stop.y + top, size: p.stop.h, color: TONE[p.i], k: 170 }); }
    ctx.word(cur >= 0 && k > 0.5 ? P[cur].el.dataset.w : cur > 0 ? P[cur - 1].el.dataset.w : null, cur === 0 && P[0].a > 0.79 ? 'var(--orange)' : '');
    return busy;
  },
  still() { for (const p of P) { p.do.draw(1, 0.016, true, p); p.stopEl.classList.add('on'); } },
};
const BG = ['#FFC24A', '#2d4a3d', '#050807', '#2EE592', '#FBFCFA', '#050807', '#050807'];
