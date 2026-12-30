// Shapes of the liquid parts, as SVG path data. Pure: only springMath, so Node runs it directly
// (tools/r3-parts.test.mjs). Values from the design's voPour (voice shape) and voEdge (edge arrow).
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp, mix } from './springMath.ts';

const TAU = Math.PI * 2;
const n1 = (x: number) => Math.round(x * 10) / 10;

// ---- The voice shape: a drop with smaller drops round it ----

/** How much it is listening, talking, thinking (0..1 each) and how loud (0..1). */
export type VoiceMix = { listen: number; talk: number; think: number; level: number };

type Ball = { x: number; y: number; r2: number };

function balls(t: number, m: VoiceMix, R: number): Ball[] {
  const out: Ball[] = [];
  const add = (x: number, y: number, r: number) => {
    if (r > 0.3) out.push({ x, y, r2: r * r });
  };
  const core = R * (0.44 + 0.1 * m.talk * m.level - 0.16 * m.think + 0.08 * m.listen * m.level);
  add(0, R * 0.05 * Math.sin(t * 1.7), core);
  for (let i = 0; i < 3; i++) {
    const a = i * 2.094 + t * 0.7;
    const e = R * (0.13 + 0.07 * Math.sin(t * 1.3 + i * 2));
    add(Math.cos(a) * e, Math.sin(a) * e, core * 0.55 * (1 - m.think));
  }
  for (let i = 0; i < 6; i++) {
    const w = 0.5 + 0.5 * Math.sin(t * (6 + i * 1.3) + i * 2.1);
    const u = (t * 0.9 + i / 6) % 1;
    // talking throws drops out, listening pulls them in, thinking turns three of them round the middle
    let r = mix(R * (0.42 + m.talk * m.level * (0.25 + 0.5 * w)), R * (1.7 - 1.25 * u), m.listen);
    let s = mix(R * (0.15 * m.talk + 0.13 * m.talk * w * m.level), R * 0.2 * Math.sin(Math.PI * u) * (0.5 + m.level), m.listen);
    r = mix(r, R * 0.52, m.think);
    s = mix(s, i < 3 ? R * 0.27 : 0, m.think);
    const a = mix((i / 6) * TAU + t * 0.5, (i / 3) * TAU + t * 4.2, m.think);
    add(Math.cos(a) * r, Math.sin(a) * r, s);
  }
  for (let i = 0; i < 3 && m.talk > 0.05; i++) {
    const u = (t * 0.75 + i / 3) % 1;
    add(Math.sin(i * 4 + t) * R * 0.35, -R * (0.5 + 1.75 * u), R * 0.24 * (1 - u) * m.talk * (0.25 + m.level));
  }
  return out;
}

function field(bs: Ball[], x: number, y: number): number {
  let f = 0;
  for (const b of bs) f += b.r2 / ((x - b.x) ** 2 + (y - b.y) ** 2 + 0.5);
  return f;
}

/** Distance from (cx, cy) along each of `n` directions to where the liquid ends. */
function outline(bs: Ball[], cx: number, cy: number, n: number, max: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const dx = Math.cos((i / n) * TAU);
    const dy = Math.sin((i / n) * TAU);
    const stride = max / 14;
    let hi = stride;
    while (hi < max && field(bs, cx + dx * hi, cy + dy * hi) > 1) hi += stride;
    let lo = hi - stride;
    for (let k = 0; k < 5; k++) {
      const mid = (lo + hi) / 2;
      if (field(bs, cx + dx * mid, cy + dy * mid) > 1) lo = mid;
      else hi = mid;
    }
    out.push(lo);
  }
  return out;
}

/** A smooth closed curve through points: each point bends the line between the midpoints beside it. */
function smooth(pts: [number, number][]): string {
  const n = pts.length;
  const midX = (i: number) => n1((pts[i][0] + pts[(i + 1) % n][0]) / 2);
  const midY = (i: number) => n1((pts[i][1] + pts[(i + 1) % n][1]) / 2);
  let d = `M${midX(n - 1)} ${midY(n - 1)}`;
  for (let i = 0; i < n; i++) d += `Q${n1(pts[i][0])} ${n1(pts[i][1])} ${midX(i)} ${midY(i)}`;
  return `${d}Z`;
}

