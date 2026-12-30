// Standing inside the room picture (docs/ROOMVIEW.md, section 3): where to look first, which mark comes next, what the strip of
// directions shows, how far the zoom steps go, and which line of words is due. The camera itself is in the native view, which
// tells how it stands through `onLook`. Pure: Node runs it directly (tools/r3-room.test.mjs).
import type { FloorNews } from '@glint';

import type { StageMarker } from './stage';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { DECIDED_WORDS, FIND_WORDS, GAP, INSIDE, SHELL } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp, turnTo } from '../springMath.ts';

/** `inside`: standing where the scan was made. `above`: the room from outside, as an overview. */
export type RoomMode = 'inside' | 'above';
/** Only the picture is on the screen: after a tap on it, or because the phone itself is the window. */
export type Bare = 'tap' | 'look' | null;
/** What `onLook` of the native view says. Degrees; `across`: over the width of the view. */
export type Look = {
  rel: number; elevation: number; across: number; zoom: number; maxZoom: number;
  /** 0..1 of the free part that nobody saw */
  dark: number;
  moving: boolean; motion: 'off' | 'on' | 'flat' | 'paused';
  /** how far the phone is tilted sideways */
  roll: number;
  /** the person turned or zoomed since the last `lookAt` */
  byHand: boolean;
};
export type Aim = { rel: number; elevation: number };

/** Degrees at every press of "Turn left" and "Turn right". */
export const TURN_STEP = 45;
/** A mark that was tapped is looked at from this close. */
export const MARK_ZOOM = 2;

// ---- how the view stands ----

export type LookStore = {
  get(): Look | null;
  /** over half of the free part was seen by nobody; it lets go a little later, so that the words don't flicker */
  dark(): boolean;
  put(look: Look): void;
  subscribe(fn: () => void): () => void;
};

