// "Take me there": which way to turn, what to draw and what to say. Pure: Node runs it directly (tools/r3-camera.test.mjs).
//
// Three things can be known, and each is shown and said differently:
// - rough: only the direction from where the person stood during the scan. After a step of 0.5 to 1 m it is 10 to 30 degrees
//   wrong, so it never says that the thing is there. A wide dashed circle, "about here".
// - seen: the camera recognised the place, checked by geometry (ProgressEvent.lock with `sure`). A tight ring on it.
// - held: it was recognised a moment ago. The gyro keeps the place for a few seconds, in a dashed circle that grows to the size
//   of the rough one: while the person walks, the place is soon 8 degrees and more beside the thing.
// And look: the direction is lost (the app was started again), but the room has a picture to know it by.
import type { GlintCameraViewProps, ProgressEvent } from '@glint';
import type { Cam, MatrixSample, Point, Stage, Vec3 } from '@/lib/findRing';

import type { Direction, Heading, Observation, Room } from '../data/types';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { bearingOf, blendDir, dirFromBearing, facingOf, fillScale, FRAME_DELAY_MS, frameToStage, inCamera, projectDir, stageToDir } from '../../lib/findRing.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { GUIDE, WAY } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { arrow, turnToFind } from '../data/scanMachine.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { clamp, turnTo } from '../springMath.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { separation } from './live.ts';

// ---- what the native side sends ----

/** GlintCameraView.findScene: the find in the directions of the room picture */
export type FindScene = NonNullable<GlintCameraViewProps['findScene']>;
/** What the guide reads of a ProgressEvent */
export type Answer = Pick<ProgressEvent, 'lock' | 'facing' | 'lockMs' | 'frameW' | 'frameH'>;

// ---- where to ----

/** The newest look that knows a direction. Null = it was only ever seen from close up. */
export function wayOf<O extends Pick<Observation, 'at' | 'direction'>>(observations: readonly O[]): { direction: Direction; observation: O } | null {
  const o = observations.filter((x) => x.direction !== null).sort((a, b) => b.at - a.at)[0];
  return o?.direction ? { direction: o.direction, observation: o } : null;
}

export type Goal = {
  direction: Direction;
  observation: Observation;
  /**
   * The room picture that can lead there. `shift`: degrees from its 0 to the 0 of `direction`. `own`: the picture was made from
   * where the find was seen; from another place its direction there is not known, so only `facing` can be used. Null = none
   */
  scene: { find: FindScene; shift: number; own: boolean } | null;
};

/** Null = no look of it has a direction. */
export function goalOf(observations: readonly Observation[], room: Pick<Room, 'pictureId' | 'pictureFrom'>): Goal | null {
  const from = room.pictureId ? room.pictureFrom : null;
  const own = from ? wayOf(observations.filter((o) => o.scanId === from.scanId && o.spotKey === from.spotKey && o.direction?.heading?.session === from.heading?.session)) : null;
  const way = own ?? wayOf(observations);
  if (!way) return null;
  const { direction, observation } = way;
  // The camera looks for the surroundings on the level turn's picture, so the place there counts
  const at = own ? (observation.onPicture?.band ?? observation.onPicture) : undefined;
  const bearing = turnToFind({ rel: at?.rel ?? direction.rel, heading: direction.heading }, from?.heading ?? null);
  const shift = turnToFind({ rel: 0, heading: direction.heading }, from?.heading ?? null);
  if (!room.pictureId || bearing === null || shift === null) return { direction, observation, scene: null };
  return { direction, observation, scene: { find: { pictureId: room.pictureId, bearing, elevation: at?.elevation ?? direction.elevation }, shift, own: own !== null } };
}

/** Whether it can lead there at all. `comparable`: isComparable() of the direction's heading. */
export const canLead = (goal: Goal | null, comparable: boolean): boolean => goal !== null && (comparable || goal.scene !== null);

/** Why there is nothing to follow; null = there is, or it isn't known yet. `known` false: moved() gave no view. `noGyro`: no reading ever came */
export function deadEnd(o: { goal: Goal | null; known: boolean; noGyro: boolean }): 'noGyro' | 'noDirection' | null {
  return o.noGyro ? 'noGyro' : !o.goal || !o.known ? 'noDirection' : null;
}