/** The voice shape around (0, 0). `R` is its size: 34 in the shutter. It reaches up to 2.3 R upwards. */
export function voicePath(t: number, m: VoiceMix, R: number): string {
  const bs = balls(t, m, R);
  if (bs.length === 0) return '';
  const N = 36;
  const main = outline(bs, 0, 0, N, R * 1.9);
  let d = smooth(main.map((r, i) => [Math.cos((i / N) * TAU) * r, Math.sin((i / N) * TAU) * r]));
  for (const b of bs) {
    const far = Math.hypot(b.x, b.y);
    const i = Math.round((((Math.atan2(b.y, b.x) / TAU) % 1) + 1) % 1 * N) % N;
    if (far <= main[i]) continue; // part of the big drop
    const own = outline(bs, b.x, b.y, 12, R * 0.8);
    d += smooth(own.map((r, k) => [b.x + Math.cos((k / 12) * TAU) * r, b.y + Math.sin((k / 12) * TAU) * r]));
  }
  return d;
}

// ---- The edge arrow: liquid that swells from the screen's edge ----

/** The edge of a screen with round corners, walked clockwise from the middle of the bottom. */
export type Rim = { w: number; h: number; r: number; length: number };

export function rim(w: number, h: number, r: number): Rim {
  return { w, h, r, length: 2 * (w - 2 * r) + 2 * (h - 2 * r) + TAU * r };
}

/** The point `s` dp along the rim, and the direction pointing into the screen. */
export function rimPoint({ w, h, r, length }: Rim, s: number): { x: number; y: number; nx: number; ny: number } {
  const q = (Math.PI / 2) * r;
  let d = ((s % length) + length) % length;
  const corner = (cx: number, cy: number, a0: number) => {
    const a = a0 + d / r;
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, nx: -Math.cos(a), ny: -Math.sin(a) };
  };
  if (d <= w / 2 - r) return { x: w / 2 - d, y: h, nx: 0, ny: -1 };
  d -= w / 2 - r;
  if (d < q) return corner(r, h - r, Math.PI / 2);
  d -= q;
  if (d <= h - 2 * r) return { x: 0, y: h - r - d, nx: 1, ny: 0 };
  d -= h - 2 * r;
  if (d < q) return corner(r, r, Math.PI);
  d -= q;
  if (d <= w - 2 * r) return { x: r + d, y: 0, nx: 0, ny: 1 };
  d -= w - 2 * r;
  if (d < q) return corner(w - r, r, -Math.PI / 2);
  d -= q;
  if (d <= h - 2 * r) return { x: w, y: r + d, nx: -1, ny: 0 };
  d -= h - 2 * r;
  if (d < q) return corner(w - r, h - r, 0);
  d -= q;
  return { x: w - r - d, y: h, nx: 0, ny: -1 };
}

/** Where on the rim a direction points, seen from a little above the middle. 0 = right, PI / 2 = down. */
export function rimTowards(R: Rim, dir: number): number {
  const cx = R.w / 2;
  const cy = R.h * 0.47;
  const off = (s: number) => {
    const p = rimPoint(R, s);
    const a = Math.atan2(p.y - cy, p.x - cx) - dir;
    return Math.abs(Math.atan2(Math.sin(a), Math.cos(a)));
  };
  let best = 0;
  let least = Infinity;
  const look = (s: number) => {
    const o = off(s);
    if (o < least) {
      least = o;
      best = s;
    }
  };
  for (let i = 0; i < 90; i++) look((i / 90) * R.length);
  const from = best;
  for (let i = -12; i <= 12; i++) look(from + (i / 12) * (R.length / 90));
  return best;
}

