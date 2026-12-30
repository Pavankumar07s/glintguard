// Dark mode (078 to 080): first a check that a camera of this phone sees infrared at all, with a TV remote, then the sweep.
// It uses the live detector (IrDetector.kt): marks about ten times a second, each already seen in several frames, purple or white.
// No React: Node tests it (tools/r3-other.test.mjs).
import type { IrMark, ProgressEvent } from '@glint';
import type { IrAnswer } from '@/lib/settings';

import type { Db } from '../data/db';
import type { FxName } from '../tokens';
import type { TargetStore } from './target';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { DARK, defaultGlowName } from '../data/copy.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { glintOfGlow } from '../data/glints.ts';

export type Lens = 'front' | 'back';

export const DARK_LIMITS = {
  /** looks in which a glow must really be there before the phone buzzes: about 0.6 s, after the 0.2 s until it has a ring. A flash is gone by then */
  steady: 6,
  /** they need not follow each other, because remotes and motion sensors pulse: so many of this many last looks, about 1.5 s */
  steadyOf: 15,
  /**
   * looks, of the same many, for a light without a purple edge: a small infrared light can look plain white, above all beside a lit
   * screen. It counts only when no purple one is there and it is not one of a crowd: many white points are reflections
   */
  steadyWhite: 10,
  whiteCrowd: 4,
  /** looks without it until it no longer "glows here": a light that pulses is missed two or three times in a row */
  gone: 3,
  /** again while the glow stays in the picture, so that the way to it can be felt */
  buzzEveryMs: 1500,
  /** looks at a dark room that "Nothing glowed" needs: about 3 s */
  minLooks: 30,
  /** and how far the phone has to turn while it looks. A choice: a camera sees about as much at once, so held still it saw one view */
  minTurnDeg: 60,
  /** pointing more steeply up or down than this is not a look at the room: the phone lies on a bed or a table */
  levelDeg: 60,
  /** mean brightness, of 255: the steps of the older infrared screen. Above it a glow drowns */
  bright: 110,
  darkAgain: 90,
  /** closer together than this, two glows are taken for one: seen again on the way back, or one of a pair of LEDs */
  sameDeg: 30,
  maxKept: 3,
  /** the remote check: what glows before a button is pressed is not the remote */
  quietMs: 1500,
  /** as part of the picture: a new mark this close to an old one is that one */
  sameSpot: 0.15,
  /** closer than this, also when the old one is still seen at its place: one light under two numbers */
  sameLight: 0.07,
  /** looks before a light without a purple edge is asked about: most of them are reflections that a moving hand makes */
  whiteLooks: 5,
  pressMs: 20_000,
} as const;

/**
 * Which camera the infrared check uses, and whether that was tried. The back one: the person sees the screen while they turn. The front one only when the back one
 * did not see a remote. `none`: neither did.
 */
export function darkPlan(s: { irFront: IrAnswer; irBack: IrAnswer }): { state: 'try' | 'ready' | 'none'; lens: Lens } {
  if (s.irBack === 'seen') return { state: 'ready', lens: 'back' };
  if (s.irBack !== 'no') return { state: 'try', lens: 'back' };
  if (s.irFront === 'seen') return { state: 'ready', lens: 'front' };
  return s.irFront === 'no' ? { state: 'none', lens: 'back' } : { state: 'try', lens: 'front' };
}

/** A photo is there at once or not at all. */
const PHOTO_MS = 2000;

export type DarkAnswer =
  /** `why`: nothing can be said, because the room was too bright, it was over too soon, the phone was hardly turned, or it was cut off */
  | { kind: 'nothing' | 'unknown'; why: 'bright' | 'short' | 'still' | 'stopped' | null; saved: boolean }
  | { kind: 'glowed'; photos: { uri: string; x: number; y: number }[]; findIds: string[]; placeId: string | null; roomId: string | null; saved: boolean };

