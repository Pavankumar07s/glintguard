/**
 * Room light check for the camera screens. Glint and lens tests work best in a dark room: room light
 * washes out the torch's reflection. The phone's ambient light sensor (front, next to the screen)
 * tells us when the room lights are on, so the screen can ask for them to be turned off.
 *
 * Pure logic only (no React Native imports), so `npm test` can load it directly.
 * Thresholds are first guesses from typical room levels, not yet tuned on a phone.
 */

export const ROOM_LIGHT = {
  /** median lux at or above this: the room lights are on (a lit room is usually 100-500 lux) */
  BRIGHT_LUX: 50,
  /** median lux at or below this: dark enough (the phone's own screen adds a few lux) */
  DARK_LUX: 25,
  /** readings older than this are dropped */
  WINDOW_MS: 1500,
  /** no verdict from fewer readings than this */
  MIN_SAMPLES: 3,
} as const;

export type LightLevel = 'unknown' | 'dark' | 'bright';
export type LuxSample = { t: number; lux: number };

export function median(values: readonly number[]): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** A new window with the reading added and old readings dropped. Bad readings return the window unchanged. */
export function addSample(window: readonly LuxSample[], s: LuxSample, windowMs: number = ROOM_LIGHT.WINDOW_MS): readonly LuxSample[] {
  if (!Number.isFinite(s.lux) || s.lux < 0 || !Number.isFinite(s.t)) return window;
  return [...window.filter((x) => s.t - x.t < windowMs), s];
}

/** Level from the median of the window, with hysteresis so the warning does not flicker. */
export function classifyLight(prev: LightLevel, window: readonly LuxSample[]): LightLevel {
  if (window.length < ROOM_LIGHT.MIN_SAMPLES) return prev;
  const lux = median(window.map((s) => s.lux));
  if (lux >= ROOM_LIGHT.BRIGHT_LUX) return 'bright';
  if (lux <= ROOM_LIGHT.DARK_LUX) return 'dark';
  return prev === 'bright' ? 'bright' : 'dark';
}
