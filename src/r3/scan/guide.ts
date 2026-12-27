// "Take me there": which way to turn, whether the ring is centred, and what to say. The picture lock is the one of the old
// Find screen (src/app/find.tsx), which works on the phone. There is no distance. Pure: Node runs it directly
// (tools/r3-camera.test.mjs).
import type { ProgressEvent } from '@glint';
import type { Cam, MatrixSample, Point, Stage, Vec3 } from '@/lib/findRing';

import type { Direction, Heading, Observation } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { blendDir, dirFromBearing, FRAME_DELAY_MS, frameToStage, matrixAt, projectDir, stageToDir } from '../../lib/findRing.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { GUIDE, WAY } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { ARROW, arrow, turnToFind } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp } from '../springMath.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { separation } from './live.ts';

export const LOCK = {
  /** match quality, and how much better than the next-best place it must be */
  score: 0.55, margin: 0.05,
  /** only trust a match when the camera already points roughly at the spot */
  gateDeg: 25,
  holdMs: 800,
  /** how far each new match moves the ring */
  blend: 0.7,
} as const;

/** Degrees: on it, when only the direction is known. Straight ahead ends a little later than it begins, so words don't flicker. */
const ON_TARGET = 5;
const AHEAD_ENDS = 14;
const LEVEL = { starts: 14, ends: 10 } as const;

/** The newest look that knows a direction. Null = it was only ever seen from close up. */
export function wayOf(observations: readonly Observation[]): { direction: Direction; observation: Observation } | null {
  const o = observations.filter((x) => x.direction !== null).sort((a, b) => b.at - a.at)[0];
  return o?.direction ? { direction: o.direction, observation: o } : null;
}

export type PhoneNow = { bearing: number; elevation: number; matrix: number[]; heading: Heading | null };

export type LockMatch = { x: number; y: number; dir: Vec3 | null; at: number };

/** One ProgressEvent with a `lock` in it. */
export function nextLock(prev: LockMatch | null, p: ProgressEvent, now: number, o: {
  /** degrees between the camera and the spot */ off: number; history: MatrixSample[]; optics: Cam | null; stage: Stage;
}): LockMatch | null {
  if (p.lock === undefined) return prev;
  const l = p.lock;
  const fresh = prev !== null && now - prev.at < LOCK.holdMs;
  if (!l || l.score < LOCK.score || l.margin < LOCK.margin || o.off >= LOCK.gateDeg) return fresh ? prev : null;
  const frame = { frameW: p.frameW ?? o.optics?.frameW ?? 960, frameH: p.frameH ?? o.optics?.frameH ?? 1280 };
  // Anchored to the world with the phone's position when that frame was taken: the ring then stays on the thing.
  const taken = matrixAt(o.history, now - (p.lockMs ?? 0) - FRAME_DELAY_MS);
  const dir = taken && o.optics ? stageToDir(taken, frameToStage(l.x, l.y, frame, o.stage), o.optics, o.stage) : null;
  return {
    x: fresh ? prev.x + LOCK.blend * (l.x - prev.x) : l.x,
    y: fresh ? prev.y + LOCK.blend * (l.y - prev.y) : l.y,
    dir: dir ? blendDir(fresh ? prev.dir : null, dir, LOCK.blend) : null,
    at: now,
  };
}

export type GuideView = {
  /** degrees to turn, positive to the right */
  turn: number;
  words: string;
  say: string;
  /** the liquid arrow on the edge */
  arrow: boolean;
  ahead: boolean;
  /** the ring is in the middle of the picture: "I'm there" may be pressed */
  centred: boolean;
  /** seen by its own picture, not only by direction */
  locked: boolean;
  /** where the ring goes; null = not in the picture */
  mark: Point | null;
  pan: number;
  /** 0..1, how well it is aimed */
  aim: number;
};

/** Null = the direction means nothing any more (FIND.noDirection). `was`: the view before, so the words don't flicker. */
export function guideView(d: Direction, now: PhoneNow, lock: LockMatch | null, o: { optics: Cam | null; stage: Stage }, was: GuideView | null): GuideView | null {
  const turn = turnToFind(d, now.heading);
  if (turn === null || !d.heading) return null;
  const bearing = d.heading.bearing + d.rel;
  const off = separation(now.bearing, now.elevation, bearing, d.elevation);
  const up = d.elevation - now.elevation;
  const a = arrow(turn, 'guide');
  const ahead = a.ahead || (!!was?.ahead && Math.abs(turn) < AHEAD_ENDS);
  const lockAt = !lock || !o.stage.w ? null
    : lock.dir ? (o.optics ? projectDir(now.matrix, lock.dir, o.optics, o.stage, 0) : null)
    : frameToStage(lock.x, lock.y, { frameW: o.optics?.frameW ?? 960, frameH: o.optics?.frameH ?? 1280 }, o.stage);
  const mark = lockAt ?? (o.optics ? projectDir(now.matrix, dirFromBearing(bearing, d.elevation), o.optics, o.stage) : null);
  const middle = (p: Point) => Math.hypot(p.x - o.stage.w / 2, p.y - o.stage.h / 2) < Math.min(o.stage.w, o.stage.h) * 0.1;
  const centred = lockAt ? middle(lockAt) : off < ON_TARGET;
  const wasLevel = was?.words === GUIDE.higher || was?.words === GUIDE.lower;
  const level = ahead && !centred && Math.abs(up) > (wasLevel ? LEVEL.ends : LEVEL.starts);
  const [words, say] = level ? (up > 0 ? [GUIDE.higher, GUIDE.sayHigher] : [GUIDE.lower, GUIDE.sayLower])
    : ahead || centred ? [WAY.ahead, WAY.walk] : [a.words, a.say];
  return {
    turn, words, say, arrow: a.show && Math.abs(turn) > ARROW.guide && !lockAt, ahead: ahead || centred, centred, locked: lockAt !== null, mark,
    pan: a.pan, aim: clamp(1 - off / 120),
  };
}

/** Every 10 degrees of turning is one `turn`. */
export const crossed = (before: number, now: number, every = 10): boolean => Math.floor(before / every) !== Math.floor(now / every) && Math.abs(now - before) < 180;