export type DarkState = {
  /**
   * quiet, press: the remote check, before and while a button is held. ask: is that light the remote? unseen: nothing lit up.
   * sweeping, saving, answer: the sweep.
   */
  phase: 'idle' | 'quiet' | 'press' | 'ask' | 'unseen' | 'sweeping' | 'saving' | 'answer';
  /** the light to ask about */
  mark: IrMark | null;
  /** of the marks: where on the frame they are */
  frame: { w: number; h: number };
  tooBright: boolean;
  /** something glows in the picture right now */
  glowing: boolean;
  /** glows kept in this sweep */
  kept: number;
  answer: DarkAnswer | null;
};

/** A glow as it is in the picture right now, for the ring on it. */
export type LiveGlow = {
  id: number; x: number; y: number; r: number;
  /** 0 to 1: how far it is from counting as steady. It stays 1 once it was, and 0 for one of many white points: those never count */
  sure: number;
  /** false: gone a moment ago */
  there: boolean;
};

export type Facing = { bearing: number; elevation: number };

export type DarkDeps = {
  db: Db;
  target: TargetStore;
  lens: () => Lens;
  /** what the camera shows at that place; null = no picture */
  photo: (m: IrMark) => Promise<string | null>;
  /** null = this phone can't tell which way it is turning */
  facing: () => Facing | null;
  /** only vibration: this mode makes no sound while it looks */
  buzz: () => void;
  fx: (name: FxName, about: 'find' | 'other') => void;
  after: (ms: number, run: () => void) => () => void;
  now: () => number;
};

/**
 * Infrared is purple for a phone camera, at least at the edge of a light that is white in the middle, because the white balance lifts
 * red and blue. A light without any purple is mostly a reflection or a white LED, so it has to do more to count (steadyWhite).
 */
const isPurple = (m: IrMark) => m.tint === 'purple';

const IDLE: Omit<DarkState, 'frame'> = { phase: 'idle', mark: null, tooBright: false, glowing: false, kept: 0, answer: null };

/** Degrees between two directions. Near the ceiling a bearing means little, so it goes by the angle itself. */
export function angleBetween(a: Facing, b: Facing): number {
  const rad = Math.PI / 180;
  const c = Math.sin(a.elevation * rad) * Math.sin(b.elevation * rad)
    + Math.cos(a.elevation * rad) * Math.cos(b.elevation * rad) * Math.cos((a.bearing - b.bearing) * rad);
  return Math.acos(Math.min(1, Math.max(-1, c))) / rad;
}

/** Degrees between two bearings, 0 to 180. */
const between = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

export type DarkScan = ReturnType<typeof createDark>;

