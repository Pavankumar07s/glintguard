// What the camera screen shows while a scan runs, worked out from real events only. Pure: Node runs it directly
// (tools/r3-camera.test.mjs).
import type { LiveRoomSpot } from '@glint';

import type { NewGlint } from '../data/glints';
import type { Covered, Machine } from '../data/scanMachine';
import type { Heading } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { goesOn, LIMITS, liveCoverage, neededSlices, progressOf } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp } from '../springMath.ts';

// ---- how fast the phone turns ----

const RAD = Math.PI / 180;
/** Degrees between two directions given as bearing and elevation. */
export function separation(b1: number, e1: number, b2: number, e2: number): number {
  const c = Math.sin(e1 * RAD) * Math.sin(e2 * RAD) + Math.cos(e1 * RAD) * Math.cos(e2 * RAD) * Math.cos((b1 - b2) * RAD);
  return Math.acos(clamp(c, -1, 1)) / RAD;
}

export type Facing = { t: number; bearing: number; elevation: number };

/**
 * Degrees a second the camera swings. Readings can arrive in a bunch when the app was busy, so it looks back over a fifth of
 * a second instead of at the last two. Null until it has seen that much.
 */
export function createSpeed(windowMs = 180) {
  let seen: Facing[] = [];
  return (f: Facing): number | null => {
    const last = seen.at(-1);
    if (last && (f.t < last.t || f.t - last.t > 1500)) seen = []; // the sensor was away
    seen.push(f);
    while (seen.length > 2 && f.t - seen[1].t >= windowMs) seen.shift();
    const from = seen[0];
    const dt = f.t - from.t;
    return dt < windowMs ? null : (separation(from.bearing, from.elevation, f.bearing, f.elevation) / dt) * 1000;
  };
}

// ---- the strip and the liquid ----

/** Where slice 0 of liveCoverage() points. Null = not known yet. */
export function zeroOf(m: Covered): Heading | null {
  const spot = m.visits[m.at].heading;
  const sweep = m.sweep?.heading ?? null;
  if (!sweep) return spot;
  return spot && sweep && spot.session === sweep.session ? spot : sweep;
}

/** What the liquid must not cover: checked already, or not needed from this spot. */
export function liquidCoverage(m: Covered): number[] {
  const need = neededSlices(m.at, m.visits[m.at]);
  return liveCoverage(m).map((v, i) => (v > 0 || !need[i] ? 1 : 0));
}

// ---- things that shine while the sweep runs ----

export type Mark = { bearing: number; elevation: number };
/** `n` stays the same while the mark is there, so that the screen can let it fade. */
export type PointMark = Mark & { n: number };
/** Degrees from the middle of the picture, for as long as the lens's own numbers aren't known. */
const IN_VIEW = 16;
/** Another sweep from the same place sees the same thing this near to where it was. */
const SAME_POINT = 5;

/**
 * Most things that shine are ordinary: of the five strong points of one turn in a real bedroom four were (2026-12-28), and
 * being stopped at them felt random. So a point is only marked quietly, the person is hardly ever stopped, and what it is
 * comes once, with the result.
 *
 * Counted in progress events in a row that call the point strong. One comes with every part of the sweep that was analysed:
 * two more pictures, about 12 degrees of turning. Only the five strongest points are called strong, so one that a stronger
 * one pushes out was never sure.
 */
export const POINT = {
  /** marked: it was strong, and still is when 12 degrees more are in */
  markAfter: 2,
  /** worth a stop: still there after 24 degrees. Whoever turns at an even pace has it out of view by then and is not stopped */
  stopAfter: 3,
  /** in one round. Another part from the same place is the same round */
  stops: 1,
} as const;

/**
 * Follows ProgressEvent.roomSpots (`see`). `marks` are the points that stayed strong; one that is no longer strong is gone from
 * them, and was never counted. `next` gives the one point worth a stop. Directions only mean something from the place they
 * were seen from, so `clear` when the person goes to another one.
 */
