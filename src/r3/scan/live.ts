// What the camera screen shows while a scan runs, worked out from real events only. Pure: Node runs it directly
// (tools/r3-camera.test.mjs).
import type { LiveRoomSpot } from '@glint';

import type { NewGlint } from '../data/glints';
import type { Covered, Machine } from '../data/scanMachine';
import type { Heading } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { LIMITS, liveCoverage, neededSlices, progressOf } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp, turnTo } from '../springMath.ts';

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
  const need = neededSlices(m.at);
  return liveCoverage(m).map((v, i) => (v > 0 || !need[i] ? 1 : 0));
}

// ---- things that shine while the sweep runs ----

export type Mark = { bearing: number; elevation: number };
/** Degrees from the middle of the picture, for as long as the lens's own numbers aren't known. */
const IN_VIEW = 16;
/**
 * How often one sweep stops the person to look at something. The sweep keeps at most five strong points anyway, and which
 * ones changes while it runs, so in a room full of shiny things it stopped them again and again (seen 2026-12-27). The rest
 * is in the result all the same.
 */
export const MAX_STOPS = 3;

/**
 * Follows ProgressEvent.roomSpots (`see`). `next` gives the point that is new and strong enough to look at, the one nearest
 * to where the camera points; `marks` are those that were announced. Directions only mean something from the spot they were
 * seen from, so `clear` when the person goes to another one.
 */
export function createMarks() {
  let known = new Set<number>();
  let now: LiveRoomSpot[] = [];
  let marks: (Mark & { id: number | null })[] = [];
  let candidate: number | null = null;
  let stops = 0;
  const place = (id: number) => now.find((s) => s.id === id);
  return {
    see(spots: readonly LiveRoomSpot[]) {
      now = [...spots];
      for (const m of marks) {
        const s = m.id === null ? undefined : place(m.id);
        if (s) Object.assign(m, { bearing: s.bearing, elevation: s.elevation });
      }
    },
    /** `sees`: is this direction in the camera picture now? The analysis is a little behind, so it may not be any more. */
    next(facing: { bearing: number; elevation: number } | null, sees?: (m: Mark) => boolean): (Mark & { inView: boolean }) | null {
      if (stops >= MAX_STOPS) return null;
      const off = (s: Mark) => (facing ? separation(facing.bearing, facing.elevation, s.bearing, s.elevation) : 0);
      const fresh = now.filter((s) => s.look && !known.has(s.id)).sort((a, b) => off(a) - off(b));
      if (fresh.length === 0) return null;
      // One at a time. The others stay unknown, so the next call brings them.
      const [s] = fresh;
      known.add(s.id);
      candidate = s.id;
      return { bearing: s.bearing, elevation: s.elevation, inView: facing !== null && (sees ? sees(s) : off(s) <= IN_VIEW) };
    },
    /** The point we are holding still on, null when it is no longer one. */
    candidate(): Mark | null {
      const s = candidate === null ? undefined : place(candidate);
      return s?.look ? { bearing: s.bearing, elevation: s.elevation } : null;
    },
    keep(): Mark | null {
      const s = candidate === null ? undefined : place(candidate);
      candidate = null;
      if (!s) return null;
      stops++;
      if (!marks.some((m) => m.id === s.id)) marks = [...marks, { id: s.id, bearing: s.bearing, elevation: s.elevation }];
      return { bearing: s.bearing, elevation: s.elevation };
    },
    marks: (): readonly Mark[] => marks,
    /** Another sweep: its numbers start again, what was marked from here stays. */
    newSweep() {
      known = new Set();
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
  /** photos that are stored */
  photos: readonly [done: number, total: number] | null;
};
export const NO_WORK: Work = { windows: null, picture: null, wantsPicture: false, photos: null };

const part = (p: readonly [number, number] | null) => (p && p[1] > 0 ? clamp(p[0] / p[1]) : 0);

/** 0..1 for the ring. Null while no count has come, so nothing is drawn. */
export function workDone(w: Work, resultIsIn: boolean): number | null {
  if (resultIsIn) return 0.85 + 0.15 * (w.photos && w.photos[1] > 0 ? part(w.photos) : 0);
  if (!w.windows && !w.picture) return null;
  const share = w.wantsPicture ? 0.65 : 0.85;
  return share * (w.picture ? 1 : part(w.windows)) + (0.85 - share) * part(w.picture);
}

/** Every direction was turned past and we wait for the last analysis: show "Building your room" already. */
export function endingScan(m: Machine): boolean {
  if (m.phase !== 'scanning' || m.sweep?.state !== 'finishing' || progressOf(m) < LIMITS.doneAt) return false;
  return m.onlyOne || !m.visits.some((v, i) => i > m.at && v.state === 'todo');
}

// ---- what to keep of a sweep ----

/**
 * Is a new room picture better than the one the room has? `had` = degrees the old one was turned past, null = there is none.
 * After a pause the same spot is swept twice, and the second part may be a few degrees only.
 */
export const betterPicture = (now: number, had: number | null): boolean => had === null || now >= had || now >= 270;

/** Two sweeps from one spot overlap where the person paused. The native side merges within 3.5 degrees of one sweep. */
const SAME_DEG = 5;

/** The finds of a sweep without those that this spot already has. Directions of another session can't be compared. */
export function onlyNew(glints: readonly NewGlint[], known: readonly { rel: number; elevation: number; heading: Heading | null }[]): NewGlint[] {
  return glints.filter((g) => {
    const d = g.direction;
    if (!d?.heading) return true;
    const h = d.heading;
    return !known.some((k) => k.heading?.session === h.session
      && separation(h.bearing + d.rel, d.elevation, k.heading.bearing + k.rel, k.elevation) < SAME_DEG);
  });
}

/** The mark to point at: the nearest one, when it is out of view. Degrees to turn. */
export function nearestTurn(marks: readonly Mark[], bearing: number): number | null {
  let best: number | null = null;
  for (const m of marks) {
    const turn = turnTo(bearing, m.bearing);
    if (best === null || Math.abs(turn) < Math.abs(best)) best = turn;
  }
  return best;
}
