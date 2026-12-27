// Dark mode (078 to 080): first a check that a camera of this phone sees infrared at all, with a TV remote, then the sweep.
// It uses the live detector as it is (IrDetector.kt): marks about ten times a second, each already seen in several frames.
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
  /** looks in which a glow must really be there before the phone buzzes: about 0.8 s. A flash or a reflection is gone by then */
  steady: 8,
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
  pressMs: 20_000,
} as const;

/** Which camera Dark uses, and whether that was tried. `none`: neither camera saw a remote. */
export function darkPlan(s: { irFront: IrAnswer; irBack: IrAnswer }): { state: 'try' | 'ready' | 'none'; lens: Lens } {
  if (s.irFront === 'seen') return { state: 'ready', lens: 'front' };
  if (s.irBack === 'seen') return { state: 'ready', lens: 'back' };
  if (s.irFront !== 'no') return { state: 'try', lens: 'front' };
  return s.irBack === 'no' ? { state: 'none', lens: 'front' } : { state: 'try', lens: 'back' };
}

/** A photo is there at once or not at all. */
const PHOTO_MS = 2000;

export type DarkAnswer =
  /** `why`: nothing can be said, because the room was too bright, it was over too soon, the phone was hardly turned, or it was cut off */
  | { kind: 'nothing' | 'unknown'; why: 'bright' | 'short' | 'still' | 'stopped' | null; saved: boolean }
  | { kind: 'glowed'; photos: string[]; findIds: string[]; placeId: string | null; roomId: string | null; saved: boolean };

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
  answer: DarkAnswer | null;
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

const IDLE: Omit<DarkState, 'frame'> = { phase: 'idle', mark: null, tooBright: false, glowing: false, answer: null };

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

  // ---- does this camera see infrared? ----

  let old: { x: number; y: number }[] = [];
  const isOld = (m: IrMark) => old.some((o) => Math.hypot(o.x - m.x, o.y - m.y) < DARK_LIMITS.sameSpot);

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
    if (s.phase === 'quiet') old = [...old, ...here.filter((m) => !isOld(m))];
    if (s.phase !== 'press') return;
    const fresh = here.find((m) => !isOld(m));
    if (!fresh) return;
    cancelTimer();
    deps.fx('detent', 'other');
    put({ phase: 'ask', mark: fresh });
  }

  // ---- the sweep ----

  let looks = 0;
  let darkLooks = 0;
  /** the dark looks into the room, and where they went: bearings at least 5 degrees apart. Without a direction it can't be told */
  let levelLooks = 0;
  let bearings: number[] = [];
  let directed = false;
  let lastBuzz = -Infinity;
  let seen = new Map<number, number>();
  let glows: { at: Facing | null; photo: Promise<string | null> }[] = [];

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
    for (const m of marks) {
      if (m.misses > 1) seen.set(m.id, 0); // the detector holds a mark for a second after the glow has gone
      if (m.misses > 0) continue;
      const n = (seen.get(m.id) ?? 0) + 1;
      seen.set(m.id, n);
      if (n < DARK_LIMITS.steady) continue;
      glowing = true;
      if (n === DARK_LIMITS.steady) keep(m);
    }
    if (glowing && deps.now() - lastBuzz >= DARK_LIMITS.buzzEveryMs) {
      lastBuzz = deps.now();
      deps.buzz();
    }
    if (glowing !== s.glowing || tooBright !== s.tooBright) put({ glowing, tooBright });
  }

  /** Was it turned across a part of the room? A phone without a direction can't tell: the words claim no side of the room. */
  const turned = () => !directed || (levelLooks >= DARK_LIMITS.minLooks
    && bearings.some((a) => bearings.some((b) => between(a, b) >= DARK_LIMITS.minTurnDeg)));

  /** Without a direction, one light seen twice can't be told from two: then only one is kept. Never a count. */
  function keep(m: IrMark) {
    const at = deps.facing();
    if (glows.some((g) => !g.at || !at || angleBetween(g.at, at) < DARK_LIMITS.sameDeg) || glows.length >= DARK_LIMITS.maxKept) return;
    const late = new Promise<null>((done) => { deps.after(PHOTO_MS, () => done(null)); });
    glows.push({ at, photo: Promise.race([deps.photo(m).catch(() => null), late]) });
  }

  async function finish(cut: boolean) {
    if (s.phase !== 'sweeping') return;
    const mine = ++turn;
    const lens = deps.lens();
    put({ phase: 'saving', glowing: false });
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
    put({ phase: 'answer', answer: { kind: 'glowed', photos: photos.filter((x) => x !== null), ...kept } });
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
    /** The remote check, with the camera that is open. */
    test() {
      if (s.phase !== 'idle' && s.phase !== 'unseen') return;
      const mine = ++turn;
      old = [];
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
      old = [...old, s.mark];
      put({ phase: 'press', mark: null });
      wait();
    },
    start() {
      if (s.phase !== 'idle' && s.phase !== 'answer') return;
      turn++;
      [looks, darkLooks, levelLooks, bearings, directed] = [0, 0, 0, [], false];
      [lastBuzz, seen, glows] = [-Infinity, new Map(), []];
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
    },
  };
}

/** Is the detector needed? It costs a second picture stream, so not on the pages between. */
export const looksForGlow = (p: DarkState['phase']) => p === 'quiet' || p === 'press' || p === 'sweeping';

/** A place on the camera frame (0..1), on a view that the frame fills and is cut to. */
export function onStage(p: { x: number; y: number }, frame: { w: number; h: number }, stage: { w: number; h: number }): { x: number; y: number } {
  const k = Math.max(stage.w / frame.w, stage.h / frame.h);
  return { x: stage.w / 2 + (p.x - 0.5) * frame.w * k, y: stage.h / 2 + (p.y - 0.5) * frame.h * k };
}

/** What the panel says after a sweep. */
export function darkWords(a: DarkAnswer): { title: string; sub: string; text: string } {
  if (a.kind === 'glowed') return DARK.glowed;
  if (a.kind === 'nothing') return DARK.nothing;
  return a.why === 'bright' ? DARK.tooBright : a.why === 'stopped' ? DARK.stopped : a.why === 'still' ? DARK.still : DARK.tooShort;
}
