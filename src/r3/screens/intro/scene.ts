// Where things are in the pictures of the first minute, and how the light, the view and the walk follow from it.
// Pure: Node runs it directly (tools/r3-intro.test.mjs). The pictures come from tools/make_intro_views.py.
//
// Everything is in "stage" units: the design's 393 x 852 dp screen. stagePlace() puts that stage on the real screen.
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp, mix } from '../../springMath.ts';

export const STAGE = { w: 393, h: 852 } as const;
export type Point = { x: number; y: number };

const RAD = Math.PI / 180;
/** The sample room's lens (design logic, pose(): F0). */
const F = 500;
/** In a picture made as a cylinder, a degree of turning is always this wide. */
export const DP_PER_DEGREE = F * RAD;

/** The hidden lens, seen from the middle of the sample room at [2.55, 0.35, 1.5]: turned from straight ahead, and dp under the horizon. */
export const LENS = { yaw: -19.876, drop: 128.8 } as const;

/** What each picture shows. Degrees, and dp above and below the horizon. */
export const FIND_PICTURE = { left: -50, right: 68, up: 440, down: 620 } as const;
export const PRACTICE_PICTURE = { up: 440, down: 560 } as const;

// ---- 2. the light and the view ----

/** The light stays on the screen and above the words. */
export const LIGHT = { left: 14, right: 379, top: 90, bottom: 560, start: { x: 270, y: 300 }, aboveFinger: 44, radius: 177 } as const;

/** The view turns with the light, so there is one movement: 30 degrees each way from 8. */
const yawAt = (x: number) => 8 + (30 * (x - 196.5)) / 196.5;
const horizonOf = (y: number) => 400 - F * Math.tan((6 + (7 * (y - 400)) / 400) * RAD);
const HIGH = horizonOf(LIGHT.top);
const LOW = horizonOf(LIGHT.bottom);
/** A straight line between the two ends (at most 1 dp off), so that the phone's animation thread can work it out itself. */
export const horizonAt = (y: number) => mix(HIGH, LOW, (y - LIGHT.top) / (LIGHT.bottom - LIGHT.top));

/** Top left corner of find.jpg for a light at this place. Both are straight lines: two points say it all. */
export const pictureAt = (light: Point): Point => ({
  x: STAGE.w / 2 - (yawAt(light.x) - FIND_PICTURE.left) * DP_PER_DEGREE,
  y: horizonAt(light.y) - FIND_PICTURE.up,
});
/** Where the lens is on the stage while the light is here. */
export const lensAt = (light: Point): Point => ({
  x: STAGE.w / 2 + (LENS.yaw - yawAt(light.x)) * DP_PER_DEGREE,
  y: horizonAt(light.y) + LENS.drop,
});

/** The one place where the light is on the lens: moving there turns the view towards it. */
export const MEET: Point = (() => {
  const solve = (at: (v: number) => number) => {
    const c = at(0);
    return c / (1 - (at(1) - c)); // v = c + k v
  };
  return { x: solve((x) => lensAt({ x, y: 0 }).x), y: solve((y) => lensAt({ x: 0, y }).y) };
})();

export const keepLight = (p: Point): Point => ({ x: clamp(p.x, LIGHT.left, LIGHT.right), y: clamp(p.y, LIGHT.top, LIGHT.bottom) });

/** Where the light wanders when nobody moves it: a slow round, once near the lens but never on it. */
export const DRIFT: readonly Point[] = [{ x: 320, y: 420 }, { x: 236, y: 215 }, { x: 150, y: 330 }, { x: 205, y: 440 }, { x: 300, y: 260 }];

const HOLD_S = 0.28;
const ON_LENS = 40;
/** `held`: a finger, or "Show me", moves the light. The wandering light never finds it by itself. */
export function createHunt() {
  let since = 0;
  let onLens = 0;
  return (dt: number, light: Point, held: boolean): { glow: number; near: number | null; found: boolean } => {
    const lens = lensAt(light);
    const d = Math.hypot(light.x - lens.x, light.y - lens.y);
    const n = clamp(1 - (d - 24) / 150);
    since += dt;
    const tick = n > 0.05 && since > 0.42 - 0.3 * n; // faster as it gets closer
    if (tick) since = 0;
    onLens = held && d < ON_LENS ? onLens + dt : 0;
    return { glow: n * n, near: tick ? n : null, found: onLens > HOLD_S };
  };
}

