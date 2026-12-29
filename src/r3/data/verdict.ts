// What a glint is called, and what that makes of a room and a place. Pure: Node runs it directly.
// docs/ROUND3.md, decision 2. Measured on our 10 labelled scans: every flag taken together was right 9 of 24 times, the
// strongest spot of a close-up with a score of 0.85 or more was right 7 of 7 times. Only that one may say "Likely a camera".
import type { SpotBand } from '@glint';

// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { DECIDED_WORDS, FIND_WORDS, STATUS } from './copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { degreesOf, neededSlices } from './scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { missedPart } from '../scan/plan.ts';
import type { Elsewhere, Find, PlaceRecord, Scan, UserVerdict, Verdict } from './types';

export const LIKELY_MIN_SCORE = 0.85;

export type Judged = { id: number; score: number; band: SpotBand; dropped?: string | null; /** px of view 0 */ x?: number; y?: number; features?: { barrelPx?: number } };

/** A part of view 0, px. */
export type Part = { x0: number; y0: number; x1: number; y1: number };

/** Two shines this near are one thing, px of a 960 x 1280 view: the distance that tools/eval.py also counts as "the same spot". */
export const SAME_THING = 40;

/**
 * The one place that turns detector output into a verdict. Only spots worth keeping are in the answer: an ordinary or
 * dropped spot is not a find. `source`: 'object' = close-up, 'room' = room sweep (never more than "Not sure").
 */
export function verdictsOf(source: 'object' | 'room', spots: readonly Judged[]): Map<number, 'likely' | 'unsure'> {
  const flagged = spots.filter((s) => s.band !== 'ordinary' && !s.dropped);
  const top = strongest(flagged);
  return new Map(
    flagged.map((s) => [s.id, source === 'object' && s === top && s.band === 'look_closer' && s.score >= LIKELY_MIN_SCORE ? 'likely' : 'unsure']),
  );
}

function strongest<T extends Judged>(spots: readonly T[]): T | null {
  return spots.reduce<T | null>((best, s) => (best === null || s.score > best.score ? s : best), null);
}

export type CloseUp = {
  /** null = it could not be judged (too few views): say so, and change nothing */
  verdict: Verdict | null;
  /** the spot to show, if any was flagged */
  spotId: number | null;
  /** something shone back, and it can't be said to be the thing that was asked about */
  elsewhere?: Elsewhere;
};

/**
 * The answer of a close-up scan of one thing. `asked`: the thing is known already, and this is where the person was told to hold
 * it. Then only a shine there can be its own, and only if no other one there is as clear: in a close-up of a webcam (2026-12-29)
 * the lens gave no mark, and two other things inside the corners did. Which of two it is, nobody can tell from their places.
 * One in a dark round barrel is clearer than one without (barrelPx): in two of our webcam's close-ups the lens was the strongest
 * mark, and two other things shone inside the corners too. That is one webcam; a shiny round knob can have a barrel as well.
 * And one inside that is not good enough for "likely" is not the answer while a clearer one lies outside: then the thing was
 * not held in the corners (two of our labelled scans).
 */
export function closeUpVerdict(r: { spots: readonly Judged[]; enoughViews: boolean }, asked: Part | null = null): CloseUp {
  if (!r.enoughViews) return { verdict: null, spotId: null };
  const verdicts = verdictsOf('object', r.spots);
  const flagged = r.spots.filter((s) => verdicts.has(s.id));
  const there = asked ? flagged.filter((s) => isIn(asked, s)) : flagged;
  const top = strongest(there);
  const weak = top !== null && !(isClear(top) && top.score >= LIKELY_MIN_SCORE);
  if (flagged.length > 0 && (!top || (weak && flagged.some((s) => isClear(s) && s.score > top.score && !there.includes(s))))) return { verdict: 'unsure', spotId: null, elsewhere: 'beside' };
  const rivals = there.filter((s) => (top && inBarrel(top) ? inBarrel(s) : isClear(s) || !(top && isClear(top))));
  if (asked && top && rivals.some((s) => Math.hypot(s.x! - top.x!, s.y! - top.y!) > SAME_THING)) return { verdict: 'unsure', spotId: null, elsewhere: 'several' };
  return top ? { verdict: verdicts.get(top.id) ?? 'unsure', spotId: top.id } : { verdict: 'fine', spotId: null };
}

const isClear = (s: Judged) => s.band === 'look_closer';
const inBarrel = (s: Judged) => isClear(s) && s.features?.barrelPx !== undefined;
const isIn = (p: Part, { x = NaN, y = NaN }: Pick<Judged, 'x' | 'y'>) => x >= p.x0 && x <= p.x1 && y >= p.y0 && y <= p.y1;

