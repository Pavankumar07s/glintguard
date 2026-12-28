// The room scan as one state machine (handoff docs/08-behaviour.md, changed by docs/ROUND3.md decisions 1, 3 and 4).
// Pure: `next(machine, event)` gives the new machine and a list of effects; the screen feeds it camera and sensor events and
// carries the effects out in order. Node runs it directly (tools/r3-scan.test.mjs).
//
//   ready -> (lowBattery) -> scanning <-> holdStill, lost, paused -> (moving -> scanning ...) -> building -> done
//   leaving = the question "Leave this scan?", over any state where something would be lost
//
// One full turn first. When it is analysed, planNext (scan/plan.ts) says whether that was enough, or which one place to look from
// as well (docs/ROOM3D.md, 4.4). So nobody knows at the start how many rounds there will be, and nothing may say so.
//
// A round is one native room sweep. A sweep can't be paused, only finished, so a pause finishes it and carrying on starts
// another one, whose directions are added to the same place. What a sweep turned past only counts once the native side
// has analysed it (`sweepDone`): a sweep that was cancelled or failed has checked nothing.
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { addLayout, askedOf, gapsLeft, missedPart, PLAN, planNext, type RoomGap, runsOf, stepsOf } from '../scan/plan.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { turnTo } from '../springMath.ts';
import type { FxName } from '../tokens.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { BUILDING, LATER, ROUND, SCAN, SPOT_BY_KEY, WAY } from './copy.ts';
import type { Asked, Heading, PauseWhy, RoomKind, SpotKey, SpotVisit } from './types';
import type { RoomLayout } from '@glint';

/** Every number of the scan. The design's own unless marked "ours". */
export const LIMITS = {
  /** degrees a second */
  tooFast: 95,
  fastClears: 60,
  lostOver: 210,
  lostAfterMs: 120,
  foundUnder: 26,
  foundAfterMs: 1500,
  /** ours: the native side only takes a picture under about 14 degrees a second, so say "slow down" when it takes none */
  unsteadyMs: 1500,
  holdMs: 1900,
  /** ours: turning this far from where the hold began is "moving away" */
  holdAwayDeg: 15,
  /** part of the slices at which a sweep is ended. Whether the place is done is decided by what was analysed (missedPart) */
  doneAt: 0.985,
  /** ours: when to say "Nearly there" */
  nearlyAt: 0.75,
  /** a sweep with fewer views can't be judged (the same rule as the Round 2 room scan) */
  minViews: 3,
  lowBattery: 15,
  lowSpaceBytes: 100 * 1024 * 1024,
  /** PowerManager.THERMAL_STATUS_*: 3 severe, 4 critical (ours) */
  hotAt: 3,
  tooHotAt: 4,
} as const;

export const SLICES = 72;
export type Phase = 'ready' | 'lowBattery' | 'scanning' | 'holdStill' | 'paused' | 'lost' | 'moving' | 'building' | 'done' | 'leaving';
/** torch and gyro: a room scan can't run at all. */
export type Issue = 'battery' | 'space' | 'torch' | 'gyro';
/** What a pause or the leave question goes back to. A hold is not among them: its comparison has to start over. */
type Active = 'scanning' | 'lost' | 'moving';

export type Sweep = {
  /** finishing: finishScan() was called; wait for the result before starting another */
  state: 'starting' | 'running' | 'finishing';
  heading: Heading | null;
  /** 36 native bins of 10 degrees from the sweep's own start; not analysed yet */
  bins: boolean[];
};

/**
 * What comes after the turn that is still being analysed, from ProgressEvent.roomPlan. Only for showing: the machine itself
 * stays where it is, stores nothing of this, and takes every interruption as always. The result has the last word.
 */
export type Soon = {
  plan: PlanNews;
  /** what the scan will be when the result says the same */
  machine: Machine;
  /** it was said */
  told: boolean;
  /** decided about the places in `machine` meanwhile. Done with the result */
  choices: ({ type: 'skip'; place: SpotVisit } | { type: 'add' })[];
  /** they stand at the next place already: begin as soon as the result is in */
  there: boolean;
};
export type PlanNews = { views: number; bins: readonly boolean[]; heading: Heading | null; layout: RoomLayout | null };

export type Machine = {
  phase: Phase;
  /** how it ended; only set in `done` */
  outcome: 'finished' | 'saved' | 'discarded' | null;
  /** only for words: what may be in the way */
  kind: RoomKind;
  /** the places so far, in the order to stand at. The first is the full turn; others are added when they are needed */
  visits: SpotVisit[];
  at: number;
  /** "Scan one spot" */
  onlyOne: boolean;
  /** "Finish now": the running sweep is still analysed, and then it ends */
  ending: boolean;
  /** the same for this place only, because another one was added after "Finish now": the added one comes next */
  endHere: boolean;
  /** they were sent to the next place while this turn was still analysed. If it fails, nobody knows where they stand now */
  sent: boolean;
  /** "Carrying on. Turn slowly from here" is to be said with the next sweep: until then nothing is recorded */
  owesAgain: boolean;
  /** rounds that the scan asked for. Not those added by hand */
  rounds: number;
  /** middles of the parts that were asked for again from where they stand, degrees from its 0 */
  again: number[];
  /** what the first place could see, in the directions of its coverage; null = not known */
  layout: RoomLayout | null;
  /** null = not known yet, and always without a sweep that is being analysed */
  soon: Soon | null;
  /** the orientation session of now; null = not told */
  session: string | null;
  issues: Issue[];
  paused: { from: Active; why: PauseWhy } | null;
  leavingFrom: Active | 'paused' | null;
  sweep: Sweep | null;
  tooFast: boolean;
  unsteadySince: number | null;
  slow: boolean;
  fastSince: number | null;
  lostAt: number | null;
  hold: { since: number; last: number; turned: number } | null;
  /** glints that held still during this scan. The finds themselves come with each sweep's result. */
  marks: number;
  /** too dark or too bright to read. Nothing measures that yet: a lamp that is on is only said once, by the camera screen */
  light: 'ok' | 'dark' | 'bright';
  hot: boolean;
  saidNearly: boolean;
  /** 0..1 of real work, null = not known */
  buildProgress: number | null;
  /** null until building ends */
  picture: boolean | null;
};

export type DeviceCheck = {
  /** percent, -1 = unknown */
  battery: number;
  charging: boolean;
  freeBytes: number;
  torch: boolean;
  /** startOrientation().available */
  orientation: boolean;
};