/**
 * What the camera should look for the room by. With a direction there that isn't known (`own` false) the native side recognises
 * the wrong place, and then throws away the match by the find's own photo. So it is only asked for when `facing` is all there is:
 * `sameSession` false = the direction belongs to another orientation session. Null = that isn't known yet.
 */
export const sceneFor = (goal: Goal | null, sameSession: boolean | null): FindScene | null =>
  (goal?.scene && (goal.scene.own || sameSession === false) ? goal.scene.find : null);

// ---- what is known ----

export const KNOW = {
  /**
   * ms after the frame of an answer during which it counts as seen. Longer, up to `steadyMs`, when the answers come slowly and
   * the last two agree within `steady` degrees: then the person stands still, or walks straight to it. After it, `heldMs` more
   */
  freshMs: 1500, steadyMs: 2500, steady: 4, heldMs: 1500,
  /** a second answer must come within this, and this near (degrees) */
  againMs: 4000, agree: 10,
  /** an answer this near to where the find should be is believed at once: about what 1 m of walking explains */
  expected: 25,
  /** how far each new answer moves the ring */
  blend: 0.7,
  /** two answers from the same moment are one answer */
  apartMs: 300,
  /** `facing`: looking steeply up or down, a bearing says little; and gravity knows the elevation, so a wrong one shows */
  steep: 65, tilt: 12, agreeZero: 8,
  /**
   * It may contain the shift from walking. Near the find that is the find's own shift and helps; elsewhere it would turn a gyro
   * that is right. So in the find's own session only answers this near to where the find should be count (degrees)
   */
  nearFind: 40,
  /** an answer that turns everything by more than `expected` needs three that agree, over this long */
  bigMs: 1000,
  /** the 0 slides to its new place: time constant ms, and at most degrees a second */
  slideMs: 500, slideMax: 40,
  /** orientation readings kept, and how far the nearest may be from the moment of a frame */
  historyMs: 4000, gapMs: 150,
} as const;

/** An answer is late, and not only the next one, after this many of the usual gaps */
const GAPS = 2.5;

/** The camera of nearly every phone at 1x, for as long as this phone's own numbers aren't known (no scan since the app was started). */
const USUAL: Required<Cam> = { focalPx: 905, frameW: 960, frameH: 1280 };

export type PhoneNow = { t: number; bearing: number; elevation: number; matrix: number[]; heading: Heading | null };

/** The place of the find as recognised by the camera, a direction in the gyro's world */
type Sight = {
  dir: Vec3;
  /** when its frame was taken */
  at: number;
  /** answers that agreed, and the usual ms between them; null = only one so far */
  n: number;
  gap: number | null;
  /** the last two were at the same place */
  steady: boolean;
  /** the picture had just checked the 0: what the 0 turns by later is drift, and this turns with it. `owed`: degrees still to go */
  tied: boolean;
  owed: number;
};

export type Lead = {
  /** the orientation session everything below belongs to */
  session: string | null;
  /** it is the session the find was seen in. Null = no reading yet */
  sameSession: boolean | null;
  history: MatrixSample[];
  /** the gyro's bearing of the 0 of the find's direction, and where it is sliding to. Null = not known */
  zero: number | null;
  goalZero: number | null;
  maybeZero: { zero: number; at: number; since: number; n: number } | null;
  /** when the picture last confirmed or moved the 0 */
  zeroAt: number | null;
  sight: Sight | null;
  maybeSight: { dir: Vec3; at: number } | null;
  /** since when it has been looking for the room without knowing it */
  lookingSince: number | null;
  view: GuideView | null | undefined;
};

export const newLead = (): Lead => ({
  session: null, sameSession: null, history: [], zero: null, goalZero: null, maybeZero: null, zeroAt: null, sight: null, maybeSight: null, lookingSince: null, view: undefined,
});