/** Did this one look say "likely"? A sweep never does (verdictsOf). */
export const saidLikely = (o: Pick<PlaceRecord['observations'][number], 'source' | 'band' | 'score'>) =>
  o.source === 'object' && o.band === 'look_closer' && o.score >= LIKELY_MIN_SCORE;

/**
 * A find that is looked at again. A lens only shines back within a few degrees of the way it faces, so one look without a
 * shine doesn't clear something that looked like a lens before: it goes to "Not sure", not to "No lens seen".
 */
export function afterCloseUp(before: Verdict, now: Verdict | null): Verdict {
  if (now === null) return before;
  if (before === 'likely') return now === 'fine' ? 'unsure' : 'likely';
  return now;
}

/** Did it give off light in the dark sweep? A close-up without a shine says nothing about that. */
export const glowed = (observations: readonly Pick<PlaceRecord['observations'][number], 'source'>[]) => observations.some((o) => o.source === 'dark');

// ---- one find ----

/** Names of the marker states (parts/Marker.tsx STATES). */
export type FindShown = 'confirmed' | 'likely' | 'unsure' | 'fine';

/** What the user decided always wins. */
export function shownAs(f: Pick<Find, 'verdict' | 'userVerdict'>): FindShown {
  if (f.userVerdict === 'confirmed') return 'confirmed';
  return f.userVerdict === 'none' ? f.verdict : 'fine';
}

export function findWords(f: Pick<Find, 'verdict' | 'userVerdict'>): string {
  return f.userVerdict === 'none' ? FIND_WORDS[f.verdict] : DECIDED_WORDS[f.userVerdict];
}

const RANK: Record<FindShown, number> = { confirmed: 0, likely: 1, unsure: 2, fine: 3 };

/** What to look at first: confirmed, likely, not sure, fine; the strongest first within each; then the oldest. */
export function sortFinds(finds: readonly Find[], scoreOf: (findId: string) => number): Find[] {
  return [...finds].sort(
    (a, b) => RANK[shownAs(a)] - RANK[shownAs(b)] || scoreOf(b.id) - scoreOf(a.id) || a.at - b.at || (a.id < b.id ? -1 : 1),
  );
}

// ---- a room ----

/**
 * Which list colour to use: orangeText, amberText or text2 in tokens.ts. 'nothing' = scanned, and nothing was found: grey, never
 * green, because green reads as if the room was fine, and no scan can say that. 'grey' = not scanned yet.
 */
export type Tone = 'orange' | 'amber' | 'nothing' | 'grey';

/** The list of places that an older version stored has 'green' for it, until that place is written again. */
export const foundNothing = (tone: Tone | 'green'): boolean => tone === 'nothing' || tone === 'green';

export type RoomStatus = {
  tone: Tone;
  words: string;
  confirmed: number;
  /** likely, not decided yet */
  look: number;
  unsure: number;
  /** the newest scan stopped halfway: offer "Carry on" */
  unfinished: boolean;
  /** of the newest scan that counts */
  spotsDone: number;
  spotsTotal: number;
  scannedAt: number | null;
  /** the last time anything happened here, also a close-up without a scan */
  lastAt: number | null;
  /** at a finished spot the torch hardly showed: finding nothing there means nothing */
  torchWeak: boolean;
  /**
   * the scan has ended, and a place in it was left halfway: finding nothing there means nothing either. Not `unfinished`: there
   * is nothing to carry on. Missing = a list stored by an older version
   */
  partOpen?: boolean;
  /** weaker ones of the sweep behind one row, never looked at. Missing = a list stored by an older version */
  faint?: number;
};

const doneSpots = (s: Scan) => s.spots.filter((v) => v.state === 'done').length;
const newestFirst = (a: Scan, b: Scan) => b.startedAt - a.startedAt;

/** Scans of a room, newest first. */
export const scansOf = (rec: PlaceRecord, roomId: string): Scan[] => rec.scans.filter((s) => s.roomId === roomId).sort(newestFirst);

/**
 * The finds that describe the room now: those of the newest scan that finished at least one spot and anything newer, plus
 * older ones that are confirmed or likely. A new scan that simply missed something must not make it disappear, and finds of
 * two scans can't be matched without positions (ROUND3 decision 5).
 */
export const currentFinds = (rec: PlaceRecord, roomId: string): Find[] => splitFinds(rec, roomId).main;

/** The faint rest of `currentFinds`: kept and listed behind one row, never counted as something to look at. */
export const fainterFinds = (rec: PlaceRecord, roomId: string): Find[] => splitFinds(rec, roomId).faint;