export function createDark(deps: DarkDeps) {
  const { db, target } = deps;
  let s: DarkState = { ...IDLE, frame: { w: 960, h: 1280 } };
  const listeners = new Set<() => void>();
  let over = false;
  /** goes up when something else begins, so what an earlier step still brings is dropped */
  let turn = 0;
  let cancelTimer = () => {};
  function put(patch: Partial<DarkState>) {
    s = { ...s, ...patch };
    if (!over) [...listeners].forEach((l) => l());
  }

  // What glows, for the live picture. Apart from the state: it changes with every look, about ten times a second.
  let live: readonly LiveGlow[] = [];
  const watchers = new Set<() => void>();
  function show(next: readonly LiveGlow[]) {
    if (live.length === 0 && next.length === 0) return;
    live = next;
    if (!over) [...watchers].forEach((l) => l());
  }

  // ---- does this camera see infrared? ----

  /** what glowed before the button was pressed. It is known by its number, and followed while the phone moves */
  let old: { id: number; x: number; y: number; purple: boolean; here: boolean }[] = [];
  /** of a light without a purple edge: the looks that saw it */
  let pale = new Map<number, number>();
  const toOld = (m: IrMark) => ({ id: m.id, x: m.x, y: m.y, purple: isPurple(m), here: m.misses === 0 });
  /**
   * The same number; or a new number near the place of one that is gone. Near one that is still seen there are two lights: a remote is
   * often held close to something that shines. And a white sparkle never stands for a purple light.
   */
  const isOld = (m: IrMark) => old.some((o) => o.id === m.id
    || ((o.purple || !isPurple(m)) && Math.hypot(o.x - m.x, o.y - m.y) < (o.here ? DARK_LIMITS.sameLight : DARK_LIMITS.sameSpot)));

  function wait() {
    cancelTimer();
    cancelTimer = deps.after(DARK_LIMITS.pressMs, () => {
      if (s.phase !== 'press') return;
      deps.fx('no', 'other');
      put({ phase: 'unseen' });
    });
  }

  function look(marks: readonly IrMark[]) {
    const here = marks.filter((m) => m.misses === 0);
    if (s.phase === 'quiet' || s.phase === 'press') {
      old = old.map((o) => {
        const m = here.find((x) => x.id === o.id);
        return m ? { ...toOld(m), purple: o.purple || isPurple(m) } : { ...o, here: false };
      });
    }
    if (s.phase === 'quiet') old = [...old, ...here.filter((m) => old.every((o) => o.id !== m.id)).map(toOld)];
    if (s.phase === 'ask') {
      // the ring stays on that light while the phone moves. The button may be let go: then it stays where it was
      const now = marks.find((m) => m.id === s.mark?.id) ?? here.find((m) => isPurple(m) && !isOld(m));
      if (now && now.id !== s.mark?.id) put({ mark: now }); // the button was pressed again
      if (now) show([liveOf(now, 1)]);
      else if (live.some((g) => g.there)) show(live.map((g) => ({ ...g, there: false })));
      return;
    }
    if (s.phase !== 'press') return;
    const isNew = here.filter((m) => !isOld(m));
    for (const m of isNew) if (!isPurple(m)) pale.set(m.id, (pale.get(m.id) ?? 0) + 1);
    const fresh = isNew.find(isPurple) ?? isNew.find((m) => (pale.get(m.id) ?? 0) >= DARK_LIMITS.whiteLooks);
    if (!fresh) return;
    cancelTimer();
    deps.fx('detent', 'other');
    put({ phase: 'ask', mark: fresh });
    show([liveOf(fresh, 1)]);
  }

  // ---- the sweep ----

  let looks = 0;
  let darkLooks = 0;
  /** the dark looks into the room, and where they went: bearings at least 5 degrees apart. Without a direction it can't be told */
  let levelLooks = 0;
  let bearings: number[] = [];
  let directed = false;
  let lastBuzz = -Infinity;
  /** of each glow, for the last looks: 0 not there, 1 there, 2 there and purple */
  let seen = new Map<number, number[]>();
  /** glows that were steady once: their ring stays amber through a missed look */
  let firm = new Set<number>();
  let glows: { at: Facing | null; on: { x: number; y: number }; photo: Promise<string | null> }[] = [];

  function sweep(p: ProgressEvent, marks: readonly IrMark[]) {
    looks++;
    const tooBright = p.irMean === undefined ? s.tooBright : p.irMean > (s.tooBright ? DARK_LIMITS.darkAgain : DARK_LIMITS.bright);
    const at = deps.facing();
    if (at) directed = true;
    if (!tooBright) {
      darkLooks++;
      if (at && Math.abs(at.elevation) <= DARK_LIMITS.levelDeg) {
        levelLooks++;
        if (bearings.every((b) => between(b, at.bearing) >= 5)) bearings.push(at.bearing);
      }
    }
    let glowing = false;
    const before = seen;
    seen = new Map();
    const now = marks.filter((m) => m.misses <= DARK_LIMITS.gone);
    const lone = !now.some(isPurple) && now.length < DARK_LIMITS.whiteCrowd;
    const sure = (m: IrMark) => {
      const l = seen.get(m.id) ?? [];
      const purple = l.filter((x) => x === 2).length / DARK_LIMITS.steady;
      return Math.max(purple, lone && !isPurple(m) ? l.filter(Boolean).length / DARK_LIMITS.steadyWhite : 0);
    };
    for (const m of marks) {
      // the detector holds a mark for a second after the glow has gone: such looks count as missed
      seen.set(m.id, [...(before.get(m.id) ?? []), m.misses > 0 ? 0 : isPurple(m) ? 2 : 1].slice(-DARK_LIMITS.steadyOf));
      if (sure(m) < 1) continue;
      if (m.misses <= DARK_LIMITS.gone) glowing = true;
      if (m.misses > 0 || firm.has(m.id)) continue;
      firm.add(m.id);
      keep(m);
    }
    show(marks.map((m) => liveOf(m, firm.has(m.id) ? 1 : sure(m))));
    if (glowing && deps.now() - lastBuzz >= DARK_LIMITS.buzzEveryMs) {
      lastBuzz = deps.now();
      deps.buzz();
    }
    if (glowing !== s.glowing || tooBright !== s.tooBright || glows.length !== s.kept) put({ glowing, tooBright, kept: glows.length });
  }

  /** Was it turned across a part of the room? A phone without a direction can't tell: the words claim no side of the room. */
  const turned = () => !directed || (levelLooks >= DARK_LIMITS.minLooks
    && bearings.some((a) => bearings.some((b) => between(a, b) >= DARK_LIMITS.minTurnDeg)));

  /** Without a direction, one light seen twice can't be told from two: then only one is kept. Never a count. */
  function keep(m: IrMark) {
    const at = deps.facing();
    if (glows.some((g) => !g.at || !at || angleBetween(g.at, at) < DARK_LIMITS.sameDeg) || glows.length >= DARK_LIMITS.maxKept) return;
    const late = new Promise<null>((done) => { deps.after(PHOTO_MS, () => done(null)); });
    glows.push({ at, on: onPhoto(m, s.frame), photo: Promise.race([deps.photo(m).catch(() => null), late]) });
  }

  async function finish(cut: boolean) {
    if (s.phase !== 'sweeping') return;
    const mine = ++turn;
    const lens = deps.lens();
    put({ phase: 'saving', glowing: false });
    show([]);
    if (glows.length === 0) {
      if (over) return;
      const why = cut ? 'stopped' as const : darkLooks < looks / 2 ? 'bright' as const : darkLooks < DARK_LIMITS.minLooks ? 'short' as const
        : turned() ? null : 'still' as const;
      const saved = why !== null || store([], lens).saved; // a check that says nothing leaves nothing behind
      deps.fx(why ? 'no' : 'done', 'other');
      return put({ phase: 'answer', answer: { kind: why ? 'unknown' : 'nothing', why, saved } });
    }
    const photos = await Promise.all(glows.map((g) => g.photo));
    if (over) return void store(photos, lens); // the page has gone: what glowed is kept all the same
    if (mine !== turn) return;
    const kept = store(photos, lens);
    deps.fx('found', 'find');
    put({ phase: 'answer', answer: { kind: 'glowed', photos: photos.flatMap((uri, i) => (uri === null ? [] : [{ uri, ...glows[i].on }])), ...kept } });
  }

  function store(photos: (string | null)[], lens: Lens): { findIds: string[]; placeId: string | null; roomId: string | null; saved: boolean } {
    const t = db.getPlaces().state === 'ready' ? target.ensure() : null;
    if (!t) return { findIds: [], placeId: null, roomId: null, saved: false };
    const findIds = photos.flatMap((photo) => {
      const names = new Set(db.getPlace(t.placeId).rec?.finds.filter((f) => f.roomId === t.roomId).map((f) => f.label));
      let n = 1;
      while (names.has(defaultGlowName(n))) n++;
      return db.addFinds(t.placeId, t.roomId, { scanId: null, spotKey: null, label: defaultGlowName(n) }, [glintOfGlow(photo)])?.findIds ?? [];
    });
    const noted = db.addCheck(t.placeId, { kind: 'dark', roomId: t.roomId, camera: lens, glowed: photos.length > 0 });
    return { findIds, ...t, saved: noted !== null && findIds.length === photos.length };
  }

  function close() {
    if (s.phase === 'saving' || s.phase === 'sweeping') return;
    turn++;
    cancelTimer();
    show([]);
    put(IDLE);
  }

  return {
    get: () => s,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    /** What glows right now, for the rings on the live picture. */
    live: {
      get: () => live,
      subscribe(fn: () => void) {
        watchers.add(fn);
        return () => {
          watchers.delete(fn);
        };
      },
    },
    /** The remote check, with the camera that is open. */
    test() {
      if (s.phase !== 'idle' && s.phase !== 'unseen') return;
      const mine = ++turn;
      old = [];
      pale = new Map();
      put({ ...IDLE, phase: 'quiet' });
      cancelTimer();
      cancelTimer = deps.after(DARK_LIMITS.quietMs, () => {
        if (mine !== turn || s.phase !== 'quiet') return;
        put({ phase: 'press' });
        wait();
      });
    },
    /** "No, something else": that light doesn't count any more. */
    notThat() {
      if (s.phase !== 'ask' || !s.mark) return;
      old = [...old, toOld(s.mark)];
      show([]);
      put({ phase: 'press', mark: null });
      wait();
    },
    start() {
      if (s.phase !== 'idle' && s.phase !== 'answer') return;
      turn++;
      [looks, darkLooks, levelLooks, bearings, directed] = [0, 0, 0, [], false];
      [lastBuzz, seen, firm, glows] = [-Infinity, new Map(), new Set(), []];
      put({ ...IDLE, phase: 'sweeping' });
    },
    finish: () => finish(false),
    /** The camera went away, or the app did. */
    interrupt() {
      if (s.phase === 'sweeping') return void finish(true);
      if (s.phase === 'quiet' || s.phase === 'press' || s.phase === 'ask') close();
    },
    /** Back to the first page of the mode. */
    close,
    /** The back button. False = there is nothing here to go back from. */
    back(): boolean {
      if (s.phase === 'idle') return false;
      if (s.phase === 'sweeping') void finish(false);
      else close();
      return true;
    },
    onProgress(p: ProgressEvent) {
      if (!p.ir) return;
      if (p.frameW && p.frameH && (p.frameW !== s.frame.w || p.frameH !== s.frame.h)) put({ frame: { w: p.frameW, h: p.frameH } });
      if (s.phase === 'sweeping') sweep(p, p.ir);
      else look(p.ir);
    },
    dispose() {
      over = true;
      cancelTimer();
      if (s.phase === 'sweeping') void finish(true);
      listeners.clear();
      watchers.clear();
    },
  };
}

