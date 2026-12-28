// 6. Your turn. Step left and right, switch the torch, tap the one that looks back. The optics are in lib/try-gl.js.
import { split, rise, range, track, ease, Spring, clamp, lerp, hole, E } from '../engine.js';
import { TryGL } from '../lib/try-gl.js';

const NAME = ['Picture frame', 'Air vent', 'Smoke alarm', 'Phone charger'];
/** each round the lens is somewhere else, so you learn the shine and not the thing. led: which one has a plain light */
const ROUND = [{ lens: 2, led: 3 }, { lens: 1, led: 2 }, { lens: 3, led: 2 }, { lens: 0, led: 3 }];
const WHY = [['Glass', 'Nope, glass. The shine ran across it as you moved.'], ['Metal', 'Nope, metal. The shine walks along the slats with you.'], ['Plastic', 'Nope, shiny plastic. The shine slid when you did.'], ['Plastic', 'Nope, shiny plastic. The shine slid when you did.']];
const LED = ['Just a light', 'Nope, just a light. Turn the torch off: it’s still on.'];
const YES = ['The lens', 'Yep. It stayed put, and went dark with the torch. Real rooms are harder than this.'];
const ASK = 'Slide sideways, then kill the torch. Three of these only shine. One looks back. Tap it.'; const INK = 'var(--on-orange)'; const OUT = [0.86, 0.985]; // OUT: data-hole

let G; let flat = false; let words; let say; let tags; let btns; let dial; let torch; let again; let rect; let raw; let seen = -1;
let round = 0; let wrong = new Set(); let won = false; let on = true; let hand = false; let at = 0; let over = -1; let held = null; let slid = false; let sayAt = '';
const X = new Spring(0, 85, 17); const lamp = new Spring(1, 340, 26); const ring = new Spring(0, 200, 12); const lift = NAME.map(() => new Spring(0, 260, 17)); const nod = NAME.map(() => new Spring(0, 420, 11));

const tell = (t) => { if (t !== sayAt) { sayAt = t; say.textContent = t; } };
const kind = (i) => (i === ROUND[round].lens ? YES : i === ROUND[round].led ? LED : WHY[i]);
function labels() { // the same clues in words, for whoever can't see the shine
  btns.forEach((b, i) => {
    const r = ROUND[round]; const clue = i === r.lens ? 'One point of light stays in place as you move, and goes dark with the torch.' : i === r.led ? 'One point of light stays in place, and stays on without the torch.' : 'Its shine slides as you move.';
    b.setAttribute('aria-label', `${NAME[i]}. ${clue}`);
  });
}
function setTorch(v) { on = v; torch.setAttribute('aria-pressed', v); torch.lastElementChild.textContent = v ? 'Torch on' : 'Torch off'; }
function guess(i, ctx) {
  const k = kind(i); tags[i].textContent = k[0]; tags[i].classList.add('on'); tags[i].classList.toggle('yes', k === YES); tell(k[1]);
  if (k === YES) { won = true; ctx.el.classList.add('told'); ctx.fresh(); lift[i].v += 9; E.mark?.blink(); btns.forEach((_, j) => { if (j !== i) { tags[j].textContent = kind(j)[0]; tags[j].classList.add('on'); } }); } else { wrong.add(i); nod[i].v += 14; }
  hand = true;
}
function reset(ctx) { round = (round + 1) % ROUND.length; won = false; wrong.clear(); ctx.el.classList.remove('told'); ctx.fresh(); tags.forEach((t) => { t.classList.remove('on', 'yes'); }); setTorch(true); labels(); tell('Same four things. The lens moved. Find it again.'); }

const card = (i, k, x, lampOn) => { const r = rect.c[i]; return { x: r.x, y: r.y, w: r.w, h: r.h, an: 0, sc: 1, X: x, lens: ROUND[round].lens === i ? 1 : 0, led: ROUND[round].led === i ? 1 : 0, ring: won && ROUND[round].lens === i ? ring.x : 0 }; };

