// One loop, one damped scroll, many scenes. See work/web/ENGINE.md for the guide.
import { Mark } from './mark.js';

/* ---------- maths ---------- */
export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const ease = {
  linear: (t) => t,
  inOut: (t) => t * t * (3 - 2 * t),
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  inOutQuint: (t) => (t < 0.5 ? 16 * t ** 5 : 1 - (-2 * t + 2) ** 5 / 2),
  back: (t) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2, // a small overshoot, like the app's springs
};
/** where p is between a and b, 0..1, eased */
export const range = (p, a, b, e = ease.inOut) => e(clamp((p - a) / (b - a)));
/** 0 → 1 between a and b, stays, 1 → 0 between c and d */
export const hump = (p, a, b, c, d, e) => range(p, a, b, e) * (1 - range(p, c, d, e));
/** piecewise: track(p, [[0, 10], [.5, 40], [1, 0]]) */
export const track = (p, keys, e = ease.inOut) => {
  if (p <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) if (p <= keys[i][0]) return lerp(keys[i - 1][1], keys[i][1], range(p, keys[i - 1][0], keys[i][0], e));
  return keys[keys.length - 1][1];
};

/** A spring with the app's own numbers (mass 1): stiffness k, damping c. It keeps its speed when sent somewhere new. */
export class Spring {
  constructor(x = 0, k = 170, c = 25) { this.x = this.to = x; this.v = 0; this.k = k; this.c = c; }
  set(x) { this.x = this.to = x; this.v = 0; return this; }
  /** move on by dt seconds; returns true while it is still moving */
  step(dt, to = this.to) {
    this.to = to;
    const n = Math.ceil(dt / 0.008); const h = dt / n;
    for (let i = 0; i < n; i++) { this.v += (-this.k * (this.x - to) - this.c * this.v) * h; this.x += this.v * h; }
    const eps = 0.0005 * Math.max(1, Math.abs(to));
    if (Math.abs(this.v) < eps * 4 && Math.abs(this.x - to) < eps) { this.x = to; this.v = 0; return false; }
    return true;
  }
}

/* ---------- text ---------- */
/**
 * Wrap words (or letters) so they can move. Returns the inner <i> elements, in order.
 * by: 'word' | 'letter'. mask: clip each piece, so it can rise out of nothing. Existing elements inside are kept.
 * Letters get a hidden, whole copy for screen readers; words read fine as they are.
 */
export function split(el, { by = 'word', mask = false } = {}) {
  const out = []; if (!el || el.dataset.split) return el ? [...el.querySelectorAll('.sp>i')] : out;
  el.dataset.split = by;
  const plain = el.textContent.replace(/\s+/g, ' ').trim();
  const walk = (node) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 1) { if (n.tagName !== 'BR') walk(n); continue; }
      if (n.nodeType !== 3) continue;
      const f = document.createDocumentFragment();
      for (const w of n.data.split(/(\s+)/)) {
        if (!w) continue;
        if (/^\s+$/.test(w)) { f.append(' '); continue; }
        const box = document.createElement('span'); box.className = 'sp' + (mask ? ' mask' : '');
        for (const c of by === 'letter' ? [...w] : [w]) { const i = document.createElement('i'); i.textContent = c; box.append(i); out.push(i); }
        f.append(box);
      }
      n.replaceWith(f);
    }
  };
  walk(el);
  if (by === 'letter') {
    const v = document.createElement('span'); v.setAttribute('aria-hidden', 'true'); v.append(...el.childNodes);
    const s = document.createElement('span'); s.className = 'sr'; s.textContent = plain; el.append(s, v);
  }
  return out;
}
/** Bring pieces in one after the other as t goes 0..1. how(el, k, i) draws one piece at k = 0..1. */
export function stagger(items, t, how, spread = 0.6, e = ease.out) {
  const n = items.length;
  for (let i = 0; i < n; i++) { const a = n > 1 ? (i / (n - 1)) * spread : 0; how(items[i], e(clamp((t - a) / (1 - spread))), i); }
}
/** The page's usual way for words to arrive and leave: rise in from below, leave upwards. t: 0 hidden, 1 shown, 2 gone. */
export function rise(items, t, d = 1.05) {
  const gone = t > 1;
  stagger(items, gone ? t - 1 : t, (el, k) => {
    const y = gone ? -k * d : (1 - k) * d; const o = gone ? 1 - k : k;
    el.style.transform = `translate3d(0,${(y * 100).toFixed(2)}%,0) rotate(${((gone ? 0 : 1 - k) * 4).toFixed(2)}deg)`;
    el.style.opacity = clamp(o * 1.6).toFixed(3);
  }, 0.55);
}
/** Words light up one by one as t goes 0..1 (from 'dim' to full). */
export function light(items, t, dim = 0.18) { stagger(items, t, (el, k) => { el.style.opacity = lerp(dim, 1, k).toFixed(3); }, 0.85, ease.linear); }