export type ScanEvent =
  | { type: 'start'; device: DeviceCheck }
  /** the low battery panel */
  | { type: 'scanOne' } | { type: 'scanAll' } | { type: 'closePanel' }
  /** the big button while a scan runs: pause, carry on, or "I'm there" */
  | { type: 'shutter' }
  | { type: 'skip' }
  /** another place, by hand */
  | { type: 'addPlace' }
  /** enough: what is not seen yet stays unseen, and the result says so */
  | { type: 'finishNow' }
  /** the orientation session of now. A direction from another one means nothing */
  | { type: 'facing'; session: string }
  | { type: 'back' } | { type: 'keepGoing' } | { type: 'saveForLater' } | { type: 'discard' }
  /** native state 'scanning'. heading: from onOrientation, if known */
  | { type: 'sweepStarted'; heading: Heading | null }
  /** onViewCaptured. heading: its startBearing, which is where bin 0 points (the phone may have turned since 'scanning') */
  | { type: 'view'; bin: number; heading?: Heading | null }
  /** onScanComplete. ok = no error in the result. heading: RoomResult.startBearing with its session */
  | { type: 'sweepDone'; ok: boolean; views: number; bins: readonly boolean[]; heading: Heading | null; reason: 'done' | 'timeout' | 'user'; /** the torch hardly changed the picture */ torchWeak?: boolean;
    /** RoomResult.layout, from where this sweep began */ layout?: RoomLayout | null }
  /** ProgressEvent.roomPlan of the sweep that is being analysed */
  | ({ type: 'roomPlan' } & PlanNews)
  /** native state 'cancelled', startScan rejected, or onCameraError */
  | { type: 'sweepLost'; why: 'camera' | 'failed' }
  /** t = any clock in ms that only goes forward */
  | { type: 'motion'; dps: number; t: number }
  | { type: 'steady'; steady: boolean; t: number }
  /** the one point of a round that is worth a stop (scan/live.ts, POINT) */
  | { type: 'candidate'; t: number } | { type: 'candidateGone' }
  | { type: 'light'; light: 'ok' | 'dark' | 'bright' }
  | { type: 'heat'; thermal: number }
  /** 'user': "stop" was said */
  | { type: 'interrupt'; why: 'call' | 'hidden' | 'screenOff' | 'camera' | 'user' }
  | { type: 'buildProgress'; progress: number } | { type: 'built'; picture: boolean } | { type: 'skipPicture' };

export type Effect =
  | { type: 'startSweep'; spot: SpotKey }
  /** finishScan(): the result still comes as sweepDone */
  | { type: 'finishSweep' }
  /** cancelScan(): nothing of it is kept */
  | { type: 'cancelSweep' }
  | { type: 'saveSpot'; index: number; visit: SpotVisit }
  | { type: 'saveScan'; state: 'running' | 'paused' | 'done'; why: PauseWhy | null }
  | { type: 'discardScan' }
  | { type: 'buildPicture' }
  | { type: 'stopPicture' }
  | { type: 'fx'; name: FxName; about: 'find' | 'other' }
  /** a line for the screen, spoken only if the settings allow it (voice.ts sayAbout). `quiet`: what to show when it wasn't */
  | { type: 'say'; text: string; about: 'find' | 'other'; quiet?: string }
  | { type: 'exit' };

export type Step = { machine: Machine; effects: Effect[] };

const noSlices = (): number[] => new Array<number>(SLICES).fill(0);
const newVisit = (key: SpotKey, asked?: Asked, heading: Heading | null = null): SpotVisit =>
  ({ key, ...(asked ? { asked } : {}), state: 'todo', startedAt: null, endedAt: null, coverage: noSlices(), heading });

const isBegun = (visit: SpotVisit) => visit.coverage.some((c) => c > 0);
/** A round that the scan asked for, not one that was added by hand. */
const isRound = (v: SpotVisit) => !!v.asked && v.asked.why !== 'own';
/** A part of the first turn stayed open and the scan went on from there, by itself or by hand: not once more. */
const isLeftOpen = (visits: readonly SpotVisit[]) => visits[0].state === 'todo' && isBegun(visits[0])
  && visits.some((v) => isRound(v) || (v.asked !== undefined && v.state !== 'skipped' && isBegun(v)));
/** The first place there is still something to do at, after `at`. -1 = none. */
export const nextOpen = (visits: readonly SpotVisit[], at = -1) => visits.findIndex((v, i) => i > at && v.state === 'todo' && !(i === 0 && isLeftOpen(visits)));

/** Which way a place was asked for, as a heading: its 0 is there, so the part to turn past lies evenly round it. */
const towards = (first: SpotVisit | undefined, asked: Asked | undefined): Heading | null =>
  (first?.heading && asked && asked.rel !== null ? { bearing: (first.heading.bearing + asked.rel + 360) % 360, session: first.heading.session } : null);

/**
 * A scan that is ready to start: one full turn. `saved` = the places of a scan to carry on, also of one with a fixed list from
 * before: finished and skipped ones stay as they are; a half-finished one starts over, because after a restart nobody knows
 * which way its 0 pointed. With no place left to do, starting goes straight to building.
 *
 * `finish` = "Scan it now" of a place that was not seen yet: start at that one, also when it was skipped. `keep`: the phone
 * still knows which way its 0 points, so only the part that is open is left to turn past. The others stay as they were left.
 */
export function newScan(kind: RoomKind, saved?: readonly SpotVisit[], finish?: { spot: SpotKey; keep: boolean }): Machine {
  const started = saved?.length ? saved.map((old, i) => {
    const over = newVisit(old.key, old.asked, towards(saved[0], old.asked));
    if (finish?.spot === old.key && old.state !== 'done') return finish.keep && old.state === 'todo' ? old : over;
    if (finish && isBegun(old)) return old;
    return old.state !== 'todo' || (i === 0 && isLeftOpen(saved)) ? old : over;
  }) : [newVisit('middle')];
  // A first turn that begins again has another 0, so the directions that were asked for from the old one mean nothing now
  const anew = !!saved?.length && isBegun(saved[0]) && !isBegun(started[0]);
  const visits = !anew ? started : started.map((v) => (v.asked?.rel != null
    ? { ...v, asked: { ...v.asked, rel: null }, ...(v.state === 'todo' ? { heading: null } : {}) } : v));
  const asked = visits.findIndex((v) => v.key === finish?.spot && v.state === 'todo');
  const first = asked >= 0 ? asked : nextOpen(visits);
  return {
    phase: 'ready', outcome: null, kind, visits, at: first >= 0 ? first : isLeftOpen(visits) ? visits.length - 1 : 0, onlyOne: false, ending: false, endHere: false, sent: false, owesAgain: false, rounds: visits.filter(isRound).length,
    again: [], layout: visits[0].layout ?? null, soon: null, session: null, issues: [], paused: null,
    leavingFrom: null, sweep: null, tooFast: false, unsteadySince: null, slow: false, fastSince: null, lostAt: null, hold: null,
    marks: 0, light: 'ok', hot: false, saidNearly: false, buildProgress: null, picture: null,
  };
}

// ---- coverage ----

/** Native bins (36 of 10 degrees from the sweep's start) as 72 slices of 5 degrees from a 0 that lies `offset` to the left. */
export function toSlices(bins: readonly boolean[], offset = 0): number[] {
  return noSlices().map((_, i) => {
    const deg = ((((i + 0.5) * 5 - offset) % 360) + 360) % 360;
    return bins[Math.floor(deg / 10) % 36] ? 1 : 0;
  });
}

