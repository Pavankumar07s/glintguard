// 5. Dust in the torch light comes together and is the room. Then it turns, and shows its three marks. Drag it; tap a mark.
import { split, rise, range, track, ease, Spring, clamp, lerp, hole, E } from '../engine.js';
import { RoomGL } from '../lib/room-gl.js';
import { HOUSE } from '../lib/room-files.js';

const PINS = [[1.304, 3.79, 0.60], [0.05, 3.5, 2.32], [4.70, 3.12, 1.35]]; // clock (its lens), vent, curtain. Metres, handoff sample data
const TONE = ['var(--orange)', 'var(--amber)', 'var(--green)']; const SAY = ['Look here', 'Not sure', 'Not seen'];
const POP = [0.53, 0.555, 0.58]; const TOUR = [0.60, 0.70, 0.79, 0.885]; // when marks appear; when each one is talked about
const D = Math.PI / 180;
// the eye: turn and height, degrees; how far back, metres
const TURN = [[0, -190], [0.46, -58], [0.565, -34], [0.60, -30], [0.665, -22], [0.70, -26], [0.755, -58], [0.79, -48], [0.85, 36], [0.885, 40], [0.965, -20]];
const RISE = [[0, 18], [0.15, 25], [0.3, 30], [0.46, 32], [0.90, 33], [0.97, 29]]; const OUT = [0.9, 0.985]; // OUT: data-hole
const TILT = [26, 41]; // the pictures were taken from 32 degrees up: close to that they are true

let R; let words; let line; let pins; let cards; let leadEl; let dial; let grab; let stop; let still; let raw; let box; let ready = false; let used = false;
let pick = -1; let step = -1; let mine = false; let held = null; const drawn = { cards: -2, dial: 999, word: '', line: -1, dialOn: null };
const fast = new Spring(0, 120, 21); const slow = new Spring(0, 34, 6.6); const spin = new Spring(0, 60, 15); const tilt = new Spring(0, 90, 18); let fling = 0;
const quiet = PINS.map(() => new Spring(0, 160, 22)); const dimmed = (i) => clamp(quiet[i].x);
const pop = PINS.map(() => new Spring(0, 230, 15)); const show = PINS.map(() => new Spring(0, 190, 24)); const lx = new Spring(0, 60, 15); const ly = new Spring(0, 60, 15); const lean = new Spring(0, 30, 10);
const WAY = Array.from({ length: 11 }, (_, i) => Math.floor((-104 - HOUSE.from) / HOUSE.step) + i); // the pictures the scroll goes through
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

/** where a mark is on the screen. The vent and the curtain hang on walls that are cut low while they stand between you and the room: then their marks come down with them */
const place = (X, i) => { const s = Math.sin(R.v.yaw); const low = i === 1 ? range(s, -0.13, 0.13) : i === 2 ? range(s, 0.13, -0.13) : 0; return R.project([X[0], X[1], lerp(X[2], 0.42, low)]); };

function choose(ctx, i) { pick = pick === i ? -1 : i; mine = true; if (ctx.still) this_still(ctx); else ctx.wake(); }
let this_still = () => {};

/** room for the picture: everything that needs measuring happens here */
function layout(ctx) {
  const v = ctx.$('.room-view'); const w = ctx.still ? v.clientWidth : ctx.vw; const h = ctx.still ? v.clientHeight : ctx.lvh; const vh = ctx.still ? h : ctx.vh;
  const tall = ctx.still || w / vh <= 1 || (w < 900 && vh > 520); const low = !tall && vh <= 520; // as in room.css
  // where the finished room goes: middle and the space it may take
  box = tall ? { x: w / 2, y: ctx.still ? h * 0.52 : 84 + (vh - 84 - 250) * 0.5, w: w * 0.97, h: ctx.still ? h * 0.94 : vh - 84 - 262 } : { x: w * (low ? 0.69 : 0.625), y: vh * (low ? 0.57 : 0.53), w: w * 0.62, h: vh * (low ? 0.8 : 0.77) };
  box.tall = tall; box.low = low; box.F = Math.min(box.w / 8.6, box.h / 6.95) * 15.5; box.y -= box.F * 0.026; // the room is 9 by 7 m on the screen, and its middle lies a little low
  box.vh = vh; box.w0 = w; box.h0 = h;
  { const s = ctx.el.style; s.setProperty('--rx', box.x + 'px'); s.setProperty('--ry', box.y + 'px'); s.setProperty('--rw', ((box.F / 15.5) * 9.2).toFixed(0) + 'px'); }
  R.resize(w, h, box.F);
  const c = ctx.$('.room-cards').getBoundingClientRect(); const o = v.getBoundingClientRect(); box.card = { x: c.left - o.left, y: c.top - o.top, w: c.width, b: c.bottom - o.top, h: cards.map((k) => k.offsetHeight) };
  box.st = cards.map((k) => { const s = k.querySelector('.st'); return { x: box.card.x + k.offsetLeft + s.offsetLeft + 8, y: box.card.y + k.offsetTop + s.offsetTop + s.offsetHeight / 2 }; });
}