const liveOf = (m: IrMark, sure: number): LiveGlow => ({ id: m.id, x: m.x, y: m.y, r: m.r, sure: Math.min(1, sure), there: m.misses <= DARK_LIMITS.gone });

/** Is the detector needed? It costs a second picture stream, so not on the pages between. While it asks, the ring follows the light. */
export const looksForGlow = (p: DarkState['phase']) => p === 'quiet' || p === 'press' || p === 'ask' || p === 'sweeping';

/** A place on the camera frame (0..1), on a view that the frame fills and is cut to. */
export function onStage(p: { x: number; y: number }, frame: { w: number; h: number }, stage: { w: number; h: number }): { x: number; y: number } {
  const k = Math.max(stage.w / frame.w, stage.h / frame.h);
  return { x: stage.w / 2 + (p.x - 0.5) * frame.w * k, y: stage.h / 2 + (p.y - 0.5) * frame.h * k };
}

/** Where a glow is on its photo (0..1). The photo is a square, half as wide as the frame, and stops at the frame's edges (GlintView.previewPhoto). */
export function onPhoto(p: { x: number; y: number }, frame: { w: number; h: number }): { x: number; y: number } {
  const side = Math.min(frame.w, frame.h) / 2;
  const at = (v: number, all: number) => (v * all - Math.min(all - side, Math.max(0, v * all - side / 2))) / side;
  return { x: at(p.x, frame.w), y: at(p.y, frame.h) };
}

/** What the panel says after a sweep. */
export function darkWords(a: DarkAnswer): { title: string; sub: string; text: string } {
  if (a.kind === 'glowed') return DARK.glowed;
  if (a.kind === 'nothing') return DARK.nothing;
  return a.why === 'bright' ? DARK.tooBright : a.why === 'stopped' ? DARK.stopped : a.why === 'still' ? DARK.still : DARK.tooShort;
}