/** The thin line all round, with the corners outside it filled: it frames the picture while the arrow shows. */
export function framePath({ w, h, r }: Rim, width = 1.6): string {
  const a = width;
  const c = r;
  return (
    `M-2 -2H${w + 2}V${h + 2}H-2Z` +
    `M${a + c} ${a}H${w - a - c}A${c} ${c} 0 0 1 ${w - a} ${a + c}V${h - a - c}A${c} ${c} 0 0 1 ${w - a - c} ${h - a}` +
    `H${a + c}A${c} ${c} 0 0 1 ${a} ${h - a - c}V${a + c}A${c} ${c} 0 0 1 ${a + c} ${a}Z`
  );
}

/**
 * The drop at `at` dp along the rim. `size` 0..1.15 how far it has swelled, `t` seconds (breathing and ripples; hold it
 * still for no movement), `layer` 0 the drop, 1 and 2 the paler ones behind it, `grow` makes room for larger text.
 */
export function dropPath(R: Rim, at: number, size: number, t: number, layer: 0 | 1 | 2, grow = 1): string {
  const side = Math.abs(rimPoint(R, at).nx);
  const deep = mix(66, 96, side) * grow * (1 + 0.025 * Math.sin(t * 3.1));
  const wide = mix(74, 66, side) * grow * (1 + layer * 0.16);
  const reach = 400;
  const inner: string[] = [];
  const edge: string[] = [];
  for (let d = -reach; d <= reach; d += Math.abs(d + 1) < 112 ? 6 : 16) { // fine where it bends
    const p = rimPoint(R, at + d);
    const a = Math.abs(d);
    const w =
      size *
      (deep * (1 + layer * 0.17) * Math.exp(-Math.pow(a / wide, 2.5)) +
        (13 + 7 * layer) * Math.exp((-a * a) / 26000) * (0.82 + 0.18 * Math.sin(t * 4.6 - a * 0.045 + layer)));
    inner.push(`${n1(p.x + p.nx * w)} ${n1(p.y + p.ny * w)}`);
    edge.push(`${n1(p.x - p.nx * 2)} ${n1(p.y - p.ny * 2)}`);
  }
  return `M${inner.join('L')}L${edge.reverse().join('L')}Z`;
}

/** Further along the rim than this the drop is a film of 2 dp at most. */
const FILM = 260;

/**
 * The part of the screen that dropPath() needs at `at`, whole dp. The drawing is made as small as this, because Android
 * paints it on the processor and makes a new bitmap of its full size for every change.
 */
export function dropBox(R: Rim, at: number, grow = 1): { x: number; y: number; w: number; h: number } {
  let [x0, y0, x1, y1] = [R.w, R.h, 0, 0];
  const side = Math.abs(rimPoint(R, at).nx);
  // The same numbers as dropPath, for the largest layer at its largest swell
  const deep = 1.15 * (mix(66, 96, side) * grow * 1.025 * 1.34 + 27);
  const wide = mix(74, 66, side) * grow * 1.32;
  for (let d = -FILM; d <= FILM; d += 10) {
    const p = rimPoint(R, at + d);
    const w = 1.15 * 27 + deep * Math.exp(-Math.pow(Math.max(0, Math.abs(d) - 10) / wide, 2.5));
    for (const k of [0, w]) {
      x0 = Math.min(x0, p.x + p.nx * k);
      y0 = Math.min(y0, p.y + p.ny * k);
      x1 = Math.max(x1, p.x + p.nx * k);
      y1 = Math.max(y1, p.y + p.ny * k);
    }
  }
  const [x, y] = [Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0))];
  return { x, y, w: Math.ceil(Math.min(R.w, x1)) - x, h: Math.ceil(Math.min(R.h, y1)) - y };
}

/** Direction on the screen towards something `turn` degrees away: to the side, lower the further behind you it is. */
export function edgeDirection(turn: number): number {
  const drop = clamp((Math.abs(turn) - 40) / 140) * 0.75;
  return turn < 0 ? Math.PI - drop : drop;
}