/** the camera for progress p, with the visitor's own turn on top */
function aim(p, ctx) {
  const v = R.v; // the eye never goes into the cloud: from outside you see what it is going to be
  v.yaw = (track(p, TURN) + spin.x + lean.x) * D; const el = track(p, RISE); v.el = (p < 0.3 ? el : clamp(el + tilt.x, ...TILT)) * D;
  v.d = lerp(12.5, 15.5, range(p, 0, 0.46)); v.F = box.F * (1 + range(p, 0.89, 0.985, ease.in) * 0.9);
  v.cx = lerp(box.w0 / 2, box.x, range(p, 0.2, 0.48)); v.cy = lerp(box.vh * 0.5, box.y, range(p, 0.2, 0.48));
}

/** without WebGL there is one picture, number 10 of them, 9.2 m wide around the middle of the room. The marks find their places in it the same way */
const flat = () => { Object.assign(R.v, { yaw: (HOUSE.from + 10 * HOUSE.step) * D, el: HOUSE.el * D, d: HOUSE.d, F: box.F, cx: box.x, cy: box.y }); R.cam(); };

export default {
  async setup(ctx) {
    words = split(ctx.$('h2'), { mask: true }); line = split(ctx.$('.room-line'), { mask: true }); pins = ctx.$$('.room-pin'); cards = ctx.$$('.room-cards li');
    leadEl = ctx.$('.room-lead'); dial = ctx.$('.room-turn input'); grab = ctx.$('.room-grab'); stop = ctx.$('.stop'); still = ctx.$('.room-still');
    R = new RoomGL(ctx.$('canvas'));
    if (R.ok) ctx.el.classList.add('loading'); // no pins over a room that isn't there yet
    if (R.ok) R.load(ctx.tier < 2).finally(() => ctx.el.classList.remove('loading')).then(() => { ready = true; if (ctx.still) this.still(ctx); else ctx.wake(); if (!ctx.still) R.ahead(WAY); }).catch((e) => { console.warn('room picture', e); document.documentElement.classList.add('no-gl'); R.k = null; ctx.wake(); });
    R.onorder = R.onpic = () => { if (ctx.still) this.still(ctx); else ctx.wake(); };
    this_still = (c) => this.still(c);
    pins.forEach((b, i) => b.addEventListener('click', () => choose(ctx, i)));
    ctx.el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pick >= 0) { pick = -1; mine = true; ctx.wake(); } });
    // turning by hand
    const go = () => { if (ctx.still) this.still(ctx); else ctx.wake(); };
    grab.addEventListener('pointerdown', (e) => { if (e.button) return; held = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, s: spin.x, t: tilt.x }; fling = 0; });
    addEventListener('pointermove', (e) => {
      if (!held || e.pointerId !== held.id) return; const dx = e.clientX - held.x; const dy = e.clientY - held.y;
      if (!held.on) { if (Math.abs(dx) < 5) return; held.on = true; used = true; grab.classList.add('on'); try { grab.setPointerCapture(held.id); } catch {} held.x = e.clientX; return; }
      const t = Math.max(1, e.timeStamp - held.at); const k = 260 / Math.max(420, box.w); const s = held.s + dx * k; fling = lerp(fling, ((s - spin.x) / t) * 1000, 0.4); held.at = e.timeStamp;
      spin.set(s); if (e.pointerType === 'mouse') tilt.set(clamp(held.t + dy * 0.06, -7, 9)); go();
    }, { passive: true });
    const up = (e) => { if (!held || e.pointerId !== held.id) return; if (e.timeStamp - held.at > 90) fling = 0; fling = clamp(fling, -420, 420); held = null; grab.classList.remove('on'); go(); };
    addEventListener('pointerup', up); addEventListener('pointercancel', up);
    dial.addEventListener('input', () => { used = true; fling = 0; const a = track(ctx.still ? 0.6 : ctx.p, TURN); let d = +dial.value - a; d += 360 * Math.round((spin.x - d) / 360); spin.set(d); drawn.dial = +dial.value; go(); });
    if (!ctx.still) { rise(words, 0); rise(line, 0); }
  },
  resize(ctx) { layout(ctx); },

  update(p, ctx) {
    const dt = ctx.dt; let go = false; const P = ctx.pointer; const v = R.v;
    // --- coming home. Two springs, one quick and one heavy; every disc listens to its own mix of them
    const goal = range(p, 0.15, 0.47, ease.linear); go = fast.step(dt, goal) | go; go = slow.step(dt, goal) | go; const loose = 1 - clamp(Math.min(fast.x, slow.x));
    v.k[0] = fast.x; v.k[1] = slow.x; v.k[2] = clamp(-ctx.dy / 2600, -0.7, 0.7); v.whole = p > 0.5 && loose < 0.03; v.photo = p > 0.13;

    // --- turning: by scroll, by hand, and a spin that runs out by itself
    const now = p < TOUR[0] || p >= TOUR[3] ? -1 : p < TOUR[1] ? 0 : p < TOUR[2] ? 1 : 2;
    if (now !== step) { step = now; pick = now; mine = false; }
    const free = p > 0.5 && p < 0.89;
    if (held?.on && free) go = true;
    else if (free && (Math.abs(fling) > 2)) { spin.set(spin.x + fling * dt); fling *= Math.exp(-dt * 2.6); go = true; }
    else if (!free || (!mine && !held && Math.abs(ctx.dy) > 40)) { fling = 0; go = spin.step(dt, 360 * Math.round(spin.x / 360)) | go; go = tilt.step(dt, 0) | go; }
    go = lean.step(dt, P.on && P.type === 'mouse' && !held?.on ? P.nx * 5 : 0) | go;
    aim(p, ctx); R.cam(); if (!R.ok) flat();

    // --- marks, and the light that goes to the one being talked about (or stays with the mouse)
    const top = ctx.stageTop(); const at = PINS.map(place); const t = pick >= 0 ? at[pick] : null;
    const mouse = P.on && P.type === 'mouse'; const drift = ctx.t * 0.45;
    const hx = mouse && !(t && !mine && Math.abs(ctx.dy) > 40) ? P.tx : t ? t.x : box.w0 * (0.5 + 0.3 * Math.sin(drift)); const hy = mouse && !(t && !mine && Math.abs(ctx.dy) > 40) ? P.ty - top : t ? t.y : box.vh * (0.48 + 0.2 * Math.sin(drift * 1.7));
    go = lx.step(dt, hx) | go; go = ly.step(dt, hy) | go; v.light[0] = lx.x; v.light[1] = ly.x; v.light[2] = lerp(box.tall ? 120 : 210, box.tall ? 105 : 190, 1 - loose);
    v.gain = lerp(0.74, 0.9, range(p, 0.45, 0.56)) * (1 - 0.25 * range(p, 0.9, 0.96)); v.op = 1;
    pins.forEach((b, i) => {
      const on = p > POP[i] && p < 0.985; go = pop[i].step(dt, on ? 1 : 0) | go; go = quiet[i].step(dt, pick >= 0 && pick !== i ? 1 : 0) | go; const k = Math.max(0, pop[i].x) * lerp(1, 0.72, dimmed(i));
      b.style.visibility = k < 0.02 ? 'hidden' : ''; b.style.transform = `translate3d(${at[i].x.toFixed(1)}px,${(at[i].y - (1 - k) * 30).toFixed(1)}px,0) scale(${k.toFixed(3)})`; b.style.opacity = lerp(1, 0.55, dimmed(i)).toFixed(3);
    });

    // --- its card, tied to the mark by a line
    if (drawn.cards !== pick) { drawn.cards = pick; pins.forEach((b, i) => b.setAttribute('aria-expanded', i === pick)); if (pick >= 0) leadEl.style.setProperty('--lc', TONE[pick]); }
    let shown = 0; cards.forEach((c, i) => {
      go = show[i].step(dt, pick === i && p > 0.5 && p < 0.9 ? 1 : 0) | go; const k = clamp(show[i].x, 0, 1.05); if (i === pick) shown = clamp(k);
      c.style.visibility = k < 0.01 ? 'hidden' : ''; c.style.opacity = clamp(i === pick ? k * 1.4 : k * 2.4 - 1.4).toFixed(3); c.style.transform = `translate3d(0,${((1 - k) * (i === pick ? 46 : -30)).toFixed(1)}px,0) scale(${(0.94 + 0.06 * k).toFixed(4)})`;
    });
    if (pick >= 0 && shown > 0.02) {
      const c = box.card; const h = c.h[pick]; const from = box.tall ? { x: clamp(t.x, c.x + 40, c.x + c.w - 40), y: c.b - h } : { x: c.x + c.w, y: clamp(t.y, (box.low ? c.b - h : c.y) + 36, (box.low ? c.b : c.y + h) - 36) };
      const dx = t.x - from.x; const dy = t.y - from.y; const l = Math.max(0, Math.hypot(dx, dy) - 30) * ease.out(shown);
      leadEl.style.visibility = ''; leadEl.style.transform = `translate3d(${from.x.toFixed(1)}px,${from.y.toFixed(1)}px,0) rotate(${Math.atan2(dy, dx).toFixed(4)}rad) scaleX(${(l / 100).toFixed(4)})`;
    } else leadEl.style.visibility = 'hidden';

    // --- words
    const a = range(ctx.come, 0.68, 1, ease.linear) + range(p, 0.095, 0.155, ease.linear); if (a !== raw) { raw = a; rise(words, a); ctx.$('h2').style.visibility = a >= 2 ? 'hidden' : ''; }
    const b = range(p, 0.34, 0.41, ease.linear) + range(p, 0.505, 0.565, ease.linear); if (b !== drawn.line) { drawn.line = b; rise(line, b); }
    const tools = p > 0.56 && p < 0.89; if (tools !== drawn.dialOn) { drawn.dialOn = tools; for (const e of [dial.parentElement, ctx.$('.room-note')]) { e.style.transition = 'opacity .35s'; e.style.opacity = tools ? 1 : 0; } dial.parentElement.style.visibility = tools ? '' : 'hidden'; grab.style.pointerEvents = tools ? '' : 'none'; }
    const deg = Math.round(wrap(v.yaw / D)); if (tools && Math.abs(deg - drawn.dial) >= 1 && document.activeElement !== dial) { drawn.dial = deg; dial.value = deg; }
    ctx.word(p < 0.5 ? null : p >= 0.9 ? 'Your turn' : pick >= 0 ? SAY[pick] : 'Drag it', pick >= 0 && p < 0.9 && p > 0.5 ? TONE[pick] : p >= 0.9 ? TONE[0] : '');

    // --- the Mark: full stop, then at home while the room builds itself, then the bullet of what the open card says. In the room it would look like one more find
    if (p < 0.12) ctx.mark({ el: stop, size: ctx.come > 0.9 ? 'fit' : 0, color: 'var(--green)' });
    else if (shown > 0.4 && p < 0.89) ctx.mark({ x: box.st[pick].x, y: box.st[pick].y + top, size: 15, color: TONE[pick], mood: 'calm', k: 190 });
    else if (p > 0.89) ctx.mark({ x: at[0].x, y: at[0].y + top, size: 0, color: TONE[0], snap: true });

    // --- into the next world, through the orange mark
    hole(ctx, range(p, ...OUT, ease.in), at[0].x, at[0].y, 20);
    if (!R.ok) still.style.opacity = range(p, 0.16, 0.46).toFixed(3);
    if (R.draw()) go = true;
    if (loose > 0.02 || (pick === 2 && v.whole)) go = true; // dust never quite sits still, and the unseen corner flickers
    return go;
  },

  leave() { R.rest(); },

  /** reduced motion: the finished room, its marks, and it still turns when you ask it to */
  still(ctx) {
    const p = 0.6; layout(ctx); fast.set(1); slow.set(1); lean.set(0); Object.assign(R.v, { k: [1, 1, 0], whole: true, gain: 1, light: [box.x, box.y, 1], op: 1, photo: true, now: true }); aim(p, ctx); R.cam(); if (!R.ok) flat();
    pins.forEach((b, i) => { const q = place(PINS[i], i); b.style.transform = `translate(${q.x.toFixed(1)}px,${q.y.toFixed(1)}px)`; b.setAttribute('aria-expanded', i === pick); cards[i].style.outline = i === pick ? '2px solid ' + TONE[i] : ''; });
    if (ready) R.draw();
  },
};