/**
 * Which slices count for a place: all of them at the first one, and at one that was added by hand, where nobody knows which
 * part matters. At one that was asked for, and at the later ones of a fixed list, the part round its 0.
 */
export function neededSlices(index: number, visit?: Pick<SpotVisit, 'asked'>): boolean[] {
  return noSlices().map((_, i) => index === 0 || visit?.asked?.why === 'own' || Math.abs(turnTo(0, (i + 0.5) * 5)) < PLAN.half);
}

/** Is the direction a sweep started in comparable with the spot's 0? */
export const offsetOf = (visit: SpotVisit, sweep: Heading | null): number | null =>
  visit.heading === null || sweep === null || visit.heading.session !== sweep.session ? null : turnTo(visit.heading.bearing, sweep.bearing);

/**
 * What a sweep has looked at. A picture is wider than the 10 degrees it is filed under (about 27 to each side on the A52s,
 * and the design counts 15), so it covers its neighbours too. Without this, one slice turned past a little too fast kept a
 * finished circle open for ever (found on the phone, 2026-12-27).
 */
export const lookedAt = (bins: readonly boolean[]): boolean[] => bins.map((b, i) => b || bins[(i + bins.length - 1) % bins.length] || bins[(i + 1) % bins.length]);

function withBins({ torchWeak, ...visit }: SpotVisit, bins: readonly boolean[], heading: Heading | null, weak = false): SpotVisit {
  const offset = offsetOf(visit, heading);
  bins = lookedAt(bins);
  // Not comparable: only the new sweep can be trusted, and its start becomes the spot's 0.
  if (offset === null) return { ...visit, coverage: toSlices(bins), heading, ...(weak ? { torchWeak: true } : {}) };
  const add = toSlices(bins, offset);
  return { ...visit, coverage: visit.coverage.map((v, i) => (v || add[i] ? 1 : 0)), ...(weak || torchWeak ? { torchWeak: true } : {}) };
}

/** Done: no part of what is needed is open. A part too small to count was in the pictures beside it (PLAN.missed). */
const isDone = (visit: SpotVisit, index: number) => missedPart(visit.coverage, neededSlices(index, visit)) === null;

/** What the coverage is worked out from: it stays the same object while nothing in it changes. */
export type Covered = Pick<Machine, 'visits' | 'at' | 'sweep'>;

/** The spot being scanned, with what the running sweep has turned past so far. For the strip and the liquid. */
export function liveCoverage(m: Covered): number[] {
  const v = m.visits[m.at];
  // A sweep that is only starting has no direction yet: show what was there, not an empty circle
  return m.sweep?.heading ? withBins(v, m.sweep.bins, m.sweep.heading).coverage : v.coverage;
}

/**
 * The middle of the nearest part that is still open, in degrees from slice 0, so an arrow can lead there. Null when nothing is
 * open, or too much of it to point at one place. An arrow is shown when a place is nearly done, when a part of it was asked
 * for again, and when they face away from the part that was asked for.
 */
export function openPart(m: Covered & Partial<Pick<Machine, 'again'>>, facing: number): number | null {
  const visit = m.visits[m.at];
  const need = neededSlices(m.at, visit);
  const cover = liveCoverage(m);
  const away = !!visit.asked && !need[Math.floor((((facing % 360) + 360) % 360) / (360 / SLICES)) % SLICES];
  if (share(cover, m.at, visit) < LIMITS.nearlyAt && !away && !m.again?.length) return null;
  let best: number | null = null;
  for (const run of runsOf(cover.map((v, i) => need[i] && !(v > 0)))) {
    const middle = (run.from + run.len / 2) * (360 / SLICES);
    if (best === null || Math.abs(turnTo(facing, middle)) < Math.abs(turnTo(facing, best))) best = middle;
  }
  return best;
}

/** 0..1 of the slices this place needs. */
export function progressOf(m: Covered): number {
  return share(liveCoverage(m), m.at, m.visits[m.at]);
}

function share(coverage: readonly number[], index: number, visit: SpotVisit): number {
  const need = neededSlices(index, visit);
  const total = need.filter(Boolean).length;
  return coverage.filter((v, i) => need[i] && v > 0).length / total;
}

/** Degrees turned past; for "Turned past". */
export const degreesOf = (coverage: readonly number[]) => coverage.filter((v) => v > 0).length * (360 / SLICES);

// ---- words ----

/** What a place is called in a list. One that nobody has stood at has no number yet, only the reason to go there. */
export const nameOfPlace = (v: Pick<SpotVisit, 'key' | 'asked' | 'state'>): string =>
  (v.asked && v.state !== 'done' ? ROUND[v.asked.why] : SPOT_BY_KEY[v.key].name);

/** What is said and shown about a place: where to go, why, and what to do there. */
export type PlaceWords = { name: string; why: string; go: string; at: string };

/** `arrow` in it only while its direction is known, and only as seen from the first place: nobody knows where the phone is now. */
export function wordsFor(m: Pick<Machine, 'visits' | 'kind'>, index: number): PlaceWords {
  const v = m.visits[index];
  if (index === 0) return { name: SPOT_BY_KEY[v.key].name, why: '', go: '', at: SCAN.turn };
  const { asked } = v;
  if (!asked) return SPOT_BY_KEY[v.key];
  const name = nameOfPlace({ ...v, state: 'todo' });
  if (asked.why === 'own') return { name, why: ROUND.goOwn, go: ROUND.goOwn, at: ROUND.round };
  const reason = asked.why === 'far' ? ROUND.tooFar : ROUND.hides[m.kind];
  const steps = stepsOf(asked);
  const left = m.visits.some((x, i) => i > 0 && i < index && (x.state === 'done' || isBegun(x)));
  const way = !v.heading ? ROUND.noArrow : [...(left ? [ROUND.back] : []), steps === null ? ROUND.toArrow : ROUND.steps(steps)].join(' ');
  return { name, why: `${way} ${reason}`, go: `${name}. ${way}`, at: ROUND.sides };
}

/** The bearing the arrow to the next place points to, with its session. Null = there is no arrow. */
export const wayToPlace = (m: Machine): Heading | null => (m.visits[m.at].asked && m.visits[m.at].asked?.why !== 'own' ? m.visits[m.at].heading : null);

/** The next place, while the last turn is still being analysed: the scan as it will be. Null = there is none, or it is not known. */
const placeSoon = (m: Machine): Machine | null => (m.phase === 'scanning' && m.soon?.machine.phase === 'moving' ? m.soon.machine : null);
/** What to show: the scan itself, or already the way to the next place. Everything that is sent goes to the scan itself. */
export const viewOf = (m: Machine): Machine => placeSoon(m) ?? m;
/** "I'm there" was tapped, and the result is not in yet. */
export const waitsThere = (m: Machine): boolean => placeSoon(m) !== null && m.soon?.there === true;
/** The analysis is not over, and more is needed from where they stand. */
export const staysHere = (m: Machine): boolean => m.phase === 'scanning' && m.soon?.machine.phase === 'scanning';

