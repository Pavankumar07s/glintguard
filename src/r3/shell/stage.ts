// What a stored room can honestly show: its picture with the finds that were seen from where it was made, and a flat map of
// directions for every spot. Pure: Node runs it directly (tools/r3-shell.test.mjs).
import type { ReplayFrame } from '../data/replay';
import type { Heading, Observation, PlaceRecord, SpotKey } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { SPOT_BY_KEY } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { gapsOf } from '../data/gaps.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { turnToFind } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { currentFinds, findWords, type FindShown, scansOf, shownAs } from '../data/verdict.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp } from '../springMath.ts';

/** A find in a direction. How far it is, is at best an estimate. */
export type StageMarker = {
  id: string;
  name: string;
  /** 'unseen': a part that was not turned past (data/gaps.ts) */
  state: FindShown | 'unseen';
  /** what the person decided about it, in words: "No lens seen" would not be true of something they marked as theirs */
  said?: string;
  /** degrees from 0 of the picture or map it is on, -180..180, positive to the right */
  rel: number;
  /** degrees above the horizon */
  elevation: number;
  /**
   * Only on a picture, when `rel` and `elevation` are its place on the sharp one: the direction the phone saw it in. The discs of
   * the older picture are drawn from there.
   */
  seen?: { rel: number; elevation: number };
  /** from where they stood, guessed from the picture (docs/ROOM3D.md, 4.3). Only ever said as "about". Left out = not known */
  metres?: number;
};

export type MapSpot = {
  key: SpotKey;
  /** where they stood: "Beside the bed" */
  name: string;
  /** 72 slices of 5 degrees, clockwise from where they started */
  coverage: readonly number[];
  finds: StageMarker[];
};

export type StageData = {
  /** for GlintRoomView; null = there is none, show the flat map */
  pictureId: string | null;
  /** 72 slices from the picture's 0; null = not known, so "What was checked" can't be shown on it */
  coverage: readonly number[] | null;
  /** finds that have a place in the picture */
  markers: StageMarker[];
  /** one for each spot stood at in the newest scan */
  map: MapSpot[];
  /** finds of this room that are not on the picture: seen from another spot, from close up, or before a restart */
  elsewhere: number;
  /** where the picture was made; `turn` = degrees from that spot's 0 to the picture's. Null = not known */
  from: { scanId: string; spot: SpotKey; turn: number } | null;
};

export const EMPTY_STAGE: StageData = { pictureId: null, coverage: null, markers: [], map: [], elsewhere: 0, from: null };

