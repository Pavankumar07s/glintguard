// The floor lap after a turn, as the screen and the voice see it (docs/ROOMVIEW.md 5.11): offered or not, what the pill says, one
// line at its end, and what has to wait for it. The native side decides when it is over. Pure: Node runs it directly
// (tools/r3-camera.test.mjs).
import type { FloorLapNews, FloorWhy } from '@glint';

import type { Heading } from '../data/types';
import type { FxName } from '../tokens';
import type { Pill } from './words';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { FLOOR, SCAN } from '../data/copy.ts';
// @ts-ignore TS5097
import { AIM, type Aim } from './tilt.ts';

/** wait: the turn is over, and it is not known yet whether there is a lap. */
export type FloorView = { step: 'wait' | 'tilt' | 'turn'; pill: Pill; bins: readonly number[]; /** where bin 0 begins */ zero: Heading | null; /** how far down the phone has to look */ aim: Aim; /** they tapped Skip once */ sure: boolean };

export const LAP = {
  /** of the turn's 36 parts: with fewer it was not all the way round */
  wholeBins: 33,
  bins: 18,
  /** the offer is a long line: no hint into it */
  offerMs: 6_000,
  /** between two hints */
  hintMs: 4_000,
  /** what comes next waits for the last line, or it would cut it off */
  lineMs: 2_500,
  /** 'camera' can come just before the news that the app was hidden, and then nothing is said (WAIT.reason in sweepDriver.ts) */
  reasonMs: 250,
  /** Skip counts with a second tap within this: they turn with the phone in their hand, and one touch must not cost the floor */
  sureMs: 3_500,
  /** they pressed the ring: how long the pill answers */
  autoMs: 3_500,
  /** with fewer parts than this it still helps to say what comes next */
  goBins: 3,
  /** they skipped, and the native side doesn't answer */
  skipMs: 1_500,
  /** the native side ends every lap 130 s after the turn. If it says nothing at all */
  lostMs: 140_000,
} as const;

/** The reasons that a person can do something about; the others are only "No floor this time". */
const WHY: Partial<Record<string, string>> = {
  heat: FLOOR.noneHeat, memory: FLOOR.noneMemory, turn: FLOOR.noneTurn, picture: FLOOR.nonePicture, depth: FLOOR.noneDepth, cut: FLOOR.noneCut,
};

export type FloorLapDeps = {
  after: (ms: number, run: () => void) => () => void;
  say: (text: string) => void;
  fx: (name: FxName) => void;
  start: (whole: boolean) => void;
  skip: () => void;
  /** it was offered, and is over */
  ended: () => void;
  changed: () => void;
};

export type FloorLap = ReturnType<typeof createFloorLap>;