// ---- 3. walking up to it ----

/** The lens stays here from "There it is" until it is reached. */
export const FRAMED: Point = { x: 196.5, y: 434.96 };
/** `wider`: how much more than the screen the picture shows, so its edges stay out of sight while it is still small. */
export type WalkPicture = { file: 0 | 2 | 3 | 4 | 5 | 6 | 7; metres: number; wider: number };
/** Distance to the lens at each point of the sample room. Only for the pictures: it is never shown. */
export const WALK: readonly WalkPicture[] = [
  { file: 0, metres: 3.784, wider: 1 }, { file: 2, metres: 3.028, wider: 1.3 }, { file: 3, metres: 2.508, wider: 1.3 },
  { file: 4, metres: 1.966, wider: 1.32 }, { file: 5, metres: 1.471, wider: 1.38 }, { file: 6, metres: 1.032, wider: 1.47 },
  { file: 7, metres: 0.644, wider: 1.65 },
];
export const WALK_END = WALK.length - 1;
/** Near enough to go on: the last bit of the spring is too slow to watch. */
export const ARRIVED = WALK_END * 0.957;

const metresAt = (w: number) => {
  const i = Math.min(WALK_END - 1, Math.max(0, Math.floor(w)));
  return WALK[i].metres * (WALK[i + 1].metres / WALK[i].metres) ** (w - i);
};
type Range = { inputRange: number[]; outputRange: number[] };
/**
 * Picture k grows from what it looks like from one point back to what it looks like one point on. It lies over the next one
 * and fades once both show the lens equally large: that reads as walking.
 */
export function walkRanges(k: number): { scale: Range; opacity: Range } {
  const from = Math.max(0, k - 1);
  const to = Math.min(WALK_END, k + 1);
  const inputRange: number[] = [];
  for (let w = from; w <= to + 1e-9; w += 0.25) inputRange.push(w);
  const opacity: Range = { inputRange: [], outputRange: [] };
  const at = (w: number, o: number) => { opacity.inputRange.push(w); opacity.outputRange.push(o); };
  if (k > 0) { at(k - 0.95, 0); at(k - 0.9, 1); }
  if (k < WALK_END) { at(k + 0.25, 1); at(k + 0.85, 0); } else at(k, 1);
  return { scale: { inputRange, outputRange: inputRange.map((w) => WALK[k].metres / metresAt(w)) }, opacity };
}

// ---- 4. into the lens. z: 0 at the clock, 2 in front of the lens, 4 through it ----

/** The cut pictures: their size, and where the lens is in them, in pixels of the original photo. */
export const CLOCK = { w: 640, h: 1360, lens: { x: 320, y: 590 } } as const;
export const MACRO = { w: 580, h: 1060, middle: { x: 290, y: 453 }, lens: { x: 274, y: 451 } } as const;
export const LENS_Y = 318;
/** Half the width of the hole the lens sits in, on the stage at z = 2. */
export const HOLE = 115;

const clockScale = (z: number) => 0.75 * 2 ** (2 * z);
export const macroScale = (z: number) => 0.75 * 2 ** (Math.min(1.05, z - 0.95) * 1.25 + Math.max(0, z - 2) * 3.4);
/** 0 to 3.4 in steps the eye can't see: what the animation thread draws lines between. */
const steps = (from: number, to: number) => Array.from({ length: Math.round((to - from) / 0.1) + 1 }, (_, i) => from + i * 0.1);
const curve = (from: number, to: number, f: (z: number) => number): Range => {
  const inputRange = steps(from, to);
  return { inputRange, outputRange: inputRange.map(f) };
};