export function stageOf(rec: PlaceRecord, roomId: string): StageData {
  const room = rec.rooms.find((r) => r.id === roomId);
  if (!room) return EMPTY_STAGE;
  const finds = currentFinds(rec, roomId);
  const scans = scansOf(rec, roomId);

  /** The finds seen from one spot of one scan, as directions from `zero`. `picture`: where they are on the room picture. */
  const seenFrom = (scanId: string, spotKey: SpotKey, zero: Heading | null, picture = false): StageMarker[] => finds.flatMap((f) => {
    const seen = rec.observations
      .filter((o): o is Observation & { direction: NonNullable<Observation['direction']> } =>
        o.findId === f.id && o.scanId === scanId && o.spotKey === spotKey && o.direction !== null)
      .sort((a, b) => b.at - a.at)[0];
    const rel = seen ? turnToFind(seen.direction, zero) : null;
    // Not comparable: the way it was facing is no longer known. Leave it out rather than point somewhere.
    if (rel === null) return [];
    const mark: StageMarker = { id: f.id, name: f.label, state: shownAs(f), ...(f.userVerdict !== 'none' && { said: findWords(f) }), rel, elevation: seen.direction.elevation };
    const at: { rel: number; elevation: number; metres?: number } | undefined = picture && seen.onPicture ? { ...seen.onPicture, ...seen.onPicture.band } : undefined; // the screen moves it to where the new pictures show it
    const onPicture = at ? turnToFind({ rel: at.rel, heading: seen.direction.heading }, zero) : null;
    return [at && onPicture !== null ? { ...mark, rel: onPicture, elevation: at.elevation, seen: { rel, elevation: mark.elevation }, ...(far(at.metres) ? { metres: at.metres } : {}) } : mark];
  });

  const from = room.pictureId ? (room.pictureFrom ?? null) : null;
  const markers = from ? seenFrom(from.scanId, from.spotKey, from.heading, true) : [];
  const visit = from ? scans.find((s) => s.id === from.scanId)?.spots.find((v) => v.key === from.spotKey) : undefined;
  const turn = from && visit?.heading ? turnToFind({ rel: 0, heading: from.heading }, visit.heading) : null;

  /** The part that was left open there. Only of the newest scan, and only where a direction is known. */
  const gaps = gapsOf(rec, roomId);
  const openFrom = (scanId: string, spot: SpotKey, off: number): StageMarker[] => gaps.flatMap((g) =>
    g.scanId === scanId && g.from === spot && g.rel !== null ? [{ id: g.id, name: g.name, state: 'unseen', rel: turnBy(g.rel, -off), elevation: 0 }] : []);

  const newest = scans.find((s) => s.spots.some((v) => v.state === 'done')) ?? scans[0];
  const map = (newest?.spots ?? [])
    .filter((v) => v.state !== 'skipped' && v.coverage.some((c) => c > 0))
    .map((v): MapSpot => ({ key: v.key, name: SPOT_BY_KEY[v.key].name, coverage: v.coverage, finds: [...seenFrom(newest.id, v.key, v.heading), ...openFrom(newest.id, v.key, 0)] }));

  return {
    pictureId: room.pictureId, coverage: visit && turn !== null ? turned(visit.coverage, turn) : null, map,
    markers: from && turn !== null ? [...markers, ...openFrom(from.scanId, from.spotKey, turn)] : markers,
    elsewhere: finds.length - markers.length, from: from && turn !== null ? { scanId: from.scanId, spot: from.spotKey, turn } : null,
  };
}

const far = (m: number | undefined): m is number => typeof m === 'number' && Number.isFinite(m) && m > 0;
const turnBy = (deg: number, by: number) => ((((deg + by + 180) % 360) + 360) % 360) - 180;

/** One moment of "Replay the scan". `yaw`: the way the phone pointed, in the picture; null = the flat map of that spot instead. */
export type ReplayStage = { stage: StageData; yaw: number | null; facing: number };

/** The picture shows a moment only when it was made from the spot of that moment; every other spot is shown from above. */
export function replayStage(stage: StageData, scanId: string, f: ReplayFrame): ReplayStage {
  const by = (m: StageMarker) => f.finds.has(m.id);
  const map = stage.map.filter((m) => m.key === f.spot).map((m) => ({ ...m, coverage: f.coverage, finds: m.finds.filter(by) }));
  const { from } = stage;
  const here = from !== null && from.scanId === scanId && from.spot === f.spot && stage.pictureId !== null;
  return {
    stage: {
      ...stage, map, elsewhere: 0, markers: here ? stage.markers.filter(by) : [], coverage: here ? turned(f.coverage, from.turn) : stage.coverage,
    },
    yaw: here ? turnBy(f.facing, -from.turn) : null, facing: f.facing,
  };
}

/** The same coverage, counted from a 0 that lies `turn` degrees to the right of its own. */
export function turned(coverage: readonly number[], turn: number): number[] {
  const n = coverage.length;
  return coverage.map((_, i) => {
    const deg = ((((i + 0.5) * (360 / n) + turn) % 360) + 360) % 360;
    return coverage[Math.floor((deg / 360) * n) % n];
  });
}

// ---- the 3D picture ----

/** The assumed room of RoomPicture.kt (a test compares the numbers): 4 x 4 x 2.6 m, seen from its middle at 1.5 m. */
export const BOX = { half: 2, height: 2.6, eye: 1.5 } as const;

/**
 * Where a direction meets the walls, floor or ceiling of the assumed room: the same as RoomPicture.place. NOT a measured
 * position, so never make a distance from it. A picture with a distance map takes only the direction from it, and puts the mark
 * on its own surface.
 */
