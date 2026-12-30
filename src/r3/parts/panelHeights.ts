// The heights of a panel (docs/ROOMVIEW.md, 3.1). Pure: Node runs it directly (tools/r3-room.test.mjs).
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp } from '../springMath.ts';

/** 'fit': as tall as its content. 'room': low is the name and the Scan button. 'tiles': low is the title and its tiles. */
export type Heights = 'fit' | 'room' | 'tiles';

/** Low and middle, dp at normal text size. Tall is as tall as the content needs. */
export const LOW_AND_MIDDLE = { room: [88, 306], tiles: [188, 408] } as const;
export const lowOf = (heights: Heights, scale: number): number => (heights === 'fit' ? 0 : LOW_AND_MIDDLE[heights][0] * scale);

/**
 * Low, middle and tall, or one height when the low one leaves nothing out.
 * `content`: how tall the content is, with `pad` of empty space under it. `first`: how tall the part is that must always be seen;
 * with long names it needs more than the low height. `short`: that part is all there is to see low, so the panel is no taller.
 */
export function panelStops(heights: Heights, p: { content: number; tallest: number; scale: number; first?: number; short?: boolean; pad?: number }): number[] {
  const full = Math.min(p.tallest, p.content);
  if (heights === 'fit') return [full];
  const low = Math.min(full, p.short && p.first ? p.first : Math.max(lowOf(heights, p.scale), p.first ?? 0));
  if (p.content - (p.pad ?? 0) <= low + 0.5) return [low];
  return [low, clamp(LOW_AND_MIDDLE[heights][1] * p.scale, low, full), full];
}

/** The next height that is really another one. From the tallest: `round` = the lowest again, else null. */
export function nextStop(stops: readonly number[], stop: number, by: 1 | -1, round = false): number | null {
  const now = stops[clamp(stop, 0, stops.length - 1)];
  for (let i = stop + by; i >= 0 && i < stops.length; i += by) if (Math.abs(stops[i] - now) > 0.5) return by > 0 ? i : stops.findIndex((h) => Math.abs(h - stops[i]) <= 0.5);
  return round && stop > 0 && Math.abs(stops[0] - now) > 0.5 ? 0 : null;
}