/**
 * How many "Not sure" glints of a sweep a room asks the person to look at. In a real, untidy bedroom three sweeps left more
 * than twenty (2026-12-27), and nobody can check that many. The strongest come first (docs/08: "show the strongest first").
 * One that the detector wants a closer look at is never folded away, however many there are: that is where a real lens would be.
 * A decision keeps its place among the five. Otherwise the next faint one came up for each one settled, and the number on the
 * screen never went down (seen in a real room, 2026-12-29).
 */
export const MAX_UNSURE = 5;

function splitFinds(rec: PlaceRecord, roomId: string): { main: Find[]; faint: Find[] } {
  const scans = scansOf(rec, roomId);
  const base = scans.find((s) => doneSpots(s) > 0) ?? scans[0];
  const since = base?.startedAt ?? -Infinity;
  const seen = new Map<string, number>();
  const score = new Map<string, number>();
  const swept = new Map<string, number>(); // the score of the sweep alone: a close-up must not push another one out of the five
  const closeUp = new Set<string>();
  const strong = new Set<string>();
  for (const o of rec.observations) {
    if (o.band === 'look_closer') strong.add(o.findId);
    if (o.windows === null) closeUp.add(o.findId); // only a sweep counts windows
    else swept.set(o.findId, Math.max(swept.get(o.findId) ?? 0, o.score));
    seen.set(o.findId, Math.max(seen.get(o.findId) ?? -Infinity, o.at));
    score.set(o.findId, Math.max(score.get(o.findId) ?? 0, o.score));
  }
  const now = rec.finds.filter((f) => {
    if (f.roomId !== roomId) return false;
    const s = shownAs(f);
    return s === 'confirmed' || s === 'likely' || f.firstSeenScanId === base?.id || Math.max(f.at, seen.get(f.id) ?? 0) >= since;
  });
  const all = sortFinds(now, (id) => (score.get(id) ?? 0) + (strong.has(id) ? 10 : 0)); // a score is never above 1
  // Who the five are does not depend on what was decided since: as they stood when the sweep ended
  const asked = now.filter((f) => swept.has(f.id) && (f.userVerdict !== 'none' || closeUp.has(f.id) || f.verdict === 'unsure'))
    .map((f): Find => ({ ...f, verdict: 'unsure', userVerdict: 'none' }));
  const five = new Set(sortFinds(asked, (id) => (swept.get(id) ?? 0) + (strong.has(id) ? 10 : 0)).slice(0, MAX_UNSURE).map((f) => f.id));
  const faint = new Set(all.filter((f) => shownAs(f) === 'unsure' && swept.has(f.id) && !closeUp.has(f.id) && !strong.has(f.id) && !five.has(f.id)));
  return { main: all.filter((f) => !faint.has(f)), faint: all.filter((f) => faint.has(f)) };
}

export function roomStatus(rec: PlaceRecord, roomId: string): RoomStatus {
  const scans = scansOf(rec, roomId);
  const newest = scans[0];
  const base = scans.find((s) => doneSpots(s) > 0) ?? newest;
  const { main: finds, faint } = splitFinds(rec, roomId);
  const n = (k: FindShown) => finds.filter((f) => shownAs(f) === k).length;
  const [confirmed, look, unsure] = [n('confirmed'), n('likely'), n('unsure')];
  // A "done" scan without one finished spot checked nothing: never call that "Nothing found".
  const unfinished = !!newest && (newest.state !== 'done' || doneSpots(newest) === 0);
  const half = base?.spots.find((v, i) => v.state === 'todo' && v.coverage.some((c) => c > 0) && missedPart(v.coverage, neededSlices(i, v)) !== null);
  const s = {
    confirmed, look, unsure, unfinished, partOpen: half !== undefined, faint: faint.length,
    spotsDone: base ? doneSpots(base) : 0,
    spotsTotal: base ? base.spots.length : 0,
    scannedAt: newest ? (newest.endedAt ?? newest.startedAt) : null,
    lastAt: lastAtOf(rec, roomId, newest),
    torchWeak: !!base?.spots.some((v) => v.state === 'done' && v.torchWeak),
  };
  const more = unsure > 0 ? [STATUS.notSure(unsure)] : [];
  if (confirmed > 0) return { ...s, tone: 'orange', words: [STATUS.confirmed, ...(look > 0 ? [STATUS.toLookAt(look)] : []), ...more].join(', ') };
  if (look > 0) return { ...s, tone: 'orange', words: [STATUS.toLookAt(look), ...more].join(', ') };
  if (unsure > 0) return { ...s, tone: 'amber', words: STATUS.notSure(unsure) };
  if (unfinished) return { ...s, tone: 'amber', words: unfinishedWords(newest) };
  if (!newest) return { ...s, tone: 'grey', words: STATUS.notScanned };
  if (s.torchWeak) return { ...s, tone: 'amber', words: STATUS.torchWeak };
  // Degrees only of the turn round the room: of a later place they would read as if no more of the room had been looked at
  if (half) return { ...s, tone: 'amber', words: half === base?.spots[0] ? STATUS.turned(degreesOf(half.coverage)) : STATUS.goOn(s.spotsDone) };
  // The five are settled, and fainter ones were never looked at: say so, "Nothing to look at" would hide them
  if (faint.length > 0) return { ...s, tone: 'nothing', words: STATUS.fainterLeft(faint.length) };
  // Something that was marked once and then looked fine, or was decided about, was still found
  const marked = new Set(rec.observations.filter((o) => o.band !== 'none').map((o) => o.findId));
  return { ...s, tone: 'nothing', words: finds.some((f) => f.userVerdict !== 'none' || marked.has(f.id)) ? STATUS.nothingLeft : STATUS.nothing };
}

