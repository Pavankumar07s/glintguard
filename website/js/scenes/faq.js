// 10. Fair questions. The Mark sits in for the plus of the one you opened, and shakes its head when the answer is no.
import { split, rise, range, ease, clamp, E } from '../engine.js';

let words; let rows; let title; let at; let open = null;

export default {
  setup(ctx) {
    rows = ctx.$$('details'); title = ctx.$('h2'); if (ctx.still) { ctx.$('.stop').classList.add('on'); return; }
    words = split(title, { mask: true }); open = rows.find((d) => d.open) || null;
    rows.forEach((d) => d.addEventListener('toggle', () => {
      if (d.open) { open = d; at.i = -1; if ('no' in d.dataset) for (const [t, v] of [[260, 620], [430, -1150], [600, 1050], [770, -520]]) setTimeout(() => { E.mark.r.v += v; ctx.wake(); }, t); else setTimeout(() => { E.mark.blink(); ctx.wake(); }, 320); } else if (open === d) open = null;
      const t0 = performance.now(); const follow = () => { if (open) this.find(ctx); else at.tall = ctx.el.offsetHeight; ctx.wake(); if (performance.now() - t0 < 700) requestAnimationFrame(follow); }; follow(); // while the rows make room
    }));
  },
  /** where the plus of the open question is, inside the section */
  find(ctx) { const b = open.querySelector('.plus').getBoundingClientRect(); const o = ctx.el.getBoundingClientRect(); at.x = b.left + b.width / 2; at.y = b.top - o.top + b.height / 2; at.tall = o.height; },
  resize(ctx) {
    if (ctx.still) return; title.style.position = 'relative'; title.style.top = '0'; const o = ctx.el.getBoundingClientRect(); const s = ctx.$('.stop').getBoundingClientRect(); const t = title.getBoundingClientRect(); title.style.position = title.style.top = '';
    const cs = getComputedStyle(title); at = { sx: s.left + s.width / 2, sy: s.top - o.top + s.height / 2, h: s.height, ty: t.top - o.top, th: t.height, stick: cs.position === 'sticky' ? parseFloat(cs.top) : null, x: 0, y: 0, tall: o.height }; if (open) this.find(ctx);
  },
  update(p, ctx) {
    const top = ctx.stageTop(); const { come } = ctx; const t = range(come, 0.3, 0.8, ease.linear); if (t !== this.t) { this.t = t; rise(words, t); }
    rows.forEach((d, i) => { const k = range(come, 0.34 + i * 0.055, 0.72 + i * 0.055, ease.out); if (d.k === k) return; d.k = k; d.style.setProperty('--in', k.toFixed(4)); const s = d.firstElementChild; s.style.transform = k < 1 ? `translate3d(0,${((1 - k) * 44).toFixed(1)}px,0)` : ''; s.style.opacity = clamp(k * 1.5).toFixed(3); });
    const shift = at.stick === null ? 0 : clamp(at.stick - (top + at.ty), 0, Math.max(0, at.tall - at.ty - at.th - 120)); const y = open ? at.y + top : at.sy + top + shift; const seen = come > 0.62 && y > 84 && y < ctx.vh;
    if (seen) ctx.mark(open ? { x: at.x, y, size: 40, color: '#121916', k: 260 } : { x: at.sx, y, size: at.h, color: '#121916', k: 200 });
    ctx.$('.stop').classList.toggle('on', !!open); ctx.word(open?.dataset.w ?? null); return false;
  },
};
