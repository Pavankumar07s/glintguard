// The room scan as one state machine (handoff docs/08-behaviour.md, changed by docs/ROUND3.md decisions 1, 3 and 4).
// Pure: `next(machine, event)` gives the new machine and a list of effects; the screen feeds it camera and sensor events and
// carries the effects out in order. Node runs it directly (tools/r3-scan.test.mjs).
//
//   ready -> (lowBattery) -> scanning <-> holdStill, lost, paused -> moving -> scanning ... -> building -> done
//   leaving = the question "Leave this scan?", over any state where something would be lost
//
// A spot is one native room sweep. A sweep can't be paused, only finished, so a pause finishes it and carrying on starts
// another one, whose directions are added to the same spot. What a sweep turned past only counts once the native side
// has analysed it (`sweepDone`): a sweep that was cancelled or failed has checked nothing.
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { turnTo } from '../springMath.ts';
import type { FxName } from '../tokens.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { BUILDING, EXTRA_SPOT, SCAN, type SpotCopy, SPOTS, WAY } from './copy.ts';
import type { Heading, PauseWhy, RoomKind, SpotKey, SpotVisit } from './types';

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
  /** half of the part to check from spots 2 and 3 */
  arcHalf: 62,
  /** part of the slices that makes a spot done */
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