function lastAtOf(rec: PlaceRecord, roomId: string, newest: Scan | undefined): number | null {
  const mine = new Set(rec.finds.filter((f) => f.roomId === roomId).map((f) => f.id));
  const times = [
    ...(newest ? [newest.endedAt ?? newest.startedAt] : []),
    ...(rec.checks ?? []).filter((c) => c.roomId === roomId).map((c) => c.at),
    ...rec.finds.filter((f) => mine.has(f.id)).map((f) => f.at), ...rec.observations.filter((o) => mine.has(o.findId)).map((o) => o.at),
  ];
  return times.length > 0 ? Math.max(...times) : null;
}

/** How many places. "1 of 3" only for a scan from before, which had a list: of any other nobody knows how many it takes. */
export function stoodWords(spots: Scan['spots']): string {
  const done = spots.filter((v) => v.state === 'done').length;
  return STATUS.spots(done, spots.length === 1 || spots.some((v) => v.asked) ? done : spots.length);
}

function unfinishedWords(s: Scan): string {
  const done = doneSpots(s);
  const listed = s.spots.length > 1 && !s.spots.some((v) => v.asked);
  const turned = Math.max(0, ...s.spots.map((v) => v.coverage.filter((c) => c > 0).length * 5));
  const progress = done > 0 ? (!listed && s.spots.some((v) => v.state === 'todo') ? STATUS.goOn(done) : stoodWords(s.spots))
    : turned > 0 && !listed ? STATUS.turned(turned) : STATUS.started;
  if (s.pausedWhy !== 'call') return progress;
  return `${STATUS.pausedByCall}, ${done > 0 ? progress : progress.toLowerCase()}`;
}

// ---- a place ----

export type PlaceStatus = { tone: Tone; words: string };

/** From the status of its rooms, so the list of places doesn't have to open every place. */
export function placeStatus(rooms: readonly RoomStatus[]): PlaceStatus {
  const sum = (k: 'confirmed' | 'look' | 'unsure') => rooms.reduce((n, r) => n + r[k], 0);
  const scanned = rooms.filter((r) => r.scannedAt !== null);
  const left = rooms.filter((r) => r.scannedAt === null || r.unfinished).length;
  if (sum('confirmed') > 0) return { tone: 'orange', words: STATUS.confirmed };
  if (sum('look') > 0) return { tone: 'orange', words: STATUS.toLookAt(sum('look')) };
  if (sum('unsure') > 0) return { tone: 'amber', words: STATUS.notSure(sum('unsure')) };
  if (scanned.length === 0) return { tone: 'grey', words: STATUS.notScanned };
  if (left > 0) return { tone: 'amber', words: STATUS.roomsLeft(left) };
  if (rooms.some((r) => r.torchWeak)) return { tone: 'amber', words: STATUS.torchWeak };
  const half = rooms.find((r) => r.partOpen);
  if (half) return { tone: 'amber', words: half.words };
  return { tone: 'nothing', words: rooms.some((r) => r.words === STATUS.nothingLeft || (r.faint ?? 0) > 0) ? STATUS.nothingLeft : STATUS.nothing };
}

/** Closing a case needs a reason; confirming is not one. */
export const isDismissal = (u: UserVerdict): u is Exclude<UserVerdict, 'none' | 'confirmed'> => u !== 'none' && u !== 'confirmed';