export function createFloorLap(deps: FloorLapDeps) {
  let step: 'off' | 'wait' | 'asking' | 'tilt' | 'turn' | 'skipping' | 'over' = 'off';
  /** of the sweep: an answer of the store that comes for an older one counts for nothing */
  let n = 0;
  let news: FloorLapNews | null = null;
  let zero: Heading | null = null;
  /** why there is no floor, for the screen */
  let none: string | null = null;
  let hot = false;
  /** the camera went away in the middle, and why isn't known yet */
  let gone = false;
  let half = false;
  let faster = false;
  let went = false;
  /** what they touched a moment ago, and its answer is still there */
  let touched: 'skip' | 'ring' | null = null;
  let stopTouched: (() => void) | null = null;
  /** no hint before this, in the time of the news */
  let quietUntil: number | null = null;
  let stopTimer: (() => void) | null = null;
  let lastLine: string | null = null;
  let held: (() => void)[] = [];

  const on = () => step === 'tilt' || step === 'turn';
  function timer(ms?: number, run?: () => void) {
    stopTimer?.();
    stopTimer = ms !== undefined && run ? deps.after(ms, run) : null;
  }
  function touch(what: 'skip' | 'ring' | null, ms = 0) {
    stopTouched?.();
    touched = what;
    stopTouched = what === null ? null : deps.after(ms, () => {
      touched = stopTouched = null;
      deps.changed();
    });
  }
  function release() {
    timer();
    touch(null);
    lastLine = null;
    const runs = held;
    held = [];
    runs.forEach((run) => run());
  }
  function close() {
    step = 'over';
    release();
    deps.changed();
  }
  /** It was asked for, and there is none: that is always shown, or it looks as if the app had forgotten it. */
  function without(why: string | undefined) {
    none = WHY[why ?? ''] ?? FLOOR.none;
    hot = why === 'heat';
  }
  function ended(why: string) {
    if (step === 'wait' || step === 'asking') {
      without(why);
      return close();
    }
    if (gone || (!on() && step !== 'skipping')) return;
    if (why !== 'camera') return finish(why);
    gone = true;
    step = 'skipping';
    timer(LAP.reasonMs, () => finish(why));
    deps.changed();
  }
  function finish(why: string) {
    step = 'over';
    if (why !== 'done' && why !== 'skip') without(why);
    deps.ended();
    lastLine = why === 'done' ? FLOOR.done : why === 'skip' ? FLOOR.skipped : FLOOR.enough;
    timer(LAP.lineMs, () => {
      release();
      deps.changed();
    });
    deps.changed();
    if (why === 'done') deps.fx('done');
    deps.say(lastLine);
  }
  function hint(x: FloorLapNews, t: number) {
    quietUntil ??= t + LAP.offerMs;
    if (!half && x.bins.filter(Boolean).length >= LAP.bins / 2) {
      half = true;
      quietUntil = t + LAP.hintMs;
      return deps.say(FLOOR.half);
    }
    if (t < quietUntil) return;
    const text = x.tilt === 'low' ? FLOOR.higher : x.tilt === 'high' ? FLOOR.tilt : x.fast ? SCAN.slow : x.slow && !faster ? FLOOR.faster
      : x.step === 'turn' && !went && x.bins.filter(Boolean).length < LAP.goBins ? FLOOR.go : null;
    if (!text) return;
    if (text === FLOOR.faster) faster = true;
    if (text === FLOOR.go) went = true;
    quietUntil = t + LAP.hintMs;
    deps.say(text);
  }
  function pill(): Pill {
    if (step === 'wait' || step === 'asking') return { text: SCAN.leaving, warn: false };
    if (touched) return { text: touched === 'skip' ? FLOOR.sure : FLOOR.auto, warn: touched === 'skip' };
    if (news?.tilt === 'low') return { text: FLOOR.higher, warn: true };
    if (step === 'tilt') return { text: FLOOR.tilt, warn: false };
    if (news?.tilt === 'high') return { text: FLOOR.tilt, warn: true };
    if (news?.fast) return { text: SCAN.slow, warn: true };
    return { text: news?.slow ? FLOOR.faster : FLOOR.about, warn: false };
  }

  return {
    /** A sweep begins. `asked`: the native side was asked for a lap after it. */
    begin(asked: boolean) {
      release();
      n++;
      step = asked ? 'wait' : 'off';
      news = null;
      zero = null;
      none = null;
      hot = gone = half = faster = went = false;
      quietUntil = null;
    },
    /**
     * The finds came. `offered`: the native side can begin; it does once they are `stored`, when `whole` and `still` say so.
     * `why`: it can't, because of this.
     */
    finds(offered: boolean, whole: boolean, stored: Promise<boolean> | null, still: () => boolean, from: Heading | null, why?: FloorWhy) {
      if (step === 'over' && offered) return deps.start(false); // paused or left meanwhile: the camera need not wait for an answer
      if (step !== 'wait') return;
      if (!offered) {
        without(why);
        return close();
      }
      const no = (because?: FloorWhy) => {
        without(because);
        deps.start(false);
        close();
      };
      if (!whole || !stored) return no(whole ? undefined : 'turn');
      step = 'asking';
      const mine = n;
      void stored.catch(() => false).then((ok) => {
        if (mine !== n || step !== 'asking') return;
        if (!ok || !still()) return no();
        step = 'tilt';
        zero = from;
        timer(LAP.lostMs, () => ended('other'));
        deps.start(true);
        deps.changed();
        deps.say(FLOOR.offer);
      });
    },
    /** ProgressEvent.floorLap; `t` in ms */
    news(x: FloorLapNews, t: number) {
      if (x.step === 'end') return ended(x.end ?? 'other');
      if (!on()) return;
      step = x.step;
      news = x;
      hint(x, t);
      deps.changed();
    },
    /** The ring was pressed: it looks like a button that takes a photo. It is none, and says so. */
    ring() {
      if (!on()) return;
      if (touched !== 'ring') deps.say(FLOOR.auto);
      touch('ring', LAP.autoMs);
      deps.changed();
    },
    /** Skip was tapped, or they went back: the second time counts. */
    askSkip() {
      if (!on()) return;
      if (touched === 'skip') return this.skip();
      touch('skip', LAP.sureMs);
      deps.changed();
    },
    /** Their own wish. What they see goes on at once; the line comes when the native side has ended it. */
    skip() {
      if (!on()) return;
      step = 'skipping';
      timer(LAP.skipMs, () => ended('skip'));
      deps.skip();
      deps.changed();
    },
    /** The scan is paused or left: no lap and no line, and nothing waits any more. */
    quit() {
      if (step === 'off') return;
      const ran = on() || step === 'asking' || step === 'skipping';
      if (on() || step === 'asking') deps.skip();
      if (ran) without('cut'); // a call, or another app: they see why there is none
      if (step !== 'over') close();
      else release();
      if (ran) deps.ended(); // the picture is made only now: a lap that they left late must not cost it its time
    },
    /** Runs it when the lap and its last line are over: at once without one. */
    then(run: () => void) {
      if (on() || step === 'asking' || step === 'skipping' || lastLine !== null) held.push(run);
      else run();
    },
    /** The result is here, and there is no result while a lap runs. */
    resultCame() {
      if (on() || step === 'skipping') finish(gone ? 'camera' : step === 'skipping' ? 'skip' : 'other');
      else if (step === 'wait' || step === 'asking') close();
    },
    on,
    /** This sweep was to have a lap, whatever became of it. */
    asked: () => step !== 'off',
    /** It is over, and its last line still runs: what comes up under the finger that pressed Skip must not be pressed with it. */
    closing: () => step === 'skipping' || lastLine !== null,
    /** `between`: the turn is over and its result is not in. */
    view(between: boolean): FloorView | null {
      if (!on() && !((step === 'wait' || step === 'asking') && between)) return null;
      return { step: on() ? (step as 'tilt' | 'turn') : 'wait', pill: pill(), bins: (news?.bins ?? new Array<boolean>(LAP.bins).fill(false)).map(Number), zero, aim: news?.aim ?? AIM, sure: touched === 'skip' };
    },
    /** For the screen, also with the voice off: the last line, then why there is no floor. */
    note: (): string | null => lastLine ?? none,
    /** There is none because the phone is too warm. */
    hot: () => hot,
  };
}
