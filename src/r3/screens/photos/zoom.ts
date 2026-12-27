// How a photo follows the fingers: pinch, move, and what letting go means. Everything is measured from the middle of the screen, in
// dp. Pure: Node runs it directly (tools/r3-settings.test.mjs).

export type Zoom = { scale: number; x: number; y: number };
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };

export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 5;
export const TAP_ZOOM = 2.5;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** How large a photo is when all of it is on the screen. `ratio` = width : height. */
export const fitted = (box: Size, ratio: number): Size =>
  box.width / box.height > ratio ? { width: box.height * ratio, height: box.height } : { width: box.width, height: box.width / ratio };

/** Two fingers: what was between them stays between them. It gives a little past the ends. */
export function pinch(start: Zoom, factor: number, from: Point, to: Point): Zoom {
  const scale = clamp(start.scale * factor, 0.6, MAX_ZOOM * 1.3);
  const k = scale / start.scale;
  return { scale, x: to.x - (from.x - start.x) * k, y: to.y - (from.y - start.y) * k };
}

/** Where it comes to rest: not smaller than the screen, not further in than MAX_ZOOM, and never pushed off the screen. */
export function settle(z: Zoom, box: Size, fit: Size): Zoom {
  const scale = clamp(z.scale, 1, MAX_ZOOM);
  if (scale === 1) return NO_ZOOM;
  const k = scale / z.scale;
  const room = (all: number, seen: number) => Math.max(0, (all * scale - seen) / 2);
  const [rx, ry] = [room(fit.width, box.width), room(fit.height, box.height)];
  return { scale, x: clamp(z.x * k, -rx, rx), y: clamp(z.y * k, -ry, ry) };
}

/** Two taps: in to the place that was tapped, or back out. */
export function tapZoom(now: Zoom, at: Point, box: Size, fit: Size): Zoom {
  return now.scale > 1.05 ? NO_ZOOM : settle(pinch(NO_ZOOM, TAP_ZOOM, at, at), box, fit);
}

/** Which way a finger goes, once it is clear. */
export const axisOf = (dx: number, dy: number): 'x' | 'y' | null => (Math.hypot(dx, dy) < 7 ? null : Math.abs(dx) > Math.abs(dy) ? 'x' : 'y');

/** Letting go after moving sideways: 1 = the next photo, -1 = the one before, 0 = stay. `v` in dp a millisecond. */
export function turnBy(dx: number, v: number, hasPrevious: boolean, hasNext: boolean): -1 | 0 | 1 {
  const far = Math.abs(dx) > 90 || (Math.abs(v) > 0.45 && Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 12);
  if (!far) return 0;
  return dx < 0 ? (hasNext ? 1 : 0) : hasPrevious ? -1 : 0;
}

/** Letting go after pulling down. */
export const closes = (dy: number, v: number): boolean => dy > 90 || (dy > 20 && v > 0.6);
