// 8. If you find one. The page goes quiet: slow fades, no bounce, the Mark sits still, and help stays on screen the whole time.
import { range, hump, ease, lerp, clamp, Spring, wakeImages, E } from '../engine.js';

const LEN = 6.8; // in screens, like --len
const px = (n) => n.toFixed(1);
let fd; let bars; let photo; let ph; let box; let li; let pnl; let ticks; let num; let paper; let help; let slide = 0; let pick = 'safe'; let dots = []; let last = {}; let count = -1; let rep;
const show = { safe: new Spring(1, 90, 19.5), leave: new Spring(0, 90, 19.5), steps: new Spring(0, 90, 19.5) }; // damping ratio 1

const fade = (el, k, dy = 0) => { const v = k > 0.003; el.style.visibility = v ? '' : 'hidden'; if (!v) return; el.style.opacity = k.toFixed(3); el.style.transform = dy ? `translate3d(0,${px(dy)}px,0)` : 'none'; };
const soft = (el, u, a, b, c, d) => { const i = range(u, a, b); const o = range(u, c, d); fade(el, i * (1 - o), (1 - i) * 18 - o * 10); };

function talk(ctx) {
  const d = ctx.$('.msg'); const text = d.querySelector('#msg-t'); const langs = [...d.querySelectorAll('[data-t]')];
  ctx.$$('[data-say]').forEach((b) => b.addEventListener('click', () => { d.showModal(); }));
  d.querySelector('.x').addEventListener('click', () => d.close());
  langs.forEach((b) => b.addEventListener('click', () => { text.textContent = b.dataset.t; text.lang = b.lang; langs.forEach((o) => o.setAttribute('aria-pressed', o === b)); }));
  ctx.$$('[data-go]').forEach((b) => b.addEventListener('click', () => {
    pick = b.dataset.go; ctx.el.classList.remove('go-leave', 'go-steps'); ctx.el.classList.add(`go-${pick}`); ctx.wake();
    const next = ctx.$(`.p-${pick} .main`); if (next) setTimeout(() => next.focus({ preventScroll: true }), 60);
  }));
}