export function createMarks() {
  /** strong points of this sweep: how many events in a row */
  let strong = new Map<number, number>();
  let now: LiveRoomSpot[] = [];
  /** id: its number in this sweep, null = from an earlier one of this place */
  let marks: (PointMark & { id: number | null })[] = [];
  let candidate: number | null = null;
  let stops = 0;
  let n = 0;
  const place = (id: number) => now.find((s) => s.id === id);
  return {
    /** True when there is a new mark. */
    see(spots: readonly LiveRoomSpot[]): boolean {
      now = [...spots];
      strong = new Map(now.filter((s) => s.look).map((s) => [s.id, (strong.get(s.id) ?? 0) + 1]));
      const had = n;
      marks = marks.flatMap((m) => {
        if (m.id === null) return [m];
        const s = strong.has(m.id) ? place(m.id) : undefined;
        return s ? [{ ...m, bearing: s.bearing, elevation: s.elevation }] : [];
      });
      for (const [id, times] of strong) {
        const s = place(id);
        if (!s || times < POINT.markAfter || marks.some((m) => m.id === id)) continue;
        const { bearing, elevation } = s;
        const same = marks.find((m) => m.id === null && separation(m.bearing, m.elevation, bearing, elevation) < SAME_POINT);
        if (same) marks = marks.map((m) => (m === same ? { ...m, id, bearing, elevation } : m));
        else marks = [...marks, { n: ++n, id, bearing, elevation }];
      }
      return n > had;
    },
    /** `sees`: is this direction in the camera picture now? Nobody is sent back to one that was turned past. */
    next(facing: { bearing: number; elevation: number } | null, sees?: (m: Mark) => boolean): Mark | null {
      if (stops >= POINT.stops || !facing) return null;
      const off = (s: Mark) => separation(facing.bearing, facing.elevation, s.bearing, s.elevation);
      const [s] = now.filter((x) => (strong.get(x.id) ?? 0) >= POINT.stopAfter && (sees ? sees(x) : off(x) <= IN_VIEW)).sort((a, b) => off(a) - off(b));
      if (!s) return null;
      candidate = s.id;
      stops++; // also when they move on at once: they were asked
      return { bearing: s.bearing, elevation: s.elevation };
    },
    /** The point we are holding still on, null when it is no longer one. */
    candidate(): Mark | null {
      const s = candidate === null || !strong.has(candidate) ? undefined : place(candidate);
      return s ? { bearing: s.bearing, elevation: s.elevation } : null;
    },
    marks: (): readonly PointMark[] => marks,
    /** Another sweep: its numbers start again, what was marked from here stays. */
    newSweep() {
      strong = new Map();
      now = [];
      candidate = null;
      marks = marks.map((m) => ({ ...m, id: null }));
    },
    clear() {
      this.newSweep();
      marks = [];
      stops = 0;
    },
  };
}

// ---- progress of the work after a sweep ----

/** Real counts only. Null = nothing known about that part yet. */
export type Work = {
  /** parts of the sweep that are analysed */
  windows: readonly [done: number, total: number] | null;
  /** steps of making the room picture */
  picture: readonly [done: number, total: number] | null;
  wantsPicture: boolean;
  /** a floor lap ran: nothing of the picture was made before it was over, and all that they wait for now is the picture */
  lap?: boolean;
  /** photos that are stored */
  photos: readonly [done: number, total: number] | null;
};
export const NO_WORK: Work = { windows: null, picture: null, wantsPicture: false, photos: null };

const part = (p: readonly [number, number] | null) => (p && p[1] > 0 ? clamp(p[0] / p[1]) : 0);

/** 0..1 for the ring. Null while no count has come, so nothing is drawn. */
export function workDone(w: Work, resultIsIn: boolean): number | null {
  if (resultIsIn) return 0.85 + 0.15 * (w.photos && w.photos[1] > 0 ? part(w.photos) : 0);
  if (!w.windows && !w.picture) return null;
  const share = !w.wantsPicture ? 0.85 : w.lap ? 0.25 : 0.65;
  return share * (w.picture ? 1 : part(w.windows)) + (0.85 - share) * part(w.picture);
}

/**
 * Every direction was turned past, or "Finish now" was tapped, and we wait for the analysis: show "Building your room" already.
 * After the first turn nobody knows yet whether another place is needed: that comes with ProgressEvent.roomPlan, or without it
 * with the result, once the picture is made.
 */
export function endingScan(m: Machine): boolean {
  if (m.phase !== 'scanning' || !m.sweep) return false;
  if (m.soon) return m.soon.machine.phase === 'building';
  if (m.sweep.state !== 'finishing') return false;
  return m.ending || (progressOf(m) >= LIMITS.doneAt && !goesOn(m));
}

// ---- what to keep of a sweep ----

/**
 * Is a new room picture better than the one the room has? `had` = degrees the old one was turned past, null = there is none.
 * After a pause the same spot is swept twice, and the second part may be a few degrees only.
 */
export const betterPicture = (now: number, had: number | null): boolean => had === null || now >= had || now >= 270;

/** Two sweeps from one spot overlap where the person paused. The native side merges within 3.5 degrees of one sweep. */
const SAME_DEG = 5;

/**
 * The finds of a sweep without those that this spot already has. Directions of another session can't be compared.
 * A strong one stays, also right beside a weak one: a lens is often next to something that shines.
 */
export function onlyNew(
  glints: readonly NewGlint[], known: readonly { rel: number; elevation: number; heading: Heading | null; band?: NewGlint['band'] }[],
): NewGlint[] {
  return glints.filter((g) => {
    const d = g.direction;
    if (!d?.heading) return true;
    const h = d.heading;
    return !known.some((k) => !(g.band === 'look_closer' && k.band === 'uncertain') && k.heading?.session === h.session
      && separation(h.bearing + d.rel, d.elevation, k.heading.bearing + k.rel, k.elevation) < SAME_DEG);
  });
}