const between = (a: Vec3, b: Vec3) => (Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)) * 180) / Math.PI;
const round = (deg: number) => ((deg % 360) + 360) % 360;
const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** How the phone was held when a frame was taken. Null = not known: then its answer can't be used. */
function heldAt(history: MatrixSample[], t: number): number[] | null {
  let best: MatrixSample | null = null;
  for (const s of history) if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best && Math.abs(best.t - t) <= KNOW.gapMs ? best.m : null;
}

/** Ms after its frame during which a sight counts as seen. */
const freshOf = (s: Sight) => (s.steady ? clamp(GAPS * (s.gap ?? 0), KNOW.freshMs, KNOW.steadyMs) : KNOW.freshMs);
const holdOf = (s: Sight) => freshOf(s) + KNOW.heldMs;

/** The direction turned to the right by this many degrees. */
function turned(d: Vec3, deg: number): Vec3 {
  const [s, c] = [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
  return [d[0] * c + d[1] * s, d[1] * c - d[0] * s, d[2]];
}

/** Where the find is as far as is known without seeing it now. An earlier sight was from nearer than the scan. */
function roughDir(lead: Lead, d: Direction): Vec3 | null {
  if (lead.sight && lead.sight.n >= 2) return lead.sight.dir;
  return lead.zero === null ? null : dirFromBearing(lead.zero + d.rel, d.elevation);
}

/** One ProgressEvent of the camera. */
export function answered(lead: Lead, p: Answer, now: number, goal: Goal, o: { optics: Cam | null; stage: Stage }): Lead {
  if (!p.lock && !p.facing) return lead; // nothing recognised: what was, gets old by itself
  // Everything counts from the frame: what the answer says was true then
  const at = now - (p.lockMs ?? 0) - FRAME_DELAY_MS;
  const m = heldAt(lead.history, at);
  if (!m) return lead;
  return withLock(withFacing(lead, p.facing ?? null, m, at, goal), p, m, at, goal, o);
}

function withFacing(lead: Lead, f: NonNullable<Answer['facing']> | null, m: number[], at: number, goal: Goal): Lead {
  if (!f || !goal.scene || !isNumber(f.bearing) || !isNumber(f.elevation)) return lead;
  // Where the person stands was not worked out, so what walking shifted is in it: the gyro of the same session knows better
  if (f.placed === false && lead.sameSession) return lead;
  const held = facingOf(m);
  if (Math.abs(held.elevation) > KNOW.steep || Math.abs(held.elevation - f.elevation) > KNOW.tilt) return lead;
  const should = lead.sameSession ? roughDir(lead, goal.direction) : null;
  if (should && between(should, dirFromBearing(held.bearing, held.elevation)) > KNOW.nearFind) return lead;
  const zero = round(held.bearing - f.bearing + goal.scene.shift);
  const was = lead.maybeZero;
  if (!was || at - was.at > KNOW.againMs || Math.abs(turnTo(was.zero, zero)) > KNOW.agreeZero) {
    return { ...lead, maybeZero: { zero, at, since: at, n: 1 } };
  }
  const n = was.n + 1;
  const next = { zero: round(was.zero + turnTo(was.zero, zero) / Math.min(n, 4)), at, since: was.since, n };
  const known = lead.goalZero;
  const big = known !== null && Math.abs(turnTo(known, next.zero)) > KNOW.expected;
  const sure = big ? n >= 3 && at - was.since >= KNOW.bigMs : at - was.since >= KNOW.apartMs;
  if (!sure) return { ...lead, maybeZero: next };
  const sight = lead.sight?.tied && known !== null ? { ...lead.sight, owed: lead.sight.owed + turnTo(known, next.zero) } : lead.sight;
  return { ...lead, maybeZero: next, zeroAt: at, goalZero: next.zero, zero: lead.zero ?? next.zero, sight };
}

function withLock(lead: Lead, p: Answer, m: number[], at: number, goal: Goal, o: { optics: Cam | null; stage: Stage }): Lead {
  const l = p.lock;
  // Only what geometry checked. By the scene, only when the picture was made from where the find was seen
  if (!l || l.sure !== true || !isNumber(l.x) || !isNumber(l.y) || (l.by === 'scene' && !goal.scene?.own)) return lead;
  const cam = o.optics ?? USUAL;
  const frame = { frameW: p.frameW ?? cam.frameW ?? USUAL.frameW, frameH: p.frameH ?? cam.frameH ?? USUAL.frameH };
  const dir = stageToDir(m, frameToStage(l.x, l.y, frame, o.stage), cam, o.stage);
  if (!dir) return lead;
  const { sight, maybeSight: maybe } = lead;
  const passed = sight ? at - sight.at : Infinity;
  const off = sight ? between(sight.dir, dir) : Infinity;
  const tied = lead.zeroAt !== null && at - lead.zeroAt < KNOW.againMs;
  const gap = !sight || passed > KNOW.againMs ? null : sight.gap === null ? passed : sight.gap + 0.3 * (passed - sight.gap);
  const seen = (d: Vec3, n: number): Lead => ({ ...lead, maybeSight: null, sight: { dir: d, at, n, gap, steady: off < KNOW.steady, tied, owed: 0 } });
  if (sight && off < KNOW.agree) return seen(passed < KNOW.freshMs ? blendDir(sight.dir, dir, KNOW.blend) : dir, sight.n + 1);
  const should = sight && passed < holdOf(sight) ? null : roughDir(lead, goal.direction);
  // Near an earlier place that two answers had agreed on, it agrees with that one
  if (should && between(should, dir) < KNOW.expected) return seen(dir, sight && sight.n >= 2 ? 2 : 1);
  // Somewhere else than expected, or it jumped: one answer is not enough
  if (maybe && at - maybe.at < KNOW.againMs && between(maybe.dir, dir) < KNOW.agree) {
    // Too soon after the first to be another answer: the first one stays
    return at - maybe.at < KNOW.apartMs ? lead : seen(dir, 2);
  }
  return { ...lead, maybeSight: { dir, at } };
}

// ---- what is shown ----

export type GuideState = 'look' | 'rough' | 'seen' | 'held';
export type GuideView = {
  state: GuideState;
  /** degrees to turn, positive to the right */
  turn: number;
  /** for the small arrow in the pill: degrees clockwise, 0 = up */
  point: number;
  words: string;
  /** when these words came, ms */
  since: number;
  /** null = nothing new to say, the words still stand */
  say: string | null;
  /** the liquid arrow on the edge */
  arrow: boolean;
  /** rough: in about the right direction. Seen or held: it is in the picture */
  reached: boolean;
  /** seen: the ring. Held and rough: the dashed circle, as large as what isn't known. Null = not in the picture */
  mark: (Point & { radius: number }) | null;
  pan: number;
  /** 0..1, how well it is aimed */
  aim: number;
  /** it has looked for the room for a while and doesn't know it */
  stuck: boolean;
};

/** Degrees. The second number is where it ends, so that words don't flicker. */
export const ROUGH = {
  /** the size of the circle, and "about here" */
  zone: 15, near: [15, 20],
  /** up and down only when it is more than 1 m of walking explains */
  level: [25, 20], nearLevel: 30,
} as const;
/** ms of turning without knowing the room, before it says so */
const STUCK_MS = 25_000;
const RING = 30;
/** The words stay longer than the ring: an answer that comes a little late must not change them, nor TalkBack read them again. */
const WORDS = { moreMs: 700, leastMs: 2000, heldMs: 6000 } as const;
/** A ring in view stays that until it has left the picture by this much, px */
const OUT = 20;

type Known = Omit<GuideView, 'since'>;

/** The phone moved: about 20 times a second. `view` null = the direction means nothing any more (FIND.noDirection). */
export function moved(before: Lead, now: PhoneNow, goal: Goal, o: { optics: Cam | null; stage: Stage }): Lead {
  const next = known(before, now, goal, o);
  const was = before.view;
  return { ...next.lead, view: next.view && { ...next.view, since: was && was.words === next.view.words ? was.since : now.t } };
}

function known(before: Lead, now: PhoneNow, goal: Goal, o: { optics: Cam | null; stage: Stage }): { lead: Lead; view: Known | null } {
  const session = now.heading?.session ?? null;
  let lead = before;
  if (session !== lead.session || lead.sameSession === null) {
    // Another session: none of the old directions mean anything in it
    const sameSession = turnToFind(goal.direction, now.heading) !== null;
    const zero = sameSession ? goal.direction.heading!.bearing : null;
    lead = { ...newLead(), session, sameSession, zero, goalZero: zero };
  }
  const ms = now.t - (lead.history.at(-1)?.t ?? now.t);
  const history = [...lead.history.filter((s) => now.t - s.t < KNOW.historyMs), { t: now.t, m: now.matrix }];
  const zero = lead.zero === null || lead.goalZero === null ? lead.goalZero : round(lead.zero + slide(turnTo(lead.zero, lead.goalZero), ms));
  lead = { ...lead, history, zero, sight: lead.sight && slidSight(lead.sight, ms) };
  const dir = roughDir(lead, goal.direction);
  const was = before.view ?? null;
  if (session !== null && lead.sight && now.t - lead.sight.at < holdOf(lead.sight)) return { lead: { ...lead, lookingSince: null }, view: sightView(lead.sight, lead.maybeSight, now, o, was) };
  if (session !== null && dir) return { lead: { ...lead, lookingSince: null }, view: roughView(dir, lead.sight, now, o, was) };
  if (session === null || !goal.scene) return { lead, view: null };
  const since = lead.lookingSince ?? now.t;
  return {
    lead: { ...lead, lookingSince: since },
    view: { state: 'look', turn: 0, point: 0, words: GUIDE.look, say: GUIDE.sayLook, arrow: false, reached: false, mark: null, pan: 0, aim: 0, stuck: now.t - since >= STUCK_MS },
  };
}

/** How much of `gap` degrees is turned in this time: smooth, and never a jump. */
function slide(gap: number, ms: number): number {
  const most = (KNOW.slideMax * Math.max(0, ms)) / 1000;
  return clamp(gap * (1 - Math.exp(-Math.max(0, ms) / KNOW.slideMs)), -most, most);
}

function slidSight(sight: Sight, ms: number): Sight {
  if (!sight.owed) return sight;
  const by = slide(sight.owed, ms);
  return { ...sight, dir: turned(sight.dir, by), owed: sight.owed - by };
}

type Shown = { optics: Cam | null; stage: Stage };
const aimOf = (now: PhoneNow, bearing: number, elevation: number) => clamp(1 - separation(now.bearing, now.elevation, bearing, elevation) / 120);

/** Stage px of the rough circle, ROUGH.zone degrees */
function zoneOf(o: Shown): number {
  const cam = { ...USUAL, ...o.optics };
  return o.stage.w ? Math.tan((ROUGH.zone * Math.PI) / 180) * cam.focalPx * fillScale(cam, o.stage) : 0;
}

function sightView(sight: Sight, maybe: Lead['maybeSight'], now: PhoneNow, o: Shown, was: GuideView | null): Known {
  const age = now.t - sight.at;
  // The newest answer says somewhere else: one of the two is wrong, or the person walked past it
  const doubt = maybe !== null && maybe.at > sight.at;
  const fresh = freshOf(sight);
  const state = age < fresh && !doubt ? 'seen' : 'held';
  const { bearing, elevation } = bearingOf(sight.dir);
  const inPicture = (was?.state === 'seen' || was?.state === 'held') && was.reached;
  const at = projectDir(now.matrix, sight.dir, o.optics ?? USUAL, o.stage, inPicture ? -OUT : OUT);
  const aim = aimOf(now, bearing, elevation);
  // As the camera sees it: with the phone pointed down, bearings are a poor way to say where something is
  const [right, up, forward] = inCamera(now.matrix, sight.dir);
  const turn = (Math.atan2(right, forward) * 180) / Math.PI;
  if (at) {
    const wait = was?.words === GUIDE.held && now.t - was.since < WORDS.leastMs;
    const ring = !wait && (state === 'seen' || (was?.words === GUIDE.seen && age < fresh + WORDS.moreMs));
    // "There" is only said while it is seen
    const [words, say] = ring ? [GUIDE.seen, state === 'seen' ? WAY.walk : null] : [GUIDE.held, state === 'held' ? GUIDE.sayHeld : null];
    const grown = doubt ? 1 : clamp((age - fresh) / KNOW.heldMs);
    const radius = state === 'seen' ? RING : Math.round(RING + grown * Math.max(0, zoneOf(o) - RING));
    return { state, turn, point: turn, words, say, arrow: false, reached: true, mark: { ...at, radius }, pan: 0, aim, stuck: false };
  }
  const side = arrow(turn, 'guide');
  const upDown = Math.abs(up) > Math.abs(right) && forward > 0;
  const [words, say] = upDown ? (up > 0 ? [GUIDE.higher, GUIDE.sayHigher] : [GUIDE.lower, GUIDE.sayLower])
    : side.ahead ? (right < 0 ? [WAY.left, WAY.sayLeft] : [WAY.right, WAY.sayRight]) : [side.words, side.say];
  return {
    state, turn, point: upDown ? (Math.atan2(right, up) * 180) / Math.PI : turn, words, say, arrow: !upDown, reached: false, mark: null, pan: side.pan, aim, stuck: false,
  };
}

function roughView(dir: Vec3, sight: Sight | null, now: PhoneNow, o: Shown, was: GuideView | null): Known {
  const { bearing, elevation } = bearingOf(dir);
  const turn = turnTo(now.bearing, bearing);
  const up = elevation - now.elevation;
  const before = was?.state === 'rough' ? was : null;
  const wasLevel = before?.words === GUIDE.higher || before?.words === GUIDE.lower;
  const facing = Math.abs(turn) < ROUGH.near[before?.reached || wasLevel ? 1 : 0];
  const level = facing && Math.abs(up) > (wasLevel ? ROUGH.level[1] : before?.reached ? ROUGH.nearLevel : ROUGH.level[0]);
  const reached = facing && !level;
  const a = arrow(turn, 'guide');
  // "It was just here" stands a while longer: the circle is still at that place
  const still = was?.words === GUIDE.held && (now.t - was.since < WORDS.leastMs || (sight !== null && sight.n >= 2 && now.t - sight.at < WORDS.heldMs));
  const [words, say] = reached ? (still ? [GUIDE.held, null] : [GUIDE.about, GUIDE.sayAbout])
    : level ? (up > 0 ? [GUIDE.higher, GUIDE.sayHigher] : [GUIDE.lower, GUIDE.sayLower]) : [a.words, a.say];
  const cam = { ...USUAL, ...o.optics };
  const radius = zoneOf(o);
  const at = projectDir(now.matrix, dir, cam, o.stage, -radius);
  return {
    state: 'rough', turn, point: level ? (up > 0 ? 0 : 180) : turn, words, say, arrow: a.show && !reached, reached,
    mark: at && { ...at, radius }, pan: a.pan, aim: reached ? 1 : aimOf(now, bearing, elevation), stuck: false,
  };
}

/**
 * What to say aloud now, or null. Only words that have stood for a moment, and the same words not again within a few seconds:
 * an answer of the camera can come and go. `text` null: nothing new, the words before still stand.
 */
export function createSpeaker(settleMs = 400, againMs = 8000) {
  let now: { text: string; since: number } | null = null;
  let last: string | null = null;
  const said = new Map<string, number>();
  return (text: string | null, t: number): string | null => {
    if (text === null) return null;
    if (now?.text !== text) now = { text, since: t };
    if (text === last || t - now.since < settleMs || t - (said.get(text) ?? -Infinity) < againMs) return null;
    last = text;
    said.set(text, t);
    return text;
  };
}

/** The photo when it is large: above the words and the buttons, under the pill, also with large text on a small phone. */
export function photoSize(win: { width: number; height: number }, textScale: number): number {
  // The status bar and the pill; then two lines of words, the buttons, the hint and a three-button bar
  const room = win.height - (52 + 42 * textScale) - (150 + 122 * textScale);
  return Math.floor(clamp(Math.min(win.width - 72, win.height * 0.36, room), 96, 320));
}

/** Every 10 degrees of turning is one `turn`. */
export const crossed = (before: number, now: number, every = 10): boolean => Math.floor(before / every) !== Math.floor(now / every) && Math.abs(now - before) < 180;