/** The pill at the top. */
export function pillOf(m: Machine): { text: string; warn: boolean } {
  const warn = (text: string) => ({ text, warn: true });
  switch (m.phase) {
    case 'ready': case 'lowBattery': case 'building': case 'done':
      return { text: '', warn: false };
    case 'paused':
      return warn(m.paused ? PAUSED[m.paused.why] : SCAN.paused);
    case 'leaving':
      return { text: SCAN.paused, warn: false };
    case 'lost':
      return warn(SCAN.lost);
    case 'holdStill':
      return warn(SCAN.hold);
    default:
      if (m.tooFast || m.slow) return warn(SCAN.slow);
      if (m.light === 'dark') return warn(SCAN.dark);
      if (m.light === 'bright') return warn(SCAN.bright);
      if (m.phase === 'moving') return { text: ROUND.more, warn: false };
      if (m.again.length > 0) return { text: SCAN.follow, warn: false };
      return { text: neededSlices(m.at, m.visits[m.at]).every(Boolean) ? SCAN.round : SCAN.sides, warn: false };
  }
}

const PAUSED: Record<PauseWhy, string> = {
  user: SCAN.paused, hidden: SCAN.paused, screenOff: SCAN.paused, tooLong: SCAN.paused, saved: SCAN.paused, closed: SCAN.paused,
  call: SCAN.pausedCall, camera: SCAN.pausedCamera, failed: SCAN.pausedFailed, hot: SCAN.pausedHot,
};

export const spotsDone = (m: Machine) => m.visits.filter((v) => v.state === 'done').length;

// ---- arrows (docs/08-behaviour.md, Arrow and distance; there is no distance) ----

export const ARROW = {
  /** out of view by more than this: show the arrow */
  scan: 34, guide: 19,
  ahead: 10, behind: 130,
} as const;

export type Arrow = { show: boolean; words: string; say: string; ahead: boolean; /** -1 left .. 1 right, for fx pan */ pan: number };

/** `turn`: degrees to turn, positive to the right (turnTo of springMath, or turnToFind). */
export function arrow(turn: number, use: 'scan' | 'guide'): Arrow {
  const off = Math.abs(turn);
  const ahead = off < ARROW.ahead;
  const [words, say] = ahead ? [WAY.ahead, WAY.walk] : off > ARROW.behind ? [WAY.behind, WAY.sayBehind] : turn < 0 ? [WAY.left, WAY.sayLeft] : [WAY.right, WAY.sayRight];
  return { show: off > ARROW[use], words, say, ahead, pan: Math.sin((turn * Math.PI) / 180) };
}

/** Seconds between ticks while turning towards something. */
export const tickEvery = (turn: number) => 0.14 + Math.abs(turn) / 260;

/**
 * Degrees to turn to face a find. Null = the orientation session it was seen in is over, so the direction means nothing now:
 * say so (FIND.noDirection) rather than point somewhere.
 */
export function turnToFind(find: { rel: number; heading: Heading | null }, now: Heading | null): number | null {
  if (!find.heading || !now || find.heading.session !== now.session) return null;
  return turnTo(now.bearing, find.heading.bearing + find.rel);
}

// ---- the machine ----

const say = (text: string, about: 'find' | 'other' = 'other'): Effect => ({ type: 'say', text, about });
const fx = (name: FxName, about: 'find' | 'other' = 'other'): Effect => ({ type: 'fx', name, about });
const saveSpot = (m: Machine, index = m.at): Effect => ({ type: 'saveSpot', index, visit: m.visits[index] });
const same = (machine: Machine): Step => ({ machine, effects: [] });
const then = (a: Step, f: (m: Machine) => Step): Step => {
  const b = f(a.machine);
  return { machine: b.machine, effects: [...a.effects, ...b.effects] };
};

/** Moving warnings belong to the moment; they don't survive a pause. */
const calm = (m: Machine): Machine => ({ ...m, hold: null, tooFast: false, slow: false, unsteadySince: null, fastSince: null });

export function issuesOf(d: DeviceCheck): Issue[] {
  const out: Issue[] = [];
  if (!d.torch) out.push('torch');
  if (!d.orientation) out.push('gyro');
  if (d.battery >= 0 && d.battery <= LIMITS.lowBattery && !d.charging) out.push('battery');
  if (d.freeBytes >= 0 && d.freeBytes < LIMITS.lowSpaceBytes) out.push('space');
  return out;
}
/** With one of these there is nothing to start. */
export const blocked = (issues: readonly Issue[]) => issues.includes('torch') || issues.includes('gyro');

const nothingToDo = (m: Machine) => m.visits[m.at].state !== 'todo' && nextOpen(m.visits) < 0;

function begin(m: Machine, onlyOne: boolean): Step {
  const run: Machine = { ...m, onlyOne, issues: [] };
  const effects: Effect[] = [fx('start'), { type: 'saveScan', state: 'running', why: null }];
  // Its direction was taken away because the first turn begins again (newScan)
  run.visits.forEach((v, i) => { if (isRound(v) && v.asked?.rel === null) effects.push(saveSpot(run, i)); });
  // Saved while the last place was being analysed: only the end was missing.
  // Or the app was gone before the next place could be asked for: what the first turn could not see is stored with it.
  if (nothingToDo(run)) return then(then({ machine: run, effects }, plan), nextPlace);
  // Carrying on: the person has to go to the next place first, unless it is the first one, where they are now.
  if (run.at > 0) return then({ machine: run, effects }, toMoving);
  return then({ machine: { ...run, phase: 'scanning' }, effects: [...effects, say(isBegun(run.visits[0]) ? SCAN.again : SCAN.turn)] }, goOn);
}

/** While scanning with no sweep running: the place is done, or it needs (another) sweep. */
function goOn(m: Machine): Step {
  if (m.phase !== 'scanning') return same(m);
  if (m.sweep) return tell(m);
  if (m.ending) return m.visits.some(isBegun) ? finish(m) : pause(m, 'failed');
  if (m.endHere) return nextPlace(m);
  if (m.visits[m.at].state === 'done') return then({ machine: calm(m), effects: [fx('done')] }, nextPlace);
  return sweepAgain(m);
}

function sweepAgain(m: Machine): Step {
  return {
    machine: { ...m, sent: false, owesAgain: false, sweep: { state: 'starting', heading: null, bins: new Array<boolean>(36).fill(false) } },
    effects: [...(m.owesAgain ? [say(SCAN.again)] : []), { type: 'startSweep', spot: m.visits[m.at].key }],
  };
}

function setVisit(m: Machine, patch: Partial<SpotVisit>): Machine {
  return { ...m, visits: m.visits.map((v, i) => (i === m.at ? { ...v, ...patch } : v)) };
}

