// The depth model, as far as a scan has to know about it: when to offer it, and what to say when a room got no distances
// (docs/ROOM3D.md). Pure: Node runs it directly (tools/r3-scan.test.mjs, tools/r3-camera.test.mjs).
import type { FlatWhy } from '../data/types';

/** depthStatus().whyNot and RoomResult.depthWhy, and 'off' = this app or this setting has no depth model at all. null = the next room gets distances */
export type DepthWhy = null | 'absent' | 'unsupported' | 'failed' | 'hot' | 'memory' | 'slow' | 'off';

/**
 * Why a room has no distances. `before` = asked when the turn ended, which is when native decides. Null = it has them, or nobody
 * could expect any: no model, a phone that can't, the old pictures.
 */
export function flatWhy(measured: boolean, before: DepthWhy | undefined, now?: () => DepthWhy): FlatWhy | null {
  if (measured || before === undefined || before === 'absent' || before === 'unsupported' || before === 'off') return null;
  if (before !== null) return before;
  // It began and gave up. Heat lasts, so that can still be seen; memory comes and goes, so nobody would know
  return now?.() === 'hot' ? 'hot' : 'failed';
}

const FLAT: readonly string[] = ['hot', 'memory', 'failed', 'slow'] satisfies FlatWhy[];
/**
 * The same from what native says itself (RoomResult.depthWhy). An unknown reason is still one. "later" is stored as hot: whether it
 * is still coming is only known while the app runs (depthStatus().later).
 */
export function flatOf(measured: boolean, why: string | null): FlatWhy | null {
  if (measured || why === null || why === 'absent' || why === 'unsupported' || why === 'off') return null;
  if (why === 'later') return 'hot';
  return FLAT.includes(why) ? (why as FlatWhy) : 'failed';
}

/** The card before a scan. Once: `asked` is set by either button, and by starting a scan without an answer. */
export const offersDepth = (o: { asked: boolean; /** nothing runs, and it is a room that will be scanned */ idle: boolean; why: DepthWhy }): boolean =>
  !o.asked && o.idle && o.why === 'absent';
