// 2. Scrolling walks you to the clock. Torch off: just a clock. Torch on: it looks back. Then in, through the lens.
import { split, rise, range, ease, E } from '../engine.js';
import { night, DARK, LIT } from './night.js';
import { findMark } from './top.js';

// when each line comes and goes, in progress of the walk
const WHEN = [[0.04, 0.12, 0.17, 0.22], [0.23, 0.31, 0.375, 0.42], [0.485, 0.53, 0.61, 0.637], [0.64, 0.675, 0.73, 0.77]];
let beats; let stops;

export default {
  async setup(ctx) {
    beats = ctx.$$('.beat').map((el) => ({ el, i: split(el, { mask: true }), at: -1 }));
    stops = ctx.$$('.stop');
    if (ctx.still) return;
    beats.forEach((b) => rise(b.i, 0));
    // the first screen stays light: the other steps come with the first scroll, or when nobody has moved for a while
    night.mount(); const go = () => { clearTimeout(late); removeEventListener('scroll', go); night.ready.then(() => night.rest()).catch((e) => { if (night.room.ok) console.warn('walk pictures', e); }); };
    const late = setTimeout(go, 12000); if (E.ty > 1) go(); else addEventListener('scroll', go, { passive: true });
  },
  resize() { if (!E.still) night.resize(); },
  enter() { this.over = null; night.show(true); },
  leave(ctx) { if (E.y > ctx.walkTop()) night.show(false); },
  update(p, ctx) {
    const over = p > 0.965; if (over !== this.over) { this.over = over; night.show(!over); } if (over) return false; // the next scene covers it all
    let go = false; if (E.y > ctx.walkTop()) { night.found = true; go = night.frame(1, p); }
    if (!night.room?.ok) { night.fallback(p); stops.forEach((o) => o.classList.add('on')); }
    beats.forEach((b, n) => {
      const w = WHEN[n]; const t = range(p, w[0], w[1], ease.linear) + range(p, w[2], w[3], ease.linear);
      if (t !== b.at) { b.at = t; b.el.style.visibility = t <= 0 || t >= 2 ? 'hidden' : ''; rise(b.i, t); }
    });
    ctx.word(p > DARK && p < LIT ? 'Light off' : p >= LIT && p < 0.8 ? 'Light on' : p >= 0.8 ? 'Going in' : null, p < 0.885 ? 'var(--orange)' : '');

    // the Mark rides on the ring, falls asleep as a full stop when the light goes, wakes as the next one, and in the end is the way in
    if (night.lens) {
      const L = night.lens; const S = night.iris0();
      const at = (n) => ({ el: stops[n], size: 'fit', k: 150 });
      if (p < DARK) ctx.mark(findMark());
      else if (p < LIT + 0.01) ctx.mark({ ...at(0), mood: 'sleep', color: '#8b9a93' });
      else if (p < 0.752) ctx.mark({ ...at(1), color: 'var(--orange)' });
      else if (p < 0.875) ctx.mark({ x: L.x + S * 0.02, y: L.y, size: S, color: 'var(--green)', mood: 'calm', turn: 0, open: range(p, 0.765, 0.8) * (1 - range(p, 0.82, 0.865)) * 0.8, k: 150 });
      else ctx.mark({ x: L.x + S * 0.02, y: L.y, size: 0, color: 'var(--green)', mood: 'calm', snap: true });
    }
    return go;
  },
};
