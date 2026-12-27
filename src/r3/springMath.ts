// The numbers behind springs and the coverage strip. Pure: no imports, so Node runs it directly
// (tools/r3-parts.test.mjs).

export type SpringSpec = { stiffness: number; damping: number };

/**
 * Where a spring (mass 1) is `t` seconds after leaving `from` with speed `v0` (units a second) towards `to`.
 * Same closed form as React Native's own spring, including its rule that a damping ratio above 1 moves like 1, so the
 * answer matches what the native animation is showing.
 */
export function springAt(from: number, to: number, v0: number, spec: SpringSpec, t: number): { x: number; v: number } {
  if (t <= 0) return { x: from, v: v0 };
  const w0 = Math.sqrt(spec.stiffness);
  const zeta = spec.damping / (2 * w0);
  const d0 = from - to; // distance left, signed
  if (zeta < 1) {
    const w1 = w0 * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * w0 * t);
    const b = (v0 + zeta * w0 * d0) / w1;
    const sin = Math.sin(w1 * t);
    const cos = Math.cos(w1 * t);
    return {
      x: to + e * (d0 * cos + b * sin),
      v: e * ((b * w1 - zeta * w0 * d0) * cos - (d0 * w1 + zeta * w0 * b) * sin),
    };
  }
  const e = Math.exp(-w0 * t);
  const b = v0 + w0 * d0;
  return { x: to + e * (d0 + b * t), v: e * (b - w0 * (d0 + b * t)) };
}

/** The same spring without any bounce (damping ratio 1), for the serious screens. */
export const noBounce = (s: SpringSpec): SpringSpec => ({ stiffness: s.stiffness, damping: 2 * Math.sqrt(s.stiffness) });

export const clamp = (x: number, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Past the ends of its range a dragged thing follows the finger at a sixth of the speed. */
export function rubber(x: number, lo: number, hi: number): number {
  if (x > hi) return hi + (x - hi) * 0.16;
  if (x < lo) return lo - (lo - x) * 0.16;
  return x;
}

export function nearestIndex(list: readonly number[], x: number): number {
  let best = 0;
  for (let i = 1; i < list.length; i++) if (Math.abs(list[i] - x) < Math.abs(list[best] - x)) best = i;
  return best;
}

/** Smallest signed turn, in degrees, from `from` to `to`: -180..180, positive to the right. */
export function turnTo(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

export const BARS = 72; // one bar for every 5 degrees

/**
 * The coverage strip: which bars are checked, left to right, with the way the phone faces in the middle.
 * `bins` is the native coverage (36 bins of 10 degrees, or already 72); bin 0 starts at 0 degrees.
 */
export function stripBars(bins: ArrayLike<number | boolean>, heading: number): boolean[] {
  const out: boolean[] = new Array(BARS).fill(false);
  const n = bins.length;
  if (n === 0) return out;
  for (let i = 0; i < BARS; i++) {
    const deg = (((heading + (i + 0.5 - BARS / 2) * 5) % 360) + 360) % 360;
    out[i] = Number(bins[Math.floor((deg / 360) * n) % n]) > 0.5;
  }
  return out;
}

/** Where a direction sits along the strip, 0 (left end) to 1 (right end). */
export const stripPos = (heading: number, deg: number) => (turnTo(heading, deg) + 180) / 360;