export function placeInRoom(rel: number, elevation: number): { x: number; y: number; z: number } {
  const b = (rel * Math.PI) / 180;
  const e = (elevation * Math.PI) / 180;
  const d = [Math.cos(e) * Math.sin(b), Math.cos(e) * Math.cos(b), Math.sin(e)];
  const reach = (v: number, room: number) => (Math.abs(v) < 1e-9 ? Number.MAX_VALUE : room / Math.abs(v));
  const t = Math.min(reach(d[0], BOX.half), reach(d[1], BOX.half), reach(d[2], d[2] > 0 ? BOX.height - BOX.eye : BOX.eye));
  return { x: d[0] * t, y: d[1] * t, z: BOX.eye + d[2] * t };
}

/** The free part of the screen: what the top bar and the panel leave. dp. */
export type StageSpace = {
  width: number;
  height: number;
  /** bottom edge of the top bar */
  top: number;
  /** how far the panel reaches up from the bottom of the screen, 0 without one */
  bottom: number;
};

/** The room sits in the free space, and gets smaller when the panel gets taller (design logic, hcy and hds). */
export function roomPose(s: StageSpace, near: boolean): { centreY: number; distance: number } {
  // At 852 dp the design stops at a 560 dp panel: a taller one covers the room.
  const panel = Math.min(s.bottom, s.height * 0.667);
  const free = Math.max(60, (s.height - s.top - 14 - panel) * (393 / Math.max(1, s.width)));
  return {
    centreY: Math.max(0, (s.top - 10 + s.height - panel) / 2),
    distance: (near ? 0.6 : 1.1) * clamp((468 / free) ** 0.62, 0.94, 2),
  };
}

/** docs/10-android.md: two panes from 600 dp. Large text needs more, or each half would hold two words a line. */
export function paneWidths(width: number, scale = 1): { list: number } | null {
  if (width < 600 * Math.max(1, scale / 1.3)) return null;
  return { list: Math.min(393, Math.round(width * 0.48)) };
}

/** Touch area of the Marker part, dp. */
export const markerArea = (state: StageMarker['state']) => (state === 'likely' || state === 'confirmed' ? 53 : 48);

// ---- the flat map ----

/**
 * Directions pushed apart so that no two are closer than `gap` degrees, each as little as possible, in the same order. The
 * map draws a line from each marker to its real direction.
 */
export function spread(degrees: readonly number[], gap: number): number[] {
  const n = degrees.length;
  if (n < 2) return [...degrees];
  const need = Math.min(gap, 360 / n);
  const mod = (x: number) => ((x % 360) + 360) % 360;
  const order = degrees.map((d, i) => ({ i, d: mod(d) })).sort((a, b) => a.d - b.d);
  // Cut the circle where the widest gap ends, and it is a line.
  let cut = 0;
  let widest = -1;
  order.forEach((x, k) => {
    const before = mod(x.d - order[(k + n - 1) % n].d);
    if (before > widest) [widest, cut] = [before, k];
  });
  const line = order.map((_, k) => order[(cut + k) % n]);
  const start = line[0].d;
  // With k x gap taken off, "at least a gap apart" is "never going down": join neighbours that do, at their mean.
  const blocks: { sum: number; count: number }[] = [];
  line.forEach((x, k) => {
    blocks.push({ sum: mod(x.d - start) - k * need, count: 1 });
    for (;;) {
      const [a, b] = [blocks.at(-2), blocks.at(-1)];
      if (!a || !b || a.sum / a.count <= b.sum / b.count) break;
      blocks.splice(-2, 2, { sum: a.sum + b.sum, count: a.count + b.count });
    }
  });
  let at = blocks.flatMap((b) => new Array<number>(b.count).fill(b.sum / b.count)).map((y, k) => y + k * need);
  // Pushed all the way round into each other: share the circle.
  const span = at[n - 1] - at[0];
  if (span > 360 - need) {
    const middle = (at[0] + at[n - 1]) / 2;
    at = at.map((_, k) => middle + (k - (n - 1) / 2) * (360 / n));
  }
  const out = new Array<number>(n);
  line.forEach((x, k) => { out[x.i] = mod(at[k] + start); });
  return out;
}
