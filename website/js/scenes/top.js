// 1. You arrive. The Mark opens onto a dark room; your cursor or finger is the torch.
import { split, rise, clamp, range, ease, Spring, E } from '../engine.js';
import { night } from './night.js';
import { count, startCount } from './top-count.js';

const SAY = 'There it is. In the alarm clock.';
const root = document.documentElement;
let words; let t = -1; let cuts; let line; let part; let ready = false; let cueB; let told = false; let loaded = 0;

function finish() { // the opening is over (or was skipped)
  root.classList.remove('intro'); root.classList.add('opened'); t = 9; night.open = 1; startCount();
}

export default {
  setup(ctx) {
    words = split(ctx.$('h1'), { mask: true }); cueB = ctx.$('.cue-b'); count(ctx.$('.top-count strong'), ctx.still);
    if (ctx.still) return;
    night.mount().then(() => { ready = true; ctx.wake(); }).catch(() => { ready = told = true; ctx.el.classList.add('found'); cueB.textContent = SAY; ctx.wake(); });
    for (const i of [1, 2]) night.ready.then(() => night.room.want(i)).catch(() => {});
    ctx.$('[data-show]').addEventListener('click', () => { if (told) scrollTo({ top: ctx.walkTop() + E.scenes[1].track * 0.13, behavior: 'smooth' }); else { night.forced = true; ctx.wake(); } });
    // the light goes back to the hand as soon as it really moves
    addEventListener('pointermove', (e) => { if (night.forced && Math.abs(e.movementX) + Math.abs(e.movementY) > 6) night.forced = false; }, { passive: true });
    if (root.classList.contains('intro')) {
      root.classList.add('ready'); t = 0; night.open = 0; loaded = 0;
      cuts = [...document.querySelectorAll('.intro-cut b')]; line = document.querySelector('.intro-cut i'); part = new Spring(0, 26, 9.4); rise(words, 0);
      const skip = () => { if (t < 1.3) t = 1.3; }; addEventListener('wheel', skip, { once: true, passive: true }); addEventListener('touchmove', skip, { once: true, passive: true }); addEventListener('keydown', skip, { once: true });
    } else finish();
  },
  resize() { if (!E.still) night.resize(); },
  enter() { night.show(true); },
  update(p, ctx) {
    const h = clamp(E.y / E.lvh); let go = false;

    // --- the opening
    if (E.y > E.vh * 0.25 && t < 9) finish();
    if (root.classList.contains('intro')) {
      go = true; t += E.dt; if (t > 1.3 && !ready && loaded < 2.4) { t = 1.3; loaded += E.dt; }
      line.style.transform = `rotate(25.1deg) scaleY(${range(t, 0.72, 1.25, ease.inOutQuint).toFixed(4)})`; line.style.opacity = (1 - range(t, 1.4, 1.7)).toFixed(3);
      const far = Math.hypot(E.vw, E.lvh) * 0.62; const o = part.step(E.dt, t > 1.32 ? 1 : 0) ? part.x : part.x; night.open = o;
      cuts[0].style.transform = `rotate(25.1deg) translateX(calc(-100% - ${(o * far).toFixed(1)}px))`; cuts[1].style.transform = `rotate(25.1deg) translateX(${(o * far).toFixed(1)}px)`;
      if (t > 1.9) startCount(); if (o > 0.985) finish();
    }
    const said = t >= 9 ? 1 : range(t, 1.55, 2.55, ease.linear); if (this.said !== said) { this.said = said; rise(words, said); ctx.el.style.setProperty('--said', range(said, 0.35, 1).toFixed(3)); }

    const off = 1 - range(h, 0.22, 0.46); if (this.off !== off) { this.off = off; ctx.$('.top-side').style.opacity = off < 1 ? off.toFixed(3) : ''; } // small words step aside before they cross the clock

    // --- the room and the light. From the moment the walk begins, walk.js draws the same shot
    if (E.y <= ctx.walkTop()) go = night.frame(h, 0) || go;

    // --- found
    if (night.found && !told) { told = true; ctx.el.classList.add('found'); cueB.textContent = SAY; ctx.$('[data-show]').textContent = 'Walk over'; }
    ctx.word(night.found && night.near > 0.3 ? 'There it is' : null, night.found ? 'var(--orange)' : '');

    // --- the Mark: opens the room, becomes the full stop, then marks the find
    const dot = ctx.$('.stop'); let away = false;
    if (t < 1.5) ctx.mark({ x: E.vw / 2, y: E.vh / 2, size: t < 0.08 ? 0 : Math.min(180, E.vw * 0.36), open: t < 0.35 ? 1.4 : t > 1.28 ? 0.5 : 0, mood: 'calm', k: 170 });
    else if (night.found && night.lens && night.room.ok) { away = true; ctx.mark(findMark()); }
    else ctx.mark({ el: dot, size: 'fit', color: 'var(--green)', k: 90 });
    dot.classList.toggle('on', away || t >= 9 && !night.room?.ok);
    return go;
  },
  still(ctx) { ctx.el.classList.add('found'); cueB.textContent = SAY; },
};

/** where the Mark sits while it marks the clock: on the ring, upper right */
export function findMark() {
  const L = night.lens; const r = night.ringR; const s = clamp(r * 0.5, 34, 58);
  return { x: L.x + r * 0.76, y: L.y - r * 0.76, size: s, color: 'var(--orange)', k: 190 };
}