export default {
  setup(ctx) {
    fd = [1, 2, 3, 4, 5, 6].map((n) => ctx.$(`.fd-${n}`)); photo = ctx.$('.fd-photo'); box = ctx.$('.fd-ph'); ph = ctx.$('.phone'); li = ctx.$$('ol li'); ticks = ctx.$$('.p-steps li'); num = ctx.$('.p-steps .num'); paper = ctx.$('.fd-paper'); help = ctx.$('.fd-help'); rep = ctx.$('.rep');
    pnl = { safe: ctx.$('.p-safe'), leave: ctx.$('.p-leave'), steps: ctx.$('.p-steps') };
    const w = ctx.$('.wave'); for (let i = 0; i < 130; i++) w.append(document.createElement('i')); bars = [...w.children];
    talk(ctx); wakeImages(ctx.el);
  },
  resize(ctx) {
    if (E.still) return;
    for (const el of [...fd, ph, box]) el.style.transform = 'none';
    const o = ctx.stage.getBoundingClientRect(); const at = (el) => { const b = el.getBoundingClientRect(); return { x: b.left - o.left, y: b.top - o.top, w: b.width, h: b.height }; };
    const b = at(box); const p = at(ph); slide = Math.max(0, p.h - b.h); // upright phones show the lower half first, the top of the report later
    dots = li.map((l) => { const h = at(l.firstElementChild); return h.y + parseFloat(getComputedStyle(l.firstElementChild).lineHeight) / 2; }); last = { x: at(li[0]).x };
    const n = Math.floor((ctx.vw - parseFloat(getComputedStyle(fd[1]).left) * 2) / (bars[1].offsetLeft - bars[0].offsetLeft)); bars.forEach((e, i) => { e.style.display = i < n ? '' : 'none'; });
  },
  update(p, ctx) {
    const u = p * LEN; let go = false; const top = ctx.stageTop();
    const { come } = ctx; // it is already there when the scene arrives; and it is gone when the numbers come up from below
    const end = 1 - range(u, 6.42, 6.6);

    // 1. the clock again, and four words
    const i1 = range(come, 0.45, 1); fade(fd[0], i1 * (1 - range(u, 0.55, 0.85)));
    fade(photo, i1 * (1 - range(u, 0.7, 1.5) * 0.72) * (1 - range(u, 1.7, 2.1)));

    // 2. the sound goes flat
    soft(fd[1], u, 0.85, 1.15, 1.75, 1.95);
    if (u > 0.8 && u < 2) { const loud = 1 - range(u, 1.0, 1.5); bars.forEach((b, i) => { const v = Math.abs(Math.sin(i * 0.71) * Math.sin(i * 0.23 + 1.2) + 0.35 * Math.sin(i * 1.9)); b.style.transform = `scaleY(${(0.03 + 0.9 * v * loud).toFixed(3)})`; }); }

    // 3. first of all
    soft(fd[2], u, 1.95, 2.25, 3.05, 3.25);
    const inPhone = range(u, 2.0, 2.4); const steps = u > 3.15;
    // 4. what to do now, one at a time
    soft(fd[3], u, 3.2, 3.4, 4.65, 4.85);
    let now = -1; li.forEach((l, i) => { const k = range(u, 3.35 + i * 0.22, 3.53 + i * 0.22); if (u > 3.32 + i * 0.22) now = i; l.style.opacity = lerp(0.3, 1, k).toFixed(3); });
    const done = u > 4.5 ? 5 : clamp(now, 0, 5); if (done !== count) { count = done; ticks.forEach((t, i) => t.classList.toggle('done', i < done)); num.textContent = done; }
    // 5. the report, which then becomes the page
    soft(fd[4], u, 4.85, 5.05, 5.45, 5.6);
    const paged = range(u, 4.72, 4.95); const grow = range(u, 5.5, 5.85); const small = slide > 1; // on upright phones the list has the window to itself
    fade(box, inPhone * (small ? 1 - hump(u, 3.05, 3.2, 4.72, 4.9) - range(u, 5.9, 6.02) : end), (1 - inPhone) * 26); ph.style.transform = `translate3d(0,${px(slide * range(u, 4.3, 4.6))}px,0)`;
    fade(rep, paged);
    for (const n of ['safe', 'leave', 'steps']) { const on = steps ? n === 'steps' : n === pick; go = show[n].step(ctx.dt, on ? 1 : 0) || go; const k = clamp(show[n].x); fade(pnl[n], k * k, (1 - k) * 14); }
    if (paged > 0.5) { pnl.steps.style.visibility = 'hidden'; }
    // the night turns into paper around it. The report stays readable the whole time, and help keeps its own dark strip until the page is white
    fade(paper, grow);
    ctx.el.classList.toggle('strip', u > 5.2 && grow < 1); ctx.el.classList.toggle('on-paper', grow >= 1);
    const i6 = range(u, 5.95, 6.15); fade(fd[5], i6 * end, (1 - i6) * 14 - (1 - end) * 30); fade(help, 1 - range(u, 6.28, 6.41));

    // the Mark only keeps you company
    const calm = { mood: 'calm', k: 42 };
    if (u < 0.7) { if (come > 0.8) ctx.mark({ ...calm, el: '.fd-1 .stop', size: 'fit', color: '#fff' }); }
    else if (u > 3.34 && u < 4.7 && now >= 0) ctx.mark({ ...calm, x: last.x - (small ? 21 : 30), y: dots[now] + top, size: small ? 18 : 24, color: '#fff' });
    else if (u > 6.05 && u < 6.5) ctx.mark({ ...calm, el: '.fd-6 .stop', size: 'fit', color: '#121916' });
    ctx.word(null, '#fff');
    return go;
  },
  still(ctx) { ctx.$$('.stop').forEach((s) => s.classList.add('on')); },
};