/* ---------- loading ---------- */
const cache = new Map();
/** Decoded picture, off the main thread. raw: no colour management (data in pixels, like the splat file). */
export const bitmap = (url, { raw = false } = {}) => {
  if (!cache.has(url)) {
    cache.set(url, fetch(url).then((r) => { if (!r.ok) throw Error(r.status + ' ' + url); return r.blob(); })
      .then((b) => createImageBitmap(b, raw ? { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } : {}))
      .catch((e) => { cache.delete(url); throw e; }));
  }
  return cache.get(url);
};
/** <img data-src srcset…> inside el: start loading now */
export const wakeImages = (el) => el.querySelectorAll('img[data-src]').forEach((i) => { if (i.dataset.srcset) i.srcset = i.dataset.srcset; i.src = i.dataset.src; i.removeAttribute('data-src'); });

/* ---------- canvas ---------- */
/** Size a canvas for its CSS box. Call from resize(), never from update(). least: draw finer than the screen, for clean edges. */
export function fit(canvas, w, h, cap = 2, least = 0) {
  const d = Math.max(Math.min(devicePixelRatio || 1, cap), least) * E.scale; const W = Math.max(1, Math.round(w * d)); const H = Math.max(1, Math.round(h * d));
  if (canvas.width !== W) canvas.width = W; if (canvas.height !== H) canvas.height = H;
  return W / w;
}
/** A small WebGL2 kit, or null when there is no WebGL2 (then html gets .no-gl). */
export function gl2(canvas, opt = {}) {
  const g = /[?&]nogl/.test(location.search) ? null : canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance', ...opt });
  if (!g) { document.documentElement.classList.add('no-gl'); return null; }
  const kit = {
    g, lost: false,
    program(vs, fs) {
      const p = g.createProgram();
      for (const [t, s] of [[g.VERTEX_SHADER, vs], [g.FRAGMENT_SHADER, fs]]) {
        const o = g.createShader(t); g.shaderSource(o, s.startsWith('#version') ? s : '#version 300 es\n' + s); g.compileShader(o);
        if (!g.getShaderParameter(o, g.COMPILE_STATUS) && !g.isContextLost()) throw Error(g.getShaderInfoLog(o));
        g.attachShader(p, o);
      }
      g.linkProgram(p); if (!g.getProgramParameter(p, g.LINK_STATUS) && !g.isContextLost()) throw Error(g.getProgramInfoLog(p));
      const u = {}; const n = g.getProgramParameter(p, g.ACTIVE_UNIFORMS) || 0;
      for (let i = 0; i < n; i++) { const a = g.getActiveUniform(p, i); u[a.name.replace('[0]', '')] = g.getUniformLocation(p, a.name); }
      return { p, u };
    },
    texture(src, { linear = true, mip = false } = {}) {
      const t = g.createTexture(); g.bindTexture(g.TEXTURE_2D, t);
      g.pixelStorei(g.UNPACK_COLORSPACE_CONVERSION_WEBGL, g.NONE); g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, g.RGBA, g.UNSIGNED_BYTE, src);
      if (mip) g.generateMipmap(g.TEXTURE_2D);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, mip ? g.LINEAR_MIPMAP_LINEAR : linear ? g.LINEAR : g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, linear ? g.LINEAR : g.NEAREST);
      g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
      return t;
    },
    /** one triangle over everything; pair it with FULL as vertex shader */
    full() { g.drawArrays(g.TRIANGLES, 0, 3); },
  };
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); kit.lost = true; });
  canvas.addEventListener('webglcontextrestored', () => location.reload());
  return kit;
}
export const FULL = 'void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}';

