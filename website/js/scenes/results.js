// 9. What we measured, counted out loud: four of five lenses, false alarms that fall away, a phone in flight. Then what it can't do.
import { split, rise, range, ease, lerp, clamp, Spring, wakeImages, E } from '../engine.js';

const LEN = 6; const TAN = Math.tan((25.1 * Math.PI) / 180); // in screens, like --len; the lean of the Mark's cut
const N = 38; const KEEP = 10; // four scans: 9.5 false alarms each with a plain torch, 2.5 each with GlintGuard
const ANSWER = [0.12, 0.28, 0.44, 0.62, 1.0]; const MISS = 3; // when the light reaches each lens. One doesn't answer
const FALL = [1.92, 2.58]; const FLY = [3.92, 4.4]; const LIST = 4.66; const STEP = 0.25;
const INK = '#121916';
const px = (n) => n.toFixed(1); const spr = (k, c, x = 0) => new Spring(x, k, c);

let h2; let ln; let miss; let fakes; let rs; let nums; let leads; let jet; let phone; let cant; let inn; let say; let li; let prop; let W; let H; let vh; let S; let tall; let D; let R; let sim; let pw; let phh; let gap; let stops; let at;
const lit = Array.from({ length: 5 }, () => spr(260, 13)); const rollB = spr(130, 17, 9); const oops = spr(300, 18); const reel = spr(240, 28); const act = Array.from({ length: 6 }, () => spr(150, 19));
const rnd = (i) => { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };

/** a digit that rolls like an old counter */
function roller(el) { const v = el.textContent; el.textContent = ''; el.setAttribute('aria-hidden', 'true'); el.insertAdjacentHTML('beforebegin', `<span class="sr">${v}</span>`); return Array.from({ length: 10 }, (_, i) => { const s = document.createElement('s'); s.textContent = i; el.append(s); return s; }); }
const roll = (d, x) => d.forEach((s, i) => { const k = i - x; s.style.visibility = Math.abs(k) > 0.98 ? 'hidden' : ''; s.style.transform = `translate3d(0,${(k * 104).toFixed(2)}%,0)`; });

/** The fall is worked out once, then played by the scroll: 28 of 38 let go, bounce off the number, and are gone. */
function simulate(boxes) {
  const cols = tall ? 7 : 13; const rows = Math.ceil(N / cols); const x0 = W * 0.045 + R; const x1 = W * 0.955 - R; const y0 = tall ? vh * 0.13 : vh * 0.145; const y1 = tall ? vh * 0.5 : vh * 0.44;
  const b = []; for (let i = 0; i < N; i++) {
    const r = Math.floor(i / cols); const c = i % cols; const inRow = r === rows - 1 ? N - cols * (rows - 1) : cols; const w = (x1 - x0) / (cols - 1);
    b.push({ x: x0 + (c + (cols - inRow) / 2 + (r % 2 ? 0.22 : -0.1)) * w + (rnd(i) - 0.5) * w * 0.3, y: lerp(y0, y1, r / (rows - 1)) + (rnd(i + 50) - 0.5) * ((y1 - y0) / rows) * 0.7, vx: 0, vy: 0, a: (rnd(i + 90) - 0.5) * 36, go: -1 });
  }
  const order = b.map((_, i) => i).sort((p, q) => rnd(p + 200) - rnd(q + 200)); order.slice(KEEP).forEach((i, n) => { b[i].go = Math.floor(n * 5.6); });
  const F = 250; const out = new Float32Array(F * N * 3); const dt = 1 / 60; const g = vh * 2.3;
  for (let f = 0; f < F; f++) {
    for (const o of b) {
      if (o.go < 0 || f < o.go) continue; if (f === o.go) { o.vx = (rnd(o.go) - 0.5) * vh * 0.5; o.vy = -vh * 0.16; }
      o.vy += g * dt; o.x += o.vx * dt; o.y += o.vy * dt; o.a += (o.vx / R) * dt * 57;
      for (const k of boxes) {
        const nx = clamp(o.x, k.x0, k.x1); const ny = clamp(o.y, k.y0, k.y1); let dx = o.x - nx; let dy = o.y - ny; let d = Math.hypot(dx, dy); if (d >= R) continue;
        if (d < 0.01) { dx = 0; dy = -1; d = 1; o.y = k.y0; } else { dx /= d; dy /= d; }
        o.x = nx + dx * R; o.y = ny + dy * R; const vn = o.vx * dx + o.vy * dy; if (vn < 0) { o.vx -= 1.56 * vn * dx; o.vy -= 1.56 * vn * dy; if (Math.abs(o.vx) < vh * 0.05) o.vx += (rnd(f) - 0.35) * vh * 0.24; }
      }
      for (const q of b) { if (q === o || q.go < 0 || f < q.go || q.y > H + R) continue; const dx = o.x - q.x; const dy = o.y - q.y; const d = Math.hypot(dx, dy); if (d >= 2 * R || d < 0.01) continue; const ux = dx / d; const uy = dy / d; const m = (2 * R - d) / 2; o.x += ux * m; o.y += uy * m; q.x -= ux * m; q.y -= uy * m; const v = (o.vx - q.vx) * ux + (o.vy - q.vy) * uy; if (v < 0) { o.vx -= v * 0.8 * ux; o.vy -= v * 0.8 * uy; q.vx += v * 0.8 * ux; q.vy += v * 0.8 * uy; } }
    }
    b.forEach((o, i) => { out[(f * N + i) * 3] = o.x; out[(f * N + i) * 3 + 1] = o.y; out[(f * N + i) * 3 + 2] = o.a; });
  }
  return { F, out, go: b.map((o) => o.go) };
}