const macroX = (z: number) => mix(0, 19, clamp(z - 2)); // aims at the hole first, then a little to its right
/** Translations are of the lens (clock) or the hole (macro), from where FRAMED and the middle of the stage put them. */
export const LENS_RANGES = {
  clockScale: curve(0, 1.3, clockScale),
  clockY: curve(0, 1.3, (z) => mix(FRAMED.y, LENS_Y, clamp(z * 1.4))),
  lastStep: curve(0, 0.4, (z) => 2 ** (2.6 * z)),
  macroScale: curve(0.8, 3.4, macroScale),
  macroX: curve(0.8, 3.4, (z) => -macroX(z) * macroScale(z)),
  glintX: curve(0.8, 3.4, (z) => (MACRO.lens.x - MACRO.middle.x - macroX(z)) * macroScale(z)),
  glintY: curve(0.8, 3.4, (z) => (MACRO.lens.y - MACRO.middle.y) * macroScale(z)),
};

// ---- where the stage goes ----

export type Place = { scale: number; x: number; y: number };
/**
 * The stage covers the screen. When the words reach high (a small phone, large text), it moves up so that `eye`, the height on
 * the stage that matters, stays in sight above them, but not under the top row.
 */
export function stagePlace(screen: { w: number; h: number; top: number; words: number }, eye: number): Place {
  const scale = Math.max(screen.w / STAGE.w, screen.h / STAGE.h);
  const plain = (screen.h - STAGE.h * scale) / 2;
  const lowest = screen.words - 60 - eye * scale;
  const highest = screen.top + 50 - eye * scale;
  return { scale, x: (screen.w - STAGE.w * scale) / 2, y: Math.min(plain, Math.max(lowest, highest)) };
}
export const toStage = (p: Point, place: Place): Point => ({ x: (p.x - place.x) / place.scale, y: (p.y - place.y) / place.scale });

// ---- 5, 6 and 8: the sample room in 3D ----

/** Metres in the sample bedroom (handoff reference/sample-data.json). */
export const SPOTS_3D = [{ x: 2.55, y: 0.35 }, { x: 1.32, y: 2.5 }, { x: 2.75, y: -0.62 }] as const;
export const LENS_3D = { x: 1.304, y: 3.7965, z: 0.556 } as const;
const FLOOR = 0.02;
/** Dots on the floor from one spot to the next. */
const DOTS = 6;
export type FloorDot = { id: string; leg: 0 | 1; x: number; y: number; z: number };
export const FLOOR_DOTS: readonly FloorDot[] = ([0, 1] as const).flatMap((leg) => Array.from({ length: DOTS }, (_, i) => {
  const t = (i + 1) / (DOTS + 1);
  const [a, b] = [SPOTS_3D[leg], SPOTS_3D[leg + 1]];
  return { id: `d${leg}${i}`, leg, x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: FLOOR };
}));
export const ROOM_MARKERS = [
  ...SPOTS_3D.map((s, i) => ({ id: `s${i}`, ...s, z: FLOOR })), { id: 'lens', ...LENS_3D }, ...FLOOR_DOTS.map(({ id, x, y, z }) => ({ id, x, y, z })),
];

export type RoomStep = 'spots' | 'phone' | 'where';
/** `needs`: dp from top to bottom at the design's size, with the ring in "phone". */
const ROOM_VIEW: Record<RoomStep, { yaw: number; pitch: number; distance: number; needs: number }> = {
  spots: { yaw: -62, pitch: 56, distance: 1.25, needs: 330 },
  phone: { yaw: -34, pitch: 36, distance: 1.79, needs: 350 },
  where: { yaw: -34, pitch: 36, distance: 1.48, needs: 260 },
};
export const RING_RADIUS = 158;
/** The room sits between the top row and the words, and gets smaller when there is less space. `size`: 1 = as designed. */
export function roomPlace(step: RoomStep, screen: { w: number; top: number; words: number }) {
  const v = ROOM_VIEW[step];
  const free = Math.max(70, screen.words - screen.top);
  const wide = screen.w / STAGE.w;
  const size = Math.min(wide, free / v.needs);
  return { yaw: v.yaw, pitch: v.pitch, distance: (v.distance * wide) / size, centreY: screen.top + free * 0.475, size };
}