/* ---------- worlds ---------- */
/**
 * The way from one world into the next: a round hole in this scene's stage. The next scene is already standing behind it (see
 * data-hole in ENGINE.md), so there is never an empty screen. k = 0 closed, 1 open: then the stage is out of the way. r0: first radius, px.
 */
export function hole(ctx, k, x = E.vw / 2, y = E.vh / 2, r0 = 0) {
  if (E.scenes[E.scenes.findIndex((s) => s.id === ctx.id) + 1]?.state === 'dead') k = 0; // nothing behind it to show
  const key = k <= 0 ? 0 : k >= 1 ? 1 : k + x / 1e4 + y / 1e7; const el = ctx.stage; if (el.hole === key) return; el.hole = key;
  el.style.visibility = k >= 1 ? 'hidden' : '';
  E.open = k >= 1 ? null : { x, y, r: 0 }; const r = r0 + (Math.hypot(Math.max(x, E.vw - x), Math.max(y, E.lvh - y)) + 2 - r0) * k; if (E.open && k > 0) E.open.r = r; const n = (v) => v.toFixed(1);
  el.style.clipPath = k <= 0 || k >= 1 ? '' : `path(evenodd,"M0 0H${n(E.vw)}V${n(E.lvh)}H0ZM${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z")`;
}

/* ---------- the engine ---------- */
const q = new URLSearchParams(location.search);
const root = document.documentElement;
const guess = () => { const c = navigator.hardwareConcurrency || 4; const m = navigator.deviceMemory || 4; return c <= 4 || m <= 3 ? 0 : matchMedia('(pointer:coarse)').matches || c <= 6 ? 1 : 2; };

export const E = {
  scenes: [], y: 0, ty: 0, dy: 0, t: 0, dt: 0, vw: 1, vh: 1, lvh: 1, max: 1,
  /** 0 weak, 1 middle, 2 strong. Can go down while the page runs. scale: canvas size factor that goes with it. */
  tier: q.has('tier') ? +q.get('tier') : guess(), scale: 1,
  still: !root.classList.contains('move'), touch: matchMedia('(pointer:coarse)').matches,
  /** x, y: damped, in px of the window. tx, ty: where it really is. nx, ny: damped, -1..1. on: has it been used yet */
  pointer: { x: 0, y: 0, tx: 0, ty: 0, nx: 0, ny: 0, on: false, down: false, type: 'mouse', at: -9 },
  mark: null, current: null, /** the hole that is opening now, {x, y, r} in px */ open: null, wake: () => wake(),
};

const probe = document.createElement('div');
probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;width:100%;height:100svh';
let running = false; let last = 0; let calls = {}; let slow = 0; let seen = 0;
export const wake = () => { if (!running && !E.still && !document.hidden) { running = true; last = 0; requestAnimationFrame(frame); } };

const run = (s, hook, ...a) => {
  if (s.state === 'dead' || !s.mod?.[hook]) return undefined;
  try { return s.mod[hook](...a); } catch (e) {
    console.error(`scene "${s.id}" stopped in ${hook}()`, e); bury(s); requestAnimationFrame(measure); return undefined;
  }
};