export default {
  setup(ctx) {
    wakeImages(ctx.el); if (ctx.still) { ctx.$$('.stop').forEach((s) => s.classList.add('on')); return; }
    h2 = split(ctx.$('h2'), { mask: true }); ln = ctx.$$('.ln').map((el) => ({ el, dim: el.children[0], gl: el.children[1], ring: el.children[2] })); miss = ctx.$('.miss');
    const f = ctx.$('.fakes'); f.innerHTML = '<i>!</i>'.repeat(N); fakes = [...f.children]; rs = ['a', 'b', 'c'].map((n) => { const e = ctx.$(`.rs-${n}`); e.big = e.querySelector('.big'); return e; });
    nums = [...ctx.$$('.roll')].map((el) => roller(el)); leads = [ctx.$('.rs-a .lead'), ctx.$('.b0'), ctx.$('.b1'), ...ctx.$$('.rs-c .lead')]; roll(nums[0], 4); // never a smaller number on the way: only the lenses count along
    prop = Object.fromEntries(['sun', 'net', 'eye', 'ph', 'gl', 'day', 'mic', 'none', 'pane'].map((n) => [n, ctx.$(`.prop .${n}`)])); prop.r = [...prop.net.children];
    jet = ctx.$('.jet'); phone = jet.firstElementChild; cant = ctx.$('.cant'); inn = ctx.$('.cant-in'); say = split(ctx.$('.cant h3'), { mask: true }); li = ctx.$$('.cant li'); stops = ctx.$$('.stop');
  },
  resize(ctx) {
    if (ctx.still) return; W = ctx.vw; H = ctx.lvh; vh = ctx.vh; S = (H * TAN) / 2; tall = matchMedia('(max-aspect-ratio:1/1)').matches; ctx.el.style.setProperty('--w', `${W}px`);
    for (const e of [...rs, cant, inn, ...li]) e.style.transform = 'none'; at = { shown: [] };
    D = ln[0].el.offsetWidth; const foot = rs[0].offsetTop; const head = ctx.$('h2').offsetTop + ctx.$('h2').offsetHeight;
    if (tall) { const y = [0.28, vh < 700 ? 0.62 : 0.68].map((k) => lerp(head, foot, k) - D / 2 + (k - 0.5) * D * 0.1); const g = (W - 3 * D) / 4; at.l = [0, 1, 2, 3, 4].map((i) => (i < 3 ? { x: g + i * (D + g), y: y[0] } : { x: W / 2 - D - g / 2 + (i - 3) * (D + g), y: y[1] })); } else { const m = ctx.$('h2').offsetLeft; const g = (W - 2 * m - 5 * D) / 4; const y = lerp(head, foot, 0.44) - D / 2; at.l = [0, 1, 2, 3, 4].map((i) => ({ x: m + i * (D + g), y })); }
    R = Math.min(tall ? W * 0.05 : W * 0.0225, vh * 0.042); ctx.el.style.setProperty('--b', `${2 * R}px`);
    const o = ctx.stage.getBoundingClientRect(); const box = (el) => { const b = el.getBoundingClientRect(); return { x: b.left - o.left, y: b.top - o.top, w: b.width, h: b.height }; };
    const n = box(rs[1].firstElementChild); const fs = parseFloat(getComputedStyle(rs[1].firstElementChild).fontSize); const top = n.y + n.h / 2 - fs * 0.35; const bot = top + fs * 0.7; const dig = box(ctx.$('.rs-b .roll')); const dot = box(ctx.$('.rs-b .stop'));
    sim = simulate([{ x0: dig.x + fs * 0.08, x1: dig.x + dig.w - fs * 0.08, y0: top + fs * 0.04, y1: bot + H }, { x0: dot.x + dot.w + fs * 0.06, x1: dot.x + dot.w + fs * 0.56, y0: top, y1: bot + H }]);
    pw = phone.offsetWidth; phh = phone.offsetHeight; at.c = tall ? { x: W * 0.5, y: lerp(ctx.$('h2').offsetTop, rs[2].offsetTop, 0.45) } : { x: W * 0.82, y: vh * 0.5 };
    gap = Math.min(90, vh * 0.1);
    at.s = li.map((l) => { const b = box(l.querySelector('.stop')); return { x: b.x + b.w / 2, y: b.y + b.h / 2, h: b.h }; });
  },
  update(p, ctx) {
    const u = p * LEN; const dt = ctx.dt; let go = false; const top = ctx.stageTop(); const { come } = ctx;
    const set = (el, k, f) => { if (el.k === k) return; el.k = k; f(k); };
    const show = (i, t) => set(rs[i], t, () => { const o = clamp(t) * (1 - clamp(t - 1)); rs[i].style.visibility = o > 0.002 ? '' : 'hidden'; const b = rs[i].big; b.style.transform = `translate3d(0,${((t > 1 ? 1 - t : 1 - t) * 22).toFixed(2)}%,0)`; b.style.opacity = clamp(o * 1.5).toFixed(3); });
    const text = (el, k) => set(el, k, () => { el.style.opacity = k.toFixed(3); el.style.transform = `translate3d(0,${px((1 - k) * 22)}px,0)`; });

    // --- 4 of 5: the Mark goes from lens to lens with the light. One stays dark
    const tH = range(come, 0.16, 0.52, ease.linear) + range(u, 1.18, 1.42, ease.linear); set(h2, tH, () => rise(h2, tH));
    const away = range(u, 1.2, 1.62, ease.in); const n = ANSWER.filter((t, i) => i !== MISS && u > t).length;
    let L = null; for (let i = 0; i < 5; i++) if (u > ANSWER[i] - 0.13) L = i;
    ln.forEach((l, i) => {
      const q = at.l[i]; const k = 1 - range(come, 0.3 + i * 0.06, 0.7 + i * 0.06, ease.out); const d = -away * (W + D * 2) * (1 + i * 0.02) + k * W * 0.7; const on = away < 1 && k < 1; l.el.style.visibility = on ? '' : 'hidden'; if (!on) return;
      go = lit[i].step(dt, i !== MISS && u > ANSWER[i] ? 1 : 0) | go; const s = lit[i].x; const near = L === i ? 1 : 0; l.near = l.near ?? spr(90, 19); go = l.near.step(dt, near || s > 0.4 ? 1 : 0) | go;
      l.el.style.transform = `translate3d(${px(q.x + d)}px,${px(q.y)}px,0) rotate(${((d / (D / 2)) * 57.3).toFixed(1)}deg)`; l.dim.style.opacity = lerp(0.62, 0, clamp(l.near.x)).toFixed(3);
      l.gl.style.transform = `scale(${Math.max(0, s).toFixed(3)})`; l.ring.style.transform = `scale(${(s < 0.01 ? 0 : lerp(1.5, 1, s)).toFixed(3)})`; l.ring.style.opacity = clamp(s * 1.6).toFixed(3);
    });
    go = oops.step(dt, u > ANSWER[MISS] + 0.14 && u < 1.2 ? 1 : 0) | go; const w = oops.x; miss.style.visibility = w < 0.02 ? 'hidden' : 'visible'; miss.style.opacity = clamp(w * 1.6).toFixed(3);
    { const q = at.l[MISS]; miss.style.transform = `translate3d(${px(q.x + D / 2)}px,${px(q.y + D * 1.09)}px,0) translateX(-50%) scale(${Math.max(0.01, lerp(0.6, 1, w)).toFixed(3)}) rotate(${((1 - w) * 10).toFixed(1)}deg)`; }
    show(0, range(come, 0.5, 0.9) + range(u, 1.2, 1.42)); text(leads[0], range(come, 0.7, 1) * (1 - range(u, 1.18, 1.32)));

    // --- false alarms: 38 marks, 28 of them let go
    const f = clamp((u - FALL[0]) / (FALL[1] - FALL[0])) * (sim.F - 1); const f0 = Math.floor(f); const f1 = Math.min(sim.F - 1, f0 + 1); const fr = f - f0; let gone = 0; const lift = range(u, 3.02, 3.3, ease.in);
    fakes.forEach((e, i) => {
      if (sim.go[i] >= 0 && f > sim.go[i]) gone++; const t = 1.42 + rnd(i + 300) * 0.3; const k = range(u, t, t + 0.1, ease.back) * (sim.go[i] < 0 ? 1 : 1 - range(u, 2.56, 2.66)); const a = (f0 * N + i) * 3; const b = (f1 * N + i) * 3; const y = lerp(sim.out[a + 1], sim.out[b + 1], fr) - (sim.go[i] < 0 ? lift * vh * (0.9 + rnd(i) * 0.5) : 0);
      const on = k > 0 && y > -R * 2 && y < H + R * 2; if (e.on !== on) { e.on = on; e.style.visibility = on ? 'visible' : 'hidden'; }
      if (on) e.style.transform = `translate3d(${px(lerp(sim.out[a], sim.out[b], fr))}px,${px(y)}px,0) rotate(${px(lerp(sim.out[a + 2], sim.out[b + 2], fr))}deg) scale(${k.toFixed(3)})`;
    });
    go = rollB.step(dt, 9 - Math.floor(gone / 4)) | go; if (u > 1.3 && u < 3.4) roll(nums[1], rollB.x);
    show(1, range(u, 1.44, 1.66) + range(u, 3.04, 3.26)); text(leads[1], range(u, 1.52, 1.7) * (1 - range(u, 2.0, 2.14))); text(leads[2], range(u, 2.5, 2.62) * (1 - range(u, 3.02, 3.16)));

    // --- 0 bytes: a phone in flight. When it leaves it pulls the next colour in behind it
    show(2, range(u, 3.2, 3.44)); text(leads[3], range(u, 3.2, 3.36)); text(leads[4], range(u, 3.36, 3.54)); const out = range(u, FLY[0], FLY[1], ease.linear); const i1 = range(u, 3.06, 3.6, ease.out); const air = u > 3.04 && out < 1; jet.style.visibility = air ? 'visible' : 'hidden';
    const x = lerp(W + pw * 1.3, at.c.x, i1) + ease.in(out) * (W + phh * 1.9 - at.c.x); const y = lerp(vh * 0.2, at.c.y, ease.out(i1)) + Math.sin(u * 6) * vh * 0.012 * i1 * (1 - out) - ease.in(out) * vh * 0.34;
    if (air) jet.style.transform = `translate3d(${px(x - pw / 2)}px,${px(y - phh / 2)}px,0) rotate(${(lerp(-50, 7, ease.inOut(i1)) - Math.sin(u * 5) * 3 * (1 - out) + 62 * ease.inOut(clamp(out * 1.7))).toFixed(2)}deg)`;
    const X = out <= 0 ? -S - 4 : Math.min(W + S, lerp(-S, W + S, ease.in(out) * 1.02)); const flat = X >= W + S - 0.05; const cx = flat ? 0 : X - W; cant.style.visibility = out > 0 ? 'visible' : 'hidden';
    cant.style.transform = flat ? 'none' : `translate3d(${px(cx)}px,0,0) skewX(-25.1deg)`; inn.style.transform = flat ? 'none' : `skewX(25.1deg) translate3d(${px(-cx)}px,0,0)`;

    // --- it can't: one sentence, six endings
    const tS = range(u, FLY[1] - 0.12, FLY[1] + 0.12, ease.linear); set(say, tS, () => rise(say, tS)); const cur = u < FLY[1] ? -1 : clamp(Math.floor((u - LIST) / STEP) + 1, 0, 5);
    if (out > 0) {
      go = reel.step(dt, Math.max(0, cur)) | go; const r = reel.x;
      li.forEach((l, i) => { const d = i - r; const o = clamp(1 - Math.abs(d) * 1.9) * tS; if (l.o === o && l.d === d) return; l.o = o; l.d = d; l.style.visibility = o > 0.003 && cur >= 0 ? 'visible' : 'hidden'; l.style.transform = `translate3d(0,${px(d * gap)}px,0)`; l.style.opacity = o.toFixed(3); }); // one at a time, and gone before it reaches the title
      // one lens, always in the same place, and what each of these does to it
      const f = (u - LIST) / STEP + 1 - cur; const k = act.map((q, i) => { go = q.step(dt, cur === i && (f > 0.14 || i > 2) ? 1 : 0) | go; return q.x; }); const [away2, pane, sun, net, mic, none] = k; const c1 = (v) => clamp(v).toFixed(3); const seen = clamp(1 - mic - none);
      prop.eye.style.transform = `perspective(900px) rotateY(${(-74 * away2).toFixed(2)}deg) scale(${(range(tS, 0, 1, ease.out) * seen).toFixed(3)})`; prop.gl.style.transform = `translate3d(${px(away2 * -18)}%,0,0) scale(${clamp((1 - away2 * 1.5) * (1 - pane) * (1 - sun) * (1 - net)).toFixed(3)})`;
      prop.pane.style.transform = `translate3d(${px((1 - pane) * (cur < 1 ? 190 : -190))}%,0,0) rotate(-6deg)`; prop.pane.style.visibility = Math.abs(1 - pane) > 0.97 ? 'hidden' : ''; prop.sun.style.transform = `scale(${Math.max(0, sun).toFixed(3)})`; prop.day.style.opacity = c1(sun * 0.8);
      prop.net.style.opacity = c1(net * 1.5); prop.r.forEach((o, i) => o.setAttribute('r', px(66 + 12 * i + 9 * clamp(net)))); prop.mic.style.transform = `scale(${Math.max(0, mic).toFixed(3)})`; prop.none.style.transform = `scale(${Math.max(0, none).toFixed(3)}) rotate(${px(none * 40)}deg)`;
    }

    // --- the Mark
    let m = -1; const c = { color: INK, k: 170 };
    if (u < 1.24) { if (come > 0.9) { const i = L ?? 0; const q = at.l[i]; const s = clamp(D * 0.2, 26, 46); ctx.mark({ ...c, x: q.x + D * (L === null ? -0.02 : 0.5) + (i === MISS ? Math.sin(clamp((u - 0.66) / 0.2) * 6.28) * D * 0.3 : 0), y: q.y + D * 1.09 + s * 0.62 + top + (i === MISS && w > 0.3 ? s * 1.15 : 0), size: s, turn: i === MISS ? -14 : 0 }); } } else if (u < 3.12) { m = 1; ctx.mark({ ...c, el: stops[1], size: 'fit' }); } else if (u < FLY[0] + 0.2) { m = 2; ctx.mark({ ...c, el: stops[2], size: 'fit' }); } else if (cur >= 0) { m = 3 + cur; const q = at.s[cur]; ctx.mark({ x: q.x, y: q.y + top, size: q.h, color: '#2E1D00', k: 210 }); }
    stops.forEach((s, i) => { const on = i !== m; if (s.o !== on) { s.o = on; s.classList.toggle('on', on); } });
    ctx.word(u < 0.05 ? null : u < 1.24 ? (L === MISS && u > ANSWER[MISS] + 0.12 ? 'Hm. No.' : u > ANSWER[4] ? '4 of 5' : null) : u < 3.1 ? (f > 2 ? 'Fewer' : 'Too many') : u < FLY[0] + 0.24 ? 'Offline' : 'Honestly', u < 1.24 && n && L !== MISS ? 'var(--orange)' : u > FLY[1] ? 'var(--amber)' : '');
    return go;
  },
};