export default {
  async setup(ctx) {
    words = split(ctx.$('h2'), { mask: true }); say = ctx.$('.try-say'); btns = ctx.$$('.try-thing'); tags = ctx.$$('.try-tag'); dial = ctx.$('.try-you input'); torch = ctx.$('.try-torch'); again = ctx.$('.try-again');
    G = new TryGL(ctx.$('canvas')); flat = !G.k; ctx.el.classList.toggle('flat', flat);
    if (flat) btns.forEach((b) => { b.disabled = true; }); else tell(ASK); // no WebGL, no shine to look at: then the rules are shown instead of the game
    if (!ctx.still) rise(words, 0); if (!flat) labels(); ctx.fresh = () => this.resize(ctx); // the bar just changed: measure it again
    const go = () => { if (ctx.still) this.still(ctx); else ctx.wake(); };
    if (G.k) G.load().then(() => { ctx.el.classList.add('gl'); go(); }).catch((e) => { console.warn('try pictures', e); go(); });
    dial.addEventListener('input', () => { hand = true; at = dial.value / 100; go(); });
    torch.addEventListener('click', () => { hand = true; setTorch(!on); if (on) E.mark?.blink(); go(); });
    again.addEventListener('click', () => { reset(ctx); torch.focus({ preventScroll: true }); go(); });
    btns.forEach((b, i) => {
      b.addEventListener('click', (e) => { if (slid && e.detail) return; guess(i, ctx); go(); });
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { over = i; go(); } }); b.addEventListener('pointerleave', () => { if (over === i) { over = -1; go(); } });
      b.addEventListener('dragstart', (e) => e.preventDefault());
    });
    // dragging anywhere over the pictures is walking too
    const row = ctx.$('.try-row');
    row.addEventListener('pointerdown', (e) => { if (e.button) return; slid = false; held = { id: e.pointerId, x: e.clientX, a: X.to }; });
    addEventListener('pointermove', (e) => { if (!held || held.id !== e.pointerId) return; const d = e.clientX - held.x; if (!slid && Math.abs(d) < 8) return; if (!slid) { slid = true; hand = true; held.x = e.clientX; return; } at = clamp(held.a + d / (rect.w * 0.36), -1, 1); dial.value = Math.round(at * 100); go(); }, { passive: true });
    for (const n of ['pointerup', 'pointercancel']) addEventListener(n, (e) => { if (held?.id === e.pointerId) held = null; });
  },
  resize(ctx) {
    const o = ctx.stage.getBoundingClientRect(); for (const b of btns) b.style.transform = '';
    const c = btns.map((b) => { const r = b.getBoundingClientRect(); return { x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2, w: r.width, h: r.height }; });
    const d = dial.getBoundingClientRect(); rect = { c, w: ctx.vw, d: { x: d.left - o.left, y: d.top - o.top + d.height / 2, w: d.width }, r: parseFloat(getComputedStyle(btns[0]).borderRadius) || 28, h: ctx.still ? o.height : ctx.lvh };
    G.resize(ctx.still ? o.width : ctx.vw, rect.h);
  },

  update(p, ctx) {
    const dt = ctx.dt; let go = false; const L = ROUND[round].lens;
    const s = ctx.come + (p * ctx.track) / ctx.lvh; // 0..1 while the hole opens onto this scene, then windows scrolled
    // until you take over, scrolling does the walking: across, back, and once with the torch off
    if (!hand) { at = track(p, [[0.04, -0.85], [0.32, 0.85], [0.52, -0.55], [0.7, 0.35], [0.8, 0]]); const t = !(p > 0.5 && p < 0.64); if (t !== on) setTorch(t); const v = Math.round(at * 100); if (+dial.value !== v) dial.value = v; }
    if (hand && !won && !wrong.size && (p < 0.01 || p > 0.99)) hand = false;
    go = X.step(dt, at) | go; go = lamp.step(dt, on ? 1 : 0) | go; go = ring.step(dt, won ? 1 : 0) | go; const x = clamp(X.x, -1.15, 1.15);

    // the four pictures are dealt onto the table, and answer when touched
    const cards = btns.map((b, i) => {
      const c = card(i, 1, x); let k = range(s, 0.12 + i * 0.12, 0.62 + i * 0.12, ease.back); if (k > 1) k = 1 + (k - 1) * 0.3; go = lift[i].step(dt, over === i && !won ? 1 : 0) | go; go = nod[i].step(dt, 0) | go;
      const dy = (1 - k) * (rect.h * 0.95 - c.y + c.h * 0.6 + 60); c.an = (1 - k) * [-0.22, 0.13, -0.1, 0.2][i] + nod[i].x * 0.045; c.sc = 1 + lift[i].x * 0.022; c.y += dy;
      b.style.transform = `translate3d(0,${dy.toFixed(1)}px,0) rotate(${c.an.toFixed(4)}rad) scale(${c.sc.toFixed(4)})`; return c;
    });
    G.draw(cards, clamp(lamp.x, 0, 1.12), rect.r);

    const a = range(s, 0.2, 0.9, ease.linear); if (a !== raw) { raw = a; rise(words, a); }
    const b = Math.round(range(s, 0.8, 1.08) * 100) / 100; if (b !== seen) { seen = b; say.style.opacity = range(b, 0, 0.6); ctx.$('.try-bar').style.opacity = range(b, 0.3, 1); }
    ctx.word(flat ? 'Three rules' : won ? 'Got it' : !on ? 'Torch off' : null, INK);

    // the Mark is you, with the torch in your hand. No light, eyes shut
    const w = rect.d.w - 64;
    const px = (w * (x + 1)) / 2; const roll = (px - w / 2) / 29 * 57.3; // it rolls along the line like a wheel
    if (!flat) ctx.mark({ x: rect.d.x + 32 + px, y: rect.d.y + ctx.stageTop(), size: s < 0.86 || p > OUT[0] ? 0 : 58, snap: s < 0.8, color: INK, k: 420, mood: 'calm', turn: on ? roll : 65 + 360 * Math.round((roll - 65) / 360), open: 0 });
    // out through the lens: its pupil is the way into the next world
    const c = cards[L]; const m = flat ? [0, 0] : G.at(L, c.w, c.h, x); hole(ctx, range(p, ...OUT, ease.in), c.x + m[0], c.y + m[1], 5);
    return go;
  },

  /** reduced motion: nothing moves by itself, the slider and the torch still work */
  still(ctx) { if (!rect) return; ring.set(1); G.draw(btns.map((_, i) => card(i, 1, at)), on ? 1 : 0, rect.r); },
};