/** a scene that can't run: back to its plain, readable version, without whatever its script had hidden or moved */
function bury(s) {
  s.state = 'dead'; s.el.classList.add('is-dead'); s.el.classList.remove('pin');
  for (const e of [s.ctx.stage, ...s.el.querySelectorAll('[style]')]) for (const n of ['visibility', 'opacity', 'transform', 'clip-path']) e?.style.removeProperty(n);
  if (s.id === 'top') root.classList.remove('intro'); if (s.id === 'top' || s.id === 'walk') document.getElementById('bedroom').classList.add('pic');
}

/** which moment of the page is on screen: the scene, and how far through it. Taken before a resize, so that turning a phone keeps your place */
const place = () => { let s = null; for (const o of E.scenes) if (o.t0 <= E.ty + 1) s = o; if (!s) return null; const d = E.ty - s.t0; return d <= s.track ? { s, k: d / (s.track || 1) } : { s, k: 1, over: (d - s.track) / Math.max(1, s.h - s.raw) }; };
let kept = null;

export function measure() {
  document.body.append(probe); probe.style.height = '100svh'; const r = probe.getBoundingClientRect(); const w = r.width; const h = r.height;
  probe.style.height = '100lvh'; const l = Math.max(probe.offsetHeight, innerHeight); probe.remove();
  const sized = w !== E.vw || h !== E.vh || l !== E.lvh; const keep = sized && E.vw > 1 ? kept ?? place() : null; kept = null;
  Object.assign(E, { vw: w, vh: h, lvh: l }); const y = scrollY;
  for (const s of E.scenes) {
    const b = s.el.getBoundingClientRect(); s.top = b.top + y; s.h = b.height;
    s.pinned = !E.still && s.el.classList.contains('pin'); s.raw = s.pinned ? Math.max(1, s.h - l) : 0;
  }
  E.scenes.forEach(lead);
  E.max = Math.max(1, root.scrollHeight - innerHeight); E.mark?.forget();
  if (sized) for (const s of E.scenes) if (s.state === 'ready') { run(s, 'resize', s.ctx); if (E.still) run(s, 'still', s.ctx); }
  if (keep && E.ty > 1) { const { s, k, over = 0 } = keep; scrollTo({ top: s.t0 + s.track * k + (s.h - s.raw) * over, behavior: 'instant' }); E.y = scrollY; }
  E.ty = scrollY; wake();
}

/** a scene behind a hole stands still long before it is seen. Its own story starts at t0, when the hole is open */
function lead(s) {
  const b = s.under = s.pinned && s.prev?.hole && s.prev.pinned ? s.prev : null; s.t0 = s.top + (b ? clamp(b.t0 + b.track * b.hole[1] - s.top, 0, s.raw - 1) : 0);
  s.track = s.ctx.track = s.raw - (s.t0 - s.top);
}
/** progress of the pinned track, or for a scene that isn't pinned: 0 when it comes in from below, 1 when it has left */
const prog = (s, y) => (s.pinned ? clamp((y - s.t0) / s.track) : clamp((y + E.lvh - s.top) / (s.h + E.lvh)));
/** 0..1: how far the scene has arrived: through the hole before it, or up from below */
const arrive = (s, y) => (s.under ? clamp((prog(s.under, y) - s.under.hole[0]) / (s.under.hole[1] - s.under.hole[0])) : clamp((y + E.lvh - s.top) / E.lvh));
/** where the scene's stage is in the window right now (its top edge, px). Uses the real scroll, reads no layout */
export const stageTop = (s) => (s.pinned ? (E.ty < s.top ? s.top - E.ty : E.ty > s.top + s.raw ? s.top + s.raw - E.ty : 0) : s.top - E.ty);

async function load(s) {
  s.state = 'loading';
  try {
    s.mod = (await s.get()).default; if (!s.mod) throw Error('no default export');
    await s.mod.setup?.(s.ctx); s.state = 'ready';
  } catch (e) { console.error(`scene "${s.id}" did not load`, e); bury(s); measure(); return; }
  s.el.classList.add('is-ready'); measureOne(s); run(s, 'resize', s.ctx);
  if (E.still) run(s, 'still', s.ctx); else { s.p = s.ctx.p = prog(s, E.y); s.ctx.come = arrive(s, E.y); run(s, 'update', s.p, s.ctx); wake(); }
}
const measureOne = (s) => { const b = s.el.getBoundingClientRect(); s.top = b.top + scrollY; s.h = b.height; s.raw = s.pinned ? Math.max(1, s.h - E.lvh) : 0; lead(s); };

