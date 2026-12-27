// "Not seen yet" (060): what the newest scan of a room did not turn past. We know directions, not surfaces, so there is no
// "behind the curtain" here: only a spot that was skipped, or one that was left before it was all the way round. Pure: Node runs
// it directly (tools/r3-history.test.mjs).
import type { PlaceRecord, SpotKey } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { EXTRA_SPOT, SPOT_BY_KEY, SPOTS } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { neededSlices, SLICES } from './scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { scansOf } from './verdict.ts';

export type Gap = {
  /** for the marker and the panel; never the id of a find */
  id: string;
  spot: SpotKey;
  /** where to stand: "Beside the bed" */
  name: string;
  scanId: string;
  scannedAt: number;
  /** skipped: nobody stood there. part: it was left halfway */
  kind: 'skipped' | 'part';
  /** still to turn past */
  degrees: number;
  /** the middle of the widest open part, degrees from the spot's 0; null = nothing is known of it */
  rel: number | null;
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
  if (scan?.spots.some((v) => !usual.includes(v.key))) return [];
  if (!scan || scan.state === 'running' || !scan.spots.some((v) => v.coverage.some((c) => c > 0))) return [];
  return scan.spots.flatMap((v, i): Gap[] => {
    const base = { id: `gap:${v.key}`, spot: v.key, name: SPOT_BY_KEY[v.key].name, scanId: scan.id, scannedAt: scan.startedAt };
    const need = neededSlices(i);
    const step = 360 / SLICES;
    if (v.state === 'skipped') return [{ ...base, kind: 'skipped', degrees: need.filter(Boolean).length * step, rel: null }];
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
