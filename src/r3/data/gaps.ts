// "Not seen yet" (060): what the newest scan of a room did not see. A place that was left before it was turned past, one that was
// skipped, and what was hidden or too far from the first place and nobody went to. Objects are not recognised, so it never says
// "behind the curtain", only which way it is and that something is in the way. Pure: Node runs
// it directly (tools/r3-history.test.mjs).
import type { Asked, PlaceRecord, SpotKey } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { EXTRA_SPOT, SPOTS } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { nameOfPlace, neededSlices, SLICES } from './scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { scansOf } from './verdict.ts';

export type Gap = {
  /** for the marker and the panel; never the id of a find */
  id: string;
  spot: SpotKey;
  /** where to stand: "Beside the bed", or why to go there: "Behind something" */
  name: string;
  scanId: string;
  scannedAt: number;
  /** skipped: nobody stood there. part: it was left halfway */
  kind: 'skipped' | 'part';
  /** still to turn past */
  degrees: number;
  /** its middle, degrees from the 0 of `from`; null = nothing is known of it */
  rel: number | null;
  /** the place `rel` is counted from: this one, or the first one, which could not see it */
  from: SpotKey;
  /** why this place was asked for. Left out = the first place, or one of a fixed list */
  why?: Asked['why'];
};

/** docs/08: "Show at most three". */
export const MAX_GAPS = 3;
/** A finished spot can have one open slice of 5 degrees: that is no gap. */
const MIN_DEGREES = 15;
/** A spot is added to its own scan only for so long. After that it would be called part of a visit it doesn't belong to. */
export const FINISH_WITHIN_MS = 24 * 3_600_000;
export const canFinish = (g: Pick<Gap, 'scannedAt'>, now: number) => now - g.scannedAt < FINISH_WITHIN_MS;

export const isGapId = (id: string | null | undefined): boolean => !!id?.startsWith('gap:');

export function gapsOf(rec: PlaceRecord, roomId: string): Gap[] {
  const scan = scansOf(rec, roomId)[0];
  const room = rec.rooms.find((r) => r.id === roomId);
  // Another kind of room was chosen since: it has other spots, so these can't be finished
  const usual = room ? [...SPOTS[room.kind], EXTRA_SPOT].map((s) => s.key) : [];
  if (scan?.spots.some((v) => !v.asked && !usual.includes(v.key))) return [];
  if (!scan || scan.state === 'running' || !scan.spots.some((v) => v.coverage.some((c) => c > 0))) return [];
  return scan.spots.flatMap((v, i): Gap[] => {
    const base = { id: `gap:${v.key}`, spot: v.key, name: nameOfPlace(v), scanId: scan.id, scannedAt: scan.startedAt, from: v.key, ...(v.asked ? { why: v.asked.why } : {}) };
    const need = neededSlices(i, v);
    const step = 360 / SLICES;
    if (v.state === 'skipped') return [{ ...base, kind: 'skipped', degrees: need.filter(Boolean).length * step, rel: v.asked?.rel ?? null, from: v.asked ? scan.spots[0].key : v.key }];
    // Not reached yet: "Carry on" goes there anyway
    if (v.state !== 'todo' || !v.coverage.some((c) => c > 0)) return [];
    const open = need.map((n, k) => n && !(v.coverage[k] > 0));
    const degrees = open.filter(Boolean).length * step;
    return degrees < MIN_DEGREES ? [] : [{ ...base, kind: 'part', degrees, rel: widest(open) }];
  }).slice(0, MAX_GAPS);
}

/** Middle of the longest run of open slices, -180..180. */
function widest(open: readonly boolean[]): number {
  const n = open.length;
  let best = { from: 0, len: 0 };
  for (let i = 0; i < n; i++) {
    if (!open[i] || (open[(i + n - 1) % n] && !open.every(Boolean))) continue;
    let len = 1;
    while (len < n && open[(i + len) % n]) len++;
    if (len > best.len) best = { from: i, len };
  }
  const middle = (best.from + best.len / 2) * (360 / n);
  return ((middle + 180) % 360) - 180;
}