/** What `onLook` said last. It comes up to 30 times a second, so only the small parts that show it listen. */
export function createLook(): LookStore {
  let now: Look | null = null;
  let dark = false;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    dark: () => dark,
    put(look) {
      now = look;
      dark = look.dark > (dark ? 0.4 : 0.5);
      [...listeners].forEach((l) => l());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}

// ---- the marks ----

const RANK: Record<StageMarker['state'], number> = { confirmed: 0, likely: 0, unsure: 1, unseen: 2, fine: 3 };

/** What the arrows of the strip go through: likely, then not sure, then not seen, each from left to right. */
export function markOrder<M extends Pick<StageMarker, 'state' | 'rel'>>(marks: readonly M[]): M[] {
  return marks.filter((m) => m.state !== 'fine').sort((a, b) => RANK[a.state] - RANK[b.state] || a.rel - b.rel);
}

/** The one after (or before) the chosen one, round and round. With none chosen: the first, or the last. */
export function nextMark<M extends { id: string }>(order: readonly M[], chosen: string | null, by: 1 | -1): M | null {
  if (order.length === 0) return null;
  const at = order.findIndex((m) => m.id === chosen);
  return at < 0 ? order[by > 0 ? 0 : order.length - 1] : order[(at + by + order.length) % order.length];
}

export const START: Aim = { rel: 0, elevation: 0 };

/**
 * Where to look when the picture opens. The marks come strongest first, so this is the one the result talks about. A part that
 * nobody saw is no reason to turn there. No finds: where the scan started.
 */
export function firstLook(marks: readonly Pick<StageMarker, 'state' | 'rel' | 'elevation'>[]): Aim {
  const worst = marks.find((m) => RANK[m.state] === 0) ?? marks.find((m) => m.state === 'unsure');
  return worst ? { rel: worst.rel, elevation: worst.elevation } : START;
}

/** The mark in the middle of the view, within a quarter of its width. */
export function facing<M extends Pick<StageMarker, 'rel'>>(marks: readonly M[], look: Pick<Look, 'rel' | 'across'>): M | null {
  let best: M | null = null;
  for (const m of marks) if (!best || off(look.rel, m.rel) < off(look.rel, best.rel)) best = m;
  return best && off(look.rel, best.rel) <= Math.max(6, look.across / 4) ? best : null;
}
const off = (a: number, b: number) => Math.abs(turnTo(a, b));

/** The mark that went through the middle of the view between two looks. A jump to somewhere else is not going past. */
export function passed<M extends Pick<StageMarker, 'rel'>>(marks: readonly M[], was: number, now: number): M | null {
  const step = turnTo(was, now);
  if (step === 0 || Math.abs(step) > 30) return null;
  return marks.find((m) => {
    const d = turnTo(was, m.rel);
    return step > 0 ? d > 0 && d <= step : d < 0 && d >= step;
  }) ?? null;
}

/** Degrees to go away from a mark before it can tick again: a hand that trembles on it must not rattle. */
const TICK_AGAIN = 4;

/** Told every look, it says when a mark passed the middle: once, until the view has left it. */
export function createTicker<M extends { id: string; rel: number }>(): (marks: readonly M[], rel: number) => boolean {
  let was: number | null = null;
  let last: M | null = null;
  return (marks, rel) => {
    const m = was === null ? null : passed(marks, was, rel);
    was = rel;
    if (last && off(last.rel, rel) > TICK_AGAIN) last = null;
    if (!m || m.id === last?.id) return false;
    last = m;
    return true;
  };
}

/** The mark under a finger that taps the picture, which draws the marks itself. `half`: half of its touch area. dp. */
export function markAt(marks: readonly { id: string; x: number; y: number; half: number }[], x: number, y: number): string | null {
  const near = marks.map((m) => ({ id: m.id, d: Math.hypot(m.x - x, m.y - y), half: m.half })).filter((m) => m.d <= m.half);
  return near.sort((a, b) => a.d - b.d)[0]?.id ?? null;
}

// ---- the strip ----

/** Where a direction is on the line, 0 to 1. The middle is where the scan started, both ends are behind it. */
export const linePos = (rel: number) => (turnTo(0, rel) + 180) / 360;
export const relAt = (pos: number) => turnTo(0, pos * 360 - 180);

/**
 * The window on the line, as wide as the view: left edges, 0 to 1. Two when it leaves on one side: the other one comes in on the
 * other side.
 */
export function windowOn(rel: number, across: number, least = 0): { width: number; left: number[] } {
  const width = clamp(across / 360, least, 1);
  const left = linePos(rel) - width / 2;
  return { width, left: [left, ...(left < 0 ? [left + 1] : left + width > 1 ? [left - 1] : [])] };
}

/** The parts of the line that were turned past. `coverage`: slices clockwise from the start. */
export function greenRuns(coverage: readonly number[]): { from: number; to: number }[] {
  const n = coverage.length;
  const out: { from: number; to: number }[] = [];
  for (let k = 0; k < n; k++) {
    // From behind on the left to behind on the right
    if (!(coverage[(k + Math.floor(n / 2)) % n] > 0)) continue;
    const last = out.at(-1);
    if (last && Math.abs(last.to - k / n) < 1e-9) last.to = (k + 1) / n;
    else out.push({ from: k / n, to: (k + 1) / n });
  }
  return out;
}

// ---- zoom ----

/** 1, 2, and as close as it goes if that is 3 or more. */
export function zoomSteps(maxZoom: number): number[] {
  const most = Math.floor(maxZoom * 10 + 1e-6) / 10;
  return most >= 3 ? [1, 2, most] : [1, 2];
}
export const atLimit = (look: Pick<Look, 'zoom' | 'maxZoom'>) => look.maxZoom > 1 && look.zoom >= look.maxZoom * 0.98;

// ---- room for the controls ----

/** dp from the panel: the strip and its gap, the row of buttons and its gap. */
export const LOW = { gap: 10, strip: 48, between: 8, row: 48 } as const;
export const LOW_HEIGHT = LOW.gap + LOW.strip + LOW.between + LOW.row;

/** What the free height between the top bar and the panel has room for. */
export const roomFor = (free: number) => ({ controls: free >= 300, note: free > 170, picture: free > 40 });

// ---- looking around with the phone ----

/** How the phone is held, in quarter turns: 0, 90, 180 or -90. It changes late, so that the buttons don't swing to and fro. */
export function quarter(roll: number, was: number): number {
  if (Math.abs(turnTo(was, roll)) <= 60) return was;
  const q = Math.round(roll / 90) * 90;
  return q === 0 ? 0 : turnTo(0, q) === -180 ? 180 : turnTo(0, q);
}

/** Degrees to turn to a mark that is out of view; null = it is in view. `ratio`: height of the view by its width. */
export function outOfView(mark: Pick<StageMarker, 'rel'>, look: Pick<Look, 'rel' | 'across'>, ratio: number, sideways: boolean): number | null {
  const half = (look.across / 2) * (Math.PI / 180);
  const reach = sideways ? (Math.atan(Math.tan(Math.min(half, 1.5)) * ratio) * 180) / Math.PI : look.across / 2;
  const turn = turnTo(look.rel, mark.rel);
  return Math.abs(turn) > reach ? turn : null;
}

// ---- words ----

/** For somebody who can't see it: "ahead", "to the left", "to the right", "behind you". */
export function directionWords(turn: number): string {
  const t = turnTo(0, turn);
  if (Math.abs(t) <= 30) return INSIDE.ahead;
  if (Math.abs(t) >= 135) return INSIDE.behind;
  return t < 0 ? INSIDE.left : INSIDE.right;
}

const STATE_WORDS: Record<StageMarker['state'], string> = { ...FIND_WORDS, confirmed: DECIDED_WORDS.confirmed, unseen: GAP.notSeen };
/** "Glint 1, not sure" */
export const markWords = (m: Pick<StageMarker, 'name' | 'state' | 'said'>) => `${m.name}, ${(m.said ?? STATE_WORDS[m.state]).toLowerCase()}`;

/** How far a mark is, never as if it had been measured: half metres when it is close, whole ones after that. */
export function farWords(metres: number): string {
  if (metres < 0.75) return 'Less than 1 m from where you stood';
  const m = metres < 2.25 ? Math.round(metres * 2) / 2 : Math.round(metres);
  return `About ${m} m from where you stood`;
}

/** The whole picture as one sentence for TalkBack. */
export function pictureWords(mode: RoomMode, marks: readonly StageMarker[], look: Pick<Look, 'rel' | 'across'> | null): string {
  const at = look && mode === 'inside' ? facing(marks, look) : null;
  return [
    mode === 'inside' ? `${SHELL.picture}, ${INSIDE.stood}` : SHELL.picture,
    ...(at ? [INSIDE.facing(markWords(at))] : []),
    ...(marks.length > 0 ? [INSIDE.marks(marks.length)] : []),
  ].join('. ') + '.';
}

// ---- the floor that still comes ----

/** What the phone still does for room pictures (depthStatus). Pictures are named by their id. */
export type RoomWork = {
  /** gets its distances when the phone has cooled; its floor comes after them */
  later: string | null;
  /** the last one with a floor turn, and what becomes of it. `inside`: the photos of it for the look from inside; missing = an older native part */
  floor: (FloorNews & { inside?: 'coming' | 'ready' | 'failed' }) | null;
  /** the photos of their floor turn are kept, and wait */
  pending: readonly string[];
};
export const NO_WORK: RoomWork = { later: null, floor: null, pending: [] };

/** The news come for every room, and mostly nothing is new here: then the screen isn't drawn again. */
export const sameWork = (a: RoomWork, b: RoomWork): boolean =>
  a.later === b.later && a.floor?.id === b.floor?.id && a.floor?.state === b.floor?.state && a.floor?.inside === b.floor?.inside && a.pending.join() === b.pending.join();

/** Why the look from inside has no floor yet, or won't have one. The names are those of the words in INSIDE. */
export type FloorLine = 'floorComing' | 'floorWaits' | 'floorUnfit' | 'floorFailed' | null;

/** Null = the floor is there, or nobody turned for it. */
export function floorLine(pictureId: string | null, { later, floor, pending }: RoomWork): FloorLine {
  if (pictureId === null) return null;
  const news = floor?.id === pictureId ? floor : null;
  const now = news ? (news.inside ?? news.state) : null; // an older native part has one word for both
  if (now === 'ready') return null;
  if (now === 'coming') return later === pictureId ? 'floorWaits' : 'floorComing';
  if (pending.includes(pictureId)) return 'floorWaits';
  return news === null ? null : news.state === 'unfit' ? 'floorUnfit' : 'floorFailed';
}

/** depthStatus().floorShare as whole percent for the words. Null = nothing to say: it has not begun, or an older native part. Never 100: then the floor is there, and the words go. */
export const floorPercent = (share: unknown): number | null =>
  typeof share === 'number' && share > 0 ? Math.min(99, Math.max(1, Math.floor(share * 100))) : null;

/** The one line of words over the controls. */
export type Line = 'dark' | 'limit' | 'failed' | 'swipe' | 'old' | FloorLine;
/** The most pressing one. `dark` and `limit` are about what is on the screen now, so they come before the rest. */
export function lineOf(s: {
  mode: RoomMode; sharp: 'none' | 'preview' | 'full' | 'failed'; dark: boolean;
  /** as close as it goes, with a find chosen */
  limit: boolean;
  /** still to be shown */
  swipe: boolean; old: boolean;
  floor?: FloorLine;
}): Line {
  if (s.sharp === 'none') return s.old ? 'old' : null;
  if (s.mode === 'inside') {
    if (s.dark) return 'dark';
    if (s.limit) return 'limit';
  }
  if (s.sharp === 'failed') return 'failed';
  // From above there is always a floor, a plain one, so that it stays like that is not worth a line there
  if (s.floor && (s.mode === 'inside' || s.floor === 'floorComing' || s.floor === 'floorWaits')) return s.floor;
  return s.mode === 'inside' && s.swipe ? 'swipe' : null;
}

// ---- hints that were seen ----

/** Small prefs of this phone, not part of any place. */
export type Prefs = { get: (key: string) => string | null; set: (key: string, value: string) => void };
const SWIPE = 'room.hint.swipe';
const PHONE = 'room.hint.phone';
const OLD = 'room.hint.old';
const PHONE_TIMES = 3;
/** Rooms that were told. The oldest are forgotten. */
const KEEP_ROOMS = 200;

/** Says whether a hint is due, and notes that it was shown. A pref that can't be read or kept means: don't show it. */
export function createHints(prefs: Prefs) {
  const once = (due: () => string | null, key: string): boolean => {
    try {
      const next = due();
      if (next === null) return false;
      prefs.set(key, next);
      return true;
    } catch {
      return false;
    }
  };
  return {
    /** "Swipe to look, pinch to come closer.": once */
    swipe: () => once(() => (prefs.get(SWIPE) === '1' ? null : '1'), SWIPE),
    /** "Move the phone to look around.": the first three times */
    phone: () => once(() => {
      const n = Number(prefs.get(PHONE) ?? 0) || 0;
      return n >= PHONE_TIMES ? null : String(n + 1);
    }, PHONE),
    /** Why this room has no sharp picture: once for each room */
    old: (roomId: string) => once(() => {
      const had = (prefs.get(OLD) ?? '').split(',').filter(Boolean);
      return had.includes(roomId) ? null : [...had, roomId].slice(-KEEP_ROOMS).join(',');
    }, OLD),
  };
}

/** The switch in Settings, under Developer. Only "off" switches it off. */
export const SHARP = 'room.sharp';
export const CACHE = 'room.cache';
/** The floor lap after a turn (scan/floorLap.ts) and the real floor in the 3D room (RoomFloor.kt). Only "on" switches them on. */
export const FLOOR_LAP = 'room.floor';
export const floorOn = (prefs: Pick<Prefs, 'get'>): boolean => {
  try {
    return prefs.get(FLOOR_LAP) === 'on';
  } catch {
    return false;
  }
};
/** From inside a room is its photos alone, each in its direction (PanoBox.kt). Only "off" switches back to the photos on its shape. */
export const SPHERE = 'room.sphere';
export const sphereOn = (prefs: Pick<Prefs, 'get'>): boolean => {
  try {
    return prefs.get(SPHERE) !== 'off';
  } catch {
    return true;
  }
};
export const sharpOn = (prefs: Pick<Prefs, 'get'>): boolean => {
  try {
    return prefs.get(SHARP) !== 'off';
  } catch {
    return true;
  }
};