function frame(now) {
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60; if (last && now - last < 200) watch(now - last); last = now;
  E.dt = dt; E.t += dt; let busy = false;
  const d = E.ty - E.y; const far = Math.abs(d) > E.lvh * 2.2; const y0 = E.y;
  E.y = far || Math.abs(d) < 0.08 ? E.ty : E.y + d * (1 - Math.exp(-dt * 10.5)); E.dy = far ? 0 : (E.y - y0) / dt; if (E.y !== E.ty) busy = true;
  const P = E.pointer; const pk = 1 - Math.exp(-dt * 11);
  if (Math.abs(P.tx - P.x) + Math.abs(P.ty - P.y) > 0.1) { P.x += (P.tx - P.x) * pk; P.y += (P.ty - P.y) * pk; busy = true; }
  P.nx = (P.x / E.vw) * 2 - 1; P.ny = (P.y / E.vh) * 2 - 1;

  const mid = E.y + E.vh * 0.5; let cur = null;
  for (const s of E.scenes) {
    const near = s.top < Math.max(E.y, E.ty) + E.lvh * 2.6 && s.top + s.h > Math.min(E.y, E.ty) - E.lvh * 1.6;
    if (near && !s.state) load(s);
    s.come = arrive(s, E.y);
    const on = s.top < Math.max(E.y, E.ty) + E.lvh && s.top + s.h > Math.min(E.y, E.ty) && (!s.under || s.come > 0 || s.under.state !== 'ready'); // nothing is drawn while it is covered
    if (mid >= s.top && mid < s.top + s.h && !(s.under && cur === s.under && s.come < 0.5)) cur = s;
    if (s.state !== 'ready') continue;
    if (on && !s.on) { s.on = true; s.el.classList.add('is-on'); run(s, 'enter', s.ctx); }
    if (on || s.on) {
      s.p = s.ctx.p = prog(s, E.y); s.ctx.come = s.come; s.ask = null;
      if (run(s, 'update', s.p, s.ctx)) busy = true;
    }
    if (!on && s.on) { s.on = false; s.el.classList.remove('is-on'); run(s, 'leave', s.ctx); }
  }
  E.current = cur ?? E.current;
  pill(E.current); if (E.mark.step(dt, E.current)) busy = true;
  if (busy) requestAnimationFrame(frame); else running = false;
}

/* too slow for a while: draw less. Never goes back up, so it can't flicker */
function watch(ms) {
  if (q.has('tier')) return; seen++; slow = slow * 0.96 + (ms > 25 ? 0.04 : 0);
  if (seen > 90 && slow > 0.55 && (E.tier > 0 || E.scale > 0.6)) { E.tier = Math.max(0, E.tier - 1); E.scale = Math.max(0.55, E.scale * 0.8); seen = 0; slow = 0; for (const s of E.scenes) if (s.state === 'ready') run(s, 'resize', s.ctx); }
}

/* ---------- the pill ---------- */
const ring = document.querySelector('.pill .ring circle+circle'); const wordBox = document.querySelector('.pill-word'); let shown = wordBox?.textContent.trim(); let ringAt = -1; let toneAt = '';
function pill(s) {
  const k = Math.round(clamp(E.y / E.max) * 500) / 500; if (k !== ringAt) { ringAt = k; ring.style.strokeDashoffset = 1 - k; }
  if (!s) return; const w = s.word || s.el.dataset.word; const tone = s.tone || '';
  if (tone !== toneAt) { toneAt = tone; ring.style.setProperty('--tone', tone || 'var(--green)'); }
  if (!w || w === shown) return; shown = w;
  wordBox.querySelectorAll('.out').forEach((o) => o.remove());
  const old = wordBox.lastElementChild; const el = document.createElement('span'); el.textContent = w; el.className = 'in'; wordBox.append(el);
  if (old) { old.className = 'out'; setTimeout(() => old.remove(), 600); }
  requestAnimationFrame(() => requestAnimationFrame(() => { if (el.className === 'in') el.className = ''; }));
}