/** A direction of another orientation session. */
const isGone = (h: Heading, session: string | null) => session !== null && h.session !== session;
const freeKey = ({ visits }: Pick<Machine, 'visits'>): SpotKey | null => LATER.map((x) => x.key).find((k, i) => i >= visits.length - 1 && !visits.some((v) => v.key === k)) ?? null;
/** The place that comes after this one, -1 = none. With "Scan one spot" only one that the person added since. */
const waiting = (m: Machine) => m.visits.findIndex((v, i) => i > m.at && v.state === 'todo' && (!m.onlyOne || v.asked?.why === 'own'));

/** The places with one more, that is asked for or that nobody will go to any more (`skipped`). No free number = nothing is added. */
function placesWith(visits: readonly SpotVisit[], asked: Asked, state: 'todo' | 'skipped', session: string | null): SpotVisit[] {
  const key = freeKey({ visits: [...visits] });
  if (!key) return [...visits];
  const way = towards(visits[0], asked);
  return [...visits, { ...newVisit(key, asked, way && isGone(way, session) ? null : way), state }];
}
function withPlace(m: Machine, asked: Asked): Step {
  const visits = placesWith(m.visits, asked, 'todo', m.session);
  if (visits.length === m.visits.length) return same(m);
  const a: Machine = { ...m, visits };
  return { machine: a, effects: [saveSpot(a, a.visits.length - 1)] };
}
const askFor = (g: RoomGap): Asked => ({ why: g.why === 'far' ? 'far' : 'hidden', rel: g.rel, metres: g.metres });

/**
 * The place is done, or given up: is another one needed? Asked as soon as a result is in, also while the scan is paused or was
 * left, so that the answer is stored with it.
 */
function plan(m: Machine): Step {
  if (m.onlyOne || m.ending || waiting(m) >= 0) return same(m);
  const gap = planNext({ visits: m.visits, layout: m.layout, rounds: m.rounds });
  return gap ? withPlace({ ...m, rounds: m.rounds + 1 }, askFor(gap)) : same(m);
}

/** Will there be another place after this one, as far as is known now? What the first turn gives is only known with its result. */
export const goesOn = (m: Machine): boolean =>
  !m.ending && (waiting(m) >= 0 || (!m.onlyOne && planNext({ visits: m.visits, layout: m.layout, rounds: m.rounds }) !== null));

function nextPlace(m: Machine): Step {
  const at = waiting(m);
  return at >= 0 ? toMoving({ ...m, at }) : finish(m);
}

/** The most parts that are named as not seen, with those that were skipped ("Show at most three", docs/08). */
const NAMED = 3;

/**
 * The places of a scan that ends here, with what was not seen written down: places nobody stood at, and parts nobody was asked to
 * go to. Also for a scan that is ended without being open (End, in the note).
 */
export function endVisits(visits: readonly SpotVisit[], session: string | null = null): SpotVisit[] {
  // One that was left halfway stays as it is: how much of it is open is known.
  const ended = visits.map((v) => (v.state === 'todo' && !isBegun(v) ? { ...v, state: 'skipped' as const } : v));
  // Of a turn that was left halfway the open part is named, and the rest of the room is not known
  if (ended[0]?.state !== 'done') return ended;
  const room = Math.max(0, NAMED - ended.filter((v) => v.state === 'skipped').length);
  return gapsLeft(ended[0].layout ?? null, askedOf(ended)).slice(0, room).reduce((all, g) => placesWith(all, askFor(g), 'skipped', session), ended);
}

function finish(m: Machine): Step {
  const last: Machine = { ...m, visits: endVisits(m.visits, m.session) };
  const saved = last.visits.flatMap((v, i) => (v === m.visits[i] ? [] : [saveSpot(last, i)]));
  // Said only when nothing is left open; the result says how many places it was.
  // Not after a scan whose distances are gone though they had sent somebody on: other parts may have been hidden too
  const all = last.visits.every((v) => v.state === 'done') && (last.layout !== null || !last.visits.some(isRound));
  const done = last.visits.length === 1 ? SCAN.roundDone : SCAN.spotDone;
  // Saved as done before the picture is started: a crash while building loses only the picture.
  return {
    machine: { ...calm(last), phase: 'building', ending: false, endHere: false, sent: false, owesAgain: false, again: [], paused: null, leavingFrom: null, lostAt: null, saidNearly: false, buildProgress: null },
    effects: [...saved, { type: 'saveScan', state: 'done', why: null }, ...(all ? [say(done)] : []), fx('build'), { type: 'buildPicture' }],
  };
}

function toMoving(m: Machine): Step {
  const r: Machine = { ...calm(m), phase: 'moving', endHere: false, sent: false, owesAgain: false, saidNearly: false, again: [] };
  return { machine: r, effects: [say(wordsFor(r, r.at).go)] };
}

/** The turn is over: nothing is turned past any more, so there is nothing to hold still for, and no place to find again. */
const turned = (m: Machine): Machine => ({ ...calm(m), lostAt: null, phase: m.phase === 'holdStill' || m.phase === 'lost' ? 'scanning' : m.phase });

/** Ask the running sweep to end. One that has not begun has nothing to give. */
function endSweep(m: Machine): Step {
  if (!m.sweep || m.sweep.state === 'finishing') return same(m);
  if (m.sweep.state === 'starting') return { machine: { ...m, sweep: null }, effects: [{ type: 'cancelSweep' }] };
  return { machine: { ...turned(m), sweep: { ...m.sweep, state: 'finishing' } }, effects: [{ type: 'finishSweep' }] };
}

const activeOf = (p: Phase): Active | null => (p === 'holdStill' ? 'scanning' : p === 'scanning' || p === 'lost' || p === 'moving' ? p : null);

function pause(m: Machine, why: PauseWhy): Step {
  const from = activeOf(m.phase);
  if (!from) return same(m);
  const p: Machine = { ...calm(m), phase: 'paused', ending: false, owesAgain: false, paused: { from, why }, soon: untold(m.soon) };
  return then({ machine: p, effects: [{ type: 'saveScan', state: 'paused', why }] }, endSweep);
}

/** Is there still something to turn past here, as far as is known before the result? */
const carriesOn = (m: Machine): boolean => !m.endHere && (m.soon ? staysHere(m) : progressOf(m) < LIMITS.doneAt);

function goBackTo(m: Machine, was: Active): Step {
  // The sweep that lost its place has ended: the next one has its own start, so there is nothing to point back at
  const from = was === 'lost' && m.sweep ? 'scanning' : was;
  const r: Machine = { ...calm(m), phase: from, paused: null, leavingFrom: null, lostAt: null };
  const effects: Effect[] = [{ type: 'saveScan', state: 'running', why: null }];
  if (from === 'moving') return { machine: r, effects: [...effects, say(wordsFor(m, m.at).go)] };
  if (from === 'lost') return { machine: r, effects };
  // They had left for the next place, and this turn gave nothing: the next one must not begin where they are now
  if (r.sent && !r.sweep && r.visits[r.at].state !== 'done' && !r.endHere) {
    return { machine: { ...r, phase: 'paused', paused: { from, why: 'failed' }, sent: false }, effects: [{ type: 'saveScan', state: 'paused', why: 'failed' }, say(ROUND.failed)] };
  }
  // The last sweep is still read. Until it is, nothing is recorded, so "Turn slowly" comes with the next one. When every
  // direction was turned past there is nothing to turn for: what comes next is said with the result
  if (r.sweep) return then(carriesOn(r) ? { machine: { ...r, owesAgain: true }, effects: [...effects, say(SCAN.reading)] } : { machine: r, effects }, goOn);
  return then({ machine: r, effects: r.endHere || r.visits[r.at].state === 'done' ? effects : [...effects, say(SCAN.again)] }, goOn);
}