export type Machine = {
  phase: Phase;
  /** how it ended; only set in `done` */
  outcome: 'finished' | 'saved' | 'discarded' | null;
  spots: SpotCopy[];
  /** same order as spots */
  visits: SpotVisit[];
  at: number;
  /** "Scan one spot" */
  onlyOne: boolean;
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
  | { type: 'skip' } | { type: 'addSpot' }
  | { type: 'back' } | { type: 'keepGoing' } | { type: 'saveForLater' } | { type: 'discard' }
  /** native state 'scanning'. heading: from onOrientation, if known */
  | { type: 'sweepStarted'; heading: Heading | null }
  /** onViewCaptured. heading: its startBearing, which is where bin 0 points (the phone may have turned since 'scanning') */
  | { type: 'view'; bin: number; heading?: Heading | null }
  /** onScanComplete. ok = no error in the result. heading: RoomResult.startBearing with its session */
  | { type: 'sweepDone'; ok: boolean; views: number; bins: readonly boolean[]; heading: Heading | null; reason: 'done' | 'timeout' | 'user'; /** the torch hardly changed the picture */ torchWeak?: boolean }
  /** native state 'cancelled', startScan rejected, or onCameraError */
  | { type: 'sweepLost'; why: 'camera' | 'failed' }
  /** t = any clock in ms that only goes forward */
  | { type: 'motion'; dps: number; t: number }
  | { type: 'steady'; steady: boolean; t: number }
  /** something small shines (onProgress.roomLook went up) */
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
const newVisit = (key: SpotKey): SpotVisit => ({ key, state: 'todo', startedAt: null, endedAt: null, coverage: noSlices(), heading: null });

/**
 * A scan that is ready to start. `saved` = the visits of a scan to carry on: finished and skipped spots stay as they are; a
 * half-finished one starts over, because after a restart nobody knows which way its 0 pointed. With no spot left to do,
 * starting goes straight to building.
 *
 * `finish` = "Scan it now" of a spot that was not seen yet: start at that one, also when it was skipped. `keep`: the phone still
 * knows which way its 0 points, so only the part that is open is left to turn past.
 */
export function newScan(kind: RoomKind, saved?: readonly SpotVisit[], finish?: { spot: SpotKey; keep: boolean }): Machine {
  const base = SPOTS[kind];
  const spots = saved?.some((v) => v.key === EXTRA_SPOT.key) ? [...base, EXTRA_SPOT] : [...base];
  const visits = spots.map((s) => {
    const old = saved?.find((v) => v.key === s.key);
    if (finish?.spot === s.key && old?.state !== 'done') return finish.keep && old?.state === 'todo' ? old : newVisit(s.key);
    return old && old.state !== 'todo' ? old : newVisit(s.key);
  });
  const asked = visits.findIndex((v) => v.key === finish?.spot && v.state === 'todo');
  const first = asked >= 0 ? asked : visits.findIndex((v) => v.state === 'todo');
  return {
    phase: 'ready', outcome: null, spots, visits, at: first < 0 ? 0 : first, onlyOne: false, issues: [], paused: null,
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

/** Which slices count for a spot: all from the middle, 124 degrees round the first direction from the others. */
export function neededSlices(index: number): boolean[] {
  return noSlices().map((_, i) => index === 0 || Math.abs(turnTo(0, (i + 0.5) * 5)) < LIMITS.arcHalf);
}

/** Is the direction a sweep started in comparable with the spot's 0? */
const offsetOf = (visit: SpotVisit, sweep: Heading | null): number | null =>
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

const isFull = (visit: SpotVisit, index: number) => share(visit.coverage, index) >= LIMITS.doneAt;

/** Will a sweep with these directions finish the spot? */
export const finishesSpot = (m: Machine, index: number, bins: readonly boolean[], heading: Heading | null): boolean =>
  isFull(withBins(m.visits[index], bins, heading), index);

/** What the coverage is worked out from: it stays the same object while nothing in it changes. */
export type Covered = Pick<Machine, 'visits' | 'at' | 'sweep'>;

/** The spot being scanned, with what the running sweep has turned past so far. For the strip and the liquid. */
export function liveCoverage(m: Covered): number[] {
  const v = m.visits[m.at];
  // A sweep that is only starting has no direction yet: show what was there, not an empty circle
  return m.sweep?.heading ? withBins(v, m.sweep.bins, m.sweep.heading).coverage : v.coverage;
}

/**
 * When a spot is nearly done: the middle of the nearest part that is still open, in degrees from slice 0, so an arrow can
 * lead there. Null when nothing is open, or too much of it to point at one place.
 */
export function openPart(m: Covered, facing: number): number | null {
  const need = neededSlices(m.at);
  const cover = liveCoverage(m);
  const open = cover.map((v, i) => need[i] && !(v > 0));
  const n = open.filter(Boolean).length;
  if (n === 0 || share(cover, m.at) < LIMITS.nearlyAt) return null;
  let best: number | null = null;
  for (let i = 0; i < SLICES; i++) {
    if (!open[i] || open[(i + SLICES - 1) % SLICES]) continue; // only where a gap begins
    let len = 1;
    while (len < SLICES && open[(i + len) % SLICES]) len++;
    const middle = (i + len / 2) * (360 / SLICES);
    if (best === null || Math.abs(turnTo(facing, middle)) < Math.abs(turnTo(facing, best))) best = middle;
  }
  return best;
}

/** 0..1 of the slices this spot needs. */
export function progressOf(m: Machine): number {
  return share(liveCoverage(m), m.at);
}

function share(coverage: readonly number[], index: number): number {
  const need = neededSlices(index);
  const total = need.filter(Boolean).length;
  return coverage.filter((v, i) => need[i] && v > 0).length / total;
}

/** Degrees turned past from the first spot; for "Turned past". */
export const degreesOf = (coverage: readonly number[]) => coverage.filter((v) => v > 0).length * (360 / SLICES);

// ---- words ----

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
      return { text: SCAN.spot(m.at + 1, m.spots.length), warn: false };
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

const nothingToDo = (m: Machine) => !m.visits.some((v) => v.state === 'todo');

function begin(m: Machine, onlyOne: boolean): Step {
  const run: Machine = { ...m, onlyOne, issues: [] };
  const effects: Effect[] = [fx('start'), { type: 'saveScan', state: 'running', why: null }];
  // Saved while the last spot was being analysed: only the end was missing.
  if (nothingToDo(run)) return then({ machine: run, effects }, nextSpot);
  // Carrying on: the person has to go to the next spot first, unless it is the first one, where they are now.
  if (run.at > 0) return then({ machine: run, effects }, toMoving);
  return then({ machine: { ...run, phase: 'scanning' }, effects: [...effects, say(degreesOf(run.visits[0].coverage) > 0 ? SCAN.again : run.spots[0].at)] }, sweepIfNeeded);
}

/** While scanning with no sweep running: the spot is done, or it needs (another) sweep. */
function sweepIfNeeded(m: Machine): Step {
  if (m.phase !== 'scanning' || m.sweep) return same(m);
  const v = m.visits[m.at];
  if (isFull(v, m.at)) return spotDone(m);
  return {
    machine: { ...m, sweep: { state: 'starting', heading: null, bins: new Array<boolean>(36).fill(false) } },
    effects: [{ type: 'startSweep', spot: v.key }],
  };
}

function setVisit(m: Machine, patch: Partial<SpotVisit>): Machine {
  return { ...m, visits: m.visits.map((v, i) => (i === m.at ? { ...v, ...patch } : v)) };
}

function spotDone(m: Machine): Step {
  const d = setVisit(calm(m), { state: 'done' });
  return then({ machine: d, effects: [saveSpot(d), fx('done')] }, nextSpot);
}

function nextSpot(m: Machine): Step {
  const at = m.onlyOne ? -1 : m.visits.findIndex((v, i) => i > m.at && v.state === 'todo');
  if (at >= 0) return toMoving({ ...m, at });
  // Spots that were never reached ("Scan one spot") were not stood at.
  const visits = m.visits.map((v) => (v.state === 'todo' ? { ...v, state: 'skipped' as const } : v));
  const end: Machine = { ...m, visits, phase: 'building', saidNearly: false, buildProgress: null };
  const left = visits.flatMap((v, i) => (v === m.visits[i] ? [] : [saveSpot(end, i)]));
  // "Every spot" only when they stood at every one; the result says how many it was.
  const all = visits.every((v) => v.state === 'done');
  // Saved as done before the picture is started: a crash while building loses only the picture.
  return {
    machine: end,
    effects: [...left, { type: 'saveScan', state: 'done', why: null }, ...(all ? [say(SCAN.spotDone)] : []), fx('build'), { type: 'buildPicture' }],
  };
}

function toMoving(m: Machine): Step {
  return { machine: { ...calm(m), phase: 'moving', saidNearly: false }, effects: [say(m.spots[m.at].go)] };
}

/** Ask the running sweep to end. One that has not begun has nothing to give. */
function endSweep(m: Machine): Step {
  if (!m.sweep || m.sweep.state === 'finishing') return same(m);
  if (m.sweep.state === 'starting') return { machine: { ...m, sweep: null }, effects: [{ type: 'cancelSweep' }] };
  return { machine: { ...m, sweep: { ...m.sweep, state: 'finishing' } }, effects: [{ type: 'finishSweep' }] };
}

const activeOf = (p: Phase): Active | null => (p === 'holdStill' ? 'scanning' : p === 'scanning' || p === 'lost' || p === 'moving' ? p : null);

function pause(m: Machine, why: PauseWhy): Step {
  const from = activeOf(m.phase);
  if (!from) return same(m);
  const p: Machine = { ...calm(m), phase: 'paused', paused: { from, why } };
  return then({ machine: p, effects: [{ type: 'saveScan', state: 'paused', why }] }, endSweep);
}

function goBackTo(m: Machine, from: Active): Step {
  const r: Machine = { ...calm(m), phase: from, paused: null, leavingFrom: null, lostAt: null };
  const effects: Effect[] = [{ type: 'saveScan', state: 'running', why: null }];
  if (from === 'moving') return { machine: r, effects: [...effects, say(m.spots[m.at].go)] };
  if (from === 'lost') return { machine: r, effects };
  return then({ machine: r, effects: [...effects, say(SCAN.again)] }, sweepIfNeeded);
}

function sweepDone(m: Machine, e: Extract<ScanEvent, { type: 'sweepDone' }>): Step {
  if (!m.sweep || m.outcome === 'discarded') return same(m);
  const asked = m.sweep.state === 'finishing';
  const good = e.ok && e.views >= LIMITS.minViews;
  let r: Step = same({ ...m, sweep: null });
  if (good) {
    let visit = withBins(m.visits[m.at], e.bins, e.heading, e.torchWeak);
    // Not scanning now (paused, leaving, saved, lost, holding still): the scan doesn't go on yet, or never, but the spot is done.
    if (m.phase !== 'scanning' && isFull(visit, m.at)) visit = { ...visit, state: 'done' };
    const kept: Machine = { ...m, sweep: null, visits: m.visits.map((v, i) => (i === m.at ? visit : v)) };
    r = { machine: kept, effects: [saveSpot(kept)] };
  }
  if (activeOf(m.phase) === null) return r; // paused, leaving or ended: carrying on looks at the coverage again
  // Asked for by us because every direction was seen, or ended by itself.
  // Too few views is no failure when we ended it (paused and carried on at once): the next sweep goes on.
  if (!good && !(asked && e.ok)) return then(r, (x) => pause(x, 'failed'));
  if (e.reason === 'timeout' && !asked && !isFull(r.machine.visits[m.at], m.at)) return then(r, (x) => pause(x, 'tooLong'));
  return then(r, sweepIfNeeded); // in holdStill and lost this waits until they are over
}

/** back to scanning from holdStill or lost */
const resumeScanning = (m: Machine, effects: Effect[]): Step =>
  then({ machine: { ...m, phase: 'scanning', hold: null, lostAt: null }, effects }, sweepIfNeeded);

function onMotion(m: Machine, dps: number, t: number): Step {
  if (m.phase === 'lost') {
    // Lost from a pause or the leave question: the clock starts when the phone moves again.
    if (m.lostAt === null) return same({ ...m, lostAt: t });
    if (dps < LIMITS.foundUnder && t - m.lostAt >= LIMITS.foundAfterMs) return resumeScanning(m, [fx('done'), say(SCAN.foundAgain)]);
    return same(m);
  }
  if (m.phase !== 'scanning' && m.phase !== 'holdStill') return same(m);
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
    return resumeScanning({ ...r, marks: m.marks + 1 }, [...effects, fx('found', 'find'), { type: 'say', text: SCAN.foundAloud, about: 'find', quiet: SCAN.foundQuiet }]);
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

/** The whole machine. An event that means nothing in the current state changes nothing. */
export function next(m: Machine, e: ScanEvent): Step {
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
        const there: Machine = setVisit({ ...m, phase: 'scanning', saidNearly: false }, { coverage: noSlices(), heading: null });
        return then({ machine: there, effects: [fx('arrive'), say(m.spots[m.at].at)] }, sweepIfNeeded);
      }
      return pause(m, 'user');
    case 'skip': {
      if (m.phase !== 'moving') return same(m);
      const s = setVisit(m, { state: 'skipped' });
      return then({ machine: s, effects: [saveSpot(s)] }, nextSpot);
    }
    case 'addSpot': {
      if (m.phase === 'building' || m.phase === 'done' || m.spots.some((s) => s.key === EXTRA_SPOT.key)) return same(m);
      const a: Machine = { ...m, onlyOne: false, spots: [...m.spots, EXTRA_SPOT], visits: [...m.visits, newVisit(EXTRA_SPOT.key)] };
      if (m.phase !== 'ready' && m.phase !== 'lowBattery') return { machine: a, effects: [saveSpot(a, a.visits.length - 1)] };
      // Added to a finished scan: every other spot has been dealt with, so go straight there.
      return same({ ...a, at: a.visits.findIndex((v) => v.state === 'todo') });
    }

    case 'back': {
      if (m.phase === 'ready' || m.phase === 'done') return { machine: m, effects: [{ type: 'exit' }] };
      if (m.phase === 'lowBattery') return next(m, { type: 'closePanel' });
      if (m.phase === 'building') return finishBuilding(m, false, true);
      if (m.phase === 'leaving') return next(m, { type: 'keepGoing' });
      const from = m.phase === 'paused' ? 'paused' : activeOf(m.phase);
      const why: PauseWhy = m.paused?.why ?? 'user';
      const l: Machine = { ...calm(m), phase: 'leaving', leavingFrom: from };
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
    case 'sweepDone':
      return sweepDone(m, e);
    case 'sweepLost': {
      if (!m.sweep) return same(m);
      const g: Machine = { ...m, sweep: null };
      return activeOf(m.phase) ? pause(g, e.why) : same(g);
    }

    case 'motion':
      return onMotion(m, e.dps, e.t);
    case 'steady': {
      if (m.phase !== 'scanning' || e.steady) return m.unsteadySince === null ? same(m) : same({ ...m, unsteadySince: null, slow: false });
      const since = m.unsteadySince ?? e.t;
      const slow = e.t - since >= LIMITS.unsteadyMs;
      return m.unsteadySince !== null && slow === m.slow ? same(m) : same({ ...m, unsteadySince: since, slow }); // four times a second
    }
    case 'candidate':
      if (m.phase !== 'scanning') return same(m); // one at a time; the others are in the sweep's result anyway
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