/* ---------- the Tab key ----------
   Most controls are hidden until the scroll reaches their moment, and a browser skips what is hidden. So Tab goes to the next one in the
   page's order and brings the page to it: data-at (progress of its scene) on the control or around it says where. data-if: only while the scene has that class */
let focused = null; let seeking = 0; let pending = null; // pending: on its way there
const sceneOf = (el) => E.scenes.find((s) => s.el.contains(el));
const usable = (el) => !el.disabled && el.getClientRects().length > 0 && !el.closest('dialog,[aria-hidden=true]') && (!el.closest('[data-if]') || !!el.closest(`.${el.closest('[data-if]').dataset.if}`)) && (el.tagName === 'SUMMARY' || !el.closest('details:not([open])')) && (!!sceneOf(el)?.pinned || getComputedStyle(el).visibility === 'visible');
function tab(e) {
  if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || E.still || document.querySelector('dialog[open]')) return;
  const all = [...document.querySelectorAll('a[href],button,input,summary')].filter(usable); const now = pending ?? document.activeElement; const back = e.shiftKey; let i = all.indexOf(now);
  if (i < 0) { // nothing has the focus: go on from the last one, or from what is on screen
    const c = E.scenes.indexOf(E.current); if (focused && sceneOf(focused) === E.current) i = all.indexOf(focused);
    if (i < 0) { if (E.ty < E.lvh * 0.5) return; const n = all.findIndex((x) => E.scenes.indexOf(sceneOf(x)) >= c); if (n < 0) return; i = back ? n : n - 1; }
  }
  const el = all[i + (back ? -1 : 1)]; if (!el) return; e.preventDefault(); focused = el; reach(el);
}
function reach(el) {
  const s = sceneOf(el); const me = ++seeking; pending = null; if (!s?.pinned) { el.focus(); return; }
  const here = () => { const b = el.getBoundingClientRect(); return s.on && !(Math.abs(s.p - el.dataset.at) > 0.035) && getComputedStyle(el).visibility === 'visible' && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth; };
  if (here()) { el.focus({ preventScroll: true }); return; }
  pending = el; scrollTo({ top: s.t0 + s.track * +(el.closest('[data-at]')?.dataset.at ?? 0.5), behavior: 'instant' }); let n = 0;
  const look = () => { if (me !== seeking) return; if (here() || n > 100) { pending = null; el.focus({ preventScroll: true }); } else { n++; wake(); setTimeout(look, 40); } }; setTimeout(look, 60);
}

/* ---------- registering and starting ---------- */
export function scene(id, get) {
  const el = document.getElementById(id); if (!el) return;
  const s = { id, el, get, top: 0, t0: 0, raw: 0, track: 0, h: 0, p: 0, come: 0, state: '', on: false, pinned: false, prev: E.scenes.at(-1), hole: el.dataset.hole?.split(',').map(Number) };
  s.ctx = Object.assign(Object.create(E), {
    id, el, p: 0, come: 0, track: 0, stage: el.querySelector('.stage'), safe: el.querySelector('.safe'), pointer: E.pointer,
    $: (c) => el.querySelector(c), $$: (c) => [...el.querySelectorAll(c)],
    /** the pill's word while this scene is the current one; null = data-word. tone: colour of the ring */
    word(w, tone) { s.word = w; s.tone = tone; },
    /** ask for the Mark in this frame. See mark.js */
    mark(o) { s.ask = o; },
    stageTop: () => stageTop(s), measure, wake,
    /** scroll position at which the walk is pinned (scenes 1 and 2 share one shot) */
    walkTop: () => E.scenes[1].top,
  });
  E.scenes.push(s);
}