// ---- what comes next, before the result is in ----

/** After a pause it is said again, and nobody stands there any more. */
const untold = (s: Soon | null): Soon | null => s && { ...s, told: false, there: false };

/** The same place, whatever it is called: the arrow would hardly move. */
const samePlace = (a: SpotVisit, b: SpotVisit) => a.key === b.key && a.asked?.why === b.asked?.why
  && (a.asked?.rel == null || b.asked?.rel == null ? (a.asked?.rel ?? null) === (b.asked?.rel ?? null) : Math.abs(turnTo(a.asked.rel, b.asked.rel)) < PLAN.half / 2);

const OWN: Asked = { why: 'own', rel: null, metres: null };

/** Does to a scan what was decided while its result was still to come. Also to one that is paused or was left. */
function choose(s: Step, choices: Soon['choices']): Step {
  return choices.reduce((x, c) => then(x, (m) => {
    if (c.type === 'add') return withPlace(m, OWN);
    const i = waiting({ ...m, at: m.phase === 'moving' ? m.at - 1 : m.at });
    if (i < 0 || !samePlace(m.visits[i], c.place)) return same(m);
    if (m.phase === 'moving') return next(m, { type: 'skip' });
    const skipped: Machine = { ...m, visits: m.visits.map((v, k) => (k === i ? { ...v, state: 'skipped' } : v)) };
    return then({ machine: skipped, effects: [saveSpot(skipped, i)] }, plan);
  }), s);
}

/** Works out what the result will bring, by the same steps that the result takes. */
function foresee(m: Machine, soon: Pick<Soon, 'plan' | 'choices'>): Machine {
  const e = { type: 'sweepDone', ok: true, reason: 'user', ...soon.plan } as const;
  return choose(sweepDone({ ...m, soon: null, phase: 'scanning', paused: null, leavingFrom: null }, e), soon.choices).machine;
}
const foreseen = (m: Machine): Machine => (m.soon ? { ...m, soon: { ...m.soon, machine: foresee(m, m.soon) } } : m);

function roomPlan(m: Machine, plan_: PlanNews): Step {
  if (!m.sweep || m.sweep.state === 'starting' || m.soon || m.ending || plan_.views < LIMITS.minViews) return same(m);
  const machine = foresee(m, { plan: plan_, choices: [] });
  // The native side ended it by itself. Why comes with the result; without a finished place it may be a pause
  if (m.sweep.state === 'running' && machine.visits[m.at].state !== 'done') return same(m);
  return goOn({ ...turned(m), soon: { plan: plan_, machine, told: false, choices: [], there: false } });
}

/** Says where to go, once. */
function tell(m: Machine): Step {
  if (!m.soon || m.soon.told) return same(m);
  const to = placeSoon(m);
  return { machine: { ...calm(m), sent: m.sent || to !== null, soon: { ...m.soon, told: true } }, effects: to ? [fx('done'), say(wordsFor(to, to.at).go)] : [] };
}

/** The result, after something was shown already. The same: nothing is said twice. Something else: that counts, and it is said. */
function settle(m: Machine, soon: Soon, result: Step): Step {
  const s = choose(result, soon.choices);
  const shown = soon.told && soon.machine.phase === 'moving' ? soon.machine.visits[soon.machine.at] : null;
  const now = s.machine;
  if (now.phase === 'paused' && m.phase === 'scanning') return shown ? { machine: { ...now, sent: false }, effects: [...s.effects, say(ROUND.failed)] } : s;
  if (now.phase !== 'moving' || m.phase !== 'scanning' || !soon.told) return s;
  const place = now.visits[now.at];
  // What was said on the way to a place that was skipped since is not worth a word
  const quiet = s.effects.filter((e) => e.type !== 'say' && !(e.type === 'fx' && e.name === 'done'));
  if (!shown || !samePlace(shown, place)) return { machine: now, effects: [...quiet, fx('done'), say(`${ROUND.changed} ${wordsFor(now, now.at).go}`)] };
  return then({ machine: now, effects: quiet }, (x) => (soon.there ? next(x, { type: 'shutter' }) : same(x)));
}

function sweepDone(m: Machine, e: Extract<ScanEvent, { type: 'sweepDone' }>): Step {
  if (!m.sweep || m.outcome === 'discarded') return same(m);
  const asked = m.sweep.state === 'finishing';
  const good = e.ok && e.views >= LIMITS.minViews;
  // Every direction seemed to be turned past, so what is open now was missed; else they stopped halfway and know it.
  const whole = e.reason === 'done' || progressOf(m) >= LIMITS.doneAt;
  let r: Step = same({ ...m, sweep: null });
  if (good) r = keep(r.machine, e);
  if (activeOf(m.phase) === null) return r; // paused, leaving or ended: carrying on looks at the coverage again
  if (m.ending || m.endHere) return then(r, goOn);
  // Asked for by us because every direction was seen, or ended by itself.
  // Too few views is no failure when we ended it (paused and carried on at once): the next sweep goes on.
  if (!good && !(asked && e.ok)) return then(r, (x) => pause(x, 'failed'));
  const done = r.machine.visits[m.at].state === 'done';
  if (e.reason === 'timeout' && !asked && !done) return then(r, (x) => pause(x, 'tooLong'));
  if (good && whole && !done && m.phase === 'scanning') return then(r, askAgain);
  return then(r, goOn); // in holdStill and lost this waits until they are over
}

/** What a sweep gives, as far as a place needs it. */
export type Swept = Pick<Extract<ScanEvent, { type: 'sweepDone' }>, 'bins' | 'heading' | 'torchWeak' | 'layout'>;

/** Centimetres and hundredths are more than an estimate is worth, and it is stored with every scan. */
export function short(l: RoomLayout): RoomLayout {
  const r = <T extends number | null>(x: T) => (x === null ? x : Math.round(x * 100) / 100) as T;
  return { ...l, slices: l.slices.map((s) => ({ wall: r(s.wall), hidden: r(s.hidden), behind: r(s.behind), seen: r(s.seen) })) };
}

/** The place they stand at, with what a sweep turned past and could see. The first one keeps its distances, to carry on later. */
export function visitWith(m: Pick<Machine, 'visits' | 'at'>, e: Swept): SpotVisit {
  const { layout: had = null, ...before } = m.visits[m.at];
  const offset = offsetOf(before, e.heading);
  const visit = withBins(before, e.bins, e.heading, e.torchWeak);
  const layout = m.at !== 0 ? null : addLayout(offset === null ? null : had, e.layout ?? null, offset ?? 0);
  return { ...visit, ...(layout ? { layout: short(layout) } : {}), state: isDone(visit, m.at) ? 'done' : visit.state };
}

