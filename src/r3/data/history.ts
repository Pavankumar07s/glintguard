// "Bedroom over time" (023): the scans of a room, and what can honestly be said about the difference between the newest two. A
// find is a direction from where someone stood, and directions of two scans can only be compared while the phone kept the same
// sense of direction. Even then a glint that is marked once may have been there all the time: a lens shines back only within a
// few degrees. So this never says that something is new. Pure: Node runs it directly (tools/r3-history.test.mjs).
import type { Find, Observation, PlaceRecord, Scan, SpotVisit, Zone } from './types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { separation } from '../scan/live.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { turnTo } from '../springMath.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { SLICES } from './scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { currentFinds, roomStatus, scansOf, shownAs, type Tone } from './verdict.ts';

/** Nobody stands on exactly the same place twice, so the same thing can be some degrees further. */
export const SAME_WITHIN = 12;
/** Only this far from everything else is it certainly not one of them. In between nothing is said. */
export const APART_FROM = 25;

export type Compared =
  | { matched: false }
  | {
    matched: true;
    /** marked in the newer scan, and nothing near that direction in the older one, which did look there */
    onlyNow: Find[];
    onlyBefore: Find[];
    both: number;
    /** finds that nothing can be said about */
    unclear: number;
  };

const finished = (s: Scan) => s.spots.some((v) => v.state === 'done');

/** The newest two scans that finished a spot. Null = there are no two. */
export function compareScans(rec: PlaceRecord, roomId: string): Compared | null {
  const [now, before] = scansOf(rec, roomId).filter(finished);
  if (!now || !before) return null;
  const pairs = now.spots.flatMap((a) => {
    const b = before.spots.find((v) => v.key === a.key);
    // The second place of one scan is not the second place of another: only the first one has a name
    const ok = b && !a.asked && !b.asked && a.state === 'done' && b.state === 'done' && !a.torchWeak && !b.torchWeak && a.heading && a.heading.session === b.heading?.session;
    return ok ? [{ now: a, before: b }] : [];
  });
  if (pairs.length === 0) return { matched: false };

  const spots = new Map(pairs.map((p) => [p.now.key, p]));
  const pointsOf = (s: Scan) => rec.observations.flatMap((o) => {
    const p = pointOf(o);
    return o.scanId === s.id && p ? [{ ...p, findId: o.findId, spot: o.spotKey }] : [];
  });
  const [here, there] = [pointsOf(now), pointsOf(before)];
  // What is worth a word: not the fainter ones, and not what the user has settled
  const main = new Set(currentFinds(rec, roomId).map((f) => f.id));
  const finds = (s: Scan) => rec.finds.filter((f) => f.roomId === roomId && f.firstSeenScanId === s.id && shownAs(f) !== 'fine' && (s !== now || main.has(f.id)));

  let [both, unclear] = [0, 0];
  const only = (list: Find[], mine: typeof here, others: typeof here, other: 'now' | 'before'): Find[] => list.filter((f) => {
    const p = mine.find((x) => x.findId === f.id);
    const pair = p?.spot ? spots.get(p.spot) : undefined;
    if (!p || !pair || p.session !== pair.now.heading?.session) {
      unclear++;
      return false;
    }
    const near = others.filter((x) => x.spot === p.spot && x.session === p.session).map((x) => separation(p.bearing, p.elevation, x.bearing, x.elevation));
    const nearest = Math.min(Infinity, ...near);
    if (nearest >= APART_FROM && lookedThere(pair[other], p.bearing)) return true;
    // Counted once, from the newer scan
    if (nearest <= SAME_WITHIN) both += other === 'before' ? 1 : 0;
    else unclear++;
    return false;
  });
  const onlyNow = only(finds(now), here, there, 'before');
  const onlyBefore = only(finds(before), there, here, 'now');
  return { matched: true, onlyNow, onlyBefore, both, unclear };
}

const pointOf = (o: Observation) => (o.direction?.heading
  ? { bearing: o.direction.heading.bearing + o.direction.rel, elevation: o.direction.elevation, session: o.direction.heading.session }
  : null);

/** Was this direction, and 10 degrees to each side of it, turned past? */
function lookedThere(v: SpotVisit, bearing: number): boolean {
  if (!v.heading) return false;
  const rel = turnTo(v.heading.bearing, bearing);
  return [-10, -5, 0, 5, 10].every((d) => v.coverage[Math.floor(((((rel + d) % 360) + 360) % 360) / (360 / SLICES)) % SLICES] > 0);
}

export type ScanLine = { id: string; at: number; zone: Zone; words: string; tone: Tone };

/** Every scan of a room, newest first, with what it found on its own: the words are those of a room that had only this scan. */
export function scanLines(rec: PlaceRecord, roomId: string): ScanLine[] {
  return scansOf(rec, roomId).map((s) => {
    const seen = new Set(rec.observations.filter((o) => o.scanId === s.id).map((o) => o.findId));
    const finds = rec.finds.filter((f) => f.roomId === roomId && (f.firstSeenScanId === s.id || seen.has(f.id)));
    const ids = new Set(finds.map((f) => f.id));
    const alone: PlaceRecord = { ...rec, scans: [s], finds, observations: rec.observations.filter((o) => ids.has(o.findId)), checks: [] };
    const { words, tone } = roomStatus(alone, roomId);
    return { id: s.id, at: s.startedAt, zone: s.zone, words, tone };
  });
}