export function start() {
  clearTimeout(window.ggLate); if (!root.classList.contains('js')) root.classList.add('js', 'still'); // we came too late: the page already gave up on moving
  E.mark = new Mark(document.querySelector('.mark'), E, stageTop);
  E.ty = E.y = scrollY; E.pointer.tx = E.pointer.x = innerWidth / 2; E.pointer.ty = E.pointer.y = innerHeight / 2;
  measure(); E.y = E.ty;
  addEventListener('scroll', () => { E.ty = scrollY; wake(); }, { passive: true });
  addEventListener('resize', () => { kept ??= place(); clearTimeout(E.rz); E.rz = setTimeout(measure, 80); });
  new ResizeObserver(() => { clearTimeout(E.ro); E.ro = setTimeout(measure, 120); }).observe(document.body);
  document.fonts?.ready.then(measure); addEventListener('load', measure);
  addEventListener('focusin', (e) => { focused = e.target; }); addEventListener('pageshow', () => { E.ty = scrollY; measure(); });
  addEventListener('pagehide', () => { try { sessionStorage.setItem('gg-y', scrollY); } catch {} });
  document.addEventListener('visibilitychange', wake);
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => location.reload());
  const P = E.pointer;
  const at = (e) => { if (!P.on || (e.type === 'pointerdown' && e.pointerType !== 'mouse')) { P.on = true; P.x = P.x || e.clientX; } P.tx = e.clientX; P.ty = e.clientY; P.type = e.pointerType; P.at = E.t; wake(); };
  addEventListener('pointermove', at, { passive: true });
  addEventListener('pointerdown', (e) => { P.down = true; at(e); }, { passive: true });
  for (const n of ['pointerup', 'pointercancel']) addEventListener(n, () => { P.down = false; wake(); }, { passive: true });
  // links inside the page: land where the scene is already telling its story (data-land = 0..1 of its track)
  const land = (id, smooth) => {
    const s = E.scenes.find((x) => x.id === id); if (!s || E.still) return false;
    scrollTo({ top: s.t0 + s.track * (+s.el.dataset.land || 0), behavior: smooth && Math.abs(s.t0 - E.ty) < E.lvh * 3 ? 'smooth' : 'instant' }); return true;
  };
  addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]'); if (!a || e.metaKey || e.ctrlKey) return; const id = a.hash.slice(1);
    if (E.still || !E.scenes.some((x) => x.id === id)) return; e.preventDefault(); if (location.hash !== a.hash) history.pushState(null, '', a.hash); // first the entry, then the jump: so Back knows where you were
    land(id, true); const f = document.getElementById(id); f.tabIndex = -1; f.focus({ preventScroll: true });
  });
  // a shared link: the browser jumps to the section's first pixel, also a while after loading. Until the visitor moves, we have the last word
  if (location.hash && performance.getEntriesByType('navigation')[0]?.type === 'navigate') {
    let own = true; const go = () => own && land(location.hash.slice(1), false); go();
    for (const n of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(n, () => { own = false; }, { once: true, passive: true });
    const late = () => { for (const t of [0, 150, 500, 1100]) setTimeout(go, t); }; if (document.readyState === 'complete') late(); else addEventListener('load', late); setTimeout(() => { own = false; }, 6000);
  }
  addEventListener('keydown', tab);
  if (E.still) { // one good picture per scene, loaded when near
    const io = new IntersectionObserver((v) => v.forEach((x) => { if (x.isIntersecting) { const s = E.scenes.find((z) => z.el === x.target); io.unobserve(x.target); if (!s.state) load(s); } }), { rootMargin: '80% 0px' });
    E.scenes.forEach((s) => io.observe(s.el));
    addEventListener('scroll', () => { const m = scrollY + innerHeight / 2; E.y = scrollY; pill(E.scenes.find((s) => m >= s.top && m < s.top + s.h)); }, { passive: true });
  }
  wake();
}