/** Adds what a sweep turned past and what it could see. The place may be done with it, and then the next one is planned. */
function keep(m: Machine, e: Swept): Step {
  const visit = visitWith(m, e);
  const done = visit.state === 'done';
  const kept: Machine = { ...m, layout: m.at === 0 ? (visit.layout ?? null) : m.layout, visits: m.visits.map((v, i) => (i === m.at ? visit : v)) };
  const r: Step = { machine: kept, effects: [saveSpot(kept)] };
  return done ? then(r, plan) : r;
}

/** A part of this place was missed: once more from here, without walking. Not twice for the same part, and not for ever. */
function askAgain(m: Machine): Step {
  const v = m.visits[m.at];
  const need = neededSlices(m.at, v);
  const gap = planNext({ visits: m.visits, layout: null, rounds: m.rounds, here: { coverage: v.coverage, need, again: m.again } });
  if (gap?.why !== 'missed') return then(then(same(m), plan), nextPlace);
  return then({ machine: { ...m, rounds: m.rounds + 1, again: [...m.again, gap.rel], saidNearly: true, owesAgain: false }, effects: [say(SCAN.missed)] }, sweepAgain);
}

/** back to scanning from holdStill or lost */
const resumeScanning = (m: Machine, effects: Effect[]): Step =>
  then({ machine: { ...m, phase: 'scanning', hold: null, lostAt: null }, effects }, goOn);

function onMotion(m: Machine, dps: number, t: number): Step {
  if (m.phase === 'lost') {
    // Lost from a pause or the leave question: the clock starts when the phone moves again.
    if (m.lostAt === null) return same({ ...m, lostAt: t });
    if (dps < LIMITS.foundUnder && t - m.lostAt >= LIMITS.foundAfterMs) return resumeScanning(m, [fx('done'), say(SCAN.foundAgain)]);
    return same(m);
  }
  if (m.phase !== 'scanning' && m.phase !== 'holdStill') return same(m);
  if (m.soon || m.ending || m.sweep?.state === 'finishing') return same(m); // the turn is over, and they may walk or lower the phone
  const fastSince = dps > LIMITS.lostOver ? (m.fastSince ?? t) : null;
  if (fastSince !== null && t - fastSince >= LIMITS.lostAfterMs) {
    return { machine: { ...calm(m), phase: 'lost', lostAt: t }, effects: [fx('slow'), say(SCAN.lost)] };
  }
  const tooFast = m.tooFast ? dps >= LIMITS.fastClears : dps > LIMITS.tooFast;
  const effects: Effect[] = tooFast && !m.tooFast ? [fx('slow')] : [];
  if (!m.hold && fastSince === m.fastSince && tooFast === m.tooFast) return same(m); // this comes many times a second
  const r: Machine = { ...m, fastSince, tooFast };
  if (!m.hold) return { machine: r, effects };
  const turned = m.hold.turned + (Math.max(0, dps) * Math.max(0, t - m.hold.last)) / 1000;
  if (turned > LIMITS.holdAwayDeg) return resumeScanning(r, effects); // moved away: no mark
  if (t - m.hold.since >= LIMITS.holdMs) {
    return resumeScanning({ ...r, marks: m.marks + 1 }, [...effects, fx('near', 'find'), { type: 'say', text: SCAN.shines, about: 'find', quiet: SCAN.shinesQuiet }]);
  }
  return { machine: { ...r, hold: { ...m.hold, last: t, turned } }, effects };
}

function finishBuilding(m: Machine, picture: boolean, stop: boolean): Step {
  if (m.phase !== 'building') return same(m);
  return {
    machine: { ...m, phase: 'done', outcome: 'finished', picture },
    effects: [...(stop ? [{ type: 'stopPicture' } as const] : []), fx('done'), ...(picture ? [] : [say(BUILDING.without)])],
  };
}

/** Is there anything to finish with? Before that, leaving is the only way out. */
export const canFinishNow = (m: Machine): boolean => !m.ending && !['ready', 'lowBattery', 'building', 'done'].includes(m.phase)
  && (m.visits.some(isBegun) || (m.sweep !== null && m.sweep.bins.filter(Boolean).length >= LIMITS.minViews));

/** One place by hand at a time, and not when the scan is over. */
export const canAddPlace = (m: Machine): boolean => m.phase !== 'building' && m.phase !== 'done' && freeKey(m) !== null
  && !m.visits.some((v) => v.asked?.why === 'own' && v.state === 'todo');

/** The whole machine. An event that means nothing in the current state changes nothing. */
export function next(m: Machine, e: ScanEvent): Step {
  const s = step(m, e);
  // What will come is only known of a sweep that is still being analysed
  return s.machine.soon && !s.machine.sweep ? { ...s, machine: { ...s.machine, soon: null } } : s;
}

function step(m: Machine, e: ScanEvent): Step {
  switch (e.type) {
    case 'start': {
      if (m.phase !== 'ready') return same(m);
      const issues = nothingToDo(m) ? [] : issuesOf(e.device);
      return issues.length > 0 ? same({ ...m, phase: 'lowBattery', issues }) : begin(m, false);
    }
    case 'scanOne':
    case 'scanAll':
      return m.phase === 'lowBattery' && !blocked(m.issues) ? begin(m, e.type === 'scanOne') : same(m);
    case 'closePanel':
      return m.phase === 'lowBattery' ? same({ ...m, phase: 'ready', issues: [] }) : same(m);

    case 'shutter':
      if (m.phase === 'paused' && m.paused) return goBackTo(m, m.paused.from);
      if (m.phase === 'moving') {
        const there: Machine = setVisit({ ...m, phase: 'scanning', saidNearly: false }, { coverage: noSlices(), heading: wayToPlace(m) });
        return then({ machine: there, effects: [fx('arrive'), say(wordsFor(m, m.at).at)] }, goOn);
      }
      if (m.soon && placeSoon(m)) {
        return m.soon.there ? same(m) : { machine: { ...m, soon: { ...m.soon, there: true } }, effects: [say(`${SCAN.almost}.`)] };
      }
      return pause(m, 'user');
    case 'skip': {
      const soon = placeSoon(m);
      if (m.soon && soon) {
        const x: Machine = { ...m, soon: { ...m.soon, there: false, told: false, choices: [...m.soon.choices, { type: 'skip', place: soon.visits[soon.at] }] } };
        return tell(foreseen(x));
      }
      if (m.phase !== 'moving') return same(m);
      const s = setVisit(m, { state: 'skipped' });
      return then(then({ machine: s, effects: [saveSpot(s)] }, plan), nextPlace);
    }
    case 'addPlace': {
      if (!canAddPlace(m)) return same(m);
      if (m.soon && placeSoon(m)) {
        // After the place that is shown: that one is not stored yet
        if (!canAddPlace(m.soon.machine)) return same(m);
        const x = foreseen({ ...m, soon: { ...m.soon, choices: [...m.soon.choices, { type: 'add' }] } });
        return { machine: x, effects: [say(ROUND.added)] };
      }
      // "Finish now" was for the whole scan. This place still ends: they had decided that
      const a = withPlace({ ...m, ending: false, endHere: m.endHere || m.ending }, OWN);
      if (m.phase === 'scanning' && m.soon) return then({ ...a, machine: foreseen({ ...a.machine, soon: untold(m.soon) }) }, tell);
      if (m.phase !== 'ready' && m.phase !== 'lowBattery') return { machine: a.machine, effects: [...a.effects, say(ROUND.added)] };
      // Nothing is stored before the start. Added to a finished scan: every other place has been dealt with, so go straight there.
      return same({ ...a.machine, at: nextOpen(a.machine.visits) });
    }
    case 'finishNow': {
      if (!canFinishNow(m)) return same(m);
      const stopped = m.phase === 'paused' || m.phase === 'leaving';
      const e: Machine = { ...calm(m), phase: 'scanning', ending: true, endHere: false, owesAgain: false, soon: null, paused: null, leavingFrom: null, lostAt: null };
      const r: Step = { machine: e, effects: stopped ? [{ type: 'saveScan', state: 'running', why: null }] : [] };
      return then(then(r, endSweep), goOn);
    }
    case 'facing': {
      if (m.session === e.session) return same(m);
      const gone = (v: SpotVisit, i: number) => i > 0 && !!v.asked && v.state === 'todo' && v.heading !== null && isGone(v.heading, e.session) && !isBegun(v);
      return same(foreseen({ ...m, session: e.session, visits: m.visits.map((v, i) => (gone(v, i) ? { ...v, heading: null } : v)) }));
    }

    case 'back': {
      if (m.phase === 'ready' || m.phase === 'done') return { machine: m, effects: [{ type: 'exit' }] };
      if (m.phase === 'lowBattery') return next(m, { type: 'closePanel' });
      if (m.phase === 'building') return finishBuilding(m, false, true);
      if (m.phase === 'leaving') return next(m, { type: 'keepGoing' });
      const from = m.phase === 'paused' ? 'paused' : activeOf(m.phase);
      const why: PauseWhy = m.paused?.why ?? 'user';
      const l: Machine = { ...calm(m), phase: 'leaving', ending: false, owesAgain: false, leavingFrom: from, soon: untold(m.soon) };
      return then({ machine: l, effects: [{ type: 'saveScan', state: 'paused', why }] }, endSweep);
    }
    case 'keepGoing':
      if (m.phase !== 'leaving' || !m.leavingFrom) return same(m);
      return m.leavingFrom === 'paused' ? same({ ...m, phase: 'paused', leavingFrom: null }) : goBackTo(m, m.leavingFrom);
    case 'saveForLater':
      if (m.phase !== 'leaving') return same(m);
      // A sweep that is still being analysed is added when its result comes: wait for `sweep === null` before unmounting.
      return {
        machine: { ...m, phase: 'done', outcome: 'saved', leavingFrom: null, paused: null },
        effects: [{ type: 'saveScan', state: 'paused', why: 'saved' }, { type: 'exit' }],
      };
    case 'discard':
      if (m.phase !== 'leaving') return same(m);
      return {
        machine: { ...m, phase: 'done', outcome: 'discarded', leavingFrom: null, paused: null, sweep: null },
        effects: [...(m.sweep ? [{ type: 'cancelSweep' } as const] : []), { type: 'discardScan' }, { type: 'exit' }],
      };

    case 'sweepStarted':
      return m.sweep?.state === 'starting' ? same({ ...m, sweep: { ...m.sweep, state: 'running', heading: e.heading } }) : same(m);
    case 'view': {
      if (!m.sweep || m.sweep.state === 'finishing' || e.bin < 0 || e.bin >= 36) return same(m);
      const isNew = !m.sweep.bins[e.bin];
      const bins = isNew ? m.sweep.bins.map((b, i) => b || i === e.bin) : m.sweep.bins;
      const v: Machine = { ...m, slow: false, unsteadySince: null, sweep: { state: 'running', heading: e.heading ?? m.sweep.heading, bins } };
      const p = progressOf(v);
      const drop = isNew ? [fx('drop')] : [];
      if (p >= LIMITS.doneAt) return then({ machine: v, effects: drop }, endSweep);
      if (p < LIMITS.nearlyAt || m.saidNearly || m.phase !== 'scanning') return { machine: v, effects: drop };
      return { machine: { ...v, saidNearly: true }, effects: [...drop, say(SCAN.nearly)] };
    }
    case 'roomPlan':
      return roomPlan(m, e);
    case 'sweepDone':
      return m.soon && m.sweep ? settle(m, m.soon, sweepDone({ ...m, soon: null }, e)) : sweepDone(m, e);
    case 'sweepLost': {
      if (!m.sweep) return same(m);
      const g: Machine = { ...m, sweep: null };
      const went = m.soon?.told && placeSoon(m) !== null;
      const lost = activeOf(m.phase) ? pause(g, e.why) : same(g);
      return went ? { machine: { ...lost.machine, sent: false }, effects: [...lost.effects, say(ROUND.failed)] } : lost;
    }

    case 'motion':
      return onMotion(m, e.dps, e.t);
    case 'steady': {
      if (m.phase !== 'scanning' || e.steady || m.sweep?.state === 'finishing') return m.unsteadySince === null ? same(m) : same({ ...m, unsteadySince: null, slow: false });
      const since = m.unsteadySince ?? e.t;
      const slow = e.t - since >= LIMITS.unsteadyMs;
      return m.unsteadySince !== null && slow === m.slow ? same(m) : same({ ...m, unsteadySince: since, slow }); // four times a second
    }
    case 'candidate':
      if (m.phase !== 'scanning' || m.soon || m.ending || m.sweep?.state === 'finishing') return same(m); // one at a time; the others are in the sweep's result anyway
      return { machine: { ...m, phase: 'holdStill', hold: { since: e.t, last: e.t, turned: 0 } }, effects: [fx('near', 'find')] };
    case 'candidateGone':
      return m.phase === 'holdStill' ? resumeScanning(m, []) : same(m);
    case 'light':
      return m.light === e.light ? same(m) : same({ ...m, light: e.light });
    case 'heat': {
      const hot = e.thermal >= LIMITS.hotAt;
      const h: Machine = m.hot === hot ? m : { ...m, hot };
      return e.thermal >= LIMITS.tooHotAt ? pause(h, 'hot') : same(h);
    }
    case 'interrupt':
      // Building goes on in the background, and everything it needs is saved. A question or a pause just stays.
      return pause(m, e.why);

    case 'buildProgress':
      return m.phase === 'building' ? same({ ...m, buildProgress: Math.min(1, Math.max(m.buildProgress ?? 0, e.progress)) }) : same(m);
    case 'built':
      return finishBuilding(m, e.picture, false);
    case 'skipPicture':
      return finishBuilding(m, false, true);
  }
}
